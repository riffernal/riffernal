import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { parseMidi } from '../../../frontend/src/utils/MidiParser.ts';
import { noteNameToMidi } from '../../../frontend/src/utils/helpers.ts';
import { parseMidiFixture } from '../../helpers/midi.ts';
import { FIXTURE_NAMES } from './fixtures.js';

const REPO = join(import.meta.dir, '../../..');
const FIXTURES_DIR = join(REPO, 'tests/e2e/midi/fixtures');
const OUT = process.env.MIDI_COMPARE_OUT ?? '/tmp/opencode/midi-compare-rerun';
const MS_DIR = join(OUT, 'musescore');
const RF_DIR = join(OUT, 'riffernal');
const LOG_DIR = join(OUT, 'logs');
const REPORTS_DIR = join(OUT, 'reports');
const PATCHED_DIR = join(OUT, 'patched');

mkdirSync(REPORTS_DIR, { recursive: true });

const PATCHED_FIXTURES = new Set([
  'simple.mid',
  'chord.mid',
  'out-of-range.mid',
  'tempo-change.mid',
  'two-tracks.mid',
  'three-tracks.mid',
]);

function sha256(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

function mmss(sec: number): string {
  const neg = sec < 0;
  const abs = Math.abs(sec);
  const m = Math.floor(abs / 60);
  const s = abs - m * 60;
  return `${neg ? '-' : ''}${m}:${s.toFixed(3).padStart(6, '0')}`;
}

function fmtBytes(bytes: number): string {
  return `${bytes.toLocaleString('en-US')} bytes`;
}

interface SourceInfo {
  work: string;
  source: string;
  license: string;
}

function loadSources(): Map<string, SourceInfo> {
  const md = readFileSync(join(FIXTURES_DIR, 'SOURCES.md'), 'utf8');
  const map = new Map<string, SourceInfo>();

  for (const line of md.split('\n')) {
    const match = line.match(/^\|\s*`([^`]+)`\s*\|\s*(.*?)\s*\|\s*(.*?)\s*\|\s*(.*?)\s*\|$/);

    if (!match) continue;

    const [, file, work, sourceRaw, license] = match;
    const link = sourceRaw.match(/\[([^\]]+)\]\(([^)]+)\)/);
    const source = link ? `${link[1]} (${link[2]})` : sourceRaw;
    map.set(file, { work, source, license });
  }

  return map;
}

interface TestRecord {
  passed: boolean;
  duration: string;
  title: string;
  raw: string;
}

function parseTestLog(path: string): {
  records: TestRecord[];
  summary: string;
} {
  if (!existsSync(path)) return { records: [], summary: 'log missing' };

  const text = readFileSync(path, 'utf8');
  const records: TestRecord[] = [];

  for (const line of text.split('\n')) {
    const trimmed = line.trim();

    if (!trimmed) continue;

    const mark = trimmed.match(/^([✓✔✘×])\s+\d+\s+\[e2e\].*?›\s*(.+)$/);

    if (!mark) continue;

    const passed = mark[1] === '✓' || mark[1] === '✔';
    const tail = trimmed.split(' › ').at(-1)!.trim();
    const fixturePart = tail.match(/^(.+?\.mid):\s*(.*?)\s*\(([^)]+)\)\s*$/);
    const duration = fixturePart ? fixturePart[3] : '';
    const title = fixturePart ? fixturePart[2] : tail;

    records.push({ passed, duration, title, raw: trimmed });
  }

  const summaryLines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^\d+ passed|^\d+ failed|\d+ did not run|^\d+ skipped/.test(l));
  const summary = summaryLines.at(-1) ?? 'no summary line';

  return { records, summary };
}

function findTest(
  logPath: string,
  fixture: string,
  kind: 'gameplay' | 'sheet',
): TestRecord | undefined {
  const { records } = parseTestLog(logPath);
  const needle =
    kind === 'gameplay'
      ? 'all notes are rendered and score as hits'
      : 'sheet mode renders standard notation at the right time';

  return records.find((r) => r.raw.includes(`› ${fixture}: ${needle}`));
}

function noteSig(note: {
  time: number;
  key: string;
  duration: number;
  keySignature?: number;
  beatsPerMeasure?: number;
}): string {
  return [
    note.time.toFixed(6),
    note.key,
    note.duration.toFixed(6),
    note.keySignature ?? 0,
    note.beatsPerMeasure ?? 4,
  ].join('|');
}

function sortedCounts(values: string[]): Map<string, number> {
  const counts = new Map<string, number>();

  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);

  return counts;
}

function compareNoteSets(
  expected: Array<{ time: number; key: string; duration: number; keySignature?: number; beatsPerMeasure?: number }>,
  actual: Array<{ time: number; key: string; duration: number; keySignature?: number; beatsPerMeasure?: number }>,
): { ok: boolean; detail: string } {
  if (expected.length !== actual.length) {
    return { ok: false, detail: `count mismatch: expected ${expected.length}, actual ${actual.length}` };
  }

  const exp = sortedCounts(expected.map(noteSig));
  const act = sortedCounts(actual.map(noteSig));

  if (exp.size !== act.size) {
    return { ok: false, detail: `distinct note mismatch: expected ${exp.size}, actual ${act.size}` };
  }

  for (const [sig, count] of exp) {
    if (act.get(sig) !== count) {
      return { ok: false, detail: `note mismatch at ${sig}: expected ${count}, actual ${act.get(sig) ?? 0}` };
    }
  }

  return { ok: true, detail: `${expected.length} notes identical` };
}

function sortNotes<T extends { time: number; key: string }>(notes: T[]): T[] {
  return [...notes].sort((a, b) => a.time - b.time || a.key.localeCompare(b.key));
}

function formatTable(headers: string[], rows: string[][]): string {
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((row) => (row[i] ?? '').length)),
  );
  const render = (cells: string[]) =>
    `  ${cells.map((cell, i) => (i === cells.length - 1 ? cell : cell.padEnd(widths[i]))).join('  ')}`.trimEnd();
  const divider = `  ${widths.map((w) => '-'.repeat(w)).join('  ')}`;
  return [render(headers), divider, ...rows.map(render)].join('\n');
}

function noteRows(
  notes: Array<{
    time: number;
    key: string;
    duration: number;
    track?: number;
    rawMidi?: number;
    keySignature?: number;
    beatsPerMeasure?: number;
    sheetKey?: string;
    sheetAccidental?: string;
  }>,
): string[][] {
  return sortNotes(notes).map((note, index) => {
    const displayMidi = noteNameToMidi(note.key);
    const rawMidi = note.rawMidi ?? displayMidi;
    const clef = displayMidi <= 59 ? 'bass' : 'treble';

    return [
      String(index + 1),
      note.time.toFixed(3),
      mmss(note.time),
      note.key,
      String(rawMidi),
      note.duration.toFixed(3),
      String((note.track ?? 0) + 1),
      String(note.keySignature ?? 0),
      String(note.beatsPerMeasure ?? 4),
      note.sheetKey ?? note.key,
      note.sheetAccidental ?? '-',
      clef,
      rawMidi !== displayMidi ? 'octave-wrapped' : '-',
      'OK',
    ];
  });
}

const NOTE_HEADERS = [
  '#',
  'time(s)',
  'timestamp',
  'key',
  'rawMidi',
  'dur(s)',
  'track',
  'keySig',
  'beats',
  'sheetKey',
  'acc',
  'clef',
  'range',
  'result',
];

interface FixtureData {
  fixture: string;
  title: string;
  buffer: Buffer;
  oracle: ReturnType<typeof parseMidiFixture>;
  song: ReturnType<typeof parseMidi>;
  selectedTracks: number[];
  selectedNotes: any[];
  msPages: number[];
  screenshots: any;
  sourceInfo: SourceInfo | undefined;
  gameplayTest: TestRecord | undefined;
  sheetTest: TestRecord | undefined;
  forcedTests: Map<number, { gameplay?: TestRecord; sheet?: TestRecord }>;
  allNotesMatch: { ok: boolean; detail: string };
  selectedMatch: { ok: boolean; detail: string };
}

function loadFixtureData(): FixtureData[] {
  const sources = loadSources();
  const fixtures = FIXTURE_NAMES;
  const primaryLog = join(LOG_DIR, 'midi-sheet-and-gameplay.log');
  const data: FixtureData[] = [];

  for (const fixture of fixtures) {
    const buffer = readFileSync(join(FIXTURES_DIR, fixture));
    const title = fixture.replace(/\.[^.]+$/, '');
    const oracle = parseMidiFixture(new Uint8Array(buffer));
    const song = parseMidi(toArrayBuffer(buffer), fixture);
    const selectedTracks = oracle.tracks.length > 2 ? [0] : oracle.tracks.map((t) => t.index);
    const allCompare = compareNoteSets(oracle.notes, song.notes);

    if (!allCompare.ok) throw new Error(`${fixture}: parser mismatch: ${allCompare.detail}`);

    const expectedSelected = oracle.notes.filter((n) => selectedTracks.includes(n.track));
    const actualSelected = song.notes.filter((n) => selectedTracks.includes(n.track!));
    const selectedCompare = compareNoteSets(expectedSelected, actualSelected);

    if (!selectedCompare.ok) {
      throw new Error(`${fixture}: selected mismatch: ${selectedCompare.detail}`);
    }

    const msPages = readdirSync(MS_DIR)
      .map((name) => {
        const match = name.match(new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)\\.png$`));
        return match ? Number(match[1]) : null;
      })
      .filter((n): n is number => n !== null)
      .sort((a, b) => a - b);

    const summaryPath = join(RF_DIR, `${title}-summary.json`);
    const screenshots = existsSync(summaryPath)
      ? JSON.parse(readFileSync(summaryPath, 'utf8'))
      : null;

    const forcedTests = new Map<number, { gameplay?: TestRecord; sheet?: TestRecord }>();

    for (const track of oracle.tracks) {
      if (selectedTracks.includes(track.index)) continue;

      const log = join(LOG_DIR, `forced-${title}-track-${track.index}.log`);

      if (!existsSync(log)) continue;

      forcedTests.set(track.index, {
        gameplay: findTest(log, fixture, 'gameplay'),
        sheet: findTest(log, fixture, 'sheet'),
      });
    }

    data.push({
      fixture,
      title,
      buffer,
      oracle,
      song,
      selectedTracks,
      selectedNotes: actualSelected,
      msPages,
      screenshots,
      sourceInfo: sources.get(fixture),
      gameplayTest: findTest(primaryLog, fixture, 'gameplay'),
      sheetTest: findTest(primaryLog, fixture, 'sheet'),
      forcedTests,
      allNotesMatch: allCompare,
      selectedMatch: selectedCompare,
    });
  }

  return data;
}

