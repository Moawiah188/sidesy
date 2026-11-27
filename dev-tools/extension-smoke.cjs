const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('@playwright/test');
const { launchOptions } = require('../tests/browser.cjs');
const { fixtureHTML } = require('../tests/fixture.cjs');

async function main() {
  const root = path.resolve(__dirname, '..');
  const extensionPath = path.resolve(process.argv[2] || path.join(root, 'dist', 'sidesy-optimized-1.10.1'));
  const outputPath = path.join(root, 'test-results');
  fs.mkdirSync(outputPath, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(extensionPath, 'manifest.json'), 'utf8'));
  const errors = [];
  const unrelatedPageErrors = [];
  let context;
  const report = { extensionPath, version: manifest.version, startedAt: new Date().toISOString(), checks: {}, errors, unrelatedPageErrors };
  try {
    context = await chromium.launchPersistentContext(path.join(outputPath, 'extension-profile'), {
      ...launchOptions(),
      headless: true,
      viewport: { width: 1440, height: 1000 },
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    const trackPage = page => page.on('pageerror', error => {
      const pageURL = page.url();
      if (pageURL.startsWith('chrome-extension://') || pageURL.startsWith('https://www.youtube.com/')) {
        errors.push(error.message);
      } else {
        unrelatedPageErrors.push({ url: pageURL, message: error.message });
      }
    });
    context.on('page', trackPage);
    context.pages().forEach(trackPage);
    context.on('console', message => {
      if (message.type() !== 'error') return;
      const pageURL = message.page()?.url() || '';
      if (pageURL.startsWith('chrome-extension://') || pageURL.startsWith('https://www.youtube.com/')) {
        errors.push(message.text());
      } else {
        unrelatedPageErrors.push({ url: pageURL, message: message.text() });
      }
    });
    await context.route('https://www.youtube.com/**', route => route.fulfill({
      contentType: 'text/html', body: fixtureHTML({ threads: 100 }),
    }));
    // Keep the upstream welcome page offline in this isolated test profile.
    await context.route('https://abinjohn123.github.io/**', route => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><title>Welcome fixture</title>',
    }));

    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 15000 });
    const extensionId = new URL(worker.url()).host;
    report.extensionId = extensionId;
    for (const page of context.pages()) {
      if (page.url().startsWith('https://abinjohn123.github.io/')) await page.close();
    }
    report.checks.serviceWorker = worker.url().endsWith('/background.js');
    assert.ok(report.checks.serviceWorker);
    await worker.evaluate(async () => {
      self.smokeErrors = [];
      self.addEventListener('error', event => self.smokeErrors.push(event.message));
      self.addEventListener('unhandledrejection', event => self.smokeErrors.push(String(event.reason)));
      await chrome.storage.local.set({
        comments_placement: 'sidebar',
        sidebar_comments_expanded: false,
        auto_scroll_on_toggle: true,
        pending_announcement: null,
      });
    });

    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
    await popup.locator('#auto-scroll-comments:enabled').waitFor();
    assert.equal(await popup.locator('#popup-version').textContent(), `v${manifest.version}`);
    assert.equal(await popup.locator('#popup-menu > a').count(), 4);
    report.checks.popup = true;
    await popup.locator('#auto-scroll-comments').uncheck();
    await popup.waitForFunction(() => !document.querySelector('#auto-scroll-comments').disabled);
    assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get('auto_scroll_on_toggle')).auto_scroll_on_toggle), false);
    report.checks.realStorage = true;
    const shortcut = await popup.evaluate(() => chrome.runtime.sendMessage({ action: 'get-toggle-shortcut-info' }));
    assert.equal(typeof shortcut.isRegistered, 'boolean');
    report.checks.backgroundMessaging = shortcut;

    const youtube = await context.newPage();
    await youtube.goto('https://www.youtube.com/watch?v=extension-smoke');
    await youtube.locator('#secondary-inner > #comments.popout').waitFor();
    report.checks.contentScript = true;
    const styles = await youtube.locator('#comments').evaluate(element => ({
      overflowY: getComputedStyle(element).overflowY,
      height: element.getBoundingClientRect().height,
    }));
    assert.equal(styles.overflowY, 'scroll');
    assert.ok(styles.height > 0);
    report.checks.contentStyles = styles;
    await youtube.locator('#sidesy-expand-comments-btn').click();
    await youtube.waitForFunction(() => document.querySelector('#sidesy-expand-comments-btn').getAttribute('aria-expanded') === 'true');
    assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get('sidebar_comments_expanded')).sidebar_comments_expanded), true);
    report.checks.expand = true;

    await youtube.bringToFront();
    await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      await chrome.tabs.sendMessage(tab.id, { action: 'toggle-sidebar' });
    });
    await youtube.locator('#below > #comments:not(.popout)').waitFor();
    report.checks.realContentMessaging = true;
    await youtube.locator('#sidesy-toggle-btn').click();
    await youtube.locator('#secondary-inner > #comments.popout').waitFor();
    report.checks.toggle = true;
    await youtube.screenshot({ path: path.join(outputPath, 'extension-smoke.png'), fullPage: false });
    errors.push(...await worker.evaluate(() => self.smokeErrors));
    assert.deepEqual(errors, []);
    report.passed = true;
  } catch (error) {
    report.passed = false;
    report.failure = error.stack;
    process.exitCode = 1;
  } finally {
    if (context) await context.close();
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(outputPath, 'extension-smoke.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
