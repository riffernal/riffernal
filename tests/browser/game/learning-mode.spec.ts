import { test, expect } from '@playwright/test';
import { NOTE_TO_LANE } from '../../../frontend/src/utils/notes.js';
import {
  makeSong,
  evaluateWithNoteManager,
  buildFreezeResumeScript,
  bootGame,
  wrongFlashLanes,
} from '../../helpers/index.js';

// -- NoteManager unit tests --------------------------------------------------

test.describe('Learning Mode - NoteManager', () => {
  test('getEarliestWaitTime: null before arrival, note time when arrived, null after hit', async ({
    page,
  }) => {
    await page.goto('/');
    const song = makeSong([{ time: 2.0, key: 'C3', duration: 0.25 }]);
    expect(
      await evaluateWithNoteManager(
        page,
        song,
        `nm.update(0.5, H); return nm.getEarliestWaitTime(0.5);`,
      ),
    ).toBe(null);
    expect(
      await evaluateWithNoteManager(
        page,
        song,
        `nm.update(2.0, H); return nm.getEarliestWaitTime(2.0);`,
      ),
    ).toBe(2.0);
    expect(
      await evaluateWithNoteManager(
        page,
        song,
        `
      nm.update(2.0, H);
      nm.checkHit(2.0, NOTE_TO_LANE.get('C3'));
      return nm.getEarliestWaitTime(2.1);
    `,
      ),
    ).toBe(null);
  });

  test('standard notation does not schedule selected notes in learn mode', async ({ page }) => {
    await page.goto('/');
    const song = makeSong([
      { time: 1.0, key: 'C3', duration: 0.25 },
      { time: 1.2, key: 'D3', duration: 0.25 },
    ]);
    const result = await evaluateWithNoteManager(
      page,
      song,
      `
      nm.learningMode = true;
      nm.scheduleSelectedNotesAhead = true;
      const scheduled = [];
      nm.onAutoPlaySchedule = (note) => scheduled.push(note.key);
      nm.update(0.5, H);
      nm.update(1.0, H);
      return scheduled;
    `,
    );
    expect(result).toEqual([]);
  });

  test('note does not fail when time is frozen at note time', async ({ page }) => {
    await page.goto('/');
    const song = makeSong([{ time: 2.0, key: 'C3', duration: 0.25 }]);
    const result = await evaluateWithNoteManager(
      page,
      song,
      `
      nm.update(2.0, H);
      const waitTime = nm.getEarliestWaitTime(3.0);
      const frozenTime = waitTime !== null ? Math.min(3.0, waitTime) : 3.0;
      nm.update(frozenTime, H);
      return { waitTime, failing: nm.notes[0].failing, missed: nm.notes[0].missed };
    `,
    );
    expect(result.waitTime).toBe(2.0);
    expect(result.failing).toBe(false);
    expect(result.missed).toBe(false);
  });

  test('getActiveNotes marks waiting based on learning mode', async ({ page }) => {
    await page.goto('/');
    const song = makeSong([{ time: 2.0, key: 'C3', duration: 0.25 }]);
    const learn = await evaluateWithNoteManager(
      page,
      song,
      `
      nm.update(2.0, H);
      return nm.getActiveNotes(2.0, H, true).map(n => ({ key: n.key, waiting: n.waiting }));
    `,
    );
    expect(learn.length).toBeGreaterThan(0);
    expect(learn[0].waiting).toBe(true);
    const play = await evaluateWithNoteManager(
      page,
      song,
      `
      nm.update(2.0, H);
      return nm.getActiveNotes(2.0, H, false).map(n => ({ key: n.key, waiting: n.waiting }));
    `,
    );
    expect(play.length).toBeGreaterThan(0);
    expect(play[0].waiting).toBe(false);
  });

  test('getEarliestWaitTime returns earliest of multiple arrived notes', async ({ page }) => {
    await page.goto('/');
    const song = makeSong([
      { time: 1.0, key: 'C3', duration: 0.25 },
      { time: 2.0, key: 'E3', duration: 0.25 },
    ]);
    expect(
      await evaluateWithNoteManager(
        page,
        song,
        `nm.update(0.5, H); return nm.getEarliestWaitTime(2.5);`,
      ),
    ).toBe(1.0);
  });

  test('chord: presses outside LEARNING_CHORD_WINDOW expire earlier presses', async ({ page }) => {
    await page.goto('/');
    const song = makeSong([
      { time: 2.0, key: 'C2', duration: 0.25 },
      { time: 2.0, key: 'E2', duration: 0.25 },
      { time: 2.0, key: 'G2', duration: 0.25 },
      { time: 2.0, key: 'C5', duration: 0.25 },
    ]);
    const result = await evaluateWithNoteManager(
      page,
      song,
      `
      nm.update(1.5, H); nm.update(2.0, H);
      const freezeTime = nm.getEarliestWaitTime(2.0);
      const lane = k => NOTE_TO_LANE.get(k);
      const o1 = nm.checkLearningHit(2.0, lane('C2'), 1000);
      nm.checkLearningHit(2.0, lane('E2'), 1300);
      nm.checkLearningHit(2.0, lane('G2'), 1305);
      nm.checkLearningHit(2.0, lane('C5'), 1310);
      const afterAll = nm.getEarliestWaitTime(2.0);
      const hitCount = nm.notes.filter(n => n.hit).length;
      return { freezeTime, afterAll, hitCount };
    `,
    );
    expect(result.freezeTime).toBe(2.0);
    expect(result.hitCount).toBe(0);
    expect(result.afterAll).toBe(2.0);
  });

  test('chord: pressing all notes within LEARNING_CHORD_WINDOW commits all and releases freeze', async ({
    page,
  }) => {
    await page.goto('/');
    const song = makeSong([
      { time: 2.0, key: 'C2', duration: 0.25 },
      { time: 2.0, key: 'E2', duration: 0.25 },
      { time: 2.0, key: 'G2', duration: 0.25 },
      { time: 2.0, key: 'C5', duration: 0.25 },
    ]);
    const result = await evaluateWithNoteManager(
      page,
      song,
      `
      nm.update(1.5, H); nm.update(2.0, H);
      const freezeTime = nm.getEarliestWaitTime(2.0);
      const lane = k => NOTE_TO_LANE.get(k);
      nm.checkLearningHit(2.0, lane('C2'), 1000);
      nm.checkLearningHit(2.0, lane('E2'), 1100);
      nm.checkLearningHit(2.0, lane('G2'), 1150);
      const o4 = nm.checkLearningHit(2.0, lane('C5'), 1190);
      const totalResults = o4.results.length;
      const afterAll = nm.getEarliestWaitTime(2.0);
      const allHit = nm.notes.every(n => n.hit);
      return { freezeTime, totalResults, afterAll, allHit };
    `,
    );
    expect(result.freezeTime).toBe(2.0);
    expect(result.totalResults).toBe(4);
    expect(result.allHit).toBe(true);
    expect(result.afterAll).toBe(null);
  });

  test('chord: strummed notes (slightly offset) are sequential, not grouped', async ({ page }) => {
    await page.goto('/');
    const song = makeSong([
      { time: 2.0, key: 'C2', duration: 0.25 },
      { time: 2.02, key: 'E2', duration: 0.25 },
      { time: 2.04, key: 'G2', duration: 0.25 },
      { time: 2.06, key: 'C5', duration: 0.25 },
    ]);
    const result = await evaluateWithNoteManager(
      page,
      song,
      `
      nm.update(1.5, H); nm.update(2.0, H);
      const freezeTime = nm.getEarliestWaitTime(2.0);
      const lane = k => NOTE_TO_LANE.get(k);
      const o1 = nm.checkLearningHit(2.0, lane('C2'));
      const o2 = nm.checkLearningHit(2.0, lane('E2'));
      const o3 = nm.checkLearningHit(2.0, lane('G2'));
      const o4 = nm.checkLearningHit(2.0, lane('C5'));
      const totalResults = o1.results.length + o2.results.length + o3.results.length + o4.results.length;
      const afterAll = nm.getEarliestWaitTime(2.0);
      return { freezeTime, totalResults, afterAll };
    `,
    );
    expect(result.freezeTime).toBe(2.0);
    expect(result.totalResults).toBe(4);
    expect(result.afterAll).toBe(null);
  });

  test('chord: sequential notes outside window are NOT grouped', async ({ page }) => {
    await page.goto('/');
    const song = makeSong([
      { time: 2.0, key: 'C3', duration: 0.25 },
      { time: 2.5, key: 'E3', duration: 0.25 },
    ]);
    const result = await evaluateWithNoteManager(
      page,
      song,
      `
      nm.update(1.5, H); nm.update(2.0, H);
      const freezeTime = nm.getEarliestWaitTime(2.0);
      const o = nm.checkLearningHit(2.0, NOTE_TO_LANE.get('C3'));
      const afterPress = nm.getEarliestWaitTime(2.0);
      return { freezeTime, committed: o.results.length, afterPress };
    `,
    );
    expect(result.freezeTime).toBe(2.0);
    expect(result.committed).toBe(1);
    expect(result.afterPress).toBe(null);
  });

  test('single note commits immediately (no buffering delay)', async ({ page }) => {
    await page.goto('/');
    const song = makeSong([{ time: 2.0, key: 'C3', duration: 0.25 }]);
    const result = await evaluateWithNoteManager(
      page,
      song,
      `
      nm.update(1.5, H); nm.update(2.0, H);
      nm.getEarliestWaitTime(2.0);
      const o = nm.checkLearningHit(2.0, NOTE_TO_LANE.get('C3'));
      return { committed: o.results.length, hit: nm.notes[0].hit };
    `,
    );
    expect(result.committed).toBe(1);
    expect(result.hit).toBe(true);
  });

  test('pressing a non-chord note while frozen does not resolve it', async ({ page }) => {
    await page.goto('/');
    const song = makeSong([
      { time: 2.0, key: 'C3', duration: 0.25 },
      { time: 2.1, key: 'E3', duration: 0.25 },
    ]);
    const result = await evaluateWithNoteManager(
      page,
      song,
      `
      nm.update(1.5, H); nm.update(2.0, H);
      nm.update(2.0, H);
      nm.learningMode = true;
      nm.getEarliestWaitTime(2.0);
      const secondNote = NOTE_TO_LANE.get('E3');
      const o = nm.checkLearningHit(2.0, secondNote);
      return {
        results: o.results.length,
        wrong: o.wrong,
        firstHit: nm.notes[0].hit,
        secondHit: nm.notes[1].hit,
      };
    `,
    );
    expect(result.results).toBe(0);
    expect(result.wrong).toBe(true);
    expect(result.firstHit).toBe(false);
    expect(result.secondHit).toBe(false);
  });

  test('wrong key press in learn mode resets combo and marks wrong note', async ({ page }) => {
    await page.goto('/');
    const song = makeSong([{ time: 2.0, key: 'C3', duration: 0.25 }]);
    const result = await evaluateWithNoteManager(
      page,
      song,
      `
      nm.update(1.5, H); nm.update(2.0, H);
      nm.learningMode = true;
      nm.getEarliestWaitTime(2.0);
      nm.scoring.combo = 5;
      const wrongLane = NOTE_TO_LANE.get('E3');
      const o = nm.checkLearningHit(2.0, wrongLane);
      return {
        wrong: o.wrong,
        combo: nm.scoring.combo,
        wrongNotes: nm.scoring.wrongNotes,
      };
    `,
    );
    expect(result.wrong).toBe(true);
    expect(result.combo).toBe(0);
    expect(result.wrongNotes).toBe(1);
  });

  test('learn mode keeps only the latest wrong chord until the next seek', async ({ page }) => {
    await page.goto('/');
    const song = makeSong([{ time: 2.0, key: 'C3', duration: 0.25 }]);
    const result = await evaluateWithNoteManager(
      page,
      song,
      `
      nm.learningMode = true;
      nm.update(1.5, H); nm.update(2.0, H);
      nm.getEarliestWaitTime(2.0);
      const d = nm.checkLearningHit(2.0, NOTE_TO_LANE.get('D3'));
      nm.recordPlayedNote('D3', 2.0, !d.wrong, 1000);
      const e = nm.checkLearningHit(2.0, NOTE_TO_LANE.get('E3'));
      nm.recordPlayedNote('E3', 2.0, !e.wrong, 1300);
      const beforeSeek = nm.playedNotes.map((note) => ({ key: note.key, correct: note.correct }));
      nm.update(2.4, H);
      const afterExpiry = nm.playedNotes.length;
      nm.resetFromTime(2.0);
      return { dWrong: d.wrong, eWrong: e.wrong, beforeSeek, afterExpiry, afterSeek: nm.playedNotes.length };
    `,
    );

    expect(result.dWrong).toBe(true);
    expect(result.eWrong).toBe(true);
    expect(result.beforeSeek).toEqual([{ key: 'E3', correct: false }]);
    expect(result.afterExpiry).toBe(1);
    expect(result.afterSeek).toBe(0);
  });

  test('non-selected, non-background notes (phantoms) do not block chord in learn mode', async ({
    page,
  }) => {
    await page.goto('/');
    const song = {
      title: 'Phantom',
      artist: 'Test',
      bpm: 120,
      difficulty: 'easy',
      notes: [
        { time: 2.0, key: 'C3', duration: 0.25, track: 0 },
        { time: 2.0, key: 'E3', duration: 0.25, track: 1 },
      ],
      tracks: [
        { index: 0, name: 'Lead', noteCount: 1 },
        { index: 1, name: 'Bg', noteCount: 1 },
      ],
      selectedTrackIndices: [0],
      backgroundTracks: [],
    };
    const result = await evaluateWithNoteManager(
      page,
      song,
      `
      nm.learningMode = true;
      nm.update(1.5, H); nm.update(2.0, H);
      const freezeTime = nm.getEarliestWaitTime(2.0);
      const lane = k => NOTE_TO_LANE.get(k);
      const chordLanes = [...nm._learningChordLanes];
      const c3Lane = lane('C3');
      const e3Lane = lane('E3');
      const o = nm.checkLearningHit(2.0, c3Lane);
      const afterHit = nm.getEarliestWaitTime(2.0);
      return { freezeTime, chordLanes, c3Lane, e3Lane, committed: o.results.length, afterHit, selectedHit: nm.notes[0].hit };
    `,
    );
    expect(result.freezeTime).toBe(2.0);
    expect(result.chordLanes).toEqual([result.c3Lane]);
    expect(result.chordLanes).not.toContain(result.e3Lane);
    expect(result.committed).toBe(1);
    expect(result.selectedHit).toBe(true);
    expect(result.afterHit).toBe(null);
  });
});

