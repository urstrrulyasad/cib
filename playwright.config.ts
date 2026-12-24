import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  timeout: 30000,
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:3102',
    ...devices['Desktop Chrome'],
    launchOptions: process.env.CIB_CHROMIUM_PATH ? { executablePath: process.env.CIB_CHROMIUM_PATH, args:['--no-sandbox','--disable-dev-shm-usage'] } : {},
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm start',
    url: 'http://127.0.0.1:3102',
    reuseExistingServer: false,
    env: {NODE_ENV:'production',PORT:'3102',CIB_AI_PROVIDER:'disabled',CIB_FEATURE_DB_PATH:':memory:'},
    timeout: 30000,
  },
});
