import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

export const REPO_ROOT = join(__dirname, '../../..');
export const FIXTURE_LIST_PATH = join(__dirname, 'fixtures.txt');
export const FIXTURES_DIR = join(REPO_ROOT, 'tests/e2e/midi/fixtures');

export const FIXTURE_PATHS = readFileSync(FIXTURE_LIST_PATH, 'utf8')
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter((line) => line.length > 0 && !line.startsWith('#'));

for (const fixturePath of FIXTURE_PATHS) {
  if (!existsSync(join(REPO_ROOT, fixturePath))) {
    throw new Error(`Missing fixture in fixtures.txt: ${fixturePath}`);
  }
}

export const FIXTURE_NAMES = FIXTURE_PATHS.map((fixturePath) => basename(fixturePath));

export function resolveFixturePath(fixturePath: string): string {
  return join(REPO_ROOT, fixturePath);
}
