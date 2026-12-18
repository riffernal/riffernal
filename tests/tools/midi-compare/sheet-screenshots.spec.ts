import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { closeSongInfoPopup, wipeDatabase } from '../../helpers/index.js';
import { parseMidiFixture } from '../../helpers/midi.js';
import { FIXTURE_PATHS, resolveFixturePath } from './fixtures.js';

const OUT_DIR = process.env.SHEET_OUT_DIR ?? '/tmp/opencode/midi-compare-rerun/riffernal-all';

interface CaptureSession {
  fixturePath: string;
  fixture: string;
  title: string;
  trackSelection: number[];
  label: string;
}

function buildSessions(): CaptureSession[] {
  const sessions: CaptureSession[] = [];

  for (const fixturePath of FIXTURE_PATHS) {
    const fixture = basename(fixturePath);
    const buffer = readFileSync(resolveFixturePath(fixturePath));
    const oracle = parseMidiFixture(buffer);
    const trackIndices = oracle.tracks.map((track) => track.index);
    const title = fixture.slice(0, fixture.length - extname(fixture).length);
    const picks = trackIndices.length > 2 ? trackIndices.map((index) => [index]) : [trackIndices];

    for (const trackSelection of picks) {
      const label = trackIndices.length > 2 ? `t${trackSelection.join('-')}` : 'all';
      sessions.push({ fixturePath, fixture, title, trackSelection, label });
    }
  }

  return sessions;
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

async function openFixture(
  page: Page,
  request: APIRequestContext,
  session: CaptureSession,
): Promise<{ tracks: number; notes: number }> {
  await wipeDatabase(request);

  const buffer = readFileSync(resolveFixturePath(session.fixturePath));
  const oracle = parseMidiFixture(buffer);
  const needsTrackPick = oracle.tracks.length > 2;

  await importFixture(page, session.fixture, buffer);

  if (needsTrackPick) {
    await page.waitForSelector('#track-select-screen.active', { timeout: 5000 });
    const rows = page.locator('.track-item');
    await expect(rows).toHaveCount(oracle.tracks.length);

    for (const trackIndex of session.trackSelection) {
      const row = rows.nth(trackIndex);
      await row.locator('.track-info').click();
      await expect(row).toHaveClass(/selected/);
    }

    await page.locator('#track-select-confirm').click();
    await expect(page.locator('#track-select-screen')).not.toHaveClass(/active/);
  }

  await page.waitForSelector('#category-select-screen.active', { timeout: 5000 });
  await page.locator('#category-select-confirm').click();

  const importedItem = page.locator('.song-item.imported', { hasText: session.title });
  await expect(importedItem).toHaveCount(1, { timeout: 5000 });

  await importedItem.dblclick();
  await page.waitForSelector('#play-screen.active', { timeout: 5000 });
  await expect(page.locator('#song-info-popup')).not.toHaveClass(/hidden/);
  await closeSongInfoPopup(page);

  return { tracks: oracle.tracks.length, notes: oracle.notes.length };
}

test.describe('sheet screenshots', () => {
  mkdirSync(OUT_DIR, { recursive: true });

  for (const session of buildSessions()) {
    test(`${session.fixture} [${session.label}]: capture all sheet pages`, async ({
      page,
      request,
    }) => {
      test.setTimeout(600000);
      const { tracks, notes } = await openFixture(page, request, session);

      await page.waitForFunction(() => (window as any)._game?.state === 'playing', null, {
        timeout: 10000,
      });

      const meta = await page.evaluate(() => {
        const game = (window as any)._game;
        game.pause();
        game.seekTo(0);
        game.setStandardNotation(true);
        return {
          bpm: game.songBpm,
          duration: game.noteManager.getSongDuration(),
        };
      });

      await page.locator('#btn-open-sheet').click();
      await page.waitForSelector('#sheet-screen.active', { timeout: 5000 });
      await page.waitForFunction(
        () => /^\d+ \/ \d+$/.test(document.getElementById('sheet-page-info')?.textContent ?? ''),
        null,
        { timeout: 5000 },
      );

      const firstInfo = await page.locator('#sheet-page-info').textContent();
      const pages = Number(firstInfo!.split('/')[1].trim());
      let current = Number(firstInfo!.split('/')[0].trim());

      while (current > 1) {
        await page.keyboard.press('ArrowLeft');
        current--;
        await page.waitForFunction(
          (expected) =>
            document.getElementById('sheet-page-info')?.textContent?.startsWith(`${expected} /`),
          current,
          { timeout: 5000 },
        );
      }

      const capturedPages: Array<Record<string, unknown>> = [];

      for (let pageNumber = 1; pageNumber <= pages; pageNumber++) {
        if (current !== pageNumber) {
          throw new Error(`Expected sheet page ${pageNumber}, got ${current}`);
        }

        const pageMeta = await page.evaluate(() => {
          const game = (window as any)._game;
          const view = (window as any)._sheetView;
          const renderer = view._sheetRenderer;
          const canvas = document.getElementById('sheet-canvas') as HTMLCanvasElement;
          const pageIndex = view._sheetCurrentPage as number;
          const pageCount = view._sheetPageCount() as number;
          const pageDuration = view._pageDuration() as number;
          const duration = game.noteManager.getSongDuration() as number;
          const pageStart = pageIndex * pageDuration;
          const pageEnd = Math.min(pageStart + pageDuration, duration);
          const isLast = pageIndex === pageCount - 1;
          const pxScaleX = canvas.width / renderer.width;
          const pxScaleY = canvas.height / renderer.height;
          const scale = renderer._activeSheetScale as number;
          const staffLineSpacing = 10 * scale;
          const margin = 8 * scale;
          const clefWidth = 25 * scale;
          const keySignatureStep = staffLineSpacing * 0.95;
          const keySignatureX = margin + clefWidth + keySignatureStep * 0.5;
          const visibleNotes = game.noteManager.notes.filter(
            (note: any) =>
              note.selected &&
              note.time >= pageStart &&
              (isLast ? note.time <= pageEnd : note.time < pageEnd),
          );

          return {
            pageIndex,
            pageNumber: pageIndex + 1,
            pageCount,
            pageDuration,
            pageStart,
            pageEnd,
            bpm: game.songBpm,
            duration,
            canvas: {
              width: canvas.width,
              height: canvas.height,
              cssWidth: renderer.width,
              cssHeight: renderer.height,
            },
            layout: {
              scale,
              staffLineSpacing,
              margin,
              clefWidth,
              keySignatureStep,
              keySignatureX,
              trebleTop: renderer.sheetTrebleTop,
              trebleBottom: renderer.sheetTrebleBottom,
              bassTop: renderer.sheetBassTop,
              bassBottom: renderer.sheetBassBottom,
              barX: renderer.sheetBarX,
              barW: renderer.sheetBarW,
              viewStart: renderer.sheetViewStart,
              viewEnd: renderer.sheetViewEnd,
              keySignature: renderer.sheetKeySignature,
              beatsPerMeasure: renderer.sheetBeatsPerMeasure,
            },
            notes: visibleNotes.map((note: any) => {
              const pos = renderer.notePixelPosition(note);
              const decoration = renderer._sheetDecorations.get(note);
              return {
                index: game.noteManager.notes.indexOf(note),
                time: note.time,
                key: note.key,
                duration: note.duration,
                track: note.track,
                hand: note.hand,
                selected: note.selected,
                keySignature: note.keySignature ?? 0,
                beatsPerMeasure: note.beatsPerMeasure ?? 4,
                sheetKey: note.sheetKey ?? note.key,
                sheetAccidental: note.sheetAccidental ?? null,
                rawMidi: note.rawMidi,
                pixel: pos
                  ? { x: pos.x * pxScaleX, y: pos.y * pxScaleY }
                  : null,
                accidentalPixelX:
                  decoration?.accidentalX != null
                    ? decoration.accidentalX * pxScaleX
                    : null,
              };
            }),
          };
        });

        const dataUrl = await page.evaluate(() =>
          (document.getElementById('sheet-canvas') as HTMLCanvasElement).toDataURL('image/png'),
        );
        const file = `${session.title}__${session.label}-p${String(pageNumber).padStart(3, '0')}.png`;
        writeFileSync(join(OUT_DIR, file), Buffer.from(dataUrl.split(',')[1], 'base64'));
        capturedPages.push({ ...pageMeta, file });

        if (pageNumber < pages) {
          await page.keyboard.press('ArrowRight');
          current++;
          await page.waitForFunction(
            (expected) =>
              document.getElementById('sheet-page-info')?.textContent?.startsWith(`${expected} /`),
            current,
            { timeout: 5000 },
          );
        }
      }

      const layoutFile = `${session.title}__${session.label}-layout.json`;
      writeFileSync(
        join(OUT_DIR, layoutFile),
        JSON.stringify(
          {
            fixture: session.fixture,
            title: session.title,
            fixturePath: session.fixturePath,
            trackCount: tracks,
            selectedTracks: session.trackSelection,
            noteCount: notes,
            bpm: meta.bpm,
            duration: meta.duration,
            pages,
            capturedAt: new Date().toISOString(),
            pageData: capturedPages,
          },
          null,
          2,
        ),
      );

      expect(capturedPages.length).toBe(pages);
      expect(pages).toBeGreaterThan(0);
    });
  }
});
