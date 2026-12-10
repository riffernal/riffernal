import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Part = 'major' | 'minor' | 'patch';

const PKG_PATH = join(import.meta.dir, '..', 'package.json');

function nextVersion(version: string, part: Part): string {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);

  if (!match) {
    throw new Error(`unsupported version "${version}" (expected x.y.z)`);
  }

  const [major, minor, patch] = match.slice(1).map(Number);

  if (part === 'major') return `${major + 1}.0.0`;
  if (part === 'minor') return `${major}.${minor + 1}.0`;

  return `${major}.${minor}.${patch + 1}`;
}

let dryRun = false;
let part: Part = 'patch';

for (const arg of process.argv.slice(2)) {
  if (arg === '--dry-run') {
    dryRun = true;
  } else if (arg === 'major' || arg === 'minor' || arg === 'patch') {
    part = arg;
  } else {
    console.error(`bump-version: unknown argument "${arg}"`);
    process.exit(1);
  }
}

const raw = readFileSync(PKG_PATH, 'utf8');
const pkg = JSON.parse(raw) as { version?: string };

if (typeof pkg.version !== 'string') {
  console.error('bump-version: package.json has no version');
  process.exit(1);
}

let version: string;

try {
  version = nextVersion(pkg.version, part);
} catch (err) {
  console.error(`bump-version: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

pkg.version = version;

if (!dryRun) {
  writeFileSync(PKG_PATH, `${JSON.stringify(pkg, null, 2)}\n`);
}

console.log(version);
