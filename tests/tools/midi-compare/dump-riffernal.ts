import { readFileSync } from 'node:fs';
import { parseMidi } from '../../../frontend/src/utils/MidiParser.ts';

const file = process.argv[2];
const buf = readFileSync(file);
const song = parseMidi(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), file);
console.log(JSON.stringify({ file, bpm: song.bpm, notes: song.notes, tracks: song.tracks }, null, 2));
