import { expect, test } from '@playwright/test';
import { CANVAS_HEIGHT, CANVAS_WIDTH, makeSong, runInBrowser } from '../../helpers/index.js';

function indent(code: string, spaces: number): string {
  if (!code) return code;
  const pad = ' '.repeat(spaces);
  return code
    .split('\n')
    .map((l) => (l ? pad + l : l))
    .join('\n');
}

// Shared in-browser scaffold: builds an offscreen Renderer at the test canvas
// size and measures drawn pixels against the background.
const RENDERER_SCAFFOLD = `
async function makeRenderer() {
  const { Renderer } = await import('/js/game/rendering/Renderer.js');
  const canvas = document.createElement('canvas');
  canvas.width = ${CANVAS_WIDTH}; canvas.height = ${CANVAS_HEIGHT};
  const r = new Renderer(canvas);
  r.width = ${CANVAS_WIDTH}; r.height = ${CANVAS_HEIGHT};
  r.canvas.width = ${CANVAS_WIDTH}; r.canvas.height = ${CANVAS_HEIGHT};
  r.ctx.setTransform(1, 0, 0, 1, 0, 0);
  return r;
}

// Horizontal extent of pixels differing from the background color inside
// the row band [yStart, yEnd] and the column window [xStart, xEnd).
function spanX(pixels, bg, xStart, xEnd, yStart, yEnd) {
  let minX = null, maxX = null;
  for (let y = yStart; y <= yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      const i = (y * ${CANVAS_WIDTH} + x) * 4;
      const differs = Math.abs(pixels[i] - bg[0]) > 4
        || Math.abs(pixels[i + 1] - bg[1]) > 4
        || Math.abs(pixels[i + 2] - bg[2]) > 4;
      if (differs) {
        if (minX === null || x < minX) minX = x;
        if (maxX === null || x > maxX) maxX = x;
      }
    }
  }
  return { minX, maxX };
}`;

// -- chord head alignment ------------------------------------------------------

// Chord notes that differ only in duration must share one head bottom edge.
test('chord notes have heads at same vertical position', async ({ page }) => {
  await page.goto('/');

  const songJson = JSON.stringify(
    makeSong(
      [
        { time: 1.0, key: 'C3', duration: 0.05 },
        { time: 1.0, key: 'E3', duration: 0.5 },
        { time: 1.0, key: 'G3', duration: 1.0 },
      ],
      'Head Alignment Test',
    ),
  );

  const bottoms = (await runInBrowser(page, `(async () => {
    const { NoteManager } = await import('/js/game/NoteManager.js');
    const { getPianoKeyLayout } = await import('/js/utils/notes.js');
${indent(RENDERER_SCAFFOLD, 4)}

    const nm = new NoteManager();
    nm.loadSong(${songJson});
    const currentTime = 0.5;
    nm.update(currentTime, ${CANVAS_HEIGHT});
    const active = nm.getActiveNotes(currentTime, ${CANVAS_HEIGHT});

    const r = await makeRenderer();
    r.clear();
    for (const note of active) {
      r.drawNote(note.lane, note.y, note.height, note.color, note.alpha, 0, note.key);
    }

    // Lowest drawn pixel inside each note's key columns (scanning bottom-up).
    const pixels = r.ctx.getImageData(0, 0, ${CANVAS_WIDTH}, ${CANVAS_HEIGHT}).data;
    return active.map((n) => {
      const layout = getPianoKeyLayout(n.key, ${CANVAS_WIDTH});
      const xs = Math.floor(layout.x + 1), xe = Math.floor(layout.x + layout.width - 1);
      for (let y = ${CANVAS_HEIGHT - 1}; y >= 0; y--) {
        for (let x = xs; x < xe; x++) {
          const i = (y * ${CANVAS_WIDTH} + x) * 4;
          if (pixels[i + 3] > 10 && Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) > 40) return y;
        }
      }
      return null;
    });
  })()`)) as Array<number | null>;

  expect(bottoms.every((b) => b !== null)).toBe(true);
  expect(
    Math.max(...(bottoms as number[])) - Math.min(...(bottoms as number[])),
  ).toBeLessThanOrEqual(1.5);
});

// -- lane width ----------------------------------------------------------------

interface SpanMeasure {
  minX: number | null;
  maxX: number | null;
  keyX: number;
  keyW: number;
}

test('notes dock flush inside their key at the hit line', async ({ page }) => {
  await page.goto('/');

  const result = (await runInBrowser(page, `(async () => {
    const { getPianoKeyLayout } = await import('/js/utils/notes.js');
    const { HIT_ZONE_Y_RATIO } = await import('/js/game/NoteManager.js');
${indent(RENDERER_SCAFFOLD, 4)}

    const r = await makeRenderer();
    r.clear();
    const bg = r.ctx.getImageData(5, 5, 1, 1).data;
    const hitZoneY = ${CANVAS_HEIGHT} * HIT_ZONE_Y_RATIO;

    const measureDocked = (key) => {
      r.clear();
      // Head bottom exactly on the hit line: the note is fully docked.
      r.drawNote(0, hitZoneY - 100, 100, '#ff2222', 1, 0, key);
      const pixels = r.ctx.getImageData(0, 0, ${CANVAS_WIDTH}, ${CANVAS_HEIGHT}).data;
      const layout = getPianoKeyLayout(key, ${CANVAS_WIDTH});
      // Clean tail rows only: the name badge hugs the head below them.
      const span = spanX(pixels, bg,
        Math.floor(layout.x - 8), Math.ceil(layout.x + layout.width + 8),
        Math.floor(hitZoneY - 100), Math.floor(hitZoneY - 50));
      return { ...span, keyX: layout.x, keyW: layout.width };
    };

    return { white: measureDocked('C4'), black: measureDocked('C#4') };
  })()`)) as { white: SpanMeasure; black: SpanMeasure };

  for (const m of [result.white, result.black]) {
    expect(m.minX).not.toBeNull();
    expect(m.maxX).not.toBeNull();
    // Docks flush inside the key: within one snap-grid unit of each edge,
    // never spilling over the neighboring keys' indicator bars.
    expect(m.minX!).toBeGreaterThanOrEqual(m.keyX - 3);
    expect(m.maxX!).toBeLessThanOrEqual(m.keyX + m.keyW + 3);
    expect(m.maxX! - m.minX! + 1).toBeGreaterThanOrEqual(m.keyW * 0.75);
  }
});

