import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { expectHomeScreenActive } from '../../helpers/index.js';

const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
  version: string;
};

test.describe('Home version', () => {
  test('shows the app version from the status endpoint', async ({ page }) => {
    await page.goto('/');
    await expectHomeScreenActive(page);

    await expect(page.locator('#home-screen .home-legal [data-app-version]')).toHaveText(
      `v${pkg.version}`,
    );
  });
});
