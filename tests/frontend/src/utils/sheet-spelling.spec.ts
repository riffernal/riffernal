import { expect, test } from 'bun:test';
import {
  keySignatureAlterations,
  spellMidiNote,
} from '../../../../frontend/src/utils/sheetSpelling.ts';

test('spells natural keys with sharps', () => {
  expect(spellMidiNote(60, 0)).toMatchObject({ key: 'C4', accidental: null });
  expect(spellMidiNote(61, 0)).toMatchObject({ key: 'C#4', accidental: 'sharp' });
  expect(spellMidiNote(66, 0)).toMatchObject({ key: 'F#4', accidental: 'sharp' });
});

test('spells flat keys with diatonic flats, naturals and nearest sharps', () => {
  expect(spellMidiNote(65, -1)).toMatchObject({ key: 'F4', accidental: null });
  expect(spellMidiNote(70, -1)).toMatchObject({ key: 'Bb4', accidental: null });
  expect(spellMidiNote(71, -1)).toMatchObject({ key: 'B4', accidental: 'natural' });
  expect(spellMidiNote(68, -1)).toMatchObject({ key: 'Ab4', accidental: 'flat' });
  expect(spellMidiNote(66, -1)).toMatchObject({ key: 'F#4', accidental: 'sharp' });
  expect(spellMidiNote(63, -1)).toMatchObject({ key: 'Eb4', accidental: 'flat' });
});

test('spells sharp keys with their key-signature names', () => {
  expect(spellMidiNote(66, 5)).toMatchObject({ key: 'F#4', accidental: null });
  expect(spellMidiNote(70, 5)).toMatchObject({ key: 'A#4', accidental: null });
  expect(spellMidiNote(61, 5)).toMatchObject({ key: 'C#4', accidental: null });
  expect(spellMidiNote(64, 5)).toMatchObject({ key: 'E4', accidental: null });
});

test('spells enharmonic leading tones in seven-sharp keys', () => {
  expect(spellMidiNote(60, 7)).toMatchObject({ key: 'B#3', accidental: null });
  expect(spellMidiNote(65, 7)).toMatchObject({ key: 'E#4', accidental: null });
  expect(spellMidiNote(59, 7)).toMatchObject({ key: 'B3', accidental: 'natural' });
});

test('spells two-flat keys without unnecessary accidentals', () => {
  expect(spellMidiNote(70, -2)).toMatchObject({ key: 'Bb4', accidental: null });
  expect(spellMidiNote(63, -2)).toMatchObject({ key: 'Eb4', accidental: null });
  expect(spellMidiNote(61, -2)).toMatchObject({ key: 'Db4', accidental: 'flat' });
  expect(spellMidiNote(66, -2)).toMatchObject({ key: 'F#4', accidental: 'sharp' });
});

test('spells chromatic notes with double accidentals in extreme keys', () => {
  expect(spellMidiNote(67, 6)).toMatchObject({ key: 'F##4', accidental: 'double-sharp' });
  expect(spellMidiNote(69, -6)).toMatchObject({ key: 'Bbb4', accidental: 'double-flat' });
  expect(spellMidiNote(62, -7)).toMatchObject({ key: 'Ebb4', accidental: 'double-flat' });
});

test('key signature alterations follow the sharp and flat orders', () => {
  expect(keySignatureAlterations(3)).toMatchObject({ F: 1, C: 1, G: 1, D: 0 });
  expect(keySignatureAlterations(-3)).toMatchObject({ B: -1, E: -1, A: -1, D: 0 });
  expect(keySignatureAlterations(99)).toMatchObject({ B: 1 });
  expect(keySignatureAlterations(-99)).toMatchObject({ F: -1 });
});
