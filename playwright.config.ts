import { defineConfig } from '@playwright/test';

const port = 3917;
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    launchOptions: { executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome' },
    viewport: { width: 1280, height: 860 },
  },
  webServer: {
    command: `rm -rf .data-e2e && OYN_DATA_DIR=.data-e2e PORT=${port} node dist/server.js`,
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
  },
});