test('up-screen notes keep most of their key width', async ({ page }) => {
  await page.goto('/');

  const result = (await runInBrowser(page, `(async () => {
    const { getPianoKeyLayout } = await import('/js/utils/notes.js');
${indent(RENDERER_SCAFFOLD, 4)}

    const r = await makeRenderer();
    r.clear();
    const bg = r.ctx.getImageData(5, 5, 1, 1).data;

    // Head bottom at 130 (t ~ 0): the smallest a note gets.
    r.drawNote(0, 30, 100, '#ff2222', 1, 0, 'C4');
    const pixels = r.ctx.getImageData(0, 0, ${CANVAS_WIDTH}, ${CANVAS_HEIGHT}).data;
    const layout = getPianoKeyLayout('C4', ${CANVAS_WIDTH});
    // Clean tail rows (note spans y 30..130; the head-hugging badge starts
    // around y 93): sample rows 55..85.
    const span = spanX(pixels, bg,
      Math.floor(layout.x - 8), Math.ceil(layout.x + layout.width + 8), 55, 85);
    return { ...span, keyW: layout.width };
  })()`)) as SpanMeasure;

  expect(result.minX).not.toBeNull();
  expect(result.maxX).not.toBeNull();
  // No narrow sticks: even at the top of the fall the note fills most of
  // its lane, matching the key it is falling toward.
  expect(result.maxX! - result.minX! + 1).toBeGreaterThanOrEqual(result.keyW * 0.7);
});

test('full standard notation expands the staff through the play area', async ({ page }) => {
  await page.goto('/');

  const layout = (await runInBrowser(page, `(async () => {
    const { Renderer } = await import('/js/game/rendering/Renderer.js');
    const canvas = document.createElement('canvas');
    canvas.style.width = '${CANVAS_WIDTH}px';
    canvas.style.height = '${CANVAS_HEIGHT}px';
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);
    const song = ${JSON.stringify(
      makeSong([{ time: 0.5, key: 'C4', duration: 0.25 }], 'Standard Notation Test'),
    )};
    const { NoteManager } = await import('/js/game/NoteManager.js');
    const notes = new NoteManager();
    notes.loadSong(song);
    renderer.setStandardNotation(true);
    renderer.drawSheetMusic(
      notes.trebleNotes,
      notes.bassNotes,
      0.5,
      notes.getSongDuration(),
      undefined,
      undefined,
      120,
      undefined,
    );
    return {
      standard: renderer.standardNotation,
      sheetHeight: renderer.sheetBottom - 84,
      sheetBottom: renderer.sheetBottom,
      pianoTop: renderer.height * 0.84,
      playLineX: renderer.sheetBarX + ((0.5 - renderer.sheetViewStart) / (renderer.sheetViewEnd - renderer.sheetViewStart)) * renderer.sheetBarW,
      noteX: renderer.notePixelPosition(notes.trebleNotes[0])?.x,
      beatsVisible:
        (renderer.sheetViewEnd - renderer.sheetViewStart) / (60 / song.bpm),
      staffScale:
        (renderer.sheetTrebleBottom - renderer.sheetTrebleTop) / 40,
    };
  })()`)) as {
    standard: boolean;
    sheetHeight: number;
    sheetBottom: number;
    pianoTop: number;
    playLineX: number;
    noteX: number;
    beatsVisible: number;
    staffScale: number;
  };

  expect(layout.standard).toBe(true);
  expect(layout.noteX).toBeCloseTo(layout.playLineX, 1);
  expect(layout.beatsVisible).toBeCloseTo(4, 1);
  expect(layout.staffScale).toBeLessThanOrEqual(3);
  expect(layout.staffScale).toBeGreaterThanOrEqual(2);
  expect(layout.sheetHeight).toBeGreaterThan(270);
  expect(layout.sheetBottom).toBeLessThanOrEqual(layout.pianoTop);
});

test('standard notation staff lines reach the right edge', async ({ page }) => {
  await page.goto('/');

  const result = (await runInBrowser(page, `(async () => {
    const { Renderer } = await import('/js/game/rendering/Renderer.js');
    const { NoteManager } = await import('/js/game/NoteManager.js');
    const { themeManager } = await import('/js/themes/ThemeManager.js');
    const canvas = document.createElement('canvas');
    canvas.style.width = '${CANVAS_WIDTH}px';
    canvas.style.height = '${CANVAS_HEIGHT}px';
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);
    const notes = new NoteManager();
    notes.loadSong(${JSON.stringify(makeSong([{ time: 0.5, key: 'C4', duration: 0.25 }]))});
    renderer.setStandardNotation(true);
    renderer.drawSheetMusic(
      notes.trebleNotes,
      notes.bassNotes,
      0.5,
      notes.getSongDuration(),
      undefined,
      { start: 0, end: 1 },
    );
    const y = Math.floor(renderer.sheetTrebleTop * 0.5);
    const pixels = renderer.ctx.getImageData(
      renderer.canvas.width - 30,
      y - 1,
      30,
      3,
    ).data;
    const background = themeManager.canvas.bg.match(/[a-f0-9]{2}/gi).map((hex) => parseInt(hex, 16));
    let changed = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (background.some((channel, offset) => Math.abs(pixels[i + offset] - channel) > 2)) {
        changed++;
      }
    }
    return {
      changed,
      backingWidth: renderer.canvas.width,
      cssWidth: renderer.width,
    };
  })()`  )) as { changed: number; backingWidth: number; cssWidth: number };

  expect(result.backingWidth).toBe(result.cssWidth / 2);
  expect(result.changed).toBeGreaterThan(0);
});

test('standard notation uses readable duration symbols and grand-staff spacing', async ({ page }) => {
  await page.goto('/');

  const result = (await runInBrowser(page, `(async () => {
    const { Renderer } = await import('/js/game/rendering/Renderer.js');
    const canvas = document.createElement('canvas');
    canvas.style.width = '${CANVAS_WIDTH}px';
    canvas.style.height = '${CANVAS_HEIGHT}px';
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);
    const durations = [2, 1, 0.5, 0.25, 0.125].map((duration) =>
      renderer._sheetDuration(duration, 2));
    const song = ${JSON.stringify(
      makeSong(
        [
          { time: 0.5, key: 'C3', duration: 0.5 },
          { time: 0.75, key: 'C#4', duration: 0.25 },
        ],
        'Duration Test',
      ),
    )};
    const { NoteManager } = await import('/js/game/NoteManager.js');
    const notes = new NoteManager();
    notes.loadSong(song);
    renderer.setStandardNotation(true);
    renderer.drawSheetMusic(notes.trebleNotes, notes.bassNotes, 0.5, notes.getSongDuration());
    return {
      durations,
      gap: renderer.sheetBassTop - renderer.sheetTrebleBottom,
    };
  })()`)) as {
    durations: Array<{
      beats: number;
      flags: number;
      hollow: boolean;
      dotted: boolean;
      whole: boolean;
    }>;
    gap: number;
  };

  expect(result.durations.map((duration) => duration.beats)).toEqual([4, 2, 1, 0.5, 0.25]);
  expect(result.durations[0].whole).toBe(true);
  expect(result.durations[1].hollow).toBe(true);
  expect(result.durations[3].flags).toBe(1);
  expect(result.durations[4].flags).toBe(2);
  expect(result.gap).toBeGreaterThanOrEqual(48);
});

