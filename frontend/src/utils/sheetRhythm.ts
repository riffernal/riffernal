export interface NoteSegment {
  startBeat: number;
  durationBeats: number;
}

const EPSILON = 1e-6;

/** Split a sounding note at measure boundaries so long notes can be drawn as
 *  tied note values instead of one unreadable value. */
/** Duration of the part of a note that falls before the next barline. */
export function firstSegmentBeats(
  startBeat: number,
  durationBeats: number,
  beatsPerMeasure = 4,
): number {
  const measure = beatsPerMeasure > 0 ? beatsPerMeasure : 4;
  const duration = Math.max(0, durationBeats);
  if (duration <= EPSILON) return 0;
  const boundary = (Math.floor(startBeat / measure + EPSILON) + 1) * measure;
  return Math.min(duration, boundary - startBeat);
}

export function splitNoteAtMeasures(
  startBeat: number,
  durationBeats: number,
  beatsPerMeasure = 4,
): NoteSegment[] {
  const measure = beatsPerMeasure > 0 ? beatsPerMeasure : 4;
  const endBeat = startBeat + Math.max(0, durationBeats);
  const segments: NoteSegment[] = [];
  let cursor = startBeat;

  while (cursor < endBeat - EPSILON) {
    const measureIndex = Math.floor(cursor / measure + EPSILON);
    const boundary = (measureIndex + 1) * measure;
    const segmentEnd = Math.min(endBeat, boundary);
    if (segmentEnd - cursor > EPSILON) {
      segments.push({ startBeat: cursor, durationBeats: segmentEnd - cursor });
    }
    cursor = segmentEnd;
  }

  return segments;
}
