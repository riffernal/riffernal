const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const;
const SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'] as const;
const FLAT_ORDER = ['B', 'E', 'A', 'D', 'G', 'C', 'F'] as const;
const SPELLING_LETTERS = ['F', 'C', 'G', 'D', 'A', 'E', 'B'] as const;
const NEAREST_WINDOW_OFFSET = 11;
const TPC_F = 13;

export type SheetAccidental =
  | 'sharp'
  | 'flat'
  | 'natural'
  | 'double-sharp'
  | 'double-flat';

export interface SpelledNote {
  /** Written note name, including the accidental when it is a sharp or flat. */
  key: string;
  accidental: SheetAccidental | null;
  letter: string;
  octave: number;
}

/** How many semitones the key signature applies to each natural letter. */
export function keySignatureAlterations(signature: number): Record<string, number> {
  const sf = Math.max(-7, Math.min(7, Math.trunc(signature)));
  const alterations: Record<string, number> = Object.fromEntries(
    LETTERS.map((letter) => [letter, 0]),
  );

  if (sf > 0) {
    for (let i = 0; i < sf; i++) alterations[SHARP_ORDER[i]] = 1;
  } else if (sf < 0) {
    for (let i = 0; i < -sf; i++) alterations[FLAT_ORDER[i]] = -1;
  }

  return alterations;
}

function accidentalFor(alteration: number, keyAlteration: number): SheetAccidental | null {
  if (alteration === keyAlteration) return null;
  if (alteration === 0) return 'natural';
  if (alteration === 1) return 'sharp';
  if (alteration === -1) return 'flat';
  return alteration > 1 ? 'double-sharp' : 'double-flat';
}

/** Spell a MIDI pitch the way a score does in the active key signature:
 *  prefer the key's diatonic names and the nearest common chromatic spelling
 *  (MuseScore's nearest MIDI-import rule). */
export function spellMidiNote(midi: number, keySignature = 0): SpelledNote {
  const sf = Math.max(-7, Math.min(7, Math.trunc(keySignature)));
  const alterations = keySignatureAlterations(sf);
  const window = NEAREST_WINDOW_OFFSET + sf;
  const tpc = ((((midi * 7 + 26 - window) % 12) + 12) % 12) + window;
  const letter = SPELLING_LETTERS[(((tpc - TPC_F) % 7) + 7) % 7];
  const alteration = Math.floor((tpc - TPC_F) / 7);
  const accidental = accidentalFor(alteration, alterations[letter]);
  const octave = Math.floor((midi - alteration) / 12) - 1;
  const suffix = alteration > 0 ? '#'.repeat(alteration) : 'b'.repeat(-alteration);

  return {
    key: `${letter}${suffix}${octave}`,
    accidental,
    letter,
    octave,
  };
}