test('staff pitch positions follow standard treble and bass reference lines', async ({ page }) => {
  await page.goto('/');

  const positions = (await runInBrowser(page, `(async () => {
    const { Renderer } = await import('/js/game/rendering/Renderer.js');
    const { NoteManager } = await import('/js/game/NoteManager.js');
    const { HandSide } = await import('/js/utils/notes.js');
    const canvas = document.createElement('canvas');
    canvas.style.width = '${CANVAS_WIDTH}px';
    canvas.style.height = '${CANVAS_HEIGHT}px';
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);
    const song = ${JSON.stringify(
      makeSong(
        [
          { time: 0, key: 'A4', duration: 0.14 },
          { time: 0.14, key: 'F4', duration: 0.14 },
          { time: 0.28, key: 'E4', duration: 0.14 },
          { time: 0.42, key: 'D4', duration: 0.14 },
          { time: 0.42, key: 'C4', duration: 0.14 },
          { time: 0.42, key: 'G2', duration: 0.14 },
        ],
        'Pitch Position Test',
      ),
    )};
    const notes = new NoteManager();
    notes.loadSong(song);
    const bassIndex = notes.notes.findIndex((note) => note.key === 'G2');
    notes.notes[bassIndex].hand = HandSide.Left;
    notes.trebleNotes = notes.notes.filter((note) => note.hand !== HandSide.Left);
    notes.bassNotes = [notes.notes[bassIndex]];
    renderer.drawSheetMusic(notes.trebleNotes, notes.bassNotes, 0, notes.getSongDuration());
    return {
      notes: notes.notes.map((note) => ({
        key: note.key,
        time: note.time,
        y: renderer.notePixelPosition(note).y,
      })),
      trebleBottom: renderer.sheetTrebleBottom,
      bassBottom: renderer.sheetBassBottom,
      staffSpacing: (renderer.sheetTrebleBottom - renderer.sheetTrebleTop) / 4,
    };
  })()`)) as {
    notes: Array<{ key: string; time: number; y: number }>;
    trebleBottom: number;
    bassBottom: number;
    staffSpacing: number;
  };

  expect(positions.notes.map(({ key }) => key)).toEqual(['A4', 'F4', 'E4', 'D4', 'C4', 'G2']);
  expect(positions.notes[0].y).toBeLessThan(positions.notes[1].y);
  expect(positions.notes[1].y).toBeLessThan(positions.notes[2].y);
  expect(positions.notes[2].y).toBeLessThan(positions.notes[3].y);
  expect(positions.notes[2].y).toBe(positions.trebleBottom);
  expect(positions.notes[4].y).toBe(positions.trebleBottom + positions.staffSpacing);
  expect(positions.notes[5].y).toBe(positions.bassBottom);
});

test('sharps preserve the natural note staff position', async ({ page }) => {
  await page.goto('/');

  const result = (await runInBrowser(page, `(async () => {
    const { Renderer, TREBLE_STAFF_POSITIONS } = await import('/js/game/rendering/Renderer.js');
    const { NoteManager } = await import('/js/game/NoteManager.js');
    const canvas = document.createElement('canvas');
    canvas.style.width = '${CANVAS_WIDTH}px';
    canvas.style.height = '${CANVAS_HEIGHT}px';
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);
    const song = ${JSON.stringify(makeSong([
      { time: 0.5, key: 'C#5', duration: 0.25 },
      { time: 0.5, key: 'D5', duration: 0.25 },
      { time: 0.5, key: 'D#5', duration: 0.25 },
    ], 'Sharp Position Test'))};
    const notes = new NoteManager();
    notes.loadSong(song);
    renderer.setStandardNotation(true);
    renderer.drawSheetMusic(notes.trebleNotes, notes.bassNotes, 0.5, notes.getSongDuration());
    return {
      positions: TREBLE_STAFF_POSITIONS,
      notes: notes.trebleNotes.map((note) => ({
        key: note.key,
        y: renderer.notePixelPosition(note).y,
      })),
      halfStep: (renderer.sheetTrebleBottom - renderer.sheetTrebleTop) / 8,
    };
  })()`)) as {
    positions: Record<string, number>;
    notes: Array<{ key: string; y: number }>;
    halfStep: number;
  };

  const cSharp = result.notes.find((note) => note.key === 'C#5')!;
  const d = result.notes.find((note) => note.key === 'D5')!;
  const dSharp = result.notes.find((note) => note.key === 'D#5')!;
  expect(result.positions['D#5']).toBe(result.positions.D5);
  expect(dSharp.y).toBe(d.y);
  expect(cSharp.y - dSharp.y).toBeCloseTo(result.halfStep, 6);
});

