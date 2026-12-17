import { test, expect } from 'bun:test';
import {
  CLEF_TYPES,
  HandSide,
  NOTE_NAMES,
  clefForNote,
  getPianoKeyLayout,
  getVisibleRange,
  groupNotesByClef,
  snapRangeToWhiteKeys,
  staffPositionForNote,
  staffPositionForSheetKey,
} from '../../../../frontend/src/utils/notes.ts';

test('pitch staff assignment follows the grand-staff split', () => {
  expect(clefForNote({ key: 'B3', hand: HandSide.Right }, 'pitch')).toBe(CLEF_TYPES.BASS);
  expect(clefForNote({ key: 'C4', hand: HandSide.Left }, 'pitch')).toBe(CLEF_TYPES.TREBLE);
});

test('hand staff assignment preserves crossover ownership', () => {
  expect(clefForNote({ key: 'C4', hand: HandSide.Left }, 'hand')).toBe(CLEF_TYPES.BASS);
  expect(clefForNote({ key: 'B3', hand: HandSide.Right }, 'hand')).toBe(CLEF_TYPES.TREBLE);
});

test('staff positions use the selected clef', () => {
  expect(staffPositionForNote({ key: 'C4', hand: HandSide.Left }, 'hand')).toBe(10);
  expect(staffPositionForNote({ key: 'C4', hand: HandSide.Left }, 'pitch')).toBe(-2);
});

test('clef groups remain chronological after hand buckets are merged', () => {
  const notes = [
    { key: 'D#5', hand: HandSide.Right, time: 40.1438 },
    { key: 'F4', hand: HandSide.Right, time: 40.5 },
    { key: 'D4', hand: HandSide.Left, time: 40.1438 },
    { key: 'B3', hand: HandSide.Left, time: 39.9 },
  ];
  const grouped = groupNotesByClef(notes, 'pitch');

  expect(grouped.bass.map((note) => note.time)).toEqual([39.9]);
  expect(grouped.treble.map((note) => note.time)).toEqual([40.1438, 40.1438, 40.5]);
  expect(grouped.treble.slice(0, 2).map((note) => note.key).sort()).toEqual(['D#5', 'D4']);
});

test('snapRangeToWhiteKeys expands black-key boundaries to their white neighbors', () => {
  expect(snapRangeToWhiteKeys({ minNoteIdx: 16, maxNoteIdx: 73 })).toEqual({
    minNoteIdx: 15,
    maxNoteIdx: 74,
  });
});

test('snapRangeToWhiteKeys leaves white-key boundaries unchanged', () => {
  expect(snapRangeToWhiteKeys({ minNoteIdx: 15, maxNoteIdx: 74 })).toEqual({
    minNoteIdx: 15,
    maxNoteIdx: 74,
  });
});

test('snapRangeToWhiteKeys clamps at the piano extremes', () => {
  expect(snapRangeToWhiteKeys({ minNoteIdx: 1, maxNoteIdx: 87 })).toEqual({
    minNoteIdx: 0,
    maxNoteIdx: 87,
  });
});

test('snapRangeToWhiteKeys expands a single black key on both sides', () => {
  const range = snapRangeToWhiteKeys({ minNoteIdx: 16, maxNoteIdx: 16 });
  expect(NOTE_NAMES[range.minNoteIdx]).toBe('C2');
  expect(NOTE_NAMES[range.maxNoteIdx]).toBe('D2');
});

test('getVisibleRange snaps black-key extremes to white keys', () => {
  const range = getVisibleRange(['C#2', 'E4', 'A#6'])!;
  expect(NOTE_NAMES[range.minNoteIdx]).toBe('C2');
  expect(NOTE_NAMES[range.maxNoteIdx]).toBe('B6');
});

test('getVisibleRange returns an exact range for a single white note', () => {
  expect(getVisibleRange(['E4'])).toEqual({ minNoteIdx: 43, maxNoteIdx: 43 });
});

test('every note within a snapped range lays out fully on screen', () => {
  const width = 960;
  for (const noteNames of [['C#2', 'A#6'], ['A#0', 'G#7'], ['F#3'], ['A0', 'C8']]) {
    const range = getVisibleRange(noteNames)!;
    for (let lane = range.minNoteIdx; lane <= range.maxNoteIdx; lane++) {
      const { x, width: w } = getPianoKeyLayout(NOTE_NAMES[lane], width, range);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x + w).toBeLessThanOrEqual(width);
    }
  }
});

test('sheet spellings map to staff positions by letter', () => {
  expect(staffPositionForSheetKey('Bb4', CLEF_TYPES.TREBLE)).toBe(
    staffPositionForNote({ key: 'B4', hand: HandSide.Right }, 'pitch'),
  );
  expect(staffPositionForSheetKey('B4', CLEF_TYPES.TREBLE)).toBe(
    staffPositionForNote({ key: 'B4', hand: HandSide.Right }, 'pitch'),
  );
  expect(staffPositionForSheetKey('F#5', CLEF_TYPES.TREBLE)).toBe(
    staffPositionForNote({ key: 'F#5', hand: HandSide.Right }, 'pitch'),
  );
  expect(staffPositionForSheetKey('Gb3', CLEF_TYPES.BASS)).toBe(
    staffPositionForNote({ key: 'G3', hand: HandSide.Left }, 'pitch'),
  );
});

test('invalid sheet spellings have no staff position', () => {
  expect(staffPositionForSheetKey('H4', CLEF_TYPES.TREBLE)).toBeUndefined();
  expect(staffPositionForSheetKey('C', CLEF_TYPES.TREBLE)).toBeUndefined();
});
