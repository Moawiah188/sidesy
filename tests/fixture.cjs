const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function fixtureHTML(options = {}) {
  const { hidden = false, comments = true, dependencies = true, threads = 30 } = options;
  const commentThreads = Array.from({ length: threads }, (_, index) => `
    <ytd-comment-thread-renderer id="thread-${index}">
      <div class="comment-author">Author ${index}</div>
      <div class="comment-body">A comment that can be expanded, liked and replied to. ${'Text '.repeat(20)}</div>
      <button class="reply-button">Reply</button>
    </ytd-comment-thread-renderer>`).join('');
  return `<!doctype html><html dark><head><style>
    body { margin:0; font:14px Arial; }
    #masthead-container { height:56px; position:sticky; top:0; }
    ytd-watch-flexy { display:block; }
    #columns { display:flex; align-items:flex-start; gap:24px; }
    #primary { width:900px; }
    #secondary-inner { width:400px; }
    video { display:block; width:900px; height:506px; }
    #below { min-height:400px; }
    ytd-comments, ytd-comments-header-renderer, ytd-comment-thread-renderer { display:block; }
    ytd-comment-thread-renderer { min-height:90px; padding:12px; }
    #panels[hidden], [hidden] { display:none !important; }
  </style></head><body>
    <div id="masthead-container">YouTube fixture</div>
    <ytd-watch-flexy><div id="columns"><div id="primary">
      ${dependencies ? '<video class="video-stream html5-main-video"></video><button class="ytp-size-button" data-title-no-tooltip="Theater mode">Theater</button>' : ''}
      <div id="below">${comments ? `<ytd-comments id="comments" ${hidden ? 'hidden' : ''}>
        <ytd-comments-header-renderer id="header"><span>Comments</span></ytd-comments-header-renderer>
        <div id="contents">${commentThreads}</div>
      </ytd-comments>` : ''}</div>
    </div>${dependencies ? '<div id="secondary-inner"><div id="panels" hidden></div><div id="related">Related videos</div></div>' : ''}</div></ytd-watch-flexy>
    <input id="editor"><div id="rich-editor" contenteditable="true">Write reply</div>
  </body></html>`;
}

async function mount(page, options = {}) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://www.youtube.com/**', route => route.fulfill({
    contentType: 'text/html', body: fixtureHTML(options),
  }));
  await page.goto(`https://www.youtube.com${options.url || '/watch?v=fixture'}`);
  await page.addStyleTag({ content: options.styles || read('scripts/styles.css') });
  await page.evaluate(({ settings, deferStorage }) => {
    const storageListeners = new Set();
    const runtimeListeners = new Set();
    window.fixture = {
      storage: { comments_placement: 'sidebar', ...settings },
      writes: [], pendingStorage: [], deferStorage,
      runtimeListeners, storageListeners,
      frames: (count = 3) => new Promise(resolve => {
        const next = () => count-- > 0 ? requestAnimationFrame(next) : resolve();
        next();
      }),
      releaseStorage() {
        const pending = this.pendingStorage.splice(0);
        this.deferStorage = false;
        pending.forEach(resolve => resolve());
      },
      installTheaterButton() {
        const button = document.querySelector('.ytp-size-button');
        if (!button || button.dataset.fixture) return;
        button.dataset.fixture = 'true';
        button.addEventListener('click', () => {
          const flexy = document.querySelector('ytd-watch-flexy');
          flexy.toggleAttribute('theater');
          button.setAttribute('data-title-no-tooltip', flexy.hasAttribute('theater') ? 'Default view' : 'Theater mode');
        });
      },
      navigate(url = '/watch?v=next') {
        document.dispatchEvent(new Event('yt-navigate-start'));
        history.pushState({}, '', url);
        document.dispatchEvent(new Event('yt-navigate-finish'));
      },
    };
    window.chrome = {
      runtime: {
        getURL: value => `https://extension.invalid/${value}`,
        sendMessage: async () => ({ shortcut: 'Alt+S', isRegistered: true }),
        onMessage: {
          addListener: listener => runtimeListeners.add(listener),
          removeListener: listener => runtimeListeners.delete(listener),
        },
      },
      storage: {
        local: {
          get(keys) {
            const snapshot = Object.fromEntries(keys.map(key => [key, window.fixture.storage[key]]));
            if (window.fixture.deferStorage && keys.includes('comments_placement')) {
              return new Promise(resolve => window.fixture.pendingStorage.push(() => resolve(snapshot)));
            }
            return Promise.resolve(snapshot);
          },
          async set(values) {
            window.fixture.writes.push(values);
            const changes = Object.fromEntries(Object.entries(values).map(([key, newValue]) => [key, {
              oldValue: window.fixture.storage[key], newValue,
            }]));
            Object.assign(window.fixture.storage, values);
            queueMicrotask(() => storageListeners.forEach(listener => listener(changes, 'local')));
          },
        },
        onChanged: {
          addListener: listener => storageListeners.add(listener),
          removeListener: listener => storageListeners.delete(listener),
        },
      },
    };
    window.fixture.installTheaterButton();
  }, { settings: options.settings || {}, deferStorage: Boolean(options.deferStorage) });
  await page.addScriptTag({ content: options.constants || read('constants.js') });
  await page.addScriptTag({ content: options.source || read('scripts/comments.js') });
  await page.evaluate(() => window.fixture.frames());
  return errors;
}

async function ready(page) {
  await page.locator('#sidesy-toggle-btn').waitFor();
  await page.evaluate(() => window.fixture.frames());
}

module.exports = { root, read, mount, ready, fixtureHTML };
