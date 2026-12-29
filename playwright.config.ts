import { defineConfig, devices } from '@playwright/test';

const baseURL = 'http://127.0.0.1:4208';

export default defineConfig({
  testDir: './tests/e2e',
  use: { baseURL },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run dev',
    url: baseURL + '/en/content-desk',
    reuseExistingServer: false,
  },
});