test('same-onset chord notes and accidentals occupy separate columns', async ({ page }) => {
  await page.goto('/');

  const result = (await runInBrowser(page, `(async () => {
    const { Renderer } = await import('/js/game/rendering/Renderer.js');
    const { NoteManager } = await import('/js/game/NoteManager.js');
    const canvas = document.createElement('canvas');
    canvas.style.width = '${CANVAS_WIDTH}px';
    canvas.style.height = '${CANVAS_HEIGHT}px';
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);
    const song = ${JSON.stringify(
      makeSong(
        [
          { time: 0.5, key: 'C#5', duration: 0.25 },
          { time: 0.5, key: 'D5', duration: 0.25 },
          { time: 0.5, key: 'D#5', duration: 0.25 },
        ],
        'Chord Columns Test',
      ),
    )};
    const notes = new NoteManager();
    notes.loadSong(song);
    renderer.setStandardNotation(true);

    const heads = [];
    const sharps = [];
    const originalHead = Renderer.prototype._drawSheetNotehead;
    const originalSharp = Renderer.prototype._drawSheetSharp;
    Renderer.prototype._drawSheetNotehead = function (ctx, x, y, radius, ...rest) {
      heads.push({ x, y, radius });
      return originalHead.call(this, ctx, x, y, radius, ...rest);
    };
    Renderer.prototype._drawSheetSharp = function (ctx, x, y, radius, spacing, ...rest) {
      sharps.push({ x, y, radius, spacing });
      return originalSharp.call(this, ctx, x, y, radius, spacing, ...rest);
    };

    renderer.drawSheetMusic(notes.trebleNotes, notes.bassNotes, 0.5, notes.getSongDuration());

    Renderer.prototype._drawSheetNotehead = originalHead;
    Renderer.prototype._drawSheetSharp = originalSharp;

    const positions = notes.trebleNotes.map((note) => renderer.notePixelPosition(note));
    const clicks = notes.trebleNotes.map((note, index) => {
      const position = positions[index];
      if (!position) return null;
      return notes.findNearestNoteByClick(position.x, position.y, renderer, 30)?.key ?? null;
    });

    return {
      heads,
      sharps,
      positions,
      clicks,
      keys: notes.trebleNotes.map((note) => note.key),
    };
  })()`)) as {
    heads: Array<{ x: number; y: number; radius: number }>;
    sharps: Array<{ x: number; y: number; radius: number; spacing: number }>;
    positions: Array<{ x: number; y: number } | null>;
    clicks: Array<string | null>;
    keys: string[];
  };

  expect(result.positions.every((position) => position !== null)).toBe(true);
  const headXs = (result.positions as Array<{ x: number }>).map(({ x }) => Math.round(x));
  expect(new Set(headXs).size).toBe(result.positions.length);
  expect(result.heads).toHaveLength(result.positions.length);
  expect(result.clicks).toEqual(result.keys);

  interface Box {
    left: number;
    right: number;
    top: number;
    bottom: number;
  }
  const overlaps = (a: Box, b: Box): boolean =>
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  const headBox = (head: { x: number; y: number; radius: number }): Box => ({
    left: head.x - 1.2 * head.radius,
    right: head.x + 1.2 * head.radius,
    top: head.y - 0.8 * head.radius,
    bottom: head.y + 0.8 * head.radius,
  });
  const sharpBox = (sharp: { x: number; y: number; radius: number; spacing: number }): Box => ({
    left: sharp.x - 0.9 * sharp.radius,
    right: sharp.x + 0.9 * sharp.radius,
    top: sharp.y - 0.7 * sharp.spacing,
    bottom: sharp.y + 0.7 * sharp.spacing,
  });

  for (let i = 0; i < result.heads.length; i++) {
    for (let j = i + 1; j < result.heads.length; j++) {
      expect(overlaps(headBox(result.heads[i]), headBox(result.heads[j]))).toBe(false);
    }
  }

  for (const sharp of result.sharps) {
    for (const head of result.heads) {
      expect(overlaps(sharpBox(sharp), headBox(head))).toBe(false);
    }
  }

  for (let i = 0; i < result.sharps.length; i++) {
    for (let j = i + 1; j < result.sharps.length; j++) {
      expect(overlaps(sharpBox(result.sharps[i]), sharpBox(result.sharps[j]))).toBe(false);
    }
  }
});

test('consecutive sixteenths leave room for their accidentals', async ({ page }) => {
  await page.goto('/');

  const result = (await runInBrowser(page, `(async () => {
    const { Renderer } = await import('/js/game/rendering/Renderer.js');
    const { NoteManager } = await import('/js/game/NoteManager.js');
    const canvas = document.createElement('canvas');
    canvas.style.width = '1440px';
    canvas.style.height = '900px';
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);
    renderer.width = 1440;
    renderer.height = 900;
    renderer.canvas.width = 1440;
    renderer.canvas.height = 900;
    const song = ${JSON.stringify(
      makeSong(
        [
          { time: 0.5, key: 'C4', duration: 0.125 },
          { time: 0.625, key: 'C#4', duration: 0.125 },
        ],
        'Sixteenth Spacing Test',
      ),
    )};
    const notes = new NoteManager();
    notes.loadSong(song);
    renderer.setStandardNotation(true);
    renderer.drawSheetMusic(notes.trebleNotes, notes.bassNotes, 0.5, notes.getSongDuration());

    const headScale = (renderer.sheetTrebleBottom - renderer.sheetTrebleTop) / 40;
    return {
      firstX: renderer.notePixelPosition(notes.trebleNotes[0])?.x,
      secondX: renderer.notePixelPosition(notes.trebleNotes[1])?.x,
      radius: 4.5 * headScale,
    };
  })()`)) as { firstX: number; secondX: number; radius: number };

  // A sharp reaches 3.4 radii left of its notehead, and the previous head
  // reaches 1.2 radii right: sixteenths need at least 4.6 radii of gap.
  expect(result.secondX - result.firstX).toBeGreaterThan(result.radius * 4.6);
});

test('accidentals stay clear of ledger lines', async ({ page }) => {
  await page.goto('/');

  const result = (await runInBrowser(page, `(async () => {
    const { Renderer } = await import('/js/game/rendering/Renderer.js');
    const { NoteManager } = await import('/js/game/NoteManager.js');
    const canvas = document.createElement('canvas');
    canvas.style.width = '${CANVAS_WIDTH}px';
    canvas.style.height = '${CANVAS_HEIGHT}px';
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);
    const song = ${JSON.stringify(
      makeSong([{ time: 0.5, key: 'C#4', duration: 0.25 }], 'Ledger Clearance Test'),
    )};
    const notes = new NoteManager();
    notes.loadSong(song);
    renderer.setStandardNotation(true);

    const ledgers = [];
    const sharps = [];
    const originalLedger = Renderer.prototype._drawLedgerLines;
    const originalSharp = Renderer.prototype._drawSheetSharp;
    Renderer.prototype._drawLedgerLines = function (...args) {
      ledgers.push({ x: args[1], halfWidth: args[6] });
      return originalLedger.apply(this, args);
    };
    Renderer.prototype._drawSheetSharp = function (ctx, x, y, radius, spacing, ...rest) {
      sharps.push({ x, y, radius, spacing });
      return originalSharp.call(this, ctx, x, y, radius, spacing, ...rest);
    };

    renderer.drawSheetMusic(notes.trebleNotes, notes.bassNotes, 0.5, notes.getSongDuration());

    Renderer.prototype._drawLedgerLines = originalLedger;
    Renderer.prototype._drawSheetSharp = originalSharp;

    return { ledgers, sharps };
  })()`)) as {
    ledgers: Array<{ x: number; halfWidth: number }>;
    sharps: Array<{ x: number; y: number; radius: number; spacing: number }>;
  };

  expect(result.ledgers).toHaveLength(1);
  expect(result.sharps).toHaveLength(1);

  const ledger = result.ledgers[0];
  const accidental = result.sharps[0];
  const ledgerLeft = ledger.x - ledger.halfWidth;
  const accidentalRight = accidental.x + accidental.radius * 0.9;
  expect(accidentalRight).toBeLessThan(ledgerLeft);
  expect(ledger.halfWidth).toBeGreaterThan(accidental.radius * 1.1);
});

