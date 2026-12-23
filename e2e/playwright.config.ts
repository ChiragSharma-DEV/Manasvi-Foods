import path from 'node:path';
import { defineConfig } from '@playwright/test';

const ROOT_DIR = path.resolve(process.cwd());
const JAVA_BACKEND_DIR = path.join(ROOT_DIR, 'backend-java');
const IS_WIN = process.platform === 'win32';
const JAVA_BIN = process.env.JAVA_HOME
  ? `"${path.join(process.env.JAVA_HOME, 'bin', IS_WIN ? 'java.exe' : 'java')}"`
  : IS_WIN
    ? '"C:\\Program Files\\Java\\jdk-26.0.1\\bin\\java.exe"'
    : 'java';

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
      command: `${JAVA_BIN} -jar target/canteen-backend-2.0.0.jar`,
      cwd: JAVA_BACKEND_DIR,
      url: 'http://127.0.0.1:4005/readyz',
      reuseExistingServer: false,
      timeout: 60000,
      env: {
        PORT: '4005',
        NODE_ENV: 'test',
        DB_CLIENT: 'sqlite',
        SQLITE_PATH: path.join(ROOT_DIR, 'data', 'e2e_playwright.db'),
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
