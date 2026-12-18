import { readFileSync, readdirSync } from 'node:fs';
import { PNG } from 'pngjs';
function nonBg(path: string, bg: 'white' | 'black') {
  const png = PNG.sync.read(readFileSync(path));
  let non = 0;
  for (let i = 0; i < png.data.length; i += 4) {
    const [r, g, b, a] = [png.data[i], png.data[i + 1], png.data[i + 2], png.data[i + 3]];
    if (a < 10) continue;
    const isBg = bg === 'white' ? r > 245 && g > 245 && b > 245 : r < 12 && g < 12 && b < 12;
    if (!isBg) non++;
  }
  return { w: png.width, h: png.height, non };
}
const ms = readdirSync('musescore').filter((f) => f.endsWith('.png')).sort();
let msBlank = 0, msMin = Infinity, msMinName = '';
for (const f of ms) {
  const s = nonBg(`musescore/${f}`, 'white');
  if (s.non === 0) msBlank++;
  if (s.non < msMin) { msMin = s.non; msMinName = f; }
}
const rf = readdirSync('riffernal').filter((f) => f.endsWith('.png')).sort();
let rfBlank = 0, rfMin = Infinity, rfMinName = '';
const dims = new Set<string>();
for (const f of rf) {
  const s = nonBg(`riffernal/${f}`, 'black');
  if (s.non === 0) rfBlank++;
  if (s.non < rfMin) { rfMin = s.non; rfMinName = f; }
  dims.add(`${s.w}x${s.h}`);
}
console.log(JSON.stringify({ musescorePages: ms.length, musescoreBlank: msBlank, musescoreMinNonBg: [msMinName, msMin], riffernalPages: rf.length, riffernalBlank: rfBlank, riffernalMinNonBg: [rfMinName, rfMin], riffernalDims: [...dims] }, null, 2));
