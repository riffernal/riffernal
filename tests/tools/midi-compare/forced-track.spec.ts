import { readFileSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { HIT_ZONE_Y_RATIO, SCROLL_SPEED } from '../../../frontend/src/game/NoteManager.js';
import { closeSongInfoPopup, wipeDatabase } from '../../helpers/index.js';
import { type MidiFileNote, type MidiFileSong, parseMidiFixture } from '../../helpers/midi.js';
import { FIXTURE_PATHS, resolveFixturePath } from './fixtures.js';

interface NoteSummary {
  time: number;
  key: string;
  duration: number;
  keySignature: number;
  beatsPerMeasure: number;
}

interface FailureState extends NoteSummary {
  hit: boolean;
  missed: boolean;
  grade: string | null;
  drawn: boolean;
  timing: boolean;
  hold: boolean;
}

interface ValidationResult {
  actualAllNotes: NoteSummary[];
  actualAllNoteCount: number;
  actualPlayerNotes: NoteSummary[];
  totalTargets: number;
  hitCount: number;
  failures: FailureState[];
  standardNotation: boolean;
  scoring: {
    score: number;
    wrongNotes: number;
    perfects: number;
    greats: number;
    goods: number;
    misses: number;
  };
}

interface SheetFailure extends NoteSummary {
  reason: string;
}

interface SheetValidationResult {
  standardNotation: boolean;
  keySignature: number;
  keySignatureGlyphs: Array<{ kind: string; y: number }>;
  beatsPerMeasure: number;
  spellings: Array<{ key: string; sheetKey: string; accidental: string | null }>;
  checked: number;
  actualPlayerNotes: NoteSummary[];
  failures: SheetFailure[];
}

function byTimeKey(a: { time: number; key: string }, b: { time: number; key: string }): number {
  return a.time - b.time || a.key.localeCompare(b.key);
}

function noteSummary(note: NoteSummary): string {
  return `${note.time.toFixed(3)}|${note.key}|${note.duration.toFixed(3)}|${note.keySignature}|${note.beatsPerMeasure}`;
}

function playerNotes(notes: MidiFileNote[], trackIndices: number[]): NoteSummary[] {
  return notes
    .filter((note) => trackIndices.includes(note.track))
    .sort(byTimeKey)
    .map(({ time, key, duration, keySignature, beatsPerMeasure }) => ({
      time,
      key,
      duration,
      keySignature,
      beatsPerMeasure,
    }));
}

async function importFixture(page: Page, name: string, buffer: Buffer): Promise<void> {
  await page.goto('/');
  await page.locator('#home-screen').waitFor({ timeout: 5000 });
  await page.locator('[data-mode="freeplay"]').click();
  await page.waitForFunction(
    () => (document.getElementById('midi-status')?.textContent ?? '').length > 0,
  );

  const chooserPromise = page.waitForEvent('filechooser', { timeout: 5000 });
  await page.locator('#btn-import-midi').click();
  const chooser = await chooserPromise;
  await chooser.setFiles({ name, mimeType: 'audio/midi', buffer });
}

async function simulateAllNotes(page: Page): Promise<ValidationResult> {
  return page.evaluate(
    async (args: { scrollSpeed: number; hitZoneRatio: number }) => {
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const game = (window as any)._game;
      const deadline = performance.now() + 10000;
      game.setStandardNotation(false);

      while (game.state !== 'playing' && performance.now() < deadline) {
        await sleep(10);
      }

      if (game.state !== 'playing') throw new Error('Game did not start');

      game.pause();
      game.setLearningMode(false, false);
      await sleep(50);

      game.mainTrackMuted = true;
      game.noteManager.onAutoPlaySchedule = null;

      if (game.scoreDisplay) {
        game.scoreDisplay.showFeedback = () => {};
        game.scoreDisplay.update = () => {};
      }

      game.renderer.spawnParticles = () => {};
      game.renderer.triggerGrindFlash = () => {};
      game.renderer.startGrindBeam = () => {};
      game.renderer.endGrindBeam = () => {};
      game.renderer.drawSheetMusic = () => {};
      game.renderer.drawGrind = () => {};

      const noteNames = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
      const keyToMidi = (key: string) => {
        const match = key.match(/^([A-G]#?)(-?\d)$/);

        if (!match) throw new Error(`Invalid key ${key}`);

        return noteNames.indexOf(match[1]) + (Number(match[2]) + 1) * 12;
      };
      // The game maps the 88 piano keys chromatically onto lanes A0..C8.
      const laneForKey = (key: string) => keyToMidi(key) - 21;
      const sendMidi = (bytes: number[]) => game._midiInput._onMidiMessage({ data: bytes });
      const pickNote = (note: any): NoteSummary => ({
        time: note.time,
        key: note.key,
        duration: note.duration,
        keySignature: note.keySignature ?? 0,
        beatsPerMeasure: note.beatsPerMeasure ?? 4,
      });
      const allNotes: NoteSummary[] = game.noteManager.notes.map(pickNote);
      const playerNotes = game.noteManager.notes
        .filter((note: any) => note.selected)
        .sort((a: any, b: any) => a.time - b.time || a.key.localeCompare(b.key));
      const height = game.renderer.height;
      const hitZoneY = height * args.hitZoneRatio;
      const failures: FailureState[] = [];
      let hitCount = 0;
      let expectedDraw: { key: string; lane: number; y: number; height: number } | null = null;
      let drawMatched = false;

      game.renderer.drawNote = (
        lane: number,
        y: number,
        noteHeight: number,
        _color: string,
        alpha: number,
        _combo: number,
        key: string,
      ) => {
        if (expectedDraw === null) return;

        if (
          key === expectedDraw.key &&
          lane === expectedDraw.lane &&
          alpha > 0 &&
          Math.abs(y - expectedDraw.y) < 0.6 &&
          Math.abs(noteHeight - expectedDraw.height) < 0.6
        ) {
          drawMatched = true;
        }
      };

      // getActiveNotes reuses its render objects, so copy before the pool is
      // reused by the next query.
      const findRender = (
        rendered: any[],
        key: string,
        lane: number,
        expectedY: number,
        expectedHeight: number,
      ) => {
        const found = rendered.find(
          (render) =>
            render.key === key &&
            render.lane === lane &&
            render.alpha > 0 &&
            Math.abs(render.height - expectedHeight) < 0.6 &&
            Math.abs(render.y - expectedY) < 0.6,
        );

        return found === undefined ? undefined : { ...found };
      };
      // A falling note's y and height encode its start time; invert the
      // projection to check the time the player actually sees.
      const projectedStart = (queryTime: number, render: any) =>
        queryTime + (hitZoneY - render.y - render.height) / args.scrollSpeed;

      for (const note of playerNotes) {
        const lane = laneForKey(note.key);
        const noteHeight = Math.max(12, note.duration * args.scrollSpeed);
        const expectedY = hitZoneY - noteHeight;
        game.currentTime = note.time;
        game.noteManager.update(note.time, height, null);

        expectedDraw = { key: note.key, lane, y: expectedY, height: noteHeight };
        drawMatched = false;
        game._renderPlayingFrame(0);
        const drawn = drawMatched;

        const delta = 0.2;
        const before = findRender(
          game.noteManager.getActiveNotes(note.time - delta, height, false),
          note.key,
          lane,
          expectedY - delta * args.scrollSpeed,
          noteHeight,
        );
        const after = findRender(
          game.noteManager.getActiveNotes(note.time + delta, height, false),
          note.key,
          lane,
          expectedY + delta * args.scrollSpeed,
          noteHeight,
        );
        const timing =
          before !== undefined &&
          after !== undefined &&
          Math.abs(projectedStart(note.time - delta, before) - note.time) < 0.001 &&
          Math.abs(projectedStart(note.time + delta, after) - note.time) < 0.001;

        const midi = keyToMidi(note.key);
        sendMidi([0x90, midi, 100]);

        let holdOk = true;

        if (note.holding) {
          const midTime = note.time + note.duration / 2;
          const rawRemaining = (note.time + note.duration - midTime) * args.scrollSpeed;
          const remaining = Math.max(12, rawRemaining);
          const holdRender = findRender(
            game.noteManager.getActiveNotes(midTime, height, false),
            note.key,
            lane,
            hitZoneY - remaining,
            remaining,
          );
          holdOk =
            holdRender !== undefined &&
            holdRender.holding === true &&
            (rawRemaining < 12 ||
              Math.abs(midTime + remaining / args.scrollSpeed - (note.time + note.duration)) <
                0.001);
          game.currentTime = note.time + note.duration + 0.01;
          sendMidi([0x80, midi, 0]);
          game.currentTime = note.time;
        } else {
          sendMidi([0x80, midi, 0]);
        }

        const ok =
          note.hit === true &&
          note.missed !== true &&
          note.grade != null &&
          drawn &&
          timing &&
          holdOk;

        if (ok) {
          hitCount++;
        } else if (failures.length < 20) {
          failures.push({
            time: note.time,
            key: note.key,
            duration: note.duration,
            keySignature: note.keySignature ?? 0,
            beatsPerMeasure: note.beatsPerMeasure ?? 4,
            hit: !!note.hit,
            missed: !!note.missed,
            grade: note.grade ?? null,
            drawn,
            timing,
            hold: holdOk,
          });
        }
      }

      return {
        actualAllNotes: allNotes,
        actualAllNoteCount: allNotes.length,
        actualPlayerNotes: playerNotes.map(pickNote),
        totalTargets: playerNotes.length,
        hitCount,
        failures,
        standardNotation: game.renderer.standardNotation,
        scoring: {
          score: game.noteManager.scoring.score,
          wrongNotes: game.noteManager.scoring.wrongNotes,
          perfects: game.noteManager.scoring.perfects,
          greats: game.noteManager.scoring.greats,
          goods: game.noteManager.scoring.goods,
          misses: game.noteManager.scoring.misses,
        },
      };
    },
    { scrollSpeed: SCROLL_SPEED, hitZoneRatio: HIT_ZONE_Y_RATIO },
  );
}

async function openFixture(
  page: Page,
  request: APIRequestContext,
  fixturePath: string,
): Promise<{ oracle: MidiFileSong; expected: NoteSummary[] }> {
  await wipeDatabase(request);

  const fixture = basename(fixturePath);
  const buffer = readFileSync(resolveFixturePath(fixturePath));
  const oracle = parseMidiFixture(buffer);
  const forcedTrack = process.env.MIDI_FORCE_TRACK;
  const needsTrackPick = oracle.tracks.length > 2;
  const pickedTracks = needsTrackPick
    ? [forcedTrack !== undefined ? Number(forcedTrack) : 0]
    : oracle.tracks.map((track) => track.index);
  const expected = playerNotes(oracle.notes, pickedTracks);

  expect(expected.length).toBeGreaterThan(0);

  await importFixture(page, fixture, buffer);

  if (needsTrackPick) {
    await page.waitForSelector('#track-select-screen.active', { timeout: 5000 });
    const rows = page.locator('.track-item');
    await expect(rows).toHaveCount(oracle.tracks.length);
    const pickRow = rows.nth(Number(process.env.MIDI_FORCE_TRACK ?? 0));
    await pickRow.locator('.track-info').click();
    await expect(pickRow).toHaveClass(/selected/);
    await page.locator('#track-select-confirm').click();
    await expect(page.locator('#track-select-screen')).not.toHaveClass(/active/);
  }

  await page.waitForSelector('#category-select-screen.active', { timeout: 5000 });
  await page.locator('#category-select-confirm').click();

  const title = fixture.slice(0, fixture.length - extname(fixture).length);
  const importedItem = page.locator('.song-item.imported', { hasText: title });
  await expect(importedItem).toHaveCount(1, { timeout: 5000 });

  await importedItem.dblclick();
  await page.waitForSelector('#play-screen.active', { timeout: 5000 });
  await expect(page.locator('#song-info-popup')).not.toHaveClass(/hidden/);
  await closeSongInfoPopup(page);

  return { oracle, expected };
}

async function validateSheetNotation(page: Page): Promise<SheetValidationResult> {
  return page.evaluate(() => {
    const game = (window as any)._game;
    game.setStandardNotation(true);
    game.pause();

    const renderer = game.renderer;
    const noteManager = game.noteManager;
    const playerNotes = noteManager.notes
      .filter((note: any) => note.selected)
      .sort((a: any, b: any) => a.time - b.time || a.key.localeCompare(b.key));
    const pickNote = (note: any): NoteSummary => ({
      time: note.time,
      key: note.key,
      duration: note.duration,
      keySignature: note.keySignature ?? 0,
      beatsPerMeasure: note.beatsPerMeasure ?? 4,
    });
    const failures: SheetFailure[] = [];
    let checked = 0;

    const fail = (note: any, reason: string) => {
      if (failures.length < 20) failures.push({ ...pickNote(note), reason });
    };

    const noteNames = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    const keyToMidi = (key: string) => {
      const match = key.match(/^([A-G]#?)(-?\d)$/);

      if (!match) throw new Error(`Invalid key ${key}`);

      return noteNames.indexOf(match[1]) + (Number(match[2]) + 1) * 12;
    };
    const letters = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
    const diatonicIndex = (key: string) => {
      const match = key.match(/^([A-G])(?:##|bb|[#b])?(-?\d)$/);

      if (!match) throw new Error(`Invalid key ${key}`);

      return Number(match[2]) * 7 + letters.indexOf(match[1]);
    };
    const clefForKey = (key: string) => (keyToMidi(key) <= 59 ? 'bass' : 'treble');
    const referenceIndex: Record<string, number> = {
      bass: diatonicIndex('G2'),
      treble: diatonicIndex('E4'),
    };

    let frameRecords = new Map<any, any>();
    let tieRecords = new Map<any, number>();
    let currentRecord: any = null;

    const originalDrawSheetNote = renderer._drawSheetNote.bind(renderer);
    const originalDrawNotehead = renderer._drawSheetNotehead.bind(renderer);
    const originalDrawStem = renderer._drawSheetStem.bind(renderer);
    const originalDrawDot = renderer._drawSheetDot.bind(renderer);
    const originalDrawSharp = renderer._drawSheetSharp.bind(renderer);
    const originalDrawFlat = renderer._drawSheetFlat.bind(renderer);
    const originalDrawNatural = renderer._drawSheetNatural.bind(renderer);
    const originalDrawDoubleSharp = renderer._drawSheetDoubleSharp.bind(renderer);
    const originalDrawDoubleFlat = renderer._drawSheetDoubleFlat.bind(renderer);
    let keySignature = 0;
    let beatsPerMeasure = 4;
    const keySignatureGlyphs: Array<{ kind: string; y: number }> = [];

    renderer._drawSheetTie = () => {
      if (currentRecord) {
        const note = currentRecord.note;
        tieRecords.set(note, (tieRecords.get(note) ?? 0) + 1);
      }
    };
    renderer._drawSheetNote = (note: any, staffTop: number, L: any) => {
      const record = {
        note,
        staffTop,
        L,
        x: Number.NaN,
        y: Number.NaN,
        hollow: null as boolean | null,
        stem: false,
        flags: null as number | null,
        dotted: false,
        accidental: null as string | null,
      };
      frameRecords.set(note, record);
      currentRecord = record;
      originalDrawSheetNote(note, staffTop, L);
      currentRecord = null;
    };
    renderer._drawSheetNotehead = (
      ctx: any,
      x: number,
      y: number,
      radius: number,
      scale: number,
      hollow: boolean,
    ) => {
      if (currentRecord) {
        currentRecord.x = x;
        currentRecord.y = y;
        currentRecord.hollow = hollow;
      }

      originalDrawNotehead(ctx, x, y, radius, scale, hollow);
    };
    renderer._drawSheetStem = (
      ctx: any,
      x: number,
      y: number,
      position: number,
      radius: number,
      staffLineSpacing: number,
      scale: number,
      flags: number,
    ) => {
      if (currentRecord) {
        currentRecord.stem = true;
        currentRecord.flags = flags;
      }

      originalDrawStem(ctx, x, y, position, radius, staffLineSpacing, scale, flags);
    };
    renderer._drawSheetDot = (
      ctx: any,
      dotX: number,
      y: number,
      staffLineSpacing: number,
      scale: number,
    ) => {
      if (currentRecord) currentRecord.dotted = true;

      originalDrawDot(ctx, dotX, y, staffLineSpacing, scale);
    };
    renderer._drawSheetSharp = (
      ctx: any,
      sharpX: number,
      y: number,
      radius: number,
      staffLineSpacing: number,
      scale: number,
    ) => {
      if (currentRecord) currentRecord.accidental = 'sharp';
      else keySignatureGlyphs.push({ kind: 'sharp', y });

      originalDrawSharp(ctx, sharpX, y, radius, staffLineSpacing, scale);
    };
    renderer._drawSheetFlat = (
      ctx: any,
      flatX: number,
      y: number,
      radius: number,
      staffLineSpacing: number,
      scale: number,
    ) => {
      if (currentRecord) currentRecord.accidental = 'flat';
      else keySignatureGlyphs.push({ kind: 'flat', y });

      originalDrawFlat(ctx, flatX, y, radius, staffLineSpacing, scale);
    };
    renderer._drawSheetNatural = (
      ctx: any,
      naturalX: number,
      y: number,
      radius: number,
      staffLineSpacing: number,
      scale: number,
    ) => {
      if (currentRecord) currentRecord.accidental = 'natural';

      originalDrawNatural(ctx, naturalX, y, radius, staffLineSpacing, scale);
    };
    renderer._drawSheetDoubleSharp = (
      ctx: any,
      x: number,
      y: number,
      radius: number,
      staffLineSpacing: number,
      scale: number,
    ) => {
      if (currentRecord) currentRecord.accidental = 'double-sharp';

      originalDrawDoubleSharp(ctx, x, y, radius, staffLineSpacing, scale);
    };
    renderer._drawSheetDoubleFlat = (
      ctx: any,
      x: number,
      y: number,
      radius: number,
      staffLineSpacing: number,
      scale: number,
    ) => {
      if (currentRecord) currentRecord.accidental = 'double-flat';

      originalDrawDoubleFlat(ctx, x, y, radius, staffLineSpacing, scale);
    };

    const durationBeats = [4, 3, 2, 1.5, 1, 0.75, 0.5, 0.25, 0.125];
    const times = [...new Set<number>(playerNotes.map((note: any) => note.time))].sort(
      (a, b) => a - b,
    );
    const songDuration = noteManager.getSongDuration();

    for (const time of times) {
      game.currentTime = time;
      frameRecords = new Map();
      tieRecords = new Map();
      renderer.drawSheetMusic(
        noteManager.trebleNotes,
        noteManager.bassNotes,
        time,
        songDuration,
        game.loop.snapshot(),
        undefined,
        game.songBpm,
        undefined,
        noteManager.playedNotes,
      );

      keySignature = renderer.sheetKeySignature ?? keySignature;
      beatsPerMeasure = renderer.sheetBeatsPerMeasure ?? beatsPerMeasure;
      const notesAtTime = playerNotes.filter((note: any) => note.time === time);
      const spacing = (renderer.sheetTrebleBottom - renderer.sheetTrebleTop) / 4;
      const offsetsByClef = new Map<string, number[]>();
      const firstByClef = new Map<string, any>();

      for (const note of notesAtTime) {
        checked++;
        const record = frameRecords.get(note);

        if (record === undefined || !Number.isFinite(record.x) || !Number.isFinite(record.y)) {
          fail(note, 'note was not drawn');
          continue;
        }

        if (!(spacing > 0)) {
          fail(note, 'staff spacing is not positive');
          continue;
        }

        const clef = clefForKey(note.key);
        const expectedStaffTop = clef === 'bass' ? renderer.sheetBassTop : renderer.sheetTrebleTop;
        const sheetKey = note.sheetKey ?? note.key;
        const position = diatonicIndex(sheetKey) - referenceIndex[clef];
        const expectedY = expectedStaffTop + (8 - position) * (spacing / 2);

        if (Math.abs(record.staffTop - expectedStaffTop) > 0.01) {
          fail(note, `wrong staff: expected ${clef} top ${expectedStaffTop}, got ${record.staffTop}`);
        }

        if (Math.abs(record.y - expectedY) > 0.6) {
          fail(note, `wrong staff position: expected y ${expectedY}, got ${record.y}`);
        }

        const L = record.L;

        if (!(L.viewEnd > L.viewStart) || !(L.barW > 0)) {
          fail(note, 'invalid sheet time layout');
          continue;
        }

        if (note.time < L.viewStart || note.time > L.viewEnd) {
          fail(note, 'note is outside the sheet view');
        }

        const baseX = L.barX + ((note.time - L.viewStart) / (L.viewEnd - L.viewStart)) * L.barW;
        const offset = record.x - baseX;
        const group = notesAtTime.filter((other: any) => clefForKey(other.key) === clef);
        const columnWidth = 4.5 * (L.staffLineSpacing / 10) * 2.6;
        const maxOffset = (group.length - 1) * columnWidth;

        if (!(columnWidth > 0)) {
          fail(note, 'invalid chord column width');
          continue;
        }

        if (offset < -0.6 || offset > maxOffset + 0.6) {
          fail(note, `wrong time column: offset ${offset}, allowed 0..${maxOffset}`);
        }

        if (Math.abs(offset - Math.round(offset / columnWidth) * columnWidth) > 0.6) {
          fail(note, `chord offset ${offset} is not a column multiple`);
        }

        const offsets = offsetsByClef.get(clef) ?? [];
        offsets.push(offset);
        offsetsByClef.set(clef, offsets);
        if (!firstByClef.has(clef)) firstByClef.set(clef, note);

        const beats = note.duration * L.beatsPerSecond;
        const startBeat = note.time * L.beatsPerSecond;
        const endBeat = startBeat + beats;
        const measure = L.beatsPerMeasure || 4;
        const segmentBeats: number[] = [];
        const segmentStarts: number[] = [];
        let cursor = startBeat;
        while (cursor < endBeat - 1e-6) {
          const boundary = (Math.floor(cursor / measure + 1e-6) + 1) * measure;
          const segmentEnd = Math.min(endBeat, boundary);
          if (segmentEnd - cursor > 1e-6) {
            segmentStarts.push(cursor);
            segmentBeats.push(segmentEnd - cursor);
          }
          cursor = segmentEnd;
        }
        const firstBeats = segmentBeats[0] ?? beats;
        const expectedTies = segmentStarts
          .slice(1)
          .filter((segmentStart) => segmentStart / L.beatsPerSecond <= L.viewEnd + 1e-6).length;
        const nearest = durationBeats.reduce((closest, candidate) =>
          Math.abs(firstBeats - candidate) < Math.abs(firstBeats - closest) ? candidate : closest,
        );
        const expectedFlags = nearest >= 1 ? 0 : nearest >= 0.5 ? 1 : nearest >= 0.25 ? 2 : 3;
        const expectedHollow = nearest >= 2;
        const expectedDotted = nearest === 3 || nearest === 1.5 || nearest === 0.75;
        const expectedWhole = nearest >= 4;

        if (record.hollow !== expectedHollow) {
          fail(note, `notehead fill: expected hollow=${expectedHollow}, got ${record.hollow}`);
        }

        if (record.stem !== !expectedWhole) {
          fail(note, `stem: expected ${!expectedWhole}, got ${record.stem}`);
        }

        if (!expectedWhole && record.flags !== expectedFlags) {
          fail(note, `flags: expected ${expectedFlags}, got ${record.flags}`);
        }

        if (record.dotted !== expectedDotted) {
          fail(note, `dot: expected ${expectedDotted}, got ${record.dotted}`);
        }

        const actualTies = tieRecords.get(note) ?? 0;

        if (actualTies !== expectedTies) {
          fail(note, `ties: expected ${expectedTies}, got ${actualTies}`);
        }

        const expectedAccidental = note.sheetAccidental ?? null;

        if (record.accidental !== expectedAccidental) {
          fail(
            note,
            `accidental: expected ${expectedAccidental}, got ${record.accidental} (${sheetKey})`,
          );
        }
      }

      for (const [clef, offsets] of offsetsByClef) {
        if (Math.abs(Math.min(...offsets)) > 0.6) {
          const first = firstByClef.get(clef);

          if (first) fail(first, `${clef} chord does not align with its time column`);
        }
      }
    }

    return {
      standardNotation: renderer.standardNotation,
      keySignature: renderer.sheetKeySignature ?? keySignature,
      keySignatureGlyphs,
      beatsPerMeasure: renderer.sheetBeatsPerMeasure ?? beatsPerMeasure,
      spellings: playerNotes.map((note: any) => ({
        key: note.key,
        sheetKey: note.sheetKey ?? note.key,
        accidental: note.sheetAccidental ?? null,
      })),
      checked,
      actualPlayerNotes: playerNotes.map(pickNote),
      failures,
    };
  });
}

test.describe('MIDI files: all notes render and validate', () => {
  for (const fixturePath of FIXTURE_PATHS) {
    const fixture = basename(fixturePath);
    test(`${fixture}: all notes are rendered and score as hits`, async ({ page, request }) => {
      test.setTimeout(120000);
      const { oracle, expected } = await openFixture(page, request, fixturePath);

      const result = await simulateAllNotes(page);

      expect(result.standardNotation).toBe(false);
      expect(result.actualAllNoteCount).toBe(oracle.notes.length);
      expect(result.actualAllNotes.map(noteSummary).sort()).toEqual(
        oracle.notes.map(noteSummary).sort(),
      );
      expect(result.actualPlayerNotes.map(noteSummary).sort()).toEqual(
        expected.map(noteSummary).sort(),
      );
      expect(result.totalTargets).toBe(expected.length);
      expect(result.failures, JSON.stringify(result.failures, null, 2)).toEqual([]);
      expect(result.hitCount).toBe(expected.length);
      expect(result.scoring.wrongNotes, 'all notes must be validated as hits').toBe(0);
      expect(result.scoring.misses, 'no note may be missed').toBe(0);
      expect(result.scoring.score, 'hitting all notes must score').toBeGreaterThan(0);
    });

    test(`${fixture}: sheet mode renders standard notation at the right time`, async ({
      page,
      request,
    }) => {
      test.setTimeout(120000);
      const { oracle, expected } = await openFixture(page, request, fixturePath);

      const result = await validateSheetNotation(page);

      expect(result.standardNotation).toBe(true);
      expect(result.actualPlayerNotes.map(noteSummary).sort()).toEqual(
        expected.map(noteSummary).sort(),
      );

      const keySignature = oracle.notes[0]?.keySignature ?? 0;
      const beatsPerMeasure = oracle.notes[0]?.beatsPerMeasure ?? 4;
      expect(result.keySignature).toBe(keySignature);
      expect(result.beatsPerMeasure).toBe(beatsPerMeasure);
      const glyphKinds = new Set(result.keySignatureGlyphs.map((glyph) => glyph.kind));
      const glyphRows = new Set(result.keySignatureGlyphs.map((glyph) => glyph.y.toFixed(2)));
      expect(glyphKinds.size).toBe(keySignature === 0 ? 0 : 1);
      expect(glyphRows.size).toBe(Math.abs(keySignature) * 2);
      if (keySignature !== 0) {
        expect([...glyphKinds]).toEqual([keySignature > 0 ? 'sharp' : 'flat']);
      }

      if (fixture === 'flat-key-naturals.mid') {
        const spellings = result.spellings.map((spelling) => spelling.sheetKey);
        expect(spellings).toEqual(['F4', 'Bb4', 'B4', 'Ab4', 'F#4', 'C5']);
        expect(result.spellings.find((spelling) => spelling.sheetKey === 'B4')?.accidental).toBe(
          'natural',
        );
        expect(result.spellings.find((spelling) => spelling.sheetKey === 'Ab4')?.accidental).toBe(
          'flat',
        );
        expect(result.spellings.find((spelling) => spelling.sheetKey === 'F#4')?.accidental).toBe(
          'sharp',
        );
      }
      expect(result.checked).toBe(expected.length);
      expect(result.failures, JSON.stringify(result.failures, null, 2)).toEqual([]);
    });
  }
});