test('full sheet pages stay sparse enough for sixteenth accidentals', async ({ page }) => {
  await page.goto('/');

  const result = (await runInBrowser(page, `(async () => {
    const { Renderer } = await import('/js/game/rendering/Renderer.js');
    const canvas = document.createElement('canvas');
    canvas.style.width = '1280px';
    canvas.style.height = '720px';
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);
    renderer.width = 1280;
    renderer.height = 720;
    renderer.sheetScale = 1.5;
    const beats = renderer.sheetPageBeats();
    const barWidth = 1280 - (8 + 25) * 1.5;
    return { beats, spacing: barWidth / (4 * beats), scale: 1.5 };
  })()`)) as { beats: number; spacing: number; scale: number };

  expect(result.beats).toBeLessThan(18);
  expect(result.beats).toBeGreaterThanOrEqual(4);
  expect(result.spacing).toBeGreaterThan(21 * result.scale);
});

test('missed standard-notation notes render red at their expected position', async ({ page }) => {
  await page.goto('/');

  const result = (await runInBrowser(page, `(async () => {
    const { Renderer } = await import('/js/game/rendering/Renderer.js');
    const { NoteManager } = await import('/js/game/NoteManager.js');
    const { themeManager } = await import('/js/themes/ThemeManager.js');
    const canvas = document.createElement('canvas');
    canvas.style.width = '${CANVAS_WIDTH}px';
    canvas.style.height = '${CANVAS_HEIGHT}px';
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);
    renderer.width = ${CANVAS_WIDTH};
    renderer.height = ${CANVAS_HEIGHT};
    renderer.canvas.width = ${CANVAS_WIDTH};
    renderer.canvas.height = ${CANVAS_HEIGHT};
    renderer.ctx.setTransform(1, 0, 0, 1, 0, 0);
    const song = ${JSON.stringify(makeSong([{ time: 0.3, key: 'C4', duration: 0.25 }]))};
    const notes = new NoteManager();
    notes.loadSong(song);
    notes.update(-0.5, ${CANVAS_HEIGHT});
    notes.update(0.6, ${CANVAS_HEIGHT});
    renderer.setStandardNotation(true);
    renderer.drawSheetMusic(
      notes.trebleNotes,
      notes.bassNotes,
      0.6,
      notes.getSongDuration(),
      undefined,
      { start: 0, end: 1 },
    );
    const position = renderer.notePixelPosition(notes.trebleNotes[0]);
    const pixels = renderer.ctx.getImageData(0, 0, ${CANVAS_WIDTH}, ${CANVAS_HEIGHT}).data;
    const red = themeManager.css.accentRed.match(/[a-f0-9]{2}/gi).map((hex) => parseInt(hex, 16));
    let redPixels = 0;
    for (let y = Math.floor(position.y - 20); y <= Math.ceil(position.y + 20); y++) {
      for (let x = Math.floor(position.x - 20); x <= Math.ceil(position.x + 20); x++) {
        const i = (y * ${CANVAS_WIDTH} + x) * 4;
        if (Math.abs(pixels[i] - red[0]) < 8 && Math.abs(pixels[i + 1] - red[1]) < 8 && Math.abs(pixels[i + 2] - red[2]) < 8) {
          redPixels++;
        }
      }
    }
    return { missed: notes.trebleNotes[0].missed, position, redPixels };
  })()`)) as { missed: boolean; position: { x: number; y: number }; redPixels: number };

  expect(result.missed).toBe(true);
  expect(result.position).not.toBeNull();
  expect(result.redPixels).toBeGreaterThan(0);
});

test('standard notation displays only the latest played chord per hand', async ({ page }) => {
  await page.goto('/');

  const result = (await runInBrowser(page, `(async () => {
    const { Renderer } = await import('/js/game/rendering/Renderer.js');
    const { NoteManager } = await import('/js/game/NoteManager.js');
    const { themeManager } = await import('/js/themes/ThemeManager.js');
    const canvas = document.createElement('canvas');
    canvas.style.width = '${CANVAS_WIDTH}px';
    canvas.style.height = '${CANVAS_HEIGHT}px';
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);
    renderer.width = ${CANVAS_WIDTH};
    renderer.height = ${CANVAS_HEIGHT};
    renderer.canvas.width = ${CANVAS_WIDTH};
    renderer.canvas.height = ${CANVAS_HEIGHT};
    renderer.ctx.setTransform(1, 0, 0, 1, 0, 0);
    const notes = new NoteManager();
    notes.loadSong(${JSON.stringify(makeSong([{ time: 0.3, key: 'C4', duration: 0.25 }]))});
    notes.recordPlayedNote('C3', 0.2, true, 1000);
    notes.recordPlayedNote('C4', 0.3, true, 1100);
    notes.recordPlayedNote('D4', 0.31, false, 1110);
    notes.recordPlayedNote('E4', 0.7, false, 1400);
    notes.recordPlayedNote('G4', 0.75, true, 1450);
    renderer.setStandardNotation(true);
    renderer.drawSheetMusic(
      notes.trebleNotes,
      notes.bassNotes,
      0.6,
      notes.getSongDuration(),
      undefined,
      { start: 0, end: 1 },
      120,
      undefined,
      notes.playedNotes,
    );
    const pixels = renderer.ctx.getImageData(0, 0, ${CANVAS_WIDTH}, ${CANVAS_HEIGHT}).data;
    const rgb = (color) => color.match(/[a-f0-9]{2}/gi).map((hex) => parseInt(hex, 16));
    const colors = notes.playedNotes.map((note) => ({
      key: note.key,
      correct: note.correct,
      position: renderer.notePixelPosition(note),
      color: rgb(note.correct ? themeManager.css.accentGreen : themeManager.css.accentRed),
    }));
    for (const note of colors) {
      note.pixelCount = 0;
      for (let y = Math.floor(note.position.y - 20); y <= Math.ceil(note.position.y + 20); y++) {
        for (let x = Math.floor(note.position.x - 20); x <= Math.ceil(note.position.x + 20); x++) {
          const i = (y * ${CANVAS_WIDTH} + x) * 4;
          if (note.color.every((channel, offset) => Math.abs(pixels[i + offset] - channel) < 8)) {
            note.pixelCount++;
          }
        }
      }
    }
    return colors;
  })()`)) as Array<{ key: string; correct: boolean; position: { x: number; y: number }; pixelCount: number }>;

  expect(result.map((note) => note.key)).toEqual(['C3', 'E4', 'G4']);
  expect(result.map((note) => note.correct)).toEqual([true, false, true]);
  expect(result.every((note) => note.position !== null && note.pixelCount > 0)).toBe(true);
  expect(result[1].position.y).not.toBe(result[2].position.y);
});

