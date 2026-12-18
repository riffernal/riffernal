import { NOTE_NAMES } from '../../frontend/src/utils/notes.js';

/** One playable note as an independent MIDI reader sees it. `midi` is the
 *  number of the displayed key (after the game's in-range transposition), so
 *  it can be fed straight into the game's input path. */
export interface MidiFileNote {
  time: number;
  key: string;
  midi: number;
  duration: number;
  track: number;
  keySignature: number;
  beatsPerMeasure: number;
}

export interface MidiFileTrack {
  index: number;
  name: string;
  noteCount: number;
}

export interface MidiFileSong {
  notes: MidiFileNote[];
  tracks: MidiFileTrack[];
}

interface TempoEvent {
  tick: number;
  usPerQuarter: number;
}

interface RawNoteEvent {
  tick: number;
  on: boolean;
  midi: number;
}

interface KeySignatureEvent {
  tick: number;
  sf: number;
}

interface TimeSignatureEvent {
  tick: number;
  beatsPerMeasure: number;
}

const NOTE_OFFSETS: Record<string, number> = {
  C: 0,
  'C#': 1,
  D: 2,
  'D#': 3,
  E: 4,
  F: 5,
  'F#': 6,
  G: 7,
  'G#': 8,
  A: 9,
  'A#': 10,
  B: 11,
};

const LOWEST_MIDI = keyToMidi('A0');
const HIGHEST_MIDI = keyToMidi('C8');

