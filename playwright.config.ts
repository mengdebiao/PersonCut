import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  timeout: 30000,
  expect: { timeout: 7000 },
  reporter: 'list',
  outputDir: 'artifacts/playwright',
  use: { baseURL: 'http://127.0.0.1:1420', viewport: { width: 1320, height: 960 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'installed-chrome', use: { ...devices['Desktop Chrome'], channel: 'chrome', viewport: { width: 1320, height: 960 } } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1320, height: 960 } } },
  ],
  webServer: { command: 'npm run dev', url: 'http://127.0.0.1:1420', timeout: 30000, reuseExistingServer: !process.env.CI },
});