test('correct played notes reuse the matched note duration and wrong notes are plain circles', async ({
  page,
}) => {
  await page.goto('/');

  const result = (await runInBrowser(page, `(async () => {
    const { Renderer } = await import('/js/game/rendering/Renderer.js');
    const { NoteManager } = await import('/js/game/NoteManager.js');
    const canvas = document.createElement('canvas');
    canvas.style.width = '${CANVAS_WIDTH}px';
    canvas.style.height = '${CANVAS_HEIGHT}px';
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);
    renderer.setStandardNotation(true);
    const notes = new NoteManager();
    notes.loadSong(${JSON.stringify(
      makeSong([
        { time: 0.3, key: 'C4', duration: 0.5 },
        { time: 0.7, key: 'E4', duration: 0.25 },
      ]),
    )});
    notes.recordPlayedNote('C4', 0.3, true, 1000, 0.5);
    notes.recordPlayedNote('F#4', 0.7, false, 1100);
    const calls = [];
    const originalNote = Renderer.prototype._drawSheetNote;
    const originalStem = Renderer.prototype._drawSheetStem;
    const originalSharp = Renderer.prototype._drawSheetSharp;
    const originalLedger = Renderer.prototype._drawLedgerLines;
    const originalArc = CanvasRenderingContext2D.prototype.arc;
    Renderer.prototype._drawSheetNote = function (note, staff, layout) {
      if (note.correct !== undefined) {
        calls.push({ key: note.key, duration: note.duration });
        this._drawingPlayedNote = true;
      }
      const result = originalNote.call(this, note, staff, layout);
      this._drawingPlayedNote = false;
      return result;
    };
    Renderer.prototype._drawSheetStem = function (...args) {
      if (this._drawingPlayedNote) calls.push({ operation: 'stem' });
      return originalStem.apply(this, args);
    };
    Renderer.prototype._drawSheetSharp = function (...args) {
      if (this._drawingPlayedNote) calls.push({ operation: 'sharp' });
      return originalSharp.apply(this, args);
    };
    Renderer.prototype._drawLedgerLines = function (...args) {
      if (this._drawingPlayedNote) calls.push({ operation: 'ledger' });
      return originalLedger.apply(this, args);
    };
    CanvasRenderingContext2D.prototype.arc = function (...args) {
      calls.push({ operation: 'circle', radius: args[2] });
      return originalArc.apply(this, args);
    };
    renderer.drawSheetMusic(
      notes.trebleNotes,
      notes.bassNotes,
      0.7,
      notes.getSongDuration(),
      undefined,
      { start: 0, end: 1 },
      120,
      undefined,
      notes.playedNotes,
    );
    Renderer.prototype._drawSheetNote = originalNote;
    Renderer.prototype._drawSheetStem = originalStem;
    Renderer.prototype._drawSheetSharp = originalSharp;
    Renderer.prototype._drawLedgerLines = originalLedger;
    CanvasRenderingContext2D.prototype.arc = originalArc;
    return calls;
  })()`)) as Array<{ key?: string; duration?: number; operation?: string; radius?: number }>;

  expect(result).toContainEqual({ key: 'C4', duration: 0.5 });
  expect(result).toContainEqual({ operation: 'circle', radius: 13.5 });
  expect(result.filter((call) => call.key !== undefined)).toHaveLength(1);
  expect(result.filter((call) => call.operation === 'stem')).toHaveLength(1);
  expect(result.filter((call) => call.operation === 'ledger')).toHaveLength(1);
  expect(result.some((call) => call.operation === 'sharp')).toBe(false);
});

test('played-key overlays retain the latest chord without a time-based expiry', async ({ page }) => {
  await page.goto('/');

  const result = (await runInBrowser(page, `(async () => {
    const { Renderer } = await import('/js/game/rendering/Renderer.js');
    const { NoteManager } = await import('/js/game/NoteManager.js');
    const canvas = document.createElement('canvas');
    canvas.style.width = '${CANVAS_WIDTH}px';
    canvas.style.height = '${CANVAS_HEIGHT}px';
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);
    const notes = new NoteManager();
    notes.loadSong(${JSON.stringify(makeSong([
      { time: 0.5, key: 'C4', duration: 0.1 },
      { time: 0.5, key: 'E4', duration: 0.1 },
      { time: 1.5, key: 'D4', duration: 0.1 },
    ]))});
    notes.recordPlayedNote('C4', 0.5, true, 1000);
    notes.recordPlayedNote('E4', 0.6, true, 1100);
    notes.recordPlayedNote('D4', 1.5, true, 1500);
    const captured = [];
    const original = Renderer.prototype._drawSheetNote;
    Renderer.prototype._drawSheetNote = function (note, staff, layout) {
      if (note.correct !== undefined) captured.push(note.key);
      return original.call(this, note, staff, layout);
    };
    renderer.drawSheetMusic(
      notes.trebleNotes,
      notes.bassNotes,
      2.5,
      notes.getSongDuration(),
      undefined,
      { start: 0, end: 2 },
      120,
      undefined,
      notes.playedNotes,
    );
    Renderer.prototype._drawSheetNote = original;
    return captured;
  })()`)) as string[];

  expect(result).toEqual(['D4']);
});

