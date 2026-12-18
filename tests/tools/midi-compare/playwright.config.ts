import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

const HERE = __dirname;
const REPO = join(HERE, '../../..');
const STORAGE_PATH = join(REPO, 'tests/e2e/.auth/user.json');
const PREFERRED_PORT = 3100;

function isPortFree(port: number): boolean {
  const probe = spawnSync('bash', ['-c', `exec 3<>/dev/tcp/127.0.0.1/${port}`], {
    stdio: 'ignore',
  });

  return probe.status !== 0;
}

function pickTestPort(): number {
  for (let port = PREFERRED_PORT; port < PREFERRED_PORT + 25; port++) {
    if (isPortFree(port)) return port;
  }

  throw new Error('No free test port found');
}

const fromEnv = Number(process.env.RIFFERNAL_TEST_PORT);
const TEST_PORT = Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : pickTestPort();

if (!process.env.RIFFERNAL_TEST_PORT) {
  process.env.RIFFERNAL_TEST_PORT = String(TEST_PORT);
}

const TEST_ENV = {
  RIFFERNAL_DB: 'test.db',
  RIFFERNAL_DB_RESET: '1',
  PORT: String(TEST_PORT),
  LOG_LEVEL: 'error',
  RIFFERNAL_RATE_LIMIT_DISABLED: '1',
};

export default defineConfig({
  testDir: HERE,
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  globalSetup: join(REPO, 'tests/e2e/global-setup.mts'),
  use: {
    baseURL: `http://localhost:${TEST_PORT}`,
    ignoreHTTPSErrors: true,
  },
  webServer: {
    command: 'bun run scripts/test-server.ts',
    cwd: REPO,
    url: `http://localhost:${TEST_PORT}`,
    reuseExistingServer: false,
    timeout: 30000,
    env: TEST_ENV,
  },
  projects: [
    {
      name: 'sheet-capture',
      testDir: HERE,
      testMatch: /sheet-screenshots\.spec\.ts/,
      use: { browserName: 'chromium', storageState: STORAGE_PATH },
    },
  ],
});