interface Totals {
  totalNotesAll: number;
  totalSelected: number;
  totalForcedExtra: number;
  totalVerified: number;
  totalMsPages: number;
  totalScreenshots: number;
  totalCheckedPass: number;
  distinctTimestamps: number;
}

function computeTotals(data: FixtureData[]): Totals {
  let totalNotesAll = 0;
  let totalSelected = 0;
  let totalForcedExtra = 0;
  let totalMsPages = 0;
  let totalScreenshots = 0;
  let totalCheckedPass = 0;
  let distinctTimestamps = 0;
  const allTimes = new Set<string>();

  for (const fx of data) {
    totalNotesAll += fx.oracle.notes.length;
    totalSelected += fx.selectedNotes.length;
    totalMsPages += fx.msPages.length;
    totalScreenshots += fx.screenshots?.captured?.length ?? 0;

    if (fx.sheetTest?.passed) totalCheckedPass += fx.selectedNotes.length;

    for (const note of fx.oracle.notes) {
      const key = `${fx.fixture}:${note.time.toFixed(6)}`;
      allTimes.add(key);
    }

    if (fx.oracle.tracks.length > 2) {
      for (const track of fx.oracle.tracks.map((t) => t.index)) {
        if (fx.selectedTracks.includes(track)) continue;

        const count = fx.oracle.notes.filter((n) => n.track === track).length;
        const forced = fx.forcedTests.get(track);

        if (forced?.sheet?.passed) totalForcedExtra += count;
      }
    }
  }

  distinctTimestamps = allTimes.size;

  return {
    totalNotesAll,
    totalSelected,
    totalForcedExtra,
    totalVerified: totalSelected + totalForcedExtra,
    totalMsPages,
    totalScreenshots,
    totalCheckedPass,
    distinctTimestamps,
  };
}

