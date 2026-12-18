import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { FIXTURE_PATHS, resolveFixturePath } from './fixtures.js';

const CACHE =
  process.env.MIDI_COMPARE_CACHE ?? join(homedir(), '.cache', 'opencode-midi-compare-rerun');
const OUT = join(CACHE, 'patched');
mkdirSync(OUT, { recursive: true });

function readVarLen(data: Uint8Array, pos: number): { next: number; len: number } {
  let value = 0;
  let b: number;
  let p = pos;

  do {
    b = data[p++];
    value = (value << 7) | (b & 0x7f);
  } while (b & 0x80);

  return { next: p, len: value };
}

function normalizeTrack(data: Uint8Array): { out: Uint8Array; removed: number } {
  const spans: Array<[number, number]> = [];
  let hasEotAtEnd = false;
  let pos = 0;
  let running = 0;

  while (pos < data.length) {
    const start = pos;
    pos = readVarLen(data, pos).next;
    let status = data[pos];

    if (status & 0x80) {
      pos++;
    } else {
      status = running;
    }

    if (status === 0xff) {
      const type = data[pos++];
      const { next, len } = readVarLen(data, pos);
      pos = next + len;

      if (type === 0x2f) {
        spans.push([start, pos]);

        if (pos === data.length) hasEotAtEnd = true;
      }
    } else if (status === 0xf0 || status === 0xf7) {
      const { next, len } = readVarLen(data, pos);
      pos = next + len;
    } else {
      running = status;
      const high = status & 0xf0;
      pos += high === 0xc0 || high === 0xd0 ? 1 : 2;
    }
  }

  if (spans.length === 1 && hasEotAtEnd) return { out: data, removed: 0 };

  const parts: Uint8Array[] = [];
  let cursor = 0;

  for (const [s, e] of spans) {
    parts.push(data.subarray(cursor, s));
    cursor = e;
  }

  parts.push(data.subarray(cursor));
  const body = Buffer.concat(parts.map((p) => Buffer.from(p)));

  return {
    out: Buffer.concat([body, Buffer.from([0x00, 0xff, 0x2f, 0x00])]),
    removed: spans.length,
  };
}

const requested = process.argv.slice(2);
const fixturePaths = requested.length
  ? requested.map((arg) =>
      arg.includes('/') ? arg : join('tests/e2e/midi/fixtures', arg),
    )
  : [...FIXTURE_PATHS];

for (const fixturePath of fixturePaths) {
  const name = basename(fixturePath);
  const buf = readFileSync(
    fixturePath.startsWith('/') ? fixturePath : resolveFixturePath(fixturePath),
  );

  if (buf.toString('ascii', 0, 4) !== 'MThd') throw new Error(`bad header ${name}`);

  const ntrks = buf.readUInt16BE(10);
  const chunks: Uint8Array[] = [buf.subarray(0, 14)];
  let pos = 14;
  let changed = 0;

  for (let t = 0; t < ntrks; t++) {
    const id = buf.toString('ascii', pos, pos + 4);
    const len = buf.readUInt32BE(pos + 4);

    if (id !== 'MTrk') throw new Error(`unexpected chunk ${id}`);

    const res = normalizeTrack(new Uint8Array(buf.subarray(pos + 8, pos + 8 + len)));

    if (res.removed > 0) changed++;

    const header = Buffer.alloc(8);
    header.write('MTrk', 0, 'ascii');
    header.writeUInt32BE(res.out.length, 4);
    chunks.push(header, res.out);
    pos += 8 + len;
  }

  writeFileSync(join(OUT, name), Buffer.concat(chunks.map((c) => Buffer.from(c))));
  console.log(`${basename(name)}: tracks normalised ${changed}/${ntrks}`);
}
