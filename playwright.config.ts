import { defineConfig } from '@playwright/test';

// OYN_E2E_PORT (or E2E_PORT) lets several checkouts run the browser tests at the same time.
const port = Number(process.env.OYN_E2E_PORT || process.env.E2E_PORT) || 3917;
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
  webServer: [
    {
      // stand-in for api.notion.com (test/fake-notion.ts)
      command: `npx tsx test/fake-notion-server.ts ${port + 1}`,
      url: `http://127.0.0.1:${port + 1}/health`,
      reuseExistingServer: false,
    },
    {
      // stand-in for api.anthropic.com (test/fake-anthropic.ts)
      command: `npx tsx test/fake-anthropic.ts ${port + 2}`,
      url: `http://127.0.0.1:${port + 2}/health`,
      reuseExistingServer: false,
    },
    {
      command: `rm -rf .data-e2e-${port} && OYN_DATA_DIR=.data-e2e-${port} PORT=${port} OYN_NOTION_API_URL=http://127.0.0.1:${port + 1} OYN_ANTHROPIC_BASE_URL=http://127.0.0.1:${port + 2} node dist/server.js`,
      url: `http://127.0.0.1:${port}/api/health`,
      reuseExistingServer: false,
    },
  ],
});