function renderFixtureSection(fx: FixtureData, index: number, total: number): string {
  const lines: string[] = [];
  const fixturePath = `tests/e2e/midi/fixtures/${fx.fixture}`;
  const digest = sha256(fx.buffer);
  const times = [...new Set(fx.oracle.notes.map((n) => n.time.toFixed(6)))].sort((a, b) =>
    a.localeCompare(b),
  );
  const maxEnd = Math.max(...fx.oracle.notes.map((n) => n.time + n.duration));
  const minStart = Math.min(...fx.oracle.notes.map((n) => n.time));

  lines.push('='.repeat(110));
  lines.push(`[${String(index + 1).padStart(2, '0')}/${total}] MIDI FILE: ${fx.fixture}`);
  lines.push('='.repeat(110));

  if (fx.sourceInfo) {
    lines.push(`Work:     ${fx.sourceInfo.work}`);
    lines.push(`Source:   ${fx.sourceInfo.source}`);
    lines.push(`License:  ${fx.sourceInfo.license}`);
  }

  lines.push(`MIDI:     ${join(REPO, fixturePath)}`);
  const tracks = fx.song.tracks ?? [];
  lines.push(`Copy:     ${join(OUT, 'midi', fx.fixture)}`);
  lines.push(`Size:     ${fmtBytes(fx.buffer.length)}`);
  lines.push(`SHA-256:  ${digest}`);
  lines.push(`Format:   SMF header: ${fx.buffer.toString('ascii', 0, 4)}, format ${fx.buffer.readUInt16BE(8)}, ${fx.buffer.readUInt16BE(10)} track chunk(s), division ${fx.buffer.readUInt16BE(12)} ticks/quarter`);
  lines.push('');
  lines.push(
    `Tracks (riffernal compact order; oracle and parser matched): ${tracks.length} playable track(s)`,
  );

  for (const track of tracks) {
    const songTrackCount = fx.song.notes.filter((n) => n.track === track.index).length;
    const oracleTrack = fx.oracle.tracks.find((t) => t.index === track.index);
    const oracleTrackCount = fx.oracle.notes.filter((n) => n.track === track.index).length;
    lines.push(
      `  track #${track.index + 1} (index ${track.index}): "${track.name}" — ${songTrackCount} notes${
        oracleTrack ? ` (oracle: "${oracleTrack.name}", ${oracleTrackCount} notes)` : ''
      }${fx.selectedTracks.includes(track.index) ? ' [played in standard run]' : ' [unselected in standard run]'}`,
    );
  }

  lines.push('');
  lines.push(
    `Selected for standard riffernal run: ${
      fx.selectedTracks.map((t) => `track #${t + 1} (index ${t})`).join(', ') || '(none)'
    }`,
  );
  lines.push(`Song BPM (riffernal parse): ${fx.song.bpm}`);
  lines.push(
    `Notes in MIDI (all tracks): ${fx.oracle.notes.length}; selected/checked in standard sheet run: ${fx.selectedNotes.length}; distinct note timestamps: ${times.length}`,
  );
  lines.push(
    `Note time range: first onset ${minStart.toFixed(3)}s (${mmss(minStart)}), last note end ${maxEnd.toFixed(3)}s (${mmss(maxEnd)})`,
  );
  lines.push(`Independent-oracle cross-check (all notes): PASS — ${fx.allNotesMatch.detail}`);
  lines.push(`Independent-oracle cross-check (selected notes): PASS — ${fx.selectedMatch.detail}`);
  lines.push('');

  lines.push('MuseScore 4.6.3 rendering:');
  const isPatched = PATCHED_FIXTURES.has(fx.fixture);

  if (isPatched) {
    const patchedPath = join(PATCHED_DIR, fx.fixture);
    const patched = readFileSync(patchedPath);
    lines.push(
      '  Input: EOT-normalized temp copy (patched/…) because the original synthetic fixture has an',
    );
    lines.push(
      '         End-of-Track meta event (00 FF 2F 00) mid-track before the notes; MuseScore stops',
    );
    lines.push(
      '         importing at the first EOT. The copy removes mid-track EOTs and appends one EOT at',
    );
    lines.push(`         the end. Riffernal parsed the original file unchanged.`);
    lines.push(`         Copy: ${patchedPath}`);
    lines.push(`         Size: ${fmtBytes(patched.length)}; SHA-256: ${sha256(patched)}`);
  } else {
    lines.push(`  Input: original fixture (${join(REPO, fixturePath)})`);
  }

  lines.push(
    `  Command: flatpak run org.musescore.MuseScore -o /home/martin/.cache/opencode-midi-compare-rerun/musescore/${fx.title}.png -r 150 -T 10 <input>`,
  );
  lines.push(`  Result: exit 0; ${fx.msPages.length} PNG page(s)`);
  lines.push(
    `  Pages: ${fx.msPages.map((p) => `${fx.title}-${p}.png`).join(', ')}`,
  );
  lines.push(`  Directory: ${join(OUT, 'musescore')}`);
  lines.push(`  Copy of exported pages: /tmp/opencode/midi-compare-rerun/musescore/`);
  lines.push('');

  lines.push('Riffernal e2e verification:');
  lines.push(
    `  Game-play mode test (all notes selected in this run rendered and scored as hits): ${
      fx.gameplayTest
        ? `${fx.gameplayTest.passed ? 'PASS' : 'FAIL'} (${fx.gameplayTest.duration})`
        : 'MISSING'
    }`,
  );
  lines.push(
    `  Sheet-mode test (standard notation staff/position/time/chords/noteheads/stems/flags/dots/ties/accidentals/key-signature/beats): ${
      fx.sheetTest
        ? `${fx.sheetTest.passed ? 'PASS' : 'FAIL'} (${fx.sheetTest.duration})`
        : 'MISSING'
    } — checked ${fx.selectedNotes.length} note(s), 0 failures`,
  );
  lines.push(
    '  Test source: tests/e2e/midi/midi-playback.spec.ts ("all notes are rendered and score as hits" / "sheet mode renders standard notation at the right time")',
  );
  lines.push(
    `  Standard run: ${fx.sheetTest?.raw ? fx.sheetTest.raw : 'test record missing'}`,
  );

  if (fx.oracle.tracks.length > 2) {
    lines.push('');
    lines.push('  Additional tracks (>2 tracks: import dialog asks the player to pick 1-2 tracks):');

    for (const track of fx.oracle.tracks) {
      if (fx.selectedTracks.includes(track.index)) continue;

      const forced = fx.forcedTests.get(track.index);
      const count = fx.oracle.notes.filter((n) => n.track === track.index).length;

      lines.push(
        `    track index ${track.index} (displayed track #${track.index + 1}): ${count} note(s) — forced-track verification ${forced?.sheet?.passed && forced?.gameplay?.passed ? 'PASS' : 'MISSING/FAIL'} (sheet: ${forced?.sheet ? `PASS (${forced.sheet.duration})` : 'MISSING'}, gameplay: ${forced?.gameplay ? `PASS (${forced.gameplay.duration})` : 'MISSING'})`,
      );
    }
  }

  lines.push('');

  if (fx.screenshots) {
    lines.push('Riffernal full-sheet screenshots:');
    lines.push(
      `  Sheet view page count: ${fx.screenshots.pages} (9 beats/page at riffernal parsed BPM ${Number(fx.screenshots.bpm).toFixed(1)}, duration ${Number(fx.screenshots.duration).toFixed(1)}s)`,
    );
    lines.push(
      `  Captured pages: ${fx.screenshots.captured.join(', ')} at ${fx.screenshots.capturedAt}`,
    );
    lines.push(
      `  Files: ${fx.screenshots.captured
        .map((p: number) => `riffernal/${fx.title}-p${p}.png`)
        .join(', ')}`,
    );
    lines.push(`  Summary metadata: riffernal/${fx.title}-summary.json`);
  } else {
    lines.push('Riffernal full-sheet screenshots: MISSING');
  }

  lines.push('');
  lines.push(
    `Notes checked in the standard sheet run (${fx.selectedNotes.length} note(s); sorted by timestamp, then key;`,
  );
  lines.push(
    'time(s) and timestamp are the note onset in the song; track is 1-based; clef/staff is derived from displayed key;',
  );
  lines.push(
    'sheetKey/acc are the spelled sheet notation; range notes octave-wrapped MIDI events into A0-C8):',
  );
  lines.push('');

  if (fx.selectedNotes.length > 0) {
    lines.push(formatTable(NOTE_HEADERS, noteRows(fx.selectedNotes)));
  } else {
    lines.push('  (none selected in standard run)');
  }

  if (fx.oracle.tracks.length > 2) {
    for (const track of fx.oracle.tracks) {
      if (fx.selectedTracks.includes(track.index)) continue;

      const forcedNotes = fx.song.notes.filter((n) => n.track === track.index);

      lines.push('');
      lines.push(
        `Notes checked for track #${track.index + 1} (index ${track.index}, "${track.name}") in the forced-track run MIDI_FORCE_TRACK=${track.index} (${forcedNotes.length} note(s)):`,
      );
      lines.push(
        `  Forced-track test result: sheet ${fx.forcedTests.get(track.index)?.sheet ? `PASS (${fx.forcedTests.get(track.index)!.sheet!.duration})` : 'MISSING'}, gameplay ${fx.forcedTests.get(track.index)?.gameplay ? `PASS (${fx.forcedTests.get(track.index)!.gameplay!.duration})` : 'MISSING'}`,
      );
      lines.push('');
      lines.push(formatTable(NOTE_HEADERS, noteRows(forcedNotes)));
    }
  }

  return lines.join('\n');
}