// -- freeze resume tests -----------------------------------------------------

test.describe('Standard notation scheduling', () => {
  test('a key press starts one live voice after cancelling its virtual voice', async ({ page }) => {
    const song = makeSong([{ time: 1.0, key: 'C3', duration: 0.25 }]);
    await bootGame(page, song);
    const result = await page.evaluate(() => {
      const game = (window as any)._testGame;
      game.setStandardNotation(true);
      game.currentTime = 1.0;
      game.noteManager.update(1.0, game.renderer.height);
      const note = game.noteManager.notes[0];
      const virtualId = `auto_${note.track}_${note.time}_${note.key}`;
      const calls: Array<{ id?: string; method: string }> = [];
      const originalNoteOn = game._synth.noteOn.bind(game._synth);
      const originalNoteOff = game._synth.noteOff.bind(game._synth);
      game._synth.noteOn = (name: string, patch: unknown, id?: string, midi?: number, when?: number) => {
        calls.push({ method: 'on', id });
        originalNoteOn(name, patch, id, midi, when);
      };
      game._synth.noteOff = (id: string) => {
        calls.push({ method: 'off', id });
        originalNoteOff(id);
      };
      game._synth.noteOn(note.key, game._patchForNote(note.program, note.channel), virtualId);
      game._handleNoteOn('C3', 'test', 100);
      return { calls, virtualId };
    });

    expect(result.calls).toEqual([
      { method: 'on', id: result.virtualId },
      { method: 'off', id: result.virtualId },
      { method: 'on' },
    ]);
  });

  test('correct presses retain their matched duration, including partial chords', async ({ page }) => {
    const song = makeSong([
      { time: 2.0, key: 'C3', duration: 0.75 },
      { time: 2.0, key: 'E3', duration: 0.25 },
    ]);
    await bootGame(page, song);
    const result = await page.evaluate(() => {
      const game = (window as any)._testGame;
      game.setStandardNotation(true);
      game.learningMode = true;
      game.noteManager.learningMode = true;
      game.noteManager.update(2.0, game.renderer.height);
      game.currentTime = 2.0;
      game.noteManager.getEarliestWaitTime(2.0);
      game._handleNoteOn('C3', 'test', 100);
      const played = game.noteManager.playedNotes;
      game.backToMenu();
      return played;
    });

    expect(result).toHaveLength(1);
    expect(result[0].correct).toBe(true);
    expect(result[0].duration).toBe(0.75);
  });

  test('committing the last key of a learn-mode chord keeps each note duration', async ({
    page,
  }) => {
    const song = makeSong([
      { time: 2.0, key: 'C3', duration: 0.75 },
      { time: 2.0, key: 'E3', duration: 0.25 },
    ]);
    await bootGame(page, song);
    const result = await page.evaluate(() => {
      const game = (window as any)._testGame;
      game.setStandardNotation(true);
      game.learningMode = true;
      game.noteManager.learningMode = true;
      game.noteManager.update(2.0, game.renderer.height);
      game.currentTime = 2.0;
      game.noteManager.getEarliestWaitTime(2.0);
      game._handleNoteOn('C3', 'test', 100);
      game._handleNoteOn('E3', 'test', 100);
      const played = game.noteManager.playedNotes.map(
        (note: { key: string; duration?: number }) => ({
          key: note.key,
          duration: note.duration,
        }),
      );
      game.backToMenu();
      return played;
    });

    expect(result).toEqual([
      { key: 'C3', duration: 0.75 },
      { key: 'E3', duration: 0.25 },
    ]);
  });

  test('an early press records the played overlay at the matched note time', async ({ page }) => {
    const song = makeSong([{ time: 2.0, key: 'C4', duration: 0.5 }]);
    await bootGame(page, song);
    const result = await page.evaluate(() => {
      const game = (window as any)._testGame;
      game.setStandardNotation(true);
      game.learningMode = true;
      game.noteManager.learningMode = true;
      game.currentTime = 1.9;
      game.noteManager.update(1.9, game.renderer.height);
      game.noteManager.getEarliestWaitTime(1.9);
      game._handleNoteOn('D3', 'test', 100);
      game._handleNoteOn('C4', 'test', 100);
      const played = game.noteManager.playedNotes.map(
        (note: { key: string; time: number; correct: boolean }) => ({
          key: note.key,
          time: note.time,
          correct: note.correct,
        }),
      );
      game.backToMenu();
      return played;
    });

    expect(result).toEqual([{ key: 'C4', time: 2.0, correct: true }]);
  });

  test('octave-agnostic play records the matched chord notes in played overlays', async ({
    page,
  }) => {
    const song = makeSong([
      { time: 2.0, key: 'C3', duration: 0.75 },
      { time: 2.0, key: 'E3', duration: 0.25 },
    ]);
    await bootGame(page, song);
    const result = await page.evaluate(() => {
      const game = (window as any)._testGame;
      game.setStandardNotation(true);
      game.octaveAgnostic = true;
      game.learningMode = true;
      game.noteManager.learningMode = true;
      game.currentTime = 2.0;
      game.noteManager.update(2.0, game.renderer.height);
      game.noteManager.getEarliestWaitTime(2.0);
      game._handleNoteOn('C4', 'test', 100);
      game._handleNoteOn('E4', 'test', 100);
      const played = game.noteManager.playedNotes.map(
        (note: { key: string; time: number; duration?: number; correct: boolean }) => ({
          key: note.key,
          time: note.time,
          duration: note.duration,
          correct: note.correct,
        }),
      );
      game.renderer.drawSheetMusic(
        game.noteManager.trebleNotes,
        game.noteManager.bassNotes,
        2.0,
        game.noteManager.getSongDuration(),
        undefined,
        { start: 0, end: 3 },
        120,
        undefined,
        game.noteManager.playedNotes,
      );
      const positions = game.noteManager.notes.map(
        (original: { key: string; time: number }, index: number) => ({
          originalY: game.renderer.notePixelPosition(original)?.y,
          playedY: game.renderer.notePixelPosition(game.noteManager.playedNotes[index])?.y,
        }),
      );
      game.backToMenu();
      return { played, positions };
    });

    expect(result.played).toEqual([
      { key: 'C3', time: 2.0, duration: 0.75, correct: true },
      { key: 'E3', time: 2.0, duration: 0.25, correct: true },
    ]);
    for (const position of result.positions) {
      expect(position.originalY).not.toBeNull();
      expect(position.playedY).toBe(position.originalY);
    }
  });

  test('a played note does not fire again from the pre-scheduled voice', async ({ page }) => {
    const song = makeSong([{ time: 1.0, key: 'C3', duration: 0.25 }]);
    await bootGame(page, song);
    const result = await page.evaluate(() => {
      const game = (window as any)._testGame;
      game.setStandardNotation(true);
      game.noteManager.update(0.8, game.renderer.height);
      game.currentTime = 1.0;
      const note = game.noteManager.notes[0];
      const id = `auto_${note.track}_${note.time}_${note.key}`;
      game._autoScheduler.enqueue({
        id,
        noteName: note.key,
        patch: game._patchForNote(note.program, note.channel),
        when: game._synth.now() + 1,
        durationMs: 250,
      });
      const before = game._autoScheduler.pending;
      game._handleNoteOn('C3', 'test', 100);
      const remainsQueued = game._autoScheduler._queue.some((entry: { id: string }) => entry.id === id);
      game.backToMenu();
      return { before, remainsQueued, played: game.noteManager.playedNotes.length };
    });

    expect(result.before).toBeGreaterThanOrEqual(1);
    expect(result.remainsQueued).toBe(false);
    expect(result.played).toBe(1);
  });
});

