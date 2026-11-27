const { defineConfig } = require('@playwright/test');
const { launchOptions } = require('./tests/browser.cjs');

module.exports = defineConfig({
  testDir: './tests',
  outputDir: './test-results/playwright',
  testMatch: '*.spec.cjs',
  fullyParallel: true,
  workers: 2,
  timeout: 15000,
  reporter: 'list',
  use: {
    browserName: 'chromium',
    viewport: { width: 1440, height: 1000 },
    launchOptions: launchOptions(),
  },
});