function keyToMidi(key: string): number {
  const match = key.match(/^([A-G]#?)(-?\d)$/);

  if (!match) throw new Error(`Invalid note key: ${key}`);

  return NOTE_OFFSETS[match[1]] + (Number(match[2]) + 1) * 12;
}

function midiToKey(midi: number): string {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  return `${names[midi % 12]}${Math.floor(midi / 12) - 1}`;
}

/** The key the game would display for a raw MIDI number: in-range notes keep
 *  their pitch, out-of-range ones are shifted by whole octaves. */
function playableKey(midi: number): string | null {
  let key = midiToKey(midi);

  if (NOTE_NAMES.includes(key)) return key;

  if (midi < LOWEST_MIDI) {
    key = midiToKey(midi + Math.ceil((LOWEST_MIDI - midi) / 12) * 12);
  } else if (midi > HIGHEST_MIDI) {
    key = midiToKey(midi - Math.ceil((midi - HIGHEST_MIDI) / 12) * 12);
  }

  return NOTE_NAMES.includes(key) ? key : null;
}

class ByteReader {
  pos = 0;
  private _data: Uint8Array;

  constructor(data: Uint8Array) {
    this._data = data;
  }

  byte(): number {
    return this._data[this.pos++];
  }

  uint16(): number {
    return (this.byte() << 8) | this.byte();
  }

  uint32(): number {
    return (this.byte() << 24) | (this.byte() << 16) | (this.byte() << 8) | this.byte();
  }

  varLen(): number {
    let value = 0;

    for (let i = 0; i < 4; i++) {
      const b = this.byte();
      value = (value << 7) | (b & 0x7f);

      if (!(b & 0x80)) break;
    }

    return value;
  }

  ascii(length: number): string {
    let text = '';

    for (let i = 0; i < length; i++) text += String.fromCharCode(this.byte());

    return text;
  }
}

function ticksToSeconds(tick: number, tempoMap: TempoEvent[], ticksPerQuarter: number): number {
  let seconds = 0;
  let segmentStart = 0;
  let usPerQuarter = 500000;

  for (const segment of tempoMap) {
    if (tick < segment.tick) break;

    if (segment.tick > segmentStart) {
      const deltaTicks = segment.tick - segmentStart;
      seconds += (deltaTicks / ticksPerQuarter) * (usPerQuarter / 1_000_000);
    }

    segmentStart = segment.tick;
    usPerQuarter = segment.usPerQuarter;
  }

  if (tick > segmentStart) {
    const deltaTicks = tick - segmentStart;
    seconds += (deltaTicks / ticksPerQuarter) * (usPerQuarter / 1_000_000);
  }

  return seconds;
}

/** Read a MIDI file and return its playable notes and playable tracks. This
 *  is deliberately independent from `frontend/src/utils/MidiParser.ts` so it
 *  can act as an oracle: the e2e suite compares the game's imported song
 *  against these notes and presses the very same keys. */
export function parseMidiFixture(buffer: Uint8Array): MidiFileSong {
  const reader = new ByteReader(buffer);

  if (reader.ascii(4) !== 'MThd') throw new Error('Not a valid MIDI file');

  const headerLength = reader.uint32();

  if (headerLength < 6) throw new Error('Invalid MIDI header length');

  const format = reader.uint16();
  const trackCount = reader.uint16();
  const division = reader.uint16();
  reader.pos = 8 + headerLength;

  if (format > 1) throw new Error('MIDI format 2 not supported');

  if (division & 0x8000) throw new Error('SMPTE time division not supported');

  const ticksPerQuarter = division & 0x7fff;
  const tempoEvents: TempoEvent[] = [];
  const keySignatureEvents: KeySignatureEvent[] = [];
  const timeSignatureEvents: TimeSignatureEvent[] = [];
  const trackNotes: RawNoteEvent[][] = [];
  const trackChannels: Set<number>[] = [];
  const trackNames: string[] = [];

  for (let t = 0; t < trackCount; t++) {
    if (reader.ascii(4) !== 'MTrk') throw new Error('Expected MTrk chunk');

    const trackLength = reader.uint32();
    const trackEnd = reader.pos + trackLength;
    const notes: RawNoteEvent[] = [];
    const channels = new Set<number>();
    let runningStatus = 0;
    let tick = 0;

    while (reader.pos < trackEnd) {
      tick += reader.varLen();

      let status = reader.byte();

      if (status < 0x80) {
        reader.pos--;
        status = runningStatus;
      } else if ((status & 0xf0) !== 0xf0) {
        runningStatus = status;
      }

      if (status === 0xff) {
        const type = reader.byte();
        const length = reader.varLen();
        const dataStart = reader.pos;

        if (type === 0x51 && length >= 3) {
          const usPerQuarter = (reader.byte() << 16) | (reader.byte() << 8) | reader.byte();
          tempoEvents.push({ tick, usPerQuarter });
        } else if (type === 0x58 && length >= 2) {
          const numerator = reader.byte();
          const denominator = reader.byte();
          const beatsPerMeasure = numerator * (4 / 2 ** denominator);
          if (beatsPerMeasure > 0) {
            timeSignatureEvents.push({ tick, beatsPerMeasure });
          }
        } else if (type === 0x59 && length >= 2) {
          const rawSf = reader.byte();
          const sf = rawSf > 127 ? rawSf - 256 : rawSf;
          keySignatureEvents.push({ tick, sf: Math.max(-7, Math.min(7, sf)) });
        } else if (type === 0x03 && length > 0 && !trackNames[t]) {
          trackNames[t] = reader.ascii(length).trim();
        }

        reader.pos = dataStart + length;
      } else if (status === 0xf0 || status === 0xf7) {
        reader.pos += reader.varLen();
      } else {
        const type = status & 0xf0;
        const channel = status & 0x0f;

        if (type === 0x90 || type === 0x80) {
          const midi = reader.byte();
          const velocity = reader.byte();
          channels.add(channel);
          notes.push({ tick, on: type === 0x90 && velocity > 0, midi });
        } else if (type === 0xc0 || type === 0xd0) {
          reader.pos += 1;
        } else {
          reader.pos += 2;
        }
      }
    }

    reader.pos = trackEnd;
    trackNotes[t] = notes;
    trackChannels[t] = channels;
  }

  const tempoMap = [...tempoEvents].sort((a, b) => a.tick - b.tick);
  keySignatureEvents.sort((a, b) => a.tick - b.tick);
  timeSignatureEvents.sort((a, b) => a.tick - b.tick);

  const keySignatureAtTick = (tick: number): number => {
    let signature = 0;
    for (const event of keySignatureEvents) {
      if (event.tick > tick) break;
      signature = event.sf;
    }
    return signature;
  };

  const timeSignatureAtTick = (tick: number): number => {
    let beatsPerMeasure = 4;
    for (const event of timeSignatureEvents) {
      if (event.tick > tick) break;
      beatsPerMeasure = event.beatsPerMeasure;
    }
    return beatsPerMeasure;
  };
  const notesByTrack: MidiFileNote[][] = trackNotes.map(() => []);

  for (let t = 0; t < trackNotes.length; t++) {
    const pending = new Map<
      number,
      Array<{ time: number; key: string; keySignature: number; beatsPerMeasure: number }>
    >();

    for (const event of trackNotes[t]) {
      const time = ticksToSeconds(event.tick, tempoMap, ticksPerQuarter);
      const key = playableKey(event.midi);

      if (key === null) continue;

      if (event.on) {
        const queue = pending.get(event.midi) ?? [];
        queue.push({
          time,
          key,
          keySignature: keySignatureAtTick(event.tick),
          beatsPerMeasure: timeSignatureAtTick(event.tick),
        });
        pending.set(event.midi, queue);
      } else {
        const started = pending.get(event.midi)?.shift();

        if (!started) continue;

        notesByTrack[t].push({
          time: started.time,
          key: started.key,
          midi: keyToMidi(started.key),
          duration: Math.max(0.01, time - started.time),
          track: t,
          keySignature: started.keySignature,
          beatsPerMeasure: started.beatsPerMeasure,
        });
      }
    }

    for (const queue of pending.values()) {
      for (const started of queue) {
        notesByTrack[t].push({
          time: started.time,
          key: started.key,
          midi: keyToMidi(started.key),
          duration: 0.1,
          track: t,
          keySignature: started.keySignature,
          beatsPerMeasure: started.beatsPerMeasure,
        });
      }
    }
  }

  const playable: Array<{ original: number; name: string; noteCount: number }> = [];

  for (let t = 0; t < notesByTrack.length; t++) {
    if (notesByTrack[t].length === 0) continue;

    const isDrumTrack = trackChannels[t]?.size === 1 && trackChannels[t]?.has(9);
    playable.push({
      original: t,
      name: isDrumTrack ? 'Drums' : trackNames[t] || `Track ${t + 1}`,
      noteCount: notesByTrack[t].length,
    });
  }

  const originalToCompact = new Map<number, number>();
  const tracks: MidiFileTrack[] = playable.map((track, index) => {
    originalToCompact.set(track.original, index);

    return { index, name: track.name, noteCount: track.noteCount };
  });

  const notes: MidiFileNote[] = [];

  for (const [original, trackNotesList] of notesByTrack.entries()) {
    const compact = originalToCompact.get(original);

    if (compact === undefined) continue;

    for (const note of trackNotesList) notes.push({ ...note, track: compact });
  }

  notes.sort((a, b) => a.time - b.time);

  if (notes.length === 0) throw new Error('No playable notes found in MIDI file');

  return { notes, tracks };
}