test.describe('Learning Mode - freeze resume', () => {
  test('waiting several seconds before pressing does not jump game time forward', async ({
    page,
  }) => {
    test.setTimeout(15000);
    const songJson = JSON.stringify(
      makeSong(
        [
          { time: 0.5, key: 'C3', duration: 0.25 },
          { time: 5.0, key: 'E3', duration: 0.25 },
        ],
        'FreezeResume',
      ),
    );

    await page.goto('/');

    const result = (await page.evaluate(
      buildFreezeResumeScript(
        songJson,
        `
      await new Promise(r => setTimeout(r, 1500));
      game._handleNoteOn('C3', 'test');
      await new Promise(r => setTimeout(r, 250));
      return {
        currentTime: game.currentTime,
        firstHit: game.noteManager.notes[0].hit,
        secondFailing: game.noteManager.notes[1].failing,
        secondMissed: game.noteManager.notes[1].missed,
      };
    `,
      ),
    )) as {
      frozenTime: number;
      currentTime: number;
      firstHit: boolean;
      secondFailing: boolean;
      secondMissed: boolean;
    };

    expect(result.frozenTime).toBeCloseTo(0.5, 1);
    expect(result.firstHit).toBe(true);
    expect(result.secondFailing).toBe(false);
    expect(result.secondMissed).toBe(false);
    expect(result.currentTime - result.frozenTime).toBeLessThan(0.5);
  });

  test('strummed chord: pressing notes one-at-a-time with delay commits each sequentially', async ({
    page,
  }) => {
    test.setTimeout(15000);
    const songJson = JSON.stringify(
      makeSong(
        [
          { time: 0.5, key: 'C2', duration: 0.25 },
          { time: 0.52, key: 'E2', duration: 0.25 },
          { time: 0.54, key: 'G2', duration: 0.25 },
          { time: 0.56, key: 'C5', duration: 0.25 },
          { time: 5.0, key: 'E3', duration: 0.25 },
        ],
        'StrummedChord',
      ),
    );

    await page.goto('/');

    const result = (await page.evaluate(
      buildFreezeResumeScript(
        songJson,
        `
      game._handleNoteOn('C2', 'test');
      await new Promise(r => setTimeout(r, 300));
      const afterOne = {
        currentTime: game.currentTime,
        anyHit: game.noteManager.notes.slice(0, 4).some(n => n.hit),
      };
      game._handleNoteOn('E2', 'test');
      game._handleNoteOn('G2', 'test');
      game._handleNoteOn('C5', 'test');
      await new Promise(r => setTimeout(r, 300));
      const afterRest = {
        currentTime: game.currentTime,
        allHit: [0, 1, 2, 3].every(i => game.noteManager.notes[i].hit),
      };
      return { afterOne, afterRest };
    `,
      ),
    )) as {
      frozenTime: number;
      afterOne: { currentTime: number; anyHit: boolean };
      afterRest: { currentTime: number; allHit: boolean };
    };

    expect(result.frozenTime).toBeCloseTo(0.5, 1);
    expect(result.afterOne.anyHit).toBe(true);
    expect(result.afterOne.currentTime).toBeGreaterThan(result.frozenTime);
    expect(result.afterRest.allHit).toBe(true);
    expect(result.afterRest.currentTime).toBeGreaterThan(result.frozenTime);
  });

  test('strummed chord: pressing all notes simultaneously resumes', async ({ page }) => {
    test.setTimeout(15000);
    const songJson = JSON.stringify(
      makeSong(
        [
          { time: 0.5, key: 'C2', duration: 0.25 },
          { time: 0.52, key: 'E2', duration: 0.25 },
          { time: 0.54, key: 'G2', duration: 0.25 },
          { time: 0.56, key: 'C5', duration: 0.25 },
          { time: 5.0, key: 'E3', duration: 0.25 },
        ],
        'StrummedChordSim',
      ),
    );

    await page.goto('/');

    const result = (await page.evaluate(
      buildFreezeResumeScript(
        songJson,
        `
      game._handleNoteOn('C2', 't1');
      game._handleNoteOn('E2', 't2');
      game._handleNoteOn('G2', 't3');
      game._handleNoteOn('C5', 't4');
      await new Promise(r => setTimeout(r, 300));
      return {
        currentTime: game.currentTime,
        allHit: [0, 1, 2, 3].every(i => game.noteManager.notes[i].hit),
        nextFailing: game.noteManager.notes[4].failing,
      };
    `,
      ),
    )) as { frozenTime: number; currentTime: number; allHit: boolean; nextFailing: boolean };

    expect(result.frozenTime).toBeCloseTo(0.5, 1);
    expect(result.allHit).toBe(true);
    expect(result.nextFailing).toBe(false);
    expect(result.currentTime).toBeGreaterThan(result.frozenTime);
  });
});

