# Performance and validation

Measured on 2026-11-27 against upstream v1.10.0, commit `9325924ddd06a868860ccaefee459747a94ecbcc`. The fork is v1.10.1-perf.1.

## Repeatable browser benchmark

Three alternating samples per version in Chromium 151.0.7922.34 on Windows. Each version uses its own content script, constants, and stylesheet. The instrumented fixture contains 1,000 native-shaped comment threads, sends 3,000 resize events and 1,200 sidebar child mutations across 30 rounds, performs 20 video-to-video SPA navigations, and then toggles theater mode. Values below are medians.

| Whole measured workload | Upstream | Optimized | Reduction |
| --- | ---: | ---: | ---: |
| Browser task CPU | 3,871.2 ms | 580.1 ms | 85.0% |
| Script CPU | 1,366.6 ms | 80.0 ms | 94.1% |
| Layout CPU | 1,125.3 ms | 107.1 ms | 90.5% |
| Style recalculation CPU | 509.1 ms | 48.4 ms | 90.5% |
| Layout passes | 3,121 | 21 | 99.3% |
| Comment DOM mutation records | 15,586 | 209 | 98.7% |
| Player height reads | 3,100 | 50 | 98.4% |
| Serialized comment markup | 7,599,640 characters | 0 | 100% |
| Accumulated Sidesy theater click handlers | 21 | 0 | 100% |

The optimized version follows theater mode through a single watch-page attribute observer. It still performs one intended placement change when entering theater mode.

During the resize/sidebar churn phase alone, browser task CPU fell from 2,855.8 ms to 77.2 ms. The fork produced zero comment DOM mutations and zero layout passes in that phase because the dimensions were unchanged. It still checks geometry once per scheduled frame. Actual dimension changes remain covered by browser tests.

These results measure an intentionally heavy, synthetic extension workload. They are not YouTube playback FPS, dropped frames, a real-world percentage speedup, or a guarantee that other YouTube/extension bottlenecks disappear. Browser CPU timings vary by machine and system load. Counters and raw samples are in [the saved benchmark report](docs/benchmark-2026-11-27.json).

## What changed

- Navigation disposes old event handlers, observers, timeouts, and animation frames. Abort guards prevent old storage responses and delayed messages from modifying the next video's UI.
- Native comments remain attached during video-to-video navigation. Returning to native view or leaving the watch page restores their original position and owned inline state. Comments and reply editors are never cloned.
- Sidebar updates are coalesced into one scheduled frame. Equal heights are not rewritten, and expand controls are only rebuilt for state changes.
- Readiness uses element checks instead of serializing the entire comments subtree. Loading observers stop after activation or a bounded window; hidden comments use a narrow hidden-attribute/replacement watcher. YouTube data events or a later scroll can restart lazy loading detection.
- Player/sidebar size changes use ResizeObserver. Actual theater state replaces English tooltip parsing and click parity.
- The announcement banner retains its static appearance and entry/dismiss effects without an endless background repaint animation. Scrollbar styling is limited to Sidesy's own container.

## Verification

The 18 Chromium regression tests cover sidebar/default/expanded views, keyboard editing guards, 20 repeated navigations, absence of live-tree reparenting between videos, interrupted expand/collapse animations, unchanged resize bursts, late player/sidebar/comments, hidden comments, live-video URLs, engagement panels, native theater state, stale asynchronous responses, native inline styles and unsent reply preservation, leaving watch pages, and the autoscroll setting.

An isolated browser smoke check on a real public YouTube video passed 10 checks: native comments and reply loading, sidebar placement, expansion, toggling to native view, native theater behavior, SPA exit, and browser history restoration, with no page errors. Source injection in that optional smoke check uses a stubbed extension API. The separate packaged extension smoke passed actual MV3 service worker loading, popup/assets, storage, shortcut metadata, automatic content injection/styles, expansion persistence, and runtime toggling with zero extension errors.

Run `npm test` and `npm run benchmark` after installing the development dependencies and Chromium. `node dev-tools/live-smoke.cjs` is an optional network check; YouTube availability, consent, experiments, and layout changes may affect it. No tests access your personal browser profile.

The fork keeps the existing `storage` permission and adds no runtime dependencies. Per-comment virtualization and speculative containment are deliberately excluded because they can interfere with YouTube's native reply rendering, infinite loading, and scroll anchors.