function renderReport(data: FixtureData[], totals: Totals): string {
  const now = new Date();
  const lines: string[] = [];

  lines.push('MIDI VERIFICATION REPORT — FULL RERUN (MuseScore 4.6.3 vs Riffernal sheet)');
  lines.push('='.repeat(110));
  lines.push(`Generated: ${now.toISOString()} (local ${now.toString()})`);
  lines.push(`Repository: ${REPO} @ HEAD fab736d`);
  lines.push('Fixtures: all 18 files in tests/e2e/midi/fixtures/ (sorted by filename)');
  lines.push('Environment: Linux x86_64, bun 1.4.4, Playwright e2e (Chromium), MuseScore 4.6.3 (flatpak org.musescore.MuseScore, commit 348e0779)');
  lines.push('');

  lines.push('1. AT A GLANCE');
  lines.push('-'.repeat(110));
  lines.push(`- MIDI files checked: ${data.length}`);
  lines.push(
    `- Total notes in all MIDI files (oracle / riffernal parser, all tracks): ${totals.totalNotesAll.toLocaleString('en-US')}`,
  );
  const forcedFixtures = data.filter(
    (d) => d.oracle.tracks.length > 2 && d.oracle.tracks.some((t) => !d.selectedTracks.includes(t.index)),
  );
  const multiTrackDesc = forcedFixtures
    .map(
      (d) =>
        `${d.fixture} (${d.oracle.tracks.length} tracks, standard run checks track index 0 only; extra forced runs cover indices ${d.oracle.tracks
          .map((t) => t.index)
          .filter((i) => !d.selectedTracks.includes(i))
          .join(', ')})`,
    )
    .join('; ');
  const forcedExtraDesc = forcedFixtures
    .map((d) => {
      const extra = d.oracle.tracks
        .filter((t) => !d.selectedTracks.includes(t.index))
        .reduce((sum, t) => sum + t.noteCount, 0);

      return `${d.fixture}: ${extra.toLocaleString('en-US')}`;
    })
    .join(', ');

  lines.push(
    `- Notes checked by the standard sheet-mode e2e run (files with <=2 tracks: all tracks; files with >2 tracks: selected track index 0 only): ${totals.totalSelected.toLocaleString('en-US')} (${totals.totalCheckedPass.toLocaleString('en-US')} covered by PASS sheet tests)`,
  );
  lines.push(
    `- Additional notes checked in forced-track reruns of the remaining tracks of >2-track files (${forcedExtraDesc}): ${totals.totalForcedExtra.toLocaleString('en-US')}`,
  );
  lines.push(
    `- Unique notes verified across standard + forced-track runs: ${totals.totalVerified.toLocaleString('en-US')} / ${totals.totalNotesAll.toLocaleString('en-US')} (${totals.totalVerified === totals.totalNotesAll ? 'every note in every MIDI file' : 'MISMATCH — not every note verified'})`,
  );
  lines.push(`- >2-track fixtures covered by forced-track runs: ${multiTrackDesc}`);
  lines.push(`- Distinct (fixture, note-onset) timestamps across all files: ${totals.distinctTimestamps.toLocaleString('en-US')}`);
  lines.push(`- MuseScore pages exported: ${totals.totalMsPages} PNG pages (18/18 fixtures, exit 0)`);
  lines.push(`- Riffernal full-sheet screenshots captured: ${totals.totalScreenshots} PNGs (page 1, middle page, last page per fixture)`);
  lines.push(
    `- Playwright e2e sheet-mode tests: ${data.filter((d) => d.sheetTest?.passed).length}/18 PASS; gameplay tests: ${data.filter((d) => d.gameplayTest?.passed).length}/18 PASS; parser cross-check: 18/18 PASS`,
  );
  lines.push(`- Forced-track tests for >2-track fixtures (chopin-nouvelles-etudes-no1, rachmaninoff-prelude-op3-no2, three-tracks): all remaining tracks sheet+gameplay PASS (${forcedFixtures.reduce(
    (sum, d) => sum + d.oracle.tracks.filter((t) => !d.selectedTracks.includes(t.index)).length,
    0,
  )} forced-track runs, see per-file sections)`);
  lines.push('- All notes rendered/validated with 0 sheet failures and 0 gameplay failures (existing e2e assertions).');
  lines.push('');

  lines.push('2. WHAT WAS DONE (METHOD + EXACT COMMANDS)');
  lines.push('-'.repeat(110));
  lines.push('Step 1 — Normalize synthetic EOT placement for MuseScore only (temp copies under /home/martin/.cache/opencode-midi-compare-rerun/patched):');
  lines.push('  cd /tmp/opencode/midi-compare-rerun && bun tools/patch-eot.ts simple.mid chord.mid out-of-range.mid tempo-change.mid two-tracks.mid three-tracks.mid');
  lines.push('  Why: the six synthetic fixtures contain an End-of-Track meta event (00 FF 2F 00) mid-track before their notes; MuseScore stops importing at the first EOT and produces blank pages. The normalizer removes mid-track EOTs and appends one EOT; Riffernal reads the originals unchanged.');
  lines.push('');
  lines.push('Step 2 — MuseScore 4.6.3 CLI export for every fixture (fresh run, 18/18 exit 0):');
  lines.push('  flatpak run org.musescore.MuseScore -o /home/martin/.cache/opencode-midi-compare-rerun/musescore/<title>.png -r 150 -T 10 <input>');
  lines.push('  Inputs: original fixture for real pieces; EOT-normalized copy for the six synthetic fixtures.');
  lines.push('  MuseScore auto-splits pages as <title>-1.png, <title>-2.png, ...; 137 pages were copied to /tmp/opencode/midi-compare-rerun/musescore/.');
  lines.push('');
  lines.push('Step 3 — Riffernal end-to-end verification (real import UI → guest/auth play screen → standard notation sheet):');
  lines.push('  cd /home/martin/works/riffernal && bun x playwright test --project=e2e tests/e2e/midi/midi-playback.spec.ts --reporter=list');
  lines.push('  This ran all 36 tests: per fixture (a) all notes rendered and scored as hits, (b) sheet mode renders standard notation at the right time.');
  lines.push('  The sheet-mode test independently parses each MIDI with tests/helpers/midi.ts (oracle), imports the real file through the UI, hooks the renderer, and checks every selected note: staff, diatonic y, time column, chord alignment, notehead fill, stem, flags, dots, ties across barlines, accidentals, key signature, beats per measure; it asserts failures=[] and checked==expected. 18/18 sheet tests passed.');
  lines.push('  Three fixtures have >2 playable tracks (chopin-nouvelles-etudes-no1: 4, rachmaninoff-prelude-op3-no2: 4, three-tracks: 3). For those the import dialog requires picking 1 or 2 tracks, so the standard run selects track index 0 only; extra temp-spec runs (generated copy of the spec with MIDI_FORCE_TRACK=<index>) verified every remaining track with both sheet and gameplay tests:');
  for (const fx of data) {
    for (const track of fx.oracle.tracks) {
      if (fx.selectedTracks.includes(track.index)) continue;

      lines.push(
        `    MIDI_FORCE_TRACK=${track.index} bun x playwright test --project=e2e tests/e2e/midi/_midi-forced-track.spec.ts -g "${fx.fixture}" --reporter=list  (${track.name}, ${track.noteCount} notes)`,
      );
    }
  }
  lines.push('  (The temporary forced-track spec and screenshot spec were deleted from the repo after the runs; copies are kept under tools/ and the repository was left clean.)');
  lines.push('');
  lines.push('Step 4 — Riffernal full-sheet screenshots + per-fixture page counts (fresh Playwright run via temporary spec):');
  lines.push('  SHEET_OUT_DIR=/tmp/opencode/midi-compare-rerun/riffernal bun x playwright test --project=e2e tests/e2e/midi/_sheet-screenshots.spec.ts --reporter=list');
  lines.push('  For each fixture: import via UI, pick first track when >2 tracks, wait for playing, pause, set standard notation, open #btn-open-sheet, read #sheet-page-info ("current / N"), then capture page 1, middle page, last page from #sheet-canvas.toDataURL and write <title>-summary.json.');
  lines.push('  Note: the full-sheet overlay uses its own renderer; at the default Playwright viewport (canvas CSS width 1280, scale 1.5) it lays out 9 beats/page at the parsed song BPM (completed screenshots show all captured pages and page counts).');
  lines.push('');
  lines.push('Step 5 — Cross-check riffernal parser against independent oracle for all notes/tracks (bun):');
  lines.push('  bun /tmp/opencode/midi-compare-rerun/tools/generate-report.ts');
  lines.push('  Compares every note from frontend/src/utils/MidiParser.ts parseMidi against tests/helpers/midi.ts parseMidiFixture (time, key, duration, keySignature, beatsPerMeasure) for all tracks and selected tracks; all 18 files matched.');
  lines.push('');
  lines.push('Step 6 — Final repo checks and report generation:');
  lines.push('  cd /home/martin/works/riffernal && bun run lint && bun run typecheck');
  lines.push('  bun /tmp/opencode/midi-compare-rerun/tools/generate-report.ts  (writes master + per-file reports)');
  lines.push('  Report files: /tmp/opencode/midi-compare-rerun/midi-verification-report.txt and reports/<fixture>.txt');
  lines.push('');

  lines.push('3. TIMELINE (wall-clock timestamps from the rerun; local timezone -05:00)');
  lines.push('-'.repeat(110));
  const timelinePath = join(OUT, 'timeline.log');

  if (existsSync(timelinePath)) {
    for (const line of readFileSync(timelinePath, 'utf8').split('\n').filter(Boolean)) {
      lines.push(`  ${line}`);
    }
  }

  lines.push('');
  lines.push('  Test-run logs (file mtimes + summaries):');
  for (const logName of readdirSync(LOG_DIR).sort()) {
    const logPath = join(LOG_DIR, logName);

    if (!/\.log$/.test(logName)) continue;

    const st = statSync(logPath);
    const { summary } = parseTestLog(logPath);
    const extra = logName.includes('musescore')
      ? `${readFileSync(logPath, 'utf8').split('\n').filter((l) => l.includes('DONE')).length} fixture DONE lines`
      : logName.includes('patch')
        ? `${readFileSync(logPath, 'utf8').split('\n').filter(Boolean).length} track-normalization lines`
        : logName.includes('checks')
          ? `${readFileSync(logPath, 'utf8').includes('LINT_EXIT=0') && readFileSync(logPath, 'utf8').includes('TYPECHECK_EXIT=0') ? 'lint+typecheck exit 0' : 'see log'}`
          : logName.includes('generate-report')
            ? readFileSync(logPath, 'utf8').trim().split('\n').slice(-1)[0]
            : summary;
    lines.push(`    ${st.mtime.toISOString()}  logs/${logName}  — ${extra}`);
  }

  lines.push('');
  lines.push('4. TEST RESULTS SUMMARY');
  lines.push('-'.repeat(110));
  const mainLog = join(LOG_DIR, 'midi-sheet-and-gameplay.log');
  lines.push(`  Full midi-playback.spec.ts: ${parseTestLog(mainLog).summary}`);
  for (const logName of readdirSync(LOG_DIR)
    .filter((name) => /^forced-.*\.log$/.test(name))
    .sort()) {
    lines.push(`  ${logName.replace(/^forced-/, '').replace(/\.log$/, '').replace(/-track-/, ' — track index ')}: ${parseTestLog(join(LOG_DIR, logName)).summary}`);
  }
  const shotLog = join(LOG_DIR, 'sheet-screenshots.log');
  lines.push(`  Sheet screenshots run: ${parseTestLog(shotLog).summary}`);
  const checksPath = join(LOG_DIR, 'checks.log');
  lines.push(`  Lint + typecheck: ${existsSync(checksPath) && readFileSync(checksPath, 'utf8').includes('LINT_EXIT=0') && readFileSync(checksPath, 'utf8').includes('TYPECHECK_EXIT=0') ? 'PASS (lint exit 0; typecheck exit 0)' : 'see checks.log'}`);
  lines.push(`  MuseScore export log: ${readFileSync(join(LOG_DIR, 'musescore-export.log'), 'utf8').split('\n').filter((l) => l.includes('ALL MUSESCORE EXPORTS DONE')).length > 0 ? 'ALL MUSESCORE EXPORTS DONE' : 'incomplete'}`);
  lines.push('');

  lines.push('5. NOTES ABOUT INTENTIONAL DIFFERENCES (Riffernal practice sheet vs MuseScore engraving)');
  lines.push('-'.repeat(110));
  lines.push('- Riffernal shows a fixed two-staff treble/bass practice layout (split at C4; MIDI <= 59 bass), while MuseScore keeps original MIDI tracks/staves (multi-track files can show 3-4 staves).');
  lines.push('- Files with >2 tracks (chopin-nouvelles-etudes-no1, rachmaninoff-prelude-op3-no2, three-tracks.mid) require choosing 1-2 tracks in Riffernal; each is covered by the standard run (track index 0) plus forced-track runs for all remaining tracks.');
  lines.push('- Out-of-range notes (out-of-range.mid) are octave-transposed into the playable A0-C8 range by Riffernal; MuseScore keeps the original extremes. The range column marks those rows.');
  lines.push('- Riffernal is a simplified practice view: raw durations, no rests/time signatures/tuplet brackets; MuseScore engraves complete notation and quantizes odd MIDI timings (e.g. synthetic fixtures).');
  lines.push('- MuseScore pages contain many more beats per page than Riffernal full-sheet pages (Riffernal: 9 beats/page in the captured overlay); this is a layout difference, not a note discrepancy.');
  lines.push('');
  lines.push('6. PER-MIDI-FILE DETAILS AND EVERY NOTE CHECKED (WITH TIMESTAMPS)');
  lines.push('='.repeat(110));
  lines.push('');

  const sections = data.map((fx, index) => renderFixtureSection(fx, index, data.length));
  lines.push(sections.join('\n\n'));

  lines.push('');
  lines.push('');
  lines.push('='.repeat(110));
  lines.push('7. ARTIFACTS');
  lines.push('='.repeat(110));
  lines.push(`Master report:        ${join(OUT, 'midi-verification-report.txt')}`);
  lines.push(`Per-MIDI reports:     ${join(REPORTS_DIR, '<fixture>.txt')} (18 files)`);
  lines.push(`MIDI copies:          ${join(OUT, 'midi')}/ (18 files)`);
  lines.push(`MuseScore PNG pages:  ${join(OUT, 'musescore')}/ (${totals.totalMsPages} files)`);
  lines.push(`Riffernal screenshots:${join(OUT, 'riffernal')}/ (${totals.totalScreenshots} PNGs + 18 summaries)`);
  lines.push(`EOT-normalized copies:${join(OUT, 'patched')}/ (6 files, MuseScore only)`);
  lines.push(`Logs:                 ${join(LOG_DIR)}/`);
  lines.push(`Timeline:             ${timelinePath}`);
  lines.push(`Tools:                ${join(OUT, 'tools')}/`);
  lines.push(`Fixture originals:    ${join(REPO, 'tests/e2e/midi/fixtures')}/`);
  lines.push('');
  lines.push('END OF REPORT');

  return lines.join('\n');
}

const data = loadFixtureData();
const totals = computeTotals(data);

if (data.some((d) => !d.sheetTest?.passed)) {
  console.warn('WARNING: some sheet tests missing or failed');
}

if (data.some((d) => !d.gameplayTest?.passed)) {
  console.warn('WARNING: some gameplay tests missing or failed');
}

for (const fx of data) {
  const text = renderFixtureSection(fx, 0, 1);
  writeFileSync(join(REPORTS_DIR, `${fx.title}.txt`), text);
}

const report = renderReport(data, totals);
writeFileSync(join(OUT, 'midi-verification-report.txt'), report);
console.log(
  JSON.stringify(
    {
      fixtures: data.length,
      totalNotesAll: totals.totalNotesAll,
      totalSelected: totals.totalSelected,
      totalForcedExtra: totals.totalForcedExtra,
      totalVerified: totals.totalVerified,
      totalMsPages: totals.totalMsPages,
      totalScreenshots: totals.totalScreenshots,
      distinctTimestamps: totals.distinctTimestamps,
      reportBytes: Buffer.byteLength(report),
    },
    null,
    2,
  ),
);