// -- wrong-key feedback -------------------------------------------------------

// The incorrect-press feedback: in learn mode the wrongly pressed piano key
// lights up red and fades; in play mode nothing flashes. Dropped holds flash
// the dropped key too, and stay recoverable by re-pressing. The flash's pixel
// rendering is asserted in piano-press.spec.ts; these tests cover the game
// wiring through real keyboard input and the visible feedback layer.

test.describe('Learning Mode - wrong-key feedback', () => {
  test('wrong press in learn mode flashes the key, shows Wrong, then fades', async ({ page }) => {
    await bootGame(
      page,
      makeSong(
        [
          { time: 0.5, key: 'C3', duration: 0.25 },
          { time: 5.0, key: 'E3', duration: 0.25 },
        ],
        'WrongFlash',
      ),
      { learningMode: true },
    );

    // The first note arrives and freezes the game before the wrong press.
    await page.waitForTimeout(1000);
    await page.keyboard.down('s'); // D3 — not in the song

    const wrongLane = NOTE_TO_LANE.get('D3');
    await expect.poll(() => wrongFlashLanes(page), { timeout: 2000 }).toContain(wrongLane);
    await expect(page.locator('#hit-feedback')).toHaveText('Wrong');

    await page.keyboard.up('s');
    // The flash fades over ~500 ms and is pruned; feedback hides after 300 ms.
    await expect.poll(() => wrongFlashLanes(page), { timeout: 2000 }).toEqual([]);
    await expect(page.locator('#hit-feedback')).not.toHaveClass(/show/, { timeout: 2000 });
  });

  test('dropped hold in learn mode flashes the key and stays recoverable', async ({ page }) => {
    await bootGame(
      page,
      makeSong(
        [
          { time: 0.5, key: 'C3', duration: 2.0 },
          { time: 5.0, key: 'E3', duration: 0.25 },
        ],
        'DropFlash',
      ),
      { learningMode: true },
    );

    // Note state, polled instead of fixed wall-clock offsets so slow CI
    // environments stay deterministic.
    const noteState = () =>
      page.evaluate(() => {
        const g = (window as any)._testGame;
        const n = g.noteManager.notes[0];
        return { holding: n.holding, failing: n.failing, resolved: n.resolved };
      });

    // Wait for the hold note to arrive and freeze, then engage it.
    await expect
      .poll(() => page.evaluate(() => (window as any)._testGame._learningFrozen), { timeout: 5000 })
      .toBe(true);
    await page.keyboard.down('a'); // C3
    await expect.poll(noteState, { timeout: 5000 }).toMatchObject({ holding: true });
    await page.waitForTimeout(250);
    await page.keyboard.up('a'); // release far before the note ends → drop
    await expect.poll(noteState, { timeout: 5000 }).toMatchObject({ failing: true });

    const c3Lane = NOTE_TO_LANE.get('C3');
    await expect.poll(() => wrongFlashLanes(page), { timeout: 2000 }).toContain(c3Lane);

    // Re-press and hold past the note's end: the note recovers and resolves.
    await page.keyboard.down('a');
    await expect
      .poll(noteState, { timeout: 5000 })
      .toMatchObject({ holding: true, failing: false });
    await page.waitForTimeout(2200);
    await page.keyboard.up('a');
    await expect.poll(noteState, { timeout: 5000 }).toMatchObject({ resolved: true });
    await expect(page.locator('#hit-feedback')).toHaveText(/[0-9+]+ (Good!|Great|Perfect)/, {
      timeout: 3000,
    });
  });

  test('wrong press in play mode shows Wrong but does not flash the key', async ({ page }) => {
    await bootGame(
      page,
      makeSong(
        [
          { time: 0.5, key: 'C3', duration: 0.25 },
          { time: 5.0, key: 'E3', duration: 0.25 },
        ],
        'PlayNoFlash',
      ),
    );

    await page.waitForTimeout(500);
    await page.keyboard.down('s'); // D3 — not in the song
    await expect(page.locator('#hit-feedback')).toHaveText('Wrong');
    expect(await wrongFlashLanes(page)).toEqual([]);
    await page.keyboard.up('s');
  });
});
