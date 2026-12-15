import { readFileSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { HIT_ZONE_Y_RATIO, SCROLL_SPEED } from '../../../frontend/src/game/NoteManager.js';
import { closeSongInfoPopup, wipeDatabase } from '../../helpers/index.js';
import { type MidiFileNote, parseMidiFixture } from '../../helpers/midi.js';

const FIXTURES_DIR = join(__dirname, 'fixtures');

const FIXTURES = readdirSync(FIXTURES_DIR)
  .filter((name) => /\.(mid|midi)$/i.test(name))
  .sort();

interface NoteSummary {
  time: number;
  key: string;
  duration: number;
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

function byTimeKey(a: { time: number; key: string }, b: { time: number; key: string }): number {
  return a.time - b.time || a.key.localeCompare(b.key);
}

function noteSummary(note: NoteSummary): string {
  return `${note.time.toFixed(3)}|${note.key}|${note.duration.toFixed(3)}`;
}

function playerNotes(notes: MidiFileNote[], trackIndices: number[]): NoteSummary[] {
  return notes
    .filter((note) => trackIndices.includes(note.track))
    .sort(byTimeKey)
    .map(({ time, key, duration }) => ({ time, key, duration }));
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

test.describe('MIDI files: all notes render and validate', () => {
  for (const fixture of FIXTURES) {
    test(`${fixture}: all notes are rendered and score as hits`, async ({ page, request }) => {
      test.setTimeout(120000);
      await wipeDatabase(request);

      const buffer = readFileSync(join(FIXTURES_DIR, fixture));
      const oracle = parseMidiFixture(buffer);
      const needsTrackPick = oracle.tracks.length > 2;
      const pickedTracks = needsTrackPick ? [0] : oracle.tracks.map((track) => track.index);
      const expected = playerNotes(oracle.notes, pickedTracks);

      expect(expected.length).toBeGreaterThan(0);

      await importFixture(page, fixture, buffer);

      if (needsTrackPick) {
        await page.waitForSelector('#track-select-screen.active', { timeout: 5000 });
        const rows = page.locator('.track-item');
        await expect(rows).toHaveCount(oracle.tracks.length);
        await rows.first().locator('.track-info').click();
        await expect(rows.first()).toHaveClass(/selected/);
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
  }
});
