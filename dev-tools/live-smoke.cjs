// Optional network smoke test against public YouTube in a fresh browser context.
// It never connects to an existing browser or accesses a personal profile.
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('@playwright/test');
const { launchOptions } = require('../tests/browser.cjs');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'test-results', 'live-smoke');
const report = { startedAt: new Date().toISOString(), checks: [], pageErrors: [] };
const check = (name, passed, details) => {
  report.checks.push({ name, passed: Boolean(passed), details });
  if (!passed) process.exitCode = 1;
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name}${details ? ': ' + JSON.stringify(details) : ''}`);
};

async function main() {
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({
    ...launchOptions(),
    headless: true,
    args: ['--mute-audio'],
  });
  // Source injection is test-only; a real extension runs in its isolated world.
  const context = await browser.newContext({ viewport: { width: 1440, height: 1080 }, bypassCSP: true });
  const page = await context.newPage();
  page.on('pageerror', error => report.pageErrors.push(error.message));
  page.setDefaultTimeout(15000);
  try {
    await page.goto('https://www.youtube.com/watch?v=jNQXAC9IVRw', {
      waitUntil: 'domcontentloaded', timeout: 45000,
    });
    await page.waitForSelector('ytd-watch-flexy', { state: 'attached' });
    await page.evaluate(() => {
      const storage = { comments_placement: 'sidebar', auto_scroll_on_toggle: false };
      const listeners = new Set();
      window.chrome ||= {};
      window.chrome.runtime = {
        getURL: resource => `https://extension.invalid/${resource}`,
        sendMessage: async () => ({ shortcut: 'Alt+S', isRegistered: true }),
        onMessage: { addListener() {} },
      };
      window.chrome.storage = {
        local: {
          get: async keys => Object.fromEntries(keys.map(key => [key, storage[key]])),
          set: async values => Object.assign(storage, values),
        },
        onChanged: {
          addListener: listener => listeners.add(listener),
          removeListener: listener => listeners.delete(listener),
        },
      };
      window.scrollTo(0, 1000);
    });
    await page.addStyleTag({ content: fs.readFileSync(path.join(root, 'scripts/styles.css'), 'utf8') });
    for (const script of ['constants.js', 'scripts/comments.js']) {
      await page.addScriptTag({ content: fs.readFileSync(path.join(root, script), 'utf8') });
    }
    check('native watch-page dependencies', await page.evaluate(() => Boolean(
      document.querySelector('.video-stream.html5-main-video') &&
      document.querySelector('ytd-watch-flexy #below') &&
      document.querySelector('ytd-watch-flexy #secondary-inner') &&
      document.querySelector('.ytp-size-button')
    )));
    await page.waitForSelector('#secondary-inner > #comments.popout', {
      state: 'attached', timeout: 45000,
    });
    check('native comments moved into sidebar', true);
    await page.waitForSelector('#comments ytd-comment-thread-renderer', {
      state: 'attached', timeout: 30000,
    });
    check('native comment threads loaded', true, {
      count: await page.locator('#comments ytd-comment-thread-renderer').count(),
    });
    check('single comments toolbar', await page.locator('#sidesy-toggle-btn').count() === 1);
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      document.querySelector('video')?.pause();
      document.querySelector('#sidesy-expand-comments-btn').click();
    });
    await page.waitForFunction(() => document.querySelector('#sidesy-expand-comments-btn')?.getAttribute('aria-expanded') === 'true');
    check('expansion works with native comments', true);
    await page.screenshot({ path: path.join(output, 'sidebar.png') });
    const replyToggle = page.locator('#comments ytd-comment-replies-renderer #more-replies').first();
    if (await replyToggle.count()) {
      await replyToggle.evaluate(element => element.click());
      await page.waitForFunction(() => Boolean(document.querySelector(
        '#comments ytd-comment-replies-renderer ytd-comment-view-model, #comments ytd-comment-replies-renderer ytd-comment-renderer'
      )));
      check('native replies expand inside sidebar', true);
    }
    await page.evaluate(() => document.querySelector('#sidesy-toggle-btn').click());
    await page.waitForSelector('#below #comments:not(.popout)', { state: 'attached' });
    check('default view restores native comments location', true);
    await page.evaluate(() => document.querySelector('#sidesy-toggle-btn').click());
    await page.waitForSelector('#secondary-inner > #comments.popout', { state: 'attached' });
    await page.evaluate(() => document.querySelector('.ytp-size-button').click());
    await page.waitForFunction(() => document.querySelector('ytd-watch-flexy')?.hasAttribute('theater'));
    await page.waitForSelector('#below #comments:not(.popout)', { state: 'attached' });
    check('native theater mode restores comments below player', true);
    await page.screenshot({ path: path.join(output, 'theater.png') });
    await page.evaluate(() => document.querySelector('#sidesy-toggle-btn').click());
    await page.waitForSelector('#secondary-inner > #comments.popout', { state: 'attached' });
    await page.locator('ytd-topbar-logo-renderer a').first().click();
    await page.waitForURL(url => url.pathname === '/');
    await page.waitForFunction(() => !document.querySelector('#sidesy-toggle-btn'));
    check('real SPA navigation cleans up sidebar controls', true);
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#secondary-inner > #comments.popout', { state: 'attached', timeout: 30000 });
    await page.waitForFunction(() => document.querySelectorAll('#sidesy-toggle-btn').length === 1);
    check('returning through browser history restores one toolbar', await page.locator('#sidesy-toggle-btn').count() === 1);
  } catch (error) {
    report.failure = error.message;
    report.diagnostics = await page.evaluate(() => ({
      title: document.title,
      url: location.href,
      comments: [...document.querySelectorAll('#comments')].map(element => ({
        tag: element.tagName, hidden: element.hasAttribute('hidden'),
        children: element.children.length, parent: element.parentElement?.id,
      })),
      bodyText: document.body.innerText.slice(0, 3500),
    })).catch(() => null);
    await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    await browser.close();
    console.log(`Report: ${path.join(output, 'report.json')}`);
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
