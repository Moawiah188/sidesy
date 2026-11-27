// Synthetic browser workload: this measures extension work, not YouTube video FPS.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require('@playwright/test');
const { root, read, mount, ready } = require('./fixture.cjs');
const { launchOptions } = require('./browser.cjs');

const baselineSource = process.env.SIDESY_BASELINE_PATH
  ? fs.readFileSync(process.env.SIDESY_BASELINE_PATH, 'utf8')
  : execFileSync('git', ['show', 'upstream/master:scripts/comments.js'], { cwd: root, encoding: 'utf8' });
const optimizedSource = read('scripts/comments.js');
const baselineStyles = execFileSync('git', ['show', 'upstream/master:scripts/styles.css'], { cwd: root, encoding: 'utf8' });
const baselineConstants = execFileSync('git', ['show', 'upstream/master:constants.js'], { cwd: root, encoding: 'utf8' });
const samples = Number(process.env.SIDESY_BENCHMARK_SAMPLES || 3);

async function installCounters(page) {
  await page.evaluate(() => {
    window.bench = { rectReads: 0, heightReads: 0, markupReads: 0, markupCharacters: 0, mutations: 0, theaterCallbacks: 0 };
    window.benchButtonListeners = new Map();
    const addListener = EventTarget.prototype.addEventListener;
    const removeListener = EventTarget.prototype.removeEventListener;
    EventTarget.prototype.addEventListener = function (type, listener, options) {
      if (type === 'click' && this instanceof Element && this.matches('.ytp-size-button') && typeof listener === 'function') {
        const wrapped = function (...args) {
          window.bench.theaterCallbacks++;
          return listener.apply(this, args);
        };
        window.benchButtonListeners.set(listener, wrapped);
        return addListener.call(this, type, wrapped, options);
      }
      return addListener.call(this, type, listener, options);
    };
    EventTarget.prototype.removeEventListener = function (type, listener, options) {
      const wrapped = window.benchButtonListeners.get(listener);
      if (wrapped) {
        window.benchButtonListeners.delete(listener);
        return removeListener.call(this, type, wrapped, options);
      }
      return removeListener.call(this, type, listener, options);
    };
    const rect = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (...args) {
      window.bench.rectReads++;
      return rect.apply(this, args);
    };
    const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      ...height,
      get() { window.bench.heightReads++; return height.get.call(this); },
    });
    const markup = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
    Object.defineProperty(Element.prototype, 'innerHTML', {
      ...markup,
      get() {
        const value = markup.get.call(this);
        if (this.id === 'comments') {
          window.bench.markupReads++;
          window.bench.markupCharacters += value.length;
        }
        return value;
      },
    });
    window.benchObserver = new MutationObserver(records => {
      window.bench.mutations += records.filter(record => {
        const node = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        return node?.closest?.('#comments') || (record.type === 'childList' && [...record.addedNodes, ...record.removedNodes].some(item => item.id === 'comments'));
      }).length;
    });
    window.benchObserver.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  });
}

const metrics = async session => Object.fromEntries((await session.send('Performance.getMetrics')).metrics.map(item => [item.name, item.value]));

function timingDelta(before, after) {
  const timings = {};
  for (const key of ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration']) {
    timings[`${key}Ms`] = Number(((after[key] - before[key]) * 1000).toFixed(3));
  }
  for (const key of ['LayoutCount', 'RecalcStyleCount']) timings[key] = after[key] - before[key];
  return timings;
}

async function measure(browser, source, name) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  // Mount the fixture without executing Sidesy until counters are installed.
  const errors = await mount(page, {
    threads: 1000, source: '/* defer content script */',
    styles: name === 'baseline' ? baselineStyles : read('scripts/styles.css'),
    constants: name === 'baseline' ? baselineConstants : read('constants.js'),
  });
  await installCounters(page);
  await page.addScriptTag({ content: source });
  await ready(page);
  const startup = await page.evaluate(() => ({ ...window.bench }));
  await page.evaluate(() => Object.keys(window.bench).forEach(key => { window.bench[key] = 0; }));
  const session = await page.context().newCDPSession(page);
  await session.send('Performance.enable');
  const before = await metrics(session);
  await page.evaluate(async () => {
    // Repeated browser resize events, sidebar replacement bursts, then SPA reuse.
    for (let frame = 0; frame < 30; frame++) {
      for (let event = 0; event < 100; event++) window.dispatchEvent(new Event('resize'));
      const sidebar = document.querySelector('#secondary-inner');
      for (let item = 0; item < 20; item++) {
        const related = document.createElement('div');
        related.textContent = 'Recommended video';
        sidebar.append(related);
        related.remove();
      }
      await window.fixture.frames(1);
    }
  });
  const afterChurn = await metrics(session);
  const resizeChurn = await page.evaluate(() => ({ ...window.bench }));
  await page.evaluate(async () => {
    for (let index = 0; index < 20; index++) {
      window.fixture.navigate(`/watch?v=benchmark-${index}`);
      await window.fixture.frames(2);
    }
    window.fixture.writes.length = 0;
    document.querySelector('.ytp-size-button').click();
    await window.fixture.frames(4);
  });
  const after = await metrics(session);
  const result = await page.evaluate(() => ({
    ...window.bench,
    theaterModeWrites: window.fixture.writes.filter(value => value.comments_placement === 'default').length,
    activeStorageListeners: window.fixture.storageListeners.size,
    activeTheaterListeners: window.benchButtonListeners.size,
    controls: document.querySelectorAll('#sidesy-toggle-btn').length,
  }));
  await page.close();
  return {
    startup, resizeChurn, workload: result,
    timings: timingDelta(before, after),
    resizeTimings: timingDelta(before, afterChurn),
    navigationTimings: timingDelta(afterChurn, after), errors,
  };
}

const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const aggregate = results => Object.fromEntries(['startup', 'resizeChurn', 'workload', 'timings', 'resizeTimings', 'navigationTimings'].map(group => [group,
  Object.fromEntries(Object.keys(results[0][group]).map(key => [key, median(results.map(result => result[group][key]))])),
]));

(async () => {
  const browser = await chromium.launch(launchOptions());
  try {
    const results = { baseline: [], optimized: [] };
    // Alternate order to reduce systematic cache/temperature bias.
    for (let index = 0; index < samples; index++) {
      const order = index % 2 ? ['optimized', 'baseline'] : ['baseline', 'optimized'];
      for (const name of order) {
        results[name].push(await measure(browser, name === 'baseline' ? baselineSource : optimizedSource, name));
        process.stdout.write(`Finished ${name} sample ${index + 1}/${samples}\n`);
      }
    }
    const summary = { baseline: aggregate(results.baseline), optimized: aggregate(results.optimized) };
    const report = {
      workload: 'Synthetic YouTube DOM: 1,000 comments; 3,000 resize events and 1,200 sidebar child mutations across 30 frames; 20 SPA navigations; one theater toggle.',
      caveat: 'Instrumented synthetic browser workload. These are extension work counters and browser CPU timings, not measured YouTube FPS or real-world speedup.',
      samples, chromium: browser.version(),
      baselineCommit: process.env.SIDESY_BASELINE_PATH ? null : execFileSync('git', ['rev-parse', 'upstream/master'], { cwd: root, encoding: 'utf8' }).trim(),
      summary, results,
    };
    fs.mkdirSync(path.join(root, 'test-results'), { recursive: true });
    fs.writeFileSync(path.join(root, 'test-results', 'benchmark.json'), `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    if (Object.values(results).flat().some(result => result.errors.length)) {
      throw new Error('Benchmark encountered a content script error; see test-results/benchmark.json');
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
