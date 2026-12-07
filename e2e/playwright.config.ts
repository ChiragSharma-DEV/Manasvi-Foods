import path from 'node:path';
import { defineConfig } from '@playwright/test';

const ROOT_DIR = path.resolve(process.cwd());

export default defineConfig({
  testDir: './tests',
  timeout: 60000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:5175',
    headless: true,
    viewport: { width: 1280, height: 800 },
  },
  webServer: [
    {
      command: 'npm --workspace=backend run dev',
      cwd: ROOT_DIR,
      url: 'http://127.0.0.1:4005/readyz',
      reuseExistingServer: false,
      timeout: 30000,
      env: {
        PORT: '4005',
        NODE_ENV: 'test',
        DB_CLIENT: 'sqlite',
        SQLITE_PATH: './data/e2e_playwright.db',
        CORS_ORIGIN: 'http://127.0.0.1:5175',
        PAYMENT_PROVIDER: 'mock',
        RATE_LIMIT_MAX: '2000',
        AUTH_RATE_LIMIT_MAX: '100',
      },
    },
    {
      command: 'npx --workspace=frontend vite --port 5175 --host 127.0.0.1',
      cwd: ROOT_DIR,
      url: 'http://127.0.0.1:5175',
      reuseExistingServer: false,
      timeout: 30000,
      env: {
        VITE_API_PROXY_TARGET: 'http://127.0.0.1:4005',
      },
    },
  ],
});