test('played notes keep the score spelling for flats and naturals', async ({ page }) => {
  await page.goto('/');

  const result = (await runInBrowser(page, `(async () => {
    const { Renderer } = await import('/js/game/rendering/Renderer.js');
    const { NoteManager } = await import('/js/game/NoteManager.js');
    const canvas = document.createElement('canvas');
    canvas.style.width = '${CANVAS_WIDTH}px';
    canvas.style.height = '${CANVAS_HEIGHT}px';
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);
    renderer.width = ${CANVAS_WIDTH};
    renderer.height = ${CANVAS_HEIGHT};
    renderer.canvas.width = ${CANVAS_WIDTH};
    renderer.canvas.height = ${CANVAS_HEIGHT};
    renderer.ctx.setTransform(1, 0, 0, 1, 0, 0);
    renderer.setStandardNotation(true);

    const notes = new NoteManager();
    notes.loadSong(${JSON.stringify(
      makeSong(
        [
          { time: 0.3, key: 'A#4', duration: 0.5 },
          { time: 0.5, key: 'B4', duration: 0.5 },
          { time: 0.7, key: 'F#4', duration: 0.5 },
          { time: 0.9, key: 'G#4', duration: 0.5 },
        ],
        'Played Spelling Test',
      ),
    )});

    // F major (-1): A#4 is written Bb4 (no accidental), B4 needs a
    // natural, F#4 keeps its sharp, and G#4 is written Ab4 with a flat.
    notes.recordPlayedNote('A#4', 0.3, true, 1000, 0.5, -1);
    notes.recordPlayedNote('B4', 0.5, true, 1040, 0.5, -1);
    notes.recordPlayedNote('F#4', 0.7, true, 1080, 0.5, -1);
    notes.recordPlayedNote('G#4', 0.9, true, 1120, 0.5, -1);

    const glyphs = [];
    let playedKey = null;
    const originalNote = Renderer.prototype._drawSheetNote;
    const originals = {
      sharp: Renderer.prototype._drawSheetSharp,
      flat: Renderer.prototype._drawSheetFlat,
      natural: Renderer.prototype._drawSheetNatural,
    };
    Renderer.prototype._drawSheetNote = function (note, staff, layout) {
      playedKey = note.correct !== undefined ? note.key : null;
      const value = originalNote.call(this, note, staff, layout);
      playedKey = null;
      return value;
    };
    const recordGlyph = (kind, original) =>
      function (...args) {
        if (playedKey !== null) glyphs.push({ kind, key: playedKey });
        return original.apply(this, args);
      };
    Renderer.prototype._drawSheetSharp = recordGlyph('sharp', originals.sharp);
    Renderer.prototype._drawSheetFlat = recordGlyph('flat', originals.flat);
    Renderer.prototype._drawSheetNatural = recordGlyph('natural', originals.natural);

    renderer.drawSheetMusic(
      notes.trebleNotes,
      notes.bassNotes,
      0.7,
      notes.getSongDuration(),
      undefined,
      { start: 0, end: 1 },
      120,
      undefined,
      notes.playedNotes,
    );

    Renderer.prototype._drawSheetNote = originalNote;
    Renderer.prototype._drawSheetSharp = originals.sharp;
    Renderer.prototype._drawSheetFlat = originals.flat;
    Renderer.prototype._drawSheetNatural = originals.natural;

    return {
      spellings: notes.playedNotes.map((note) => ({
        key: note.key,
        sheetKey: note.sheetKey,
        accidental: note.sheetAccidental ?? null,
      })),
      glyphs,
    };
  })()`)) as {
    spellings: Array<{ key: string; sheetKey: string | undefined; accidental: string | null }>;
    glyphs: Array<{ kind: string; key: string }>;
  };

  expect(result.spellings).toEqual([
    { key: 'A#4', sheetKey: 'Bb4', accidental: null },
    { key: 'B4', sheetKey: 'B4', accidental: 'natural' },
    { key: 'F#4', sheetKey: 'F#4', accidental: 'sharp' },
    { key: 'G#4', sheetKey: 'Ab4', accidental: 'flat' },
  ]);
  expect(result.glyphs).toEqual([
    { kind: 'natural', key: 'B4' },
    { kind: 'sharp', key: 'F#4' },
    { kind: 'flat', key: 'G#4' },
  ]);
});

test('played chord notes reuse the score chord columns, accidentals, and dots', async ({
  page,
}) => {
  await page.goto('/');

  const result = (await runInBrowser(page, `(async () => {
    const { Renderer } = await import('/js/game/rendering/Renderer.js');
    const { NoteManager } = await import('/js/game/NoteManager.js');
    const canvas = document.createElement('canvas');
    canvas.style.width = '${CANVAS_WIDTH}px';
    canvas.style.height = '${CANVAS_HEIGHT}px';
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);
    renderer.width = ${CANVAS_WIDTH};
    renderer.height = ${CANVAS_HEIGHT};
    renderer.canvas.width = ${CANVAS_WIDTH};
    renderer.canvas.height = ${CANVAS_HEIGHT};
    renderer.ctx.setTransform(1, 0, 0, 1, 0, 0);
    renderer.setStandardNotation(true);
    const song = ${JSON.stringify(
      makeSong([
        { time: 1.0, key: 'C#4', duration: 0.75 },
        { time: 1.0, key: 'D#4', duration: 0.25 },
      ]),
    )};
    const notes = new NoteManager();
    notes.loadSong(song);
    notes.recordPlayedNote('C#4', 1.0, true, 1000, 0.75);
    notes.recordPlayedNote('D#4', 1.0, true, 1050, 0.25);

    const draws = [];
    let current = null;
    const originalNote = Renderer.prototype._drawSheetNote;
    const originalHead = Renderer.prototype._drawSheetNotehead;
    const originalSharp = Renderer.prototype._drawSheetSharp;
    const originalDot = Renderer.prototype._drawSheetDot;
    Renderer.prototype._drawSheetNote = function (note, staff, layout, ...rest) {
      current = { played: note.correct !== undefined, key: note.key };
      const value = originalNote.call(this, note, staff, layout, ...rest);
      current = null;
      return value;
    };
    Renderer.prototype._drawSheetNotehead = function (ctx, x, y, ...rest) {
      if (current) draws.push({ ...current, kind: 'head', x });
      return originalHead.call(this, ctx, x, y, ...rest);
    };
    Renderer.prototype._drawSheetSharp = function (ctx, x, y, ...rest) {
      if (current) draws.push({ ...current, kind: 'sharp', x });
      return originalSharp.call(this, ctx, x, y, ...rest);
    };
    Renderer.prototype._drawSheetDot = function (ctx, x, y, ...rest) {
      if (current) draws.push({ ...current, kind: 'dot', x });
      return originalDot.call(this, ctx, x, y, ...rest);
    };
    renderer.drawSheetMusic(
      notes.trebleNotes,
      notes.bassNotes,
      1.0,
      notes.getSongDuration(),
      undefined,
      { start: 0, end: 2 },
      120,
      undefined,
      notes.playedNotes,
    );
    Renderer.prototype._drawSheetNote = originalNote;
    Renderer.prototype._drawSheetNotehead = originalHead;
    Renderer.prototype._drawSheetSharp = originalSharp;
    Renderer.prototype._drawSheetDot = originalDot;

    return {
      draws,
      originalPositions: notes.notes.map((note) => ({
        key: note.key,
        position: renderer.notePixelPosition(note),
      })),
      playedPositions: notes.playedNotes.map((note) => ({
        key: note.key,
        position: renderer.notePixelPosition(note),
      })),
    };
  })()`)) as {
    draws: Array<{ played: boolean; key: string; kind: string; x: number }>;
    originalPositions: Array<{ key: string; position: { x: number; y: number } | null }>;
    playedPositions: Array<{ key: string; position: { x: number; y: number } | null }>;
  };

  expect(result.playedPositions).toEqual(result.originalPositions);

  for (const kind of ['head', 'sharp', 'dot']) {
    const original = result.draws.filter((draw) => !draw.played && draw.kind === kind);
    const played = result.draws.filter((draw) => draw.played && draw.kind === kind);
    expect(original.length).toBeGreaterThan(0);
    expect(played.map((draw) => ({ key: draw.key, x: draw.x }))).toEqual(
      original.map((draw) => ({ key: draw.key, x: draw.x })),
    );
  }

  const playedHeads = result.draws.filter((draw) => draw.played && draw.kind === 'head');
  expect(playedHeads[0].x).not.toBe(playedHeads[1].x);
});

