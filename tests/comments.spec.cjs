const { test, expect } = require('@playwright/test');
const { mount, ready } = require('./fixture.cjs');

test('sidebar, default view, expansion and editable shortcuts work', async ({ page }) => {
  const errors = await mount(page);
  await ready(page);
  await expect(page.locator('#comments')).toHaveClass(/popout/);
  await expect(page.locator('#comments')).toHaveCSS('height', '506px');
  await page.keyboard.press('z');
  await expect(page.locator('#sidesy-expand-comments-btn')).toHaveAttribute('aria-expanded', 'true');
  await page.locator('#editor').focus();
  await page.keyboard.press('z');
  await expect(page.locator('#sidesy-expand-comments-btn')).toHaveAttribute('aria-expanded', 'true');
  await page.locator('#rich-editor').focus();
  await page.keyboard.press('z');
  await expect(page.locator('#sidesy-expand-comments-btn')).toHaveAttribute('aria-expanded', 'true');
  await page.locator('#sidesy-toggle-btn').click();
  await expect(page.locator('#below > #comments')).toHaveCount(1);
  await expect(page.locator('#comments')).not.toHaveClass(/popout/);
  await page.locator('#sidesy-toggle-btn').click();
  await expect(page.locator('#secondary-inner > #comments')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('navigation retains exactly one set of controls and one theater action', async ({ page }) => {
  const errors = await mount(page);
  await ready(page);
  for (let index = 0; index < 20; index++) {
    await page.evaluate(index => window.fixture.navigate(`/watch?v=video-${index}`), index);
    await ready(page);
  }
  await expect(page.locator('#sidesy-toggle-btn')).toHaveCount(1);
  await page.evaluate(() => { window.fixture.writes.length = 0; });
  await page.locator('.ytp-size-button').click();
  await page.evaluate(() => window.fixture.frames());
  await expect(page.locator('#below > #comments')).toHaveCount(1);
  const modeWrites = await page.evaluate(() => window.fixture.writes.filter(value => value.comments_placement === 'default').length);
  expect(modeWrites).toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
});

test('watch-to-watch navigation keeps the live comments tree attached', async ({ page }) => {
  const errors = await mount(page, { threads: 1000 });
  await ready(page);
  const removals = await page.evaluate(async () => {
    const comments = document.querySelector('#comments');
    let removed = 0;
    const observer = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.removedNodes) {
          if (node === comments || node.contains?.(comments)) removed++;
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    for (let index = 0; index < 5; index++) {
      window.fixture.navigate(`/watch?v=stable-tree-${index}`);
      await window.fixture.frames(3);
    }
    observer.disconnect();
    return removed;
  });
  expect(removals).toBe(0);
  await expect(page.locator('#sidesy-toggle-btn')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('navigation clears interrupted expand and collapse animations', async ({ page }) => {
  const errors = await mount(page);
  await ready(page);
  const states = await page.evaluate(async () => {
    const results = [];
    for (const direction of ['expand', 'collapse']) {
      document.querySelector('#sidesy-expand-comments-btn').click();
      const comments = document.querySelector('#comments');
      const animatingBeforeNavigation = comments.classList.contains(`sidesy-height-${direction}`);
      window.fixture.navigate(`/watch?v=interrupted-${direction}`);
      await window.fixture.frames(3);
      results.push({
        direction, animatingBeforeNavigation,
        animatingAfterNavigation: comments.matches('.sidesy-height-expand, .sidesy-height-collapse'),
        expanded: document.querySelector('#sidesy-expand-comments-btn').getAttribute('aria-expanded'),
      });
    }
    return results;
  });
  expect(states).toEqual([
    { direction: 'expand', animatingBeforeNavigation: true, animatingAfterNavigation: false, expanded: 'true' },
    { direction: 'collapse', animatingBeforeNavigation: true, animatingAfterNavigation: false, expanded: 'false' },
  ]);
  expect(errors).toEqual([]);
});

test('unchanged resize bursts preserve controls without DOM churn', async ({ page }) => {
  const errors = await mount(page);
  await ready(page);
  const result = await page.evaluate(async () => {
    const comments = document.querySelector('#comments');
    const svg = document.querySelector('#sidesy-expand-comments-btn svg');
    const mutations = [];
    const observer = new MutationObserver(records => mutations.push(...records));
    observer.observe(comments, { subtree: true, childList: true, attributes: true });
    for (let index = 0; index < 100; index++) window.dispatchEvent(new Event('resize'));
    await window.fixture.frames(4);
    observer.disconnect();
    return { sameSVG: svg === document.querySelector('#sidesy-expand-comments-btn svg'), writes: mutations.length };
  });
  expect(result.sameSVG).toBe(true);
  expect(result.writes).toBeLessThanOrEqual(2);
  expect(errors).toEqual([]);
});

test('comments stay below engagement panels when sidebar children change', async ({ page }) => {
  const errors = await mount(page);
  await ready(page);
  await page.evaluate(() => {
    const sidebar = document.querySelector('#secondary-inner');
    const panel = document.createElement('ytd-engagement-panel-section-list-renderer');
    panel.id = 'new-panel';
    sidebar.append(panel);
  });
  await expect.poll(() => page.evaluate(() => document.querySelector('#new-panel').nextElementSibling?.id)).toBe('comments');
  expect(errors).toEqual([]);
});

test('hidden comments activate only after becoming available', async ({ page }) => {
  const errors = await mount(page, { hidden: true });
  await expect(page.locator('#sidesy-toggle-btn')).toHaveCount(0);
  await page.evaluate(() => document.querySelector('#comments').removeAttribute('hidden'));
  await ready(page);
  await expect(page.locator('#secondary-inner > #comments')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('late player and sidebar are handled without crashing activation', async ({ page }) => {
  const errors = await mount(page, { dependencies: false });
  await expect(page.locator('#sidesy-toggle-btn')).toHaveCount(0);
  await page.evaluate(() => {
    const primary = document.querySelector('#primary');
    primary.insertAdjacentHTML('afterbegin', '<video class="video-stream html5-main-video"></video><button class="ytp-size-button" data-title-no-tooltip="Theater mode">Theater</button>');
    document.querySelector('#columns').insertAdjacentHTML('beforeend', '<div id="secondary-inner"><div id="panels" hidden></div><div id="related">Related</div></div>');
    window.fixture.installTheaterButton();
  });
  await ready(page);
  expect(errors).toEqual([]);
});

test('missing comments can arrive after initial page load', async ({ page }) => {
  const errors = await mount(page, { comments: false });
  await expect(page.locator('#sidesy-toggle-btn')).toHaveCount(0);
  await page.evaluate(() => document.querySelector('#below').insertAdjacentHTML('beforeend', '<ytd-comments id="comments"><ytd-comments-header-renderer>Comments</ytd-comments-header-renderer><div id="contents"><ytd-comment-thread-renderer>A late comment with enough content to be useful and visible to the reader.</ytd-comment-thread-renderer></div></ytd-comments>'));
  await ready(page);
  expect(errors).toEqual([]);
});

test('navigation cancels pending storage activation', async ({ page }) => {
  const errors = await mount(page, { deferStorage: true });
  await page.evaluate(() => window.fixture.navigate('/'));
  await page.evaluate(() => window.fixture.releaseStorage());
  await page.evaluate(() => window.fixture.frames(4));
  await expect(page.locator('#secondary-inner > #comments')).toHaveCount(0);
  await expect(page.locator('#sidesy-toggle-btn')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('leaving watch view restores native comments and removes injected controls', async ({ page }) => {
  const errors = await mount(page);
  await ready(page);
  await page.evaluate(() => window.fixture.navigate('/results?search_query=example'));
  await expect(page.locator('#below > #comments')).toHaveCount(1);
  await expect(page.locator('#sidesy-toggle-btn')).toHaveCount(0);
  await expect(page.locator('#comments')).not.toHaveClass(/popout/);
  expect(errors).toEqual([]);
});

test('live pages activate and unrelated pages stay untouched', async ({ page }) => {
  const errors = await mount(page, { url: '/live/fixture' });
  await ready(page);
  await expect(page.locator('#comments')).toHaveClass(/popout/);
  await page.evaluate(() => window.fixture.navigate('/shorts/fixture'));
  await expect(page.locator('#sidesy-toggle-btn')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('player geometry changes update sidebar without a window resize event', async ({ page }) => {
  const errors = await mount(page);
  await ready(page);
  await page.evaluate(() => { document.querySelector('video').style.height = '420px'; });
  await expect(page.locator('#comments')).toHaveCSS('height', '420px');
  expect(errors).toEqual([]);
});

test('expanded height follows engagement panel geometry', async ({ page }) => {
  const errors = await mount(page, { settings: { sidebar_comments_expanded: true } });
  await ready(page);
  const before = await page.locator('#comments').evaluate(node => node.getBoundingClientRect().height);
  await page.evaluate(() => {
    const panel = document.querySelector('#panels');
    panel.hidden = false;
    panel.style.height = '130px';
  });
  await expect.poll(() => page.locator('#comments').evaluate(node => node.getBoundingClientRect().height)).toBe(before - 130);
  expect(errors).toEqual([]);
});

test('theater keyboard state changes are respected without clicking the player button', async ({ page }) => {
  const errors = await mount(page);
  await ready(page);
  await page.evaluate(() => document.querySelector('ytd-watch-flexy').setAttribute('theater', ''));
  await expect(page.locator('#below > #comments')).toHaveCount(1);
  await page.locator('#sidesy-toggle-btn').click();
  await expect(page.locator('#secondary-inner > #comments')).toHaveCount(1);
  await expect(page.locator('ytd-watch-flexy')).not.toHaveAttribute('theater', '');
  expect(errors).toEqual([]);
});

test('switching views preserves live comments, replies and native inline state', async ({ page }) => {
  const errors = await mount(page, { source: '/* install after custom native state */' });
  await page.evaluate(() => {
    const comments = document.querySelector('#comments');
    comments.style.setProperty('height', '555px', 'important');
    comments.style.display = 'grid';
    comments.classList.add('native-comments-class');
    comments.insertAdjacentHTML('beforeend', '<input id="draft" value="An unsent reply">');
    window.fixture.originalComments = comments;
    window.fixture.originalDraft = document.querySelector('#draft');
  });
  const { read } = require('./fixture.cjs');
  await page.addScriptTag({ content: read('scripts/comments.js') });
  await ready(page);
  await page.locator('#sidesy-toggle-btn').click();
  await page.locator('#sidesy-toggle-btn').click();
  await page.evaluate(() => window.fixture.navigate('/'));
  const native = await page.evaluate(() => {
    const comments = document.querySelector('#comments');
    return {
      sameComments: comments === window.fixture.originalComments,
      sameDraft: document.querySelector('#draft') === window.fixture.originalDraft,
      draft: document.querySelector('#draft').value,
      height: comments.style.getPropertyValue('height'),
      priority: comments.style.getPropertyPriority('height'),
      display: comments.style.display,
      nativeClass: comments.classList.contains('native-comments-class'),
    };
  });
  expect(native).toEqual({ sameComments: true, sameDraft: true, draft: 'An unsent reply', height: '555px', priority: 'important', display: 'grid', nativeClass: true });
  expect(errors).toEqual([]);
});

test('late storage responses from a previous video cannot overwrite current placement', async ({ page }) => {
  const errors = await mount(page, { deferStorage: true });
  await page.evaluate(() => {
    window.fixture.storage.comments_placement = 'default';
    window.fixture.navigate('/watch?v=new-storage-snapshot');
    const responses = window.fixture.pendingStorage.splice(0).reverse();
    window.fixture.deferStorage = false;
    responses.forEach(resolve => resolve());
  });
  await ready(page);
  await expect(page.locator('#below > #comments')).toHaveCount(1);
  await expect(page.locator('#comments')).not.toHaveClass(/popout/);
  expect(errors).toEqual([]);
});

test('live storage setting changes keep viewport fixed when moving comments below', async ({ page }) => {
  const errors = await mount(page);
  await ready(page);
  await page.evaluate(async () => {
    await chrome.storage.local.set({ auto_scroll_on_toggle: false });
    window.scrollTo(0, 100);
    window.fixture.beforeScroll = window.scrollY;
    document.querySelector('#sidesy-toggle-btn').click();
    await window.fixture.frames(4);
  });
  expect(await page.evaluate(() => window.scrollY)).toBe(await page.evaluate(() => window.fixture.beforeScroll));
  await expect(page.locator('#below > #comments')).toHaveCount(1);
  expect(errors).toEqual([]);
});
