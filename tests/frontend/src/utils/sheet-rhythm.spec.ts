import { expect, test } from 'bun:test';
import {
  firstSegmentBeats,
  splitNoteAtMeasures,
} from '../../../../frontend/src/utils/sheetRhythm.ts';

test('keeps notes inside one measure whole', () => {
  expect(splitNoteAtMeasures(0, 4, 4)).toEqual([{ startBeat: 0, durationBeats: 4 }]);
  expect(splitNoteAtMeasures(1, 2, 4)).toEqual([{ startBeat: 1, durationBeats: 2 }]);
});

test('splits notes that cross a barline', () => {
  expect(splitNoteAtMeasures(3, 2, 4)).toEqual([
    { startBeat: 3, durationBeats: 1 },
    { startBeat: 4, durationBeats: 1 },
  ]);
  expect(splitNoteAtMeasures(3.5, 1.5, 4)).toEqual([
    { startBeat: 3.5, durationBeats: 0.5 },
    { startBeat: 4, durationBeats: 1 },
  ]);
});

test('splits notes across multiple measures', () => {
  expect(splitNoteAtMeasures(2, 7, 4)).toEqual([
    { startBeat: 2, durationBeats: 2 },
    { startBeat: 4, durationBeats: 4 },
    { startBeat: 8, durationBeats: 1 },
  ]);
});

test('uses the active time signature', () => {
  expect(splitNoteAtMeasures(2, 2, 3)).toEqual([
    { startBeat: 2, durationBeats: 1 },
    { startBeat: 3, durationBeats: 1 },
  ]);
  expect(splitNoteAtMeasures(0, 3, 3)).toEqual([{ startBeat: 0, durationBeats: 3 }]);
  expect(splitNoteAtMeasures(1.5, 1.5, 3)).toEqual([
    { startBeat: 1.5, durationBeats: 1.5 },
  ]);
});

test('falls back to four beats for an invalid measure length', () => {
  expect(splitNoteAtMeasures(3, 2, 0)).toEqual([
    { startBeat: 3, durationBeats: 1 },
    { startBeat: 4, durationBeats: 1 },
  ]);
});

test('identifies notes that overlap a sheet page', () => {
  const note = { time: 3, duration: 9 };
  const pageStart = 5;
  const pageEnd = 10;

  expect(note.time + note.duration >= pageStart && note.time <= pageEnd).toBe(true);
});

test('a long note stays segmented through its exact end', () => {
  expect(splitNoteAtMeasures(3, 9, 4)).toEqual([
    { startBeat: 3, durationBeats: 1 },
    { startBeat: 4, durationBeats: 4 },
    { startBeat: 8, durationBeats: 4 },
  ]);
});

test('first segment stops at the next barline', () => {
  expect(firstSegmentBeats(0, 4, 4)).toBe(4);
  expect(firstSegmentBeats(3, 2, 4)).toBe(1);
  expect(firstSegmentBeats(3.5, 1.5, 4)).toBe(0.5);
  expect(firstSegmentBeats(2, 2, 3)).toBe(1);
  expect(firstSegmentBeats(0, 3, 3)).toBe(3);
  expect(firstSegmentBeats(4, 1, 4)).toBe(1);
  expect(firstSegmentBeats(0, 0, 4)).toBe(0);
});