test('flat sign bowl is centered on the staff position', async ({ page }) => {
  await page.goto('/');

  const result = (await runInBrowser(page, `(async () => {
    const { Renderer } = await import('/js/game/rendering/Renderer.js');
    const canvas = document.createElement('canvas');
    canvas.style.width = '640px';
    canvas.style.height = '480px';
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);

    const paths = [];
    let currentPath = null;
    const ctx = {
      lineWidth: 0,
      beginPath: () => {
        currentPath = [];
        paths.push(currentPath);
      },
      moveTo: (x, y) => currentPath.push({ op: 'move', x, y }),
      lineTo: (x, y) => currentPath.push({ op: 'line', x, y }),
      bezierCurveTo: (c1x, c1y, c2x, c2y, x, y) =>
        currentPath.push({ op: 'curve', x, y, controlYs: [c1y, c2y] }),
      stroke: () => {},
      fill: () => {},
    };
    renderer._drawSheetFlat(ctx, 100, 200, 4.5, 10, 1);
    return paths;
  })()`)) as Array<
    Array<{ op: string; x?: number; y?: number; controlYs?: number[] }>
  >;

  const bowl = result.find((path) => path.some((point) => point.op === 'curve'))!;
  const bowlYs = bowl.flatMap((point) => [
    ...(point.y === undefined ? [] : [point.y]),
    ...(point.controlYs ?? []),
  ]);
  const minY = Math.min(...bowlYs);
  const maxY = Math.max(...bowlYs);
  expect(minY).toBeLessThan(200);
  expect(maxY).toBeGreaterThan(200);
  expect(Math.abs((minY + maxY) / 2 - 200)).toBeLessThan(0.5);

  const stem = result.find((path) => path.every((point) => point.op !== 'curve'))!;
  expect(Math.min(...stem.map((point) => point.y!))).toBeLessThan(195);
});

test('natural sign has vertically offset stems unlike a sharp', async ({ page }) => {
  await page.goto('/');

  const result = (await runInBrowser(page, `(async () => {
    const { Renderer } = await import('/js/game/rendering/Renderer.js');
    const canvas = document.createElement('canvas');
    canvas.style.width = '640px';
    canvas.style.height = '480px';
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);

    const capture = (draw) => {
      const segments = [];
      let current = null;
      const ctx = {
        lineWidth: 0,
        beginPath: () => {},
        moveTo: (x, y) => {
          current = { x1: x, y1: y, x2: null, y2: null };
        },
        lineTo: (x, y) => {
          if (current) {
            current.x2 = x;
            current.y2 = y;
            segments.push(current);
            current = null;
          }
        },
        stroke: () => {},
      };
      draw(ctx);
      return segments;
    };

    return {
      natural: capture((ctx) => renderer._drawSheetNatural(ctx, 100, 200, 4.5, 10, 1)),
      sharp: capture((ctx) => renderer._drawSheetSharp(ctx, 100, 200, 4.5, 10, 1)),
    };
  })()`)) as {
    natural: Array<{ x1: number; y1: number; x2: number; y2: number }>;
    sharp: Array<{ x1: number; y1: number; x2: number; y2: number }>;
  };

  const verticals = result.natural.filter((segment) => segment.x1 === segment.x2);
  const bars = result.natural.filter((segment) => segment.y1 === segment.y2);
  expect(verticals).toHaveLength(2);
  expect(bars).toHaveLength(2);
  const [left, right] = verticals.sort((a, b) => a.x1 - b.x1);
  expect(left.y1).not.toBe(right.y1);
  expect(left.y2).not.toBe(right.y2);

  const sharpVerticals = result.sharp.filter((segment) => segment.x1 === segment.x2);
  expect(sharpVerticals).toHaveLength(2);
  expect(sharpVerticals[0].y1).toBe(sharpVerticals[1].y1);
  expect(sharpVerticals[0].y2).toBe(sharpVerticals[1].y2);
});

test('down-stem notes draw eighth-note flags on the note side', async ({ page }) => {
  await page.goto('/');

  const result = (await runInBrowser(page, `(async () => {
    const { Renderer } = await import('/js/game/rendering/Renderer.js');
    const canvas = document.createElement('canvas');
    canvas.style.width = '640px';
    canvas.style.height = '480px';
    document.body.appendChild(canvas);
    const renderer = new Renderer(canvas);
    const curves = [];
    let filled = false;
    let closed = false;
    const ctx = {
      beginPath: () => {}, moveTo: () => {},
      bezierCurveTo: (...args) => curves.push(args),
      closePath: () => { closed = true; },
      fill: () => { filled = true; },
    };
    renderer._drawSheetFlag(ctx, 100, 200, 1, 2, 0);
    return { curves, filled, closed };
  })()`)) as { curves: number[][]; filled: boolean; closed: boolean };

  expect(result.curves).toHaveLength(2);
  expect(result.filled).toBe(true);
  expect(result.closed).toBe(true);
  expect(result.curves[0][0]).toBeLessThan(100);
  expect(result.curves[0][2]).toBeLessThan(100);
  expect(result.curves[0][1]).toBeLessThan(200);
  expect(result.curves[0][5]).toBeLessThan(200);
  expect(result.curves[0][4]).toBeGreaterThan(result.curves[0][2]);
  expect(result.curves[1][1]).toBeLessThan(result.curves[1][5]);
});
