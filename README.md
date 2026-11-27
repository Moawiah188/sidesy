# Sidesy Optimized

A performance-focused fork of [abinjohn123/sidesy](https://github.com/abinjohn123/sidesy), based on v1.10.0. It keeps native YouTube comments, replies, the sidebar toggle, expansion, keyboard shortcuts, and the autoscroll preference.

## Install this fork

1. Disable the original Sidesy extension so both copies do not modify the same comments.
2. Download the optimized ZIP from [this fork's releases](https://github.com/Moawiah188/sidesy/releases) and extract it.
3. Open `chrome://extensions/` (or `edge://extensions/`), enable **Developer mode**, click **Load unpacked**, and select the extracted folder containing `manifest.json`.
4. Refresh any existing YouTube tabs. The extension is named **Sidesy Optimized**.

You can also load this repository directly without a build or dependencies. The Chrome Web Store link below installs the original extension, not this fork.

## Performance changes

- Dispose of each old navigation's listeners, observers, timers, and scheduled frames. Ignore late asynchronous responses from old videos.
- Keep the live comments tree attached during video-to-video navigation, avoiding expensive custom-element reconnections.
- Batch layout work to one scheduled frame; update height only when it changes and rebuild controls only when their state changes.
- Replace full comments markup serialization and polling with bounded loading observers. Hidden comments use a narrow observer.
- Follow actual theater-mode state, including keyboard shortcuts and localized player controls; handle late-loading player/sidebar elements.
- Remove the announcement banner's continuous repaint animation and scope scrollbar styling to the sidebar.

See [PERFORMANCE.md](PERFORMANCE.md) for measurements, validation, and limitations. No extra extension permissions or runtime dependencies are added.

## Development

Node.js 20+ is needed only for the browser tests:

```sh
npm ci
npx playwright install chromium
npm test
npm run benchmark
```

The test runner can reuse an installed Chromium browser. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to select a specific executable. The benchmark reads the original source from `upstream/master`; if cloning this fork, first add and fetch that remote:

```sh
git remote add upstream https://github.com/abinjohn123/sidesy.git
git fetch upstream master
```

To create a clean ZIP and an unpacked extension folder, run `python dev-tools/package_extension.py`. Outputs go to `dist/`; test dependencies and reports are excluded. The optional `node dev-tools/live-smoke.cjs` checks a public YouTube page in an isolated browser. Chromium must be available for browser checks.

## Original project

A Google Chrome extension that brings the comments section to the sidebar, enabling users to dive into the comments without scrolling past the video.

![sidesy](images/name-card.png)

## Installation

1. [Chrome App Store](https://chrome.google.com/webstore/detail/sidesy-bring-youtube-comm/mlceikceecooilkgiikkopipedhjjech)
2. [Local Installation](#local-installation)

## Features

1. Built for convenience with an eye for aesthetics. Unlike other similar options in the market, the sidebar comments don't feel out of place. They look nice and work well.
2. Dark & light modes depending on your YouTube settings.
3. Easy toggle integrated right into the comments section to easily switch between default and sidebar views.

## Showcase

![showcase-image-1](images/1.png)
![showcase-image-1](images/2.png)
![showcase-image-1](images/3.png)

## Local Installation

1. Clone the repo
2. Navigate to `chrome://extensions/` on a Chromium-based browser (Popular browsers: Google Chrome, Brave, Edge)
3. Turn on `Developer Mode` at the top right of the window.
4. Click on `Load Unpacked` on the top left, and navigate to the repo on your machine.
