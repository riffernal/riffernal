#!/usr/bin/env python3
import sys, json
import xml.etree.ElementTree as ET

STEP = {'C':0,'D':2,'E':4,'F':5,'G':7,'A':9,'B':11}
STEP_NAME = {v:k for k,v in STEP.items()}
ACC_NAME = {0:'', 1:'#', 2:'##', -1:'b', -2:'bb'}

def local(tag):
    return tag.rsplit('}', 1)[-1]

def text(el, name):
    if el is None:
        return None
    for c in el:
        if local(c.tag) == name:
            return (c.text or '').strip()
    return None

def int_text(el, name, default=0):
    v = text(el, name)
    return int(v) if v not in (None, '') else default

def midi_name(midi):
    if midi is None:
        return '?'
    return f"{STEP_NAME.get(midi % 12, '?')}{midi // 12 - 1}"

def parse_musicxml(path):
    root = ET.parse(path).getroot()
    names = {}
    pl = root.find('./part-list')
    if pl is not None:
        for sp in pl:
            if local(sp.tag) != 'score-part':
                continue
            pid = sp.get('id')
            nm = None
            for c in sp:
                if local(c.tag) == 'part-name':
                    nm = (c.text or '').strip()
                    break
            names[pid] = nm or pid

    parts = []
    tempo_events = []
    for part in root:
        if local(part.tag) != 'part':
            continue
        pid = part.get('id')
        divisions = 1
        key_fifths = 0
        measure_start_q = 0.0
        notes = []
        for measure in part:
            if local(measure.tag) != 'measure':
                continue
            cursor = 0
            max_cursor = 0
            last_note_onset = {}
            for el in measure:
                tag = local(el.tag)
                if tag == 'attributes':
                    d = int_text(el, 'divisions', divisions)
                    if d > 0:
                        divisions = d
                    for k in el:
                        if local(k.tag) == 'key':
                            f = int_text(k, 'fifths', key_fifths)
                            key_fifths = f
                elif tag == 'direction':
                    for s in el.iter():
                        if local(s.tag) == 'sound' and s.get('tempo'):
                            try:
                                tempo_events.append((measure_start_q + cursor / divisions, float(s.get('tempo'))))
                            except ValueError:
                                pass
                elif tag == 'backup':
                    cursor -= int_text(el, 'duration', 0)
                elif tag == 'forward':
                    cursor += int_text(el, 'duration', 0)
                elif tag == 'note':
                    dur = int_text(el, 'duration', 0)
                    is_chord = el.find('./chord') is not None
                    voice = text(el, 'voice') or '1'
                    staff = text(el, 'staff') or '1'
                    if is_chord:
                        onset_div = last_note_onset.get(voice, cursor)
                    else:
                        onset_div = cursor
                        last_note_onset[voice] = onset_div
                    midi = None
                    spelled = None
                    p = None
                    for c in el:
                        if local(c.tag) == 'pitch':
                            p = c
                            break
                    if p is not None:
                        step = text(p, 'step')
                        octv = text(p, 'octave')
                        alter = text(p, 'alter')
                        if step and octv is not None:
                            alt = int(round(float(alter or 0)))
                            midi = (int(octv) + 1) * 12 + STEP.get(step, 0) + alt
                            spelled = f"{step}{ACC_NAME.get(alt, '')}{octv}"
                    tie_stop = False
                    tie_start = False
                    for c in el:
                        if local(c.tag) == 'tie':
                            if c.get('type') == 'stop':
                                tie_stop = True
                            elif c.get('type') == 'start':
                                tie_start = True
                    for n in el.iter():
                        if local(n.tag) == 'tied':
                            if n.get('type') == 'stop':
                                tie_stop = True
                            elif n.get('type') == 'start':
                                tie_start = True
                    accidental = None
                    for c in el:
                        if local(c.tag) == 'accidental':
                            accidental = (c.text or '').strip().lower() or None
                            if c.get('parentheses') == 'yes':
                                accidental = f"({accidental})"
                            break
                    rest = el.find('./rest') is not None
                    if not rest:
                        notes.append({
                            'part': pid, 'partName': names.get(pid, pid),
                            'staff': staff, 'voice': voice,
                            'midi': midi, 'spelled': spelled,
                            'accidental': accidental, 'keySig': key_fifths,
                            'onsetQ': measure_start_q + onset_div / divisions,
                            'durQ': dur / divisions,
                            'onsetDiv': onset_div, 'durDiv': dur,
                            'tieStart': tie_start, 'tieStop': tie_stop,
                        })
                    if not is_chord:
                        cursor += dur
                    if cursor > max_cursor:
                        max_cursor = cursor
            if max_cursor > 0:
                measure_start_q += max_cursor / divisions
        parts.append({'id': pid, 'name': names.get(pid, pid), 'notes': notes})

    if not tempo_events:
        tempo_events = [(0.0, 120.0)]
    tempo_events.sort(key=lambda x: (x[0], x[1]))
    dedup = []
    for pos, bpm in tempo_events:
        if dedup and abs(dedup[-1][0] - pos) < 1e-9 and abs(dedup[-1][1] - bpm) < 1e-9:
            continue
        dedup.append((pos, bpm))
    tempo_events = dedup

    def q_to_sec(q):
        sec = 0.0
        last_q = 0.0
        bpm = tempo_events[0][1] if tempo_events else 120.0
        for pos, b in tempo_events:
            if pos <= last_q:
                bpm = b
                continue
            if q <= pos:
                sec += (q - last_q) * 60.0 / bpm
                return sec
            sec += (pos - last_q) * 60.0 / bpm
            last_q = pos
            bpm = b
        sec += (q - last_q) * 60.0 / bpm
        return sec

    merged = []
    for part in parts:
        events = sorted(part['notes'], key=lambda n: (n['onsetQ'], n['midi'] if n['midi'] is not None else -1))
        open_chain = {}
        used = set()
        for i, n in enumerate(events):
            key = (n['part'], n['staff'], n['voice'], n['midi'])
            if n['tieStop'] and key in open_chain:
                prev = open_chain[key]
                if abs(n['onsetQ'] - (prev['onsetQ'] + prev['durQ'])) <= (1.0 / 256):
                    prev['durQ'] += n['durQ']
                    prev['durDiv'] += n['durDiv']
                    prev['mergedSegments'] = prev.get('mergedSegments', 1) + 1
                    if not n['tieStart']:
                        del open_chain[key]
                    used.add(i)
                    continue
            if n['tieStart']:
                open_chain[key] = n
            merged.append(n)

    for n in merged:
        n['onset'] = q_to_sec(n['onsetQ'])
        n['duration'] = q_to_sec(n['onsetQ'] + n['durQ']) - n['onset']
    return {'parts': parts, 'notes': merged, 'tempoEvents': tempo_events, 'qToSec': q_to_sec}

def compare(xml_path, rif_path, tol=0.05):
    mx = parse_musicxml(xml_path)
    rif = json.load(open(rif_path))
    rnotes = sorted(rif['notes'], key=lambda n: (n['time'], n.get('rawMidi', -1)))
    mnotes = sorted(mx['notes'], key=lambda n: (n['onset'], n['midi'] if n['midi'] is not None else -1))
    rows = []
    used_r = set()
    used_m = set()

    # First pass: same pitch + closest onset.
    for mi, m in enumerate(mnotes):
        best = None
        for ri, r in enumerate(rnotes):
            if ri in used_r:
                continue
            if r.get('rawMidi') != m['midi']:
                continue
            d = abs(r['time'] - m['onset'])
            if d <= tol and (best is None or d < best[0]):
                best = (d, ri)
        if best:
            ri = best[1]
            used_r.add(ri)
            used_m.add(mi)
            rows.append((mi, ri, m, rnotes[ri], False))

    # Second pass: remaining notes paired by onset, exposing pitch differences.
    for mi, m in enumerate(mnotes):
        if mi in used_m:
            continue
        best = None
        for ri, r in enumerate(rnotes):
            if ri in used_r:
                continue
            d = abs(r['time'] - m['onset'])
            if d <= tol and (best is None or d < best[0]):
                best = (d, ri)
        if best:
            ri = best[1]
            used_r.add(ri)
            used_m.add(mi)
            rows.append((mi, ri, m, rnotes[ri], True))

    for mi, m in enumerate(mnotes):
        if mi not in used_m:
            rows.append((mi, None, m, None, False))
    for ri, r in enumerate(rnotes):
        if ri not in used_r:
            rows.append((None, ri, None, r, False))

    def key(row):
        mi, ri, m, r, _ = row
        if r is not None:
            return (r['time'], r.get('rawMidi', -1), 0)
        return (m['onset'], m['midi'], 1)
    rows.sort(key=key)
    return mx, rif, rows

def acc_label(acc):
    return acc if acc else 'none'

def fmt_ms(m):
    return f"{m['spelled']} [acc {acc_label(m['accidental'])}; key {m['keySig']}] (MIDI {m['midi']}) @ {m['onset']:.4f}s, dur {m['duration']:.4f}s"

def fmt_rif(r):
    name = r.get('sheetKey') or r.get('key') or '?'
    acc = r.get('sheetAccidental')
    return f"{name} [acc {acc_label(acc)}; key {r.get('keySignature', 0)}] (MIDI {r.get('rawMidi')}) @ {r['time']:.4f}s, dur {r['duration']:.4f}s"

if __name__ == '__main__':
    xml_path, rif_path = sys.argv[1], sys.argv[2]
    tol = float(sys.argv[3]) if len(sys.argv) > 3 else 0.05
    mx, rif, rows = compare(xml_path, rif_path, tol)
    print(f"MusicXML: {xml_path}")
    print(f"Riffernal: {rif_path}")
    print(f"Tempo events (quarter, bpm): {mx['tempoEvents']}")
    print(f"Riffernal notes: {len(rif['notes'])}; MuseScore merged notes: {len(mx['notes'])}")
    print()
    hdr = f"{'#':>3}  {'MuseScore note graphic interpretation':<68}  {'riffernal note graphic interpretation':<68}  difference"
    print(hdr)
    print('-' * len(hdr))
    n_same = n_graphic = n_pitch = n_missing = n_extra = 0
    for i, (mi, ri, m, r, pitch_diff) in enumerate(rows, 1):
        if m is None:
            n_missing += 1
            print(f"{i:>3}  {'-':<68}  {fmt_rif(r):<68}  MISSING (riffernal only)")
            continue
        if r is None:
            n_extra += 1
            print(f"{i:>3}  {fmt_ms(m):<68}  {'-':<68}  EXTRA (MuseScore only)")
            continue
        dms = (m['onset'] - r['time']) * 1000.0
        ddur = (m['duration'] - r['duration']) * 1000.0
        rname = r.get('sheetKey') or r.get('key')
        graphic_diff = (m['spelled'] != rname) or (m['accidental'] != r.get('sheetAccidental')) or (m['keySig'] != r.get('keySignature', 0))
        pdiff = pitch_diff or (m['midi'] != r.get('rawMidi'))
        parts = []
        if graphic_diff:
            n_graphic += 1
            parts.append(f"GRAPHIC DIFF: MuseScore {m['spelled']} acc={acc_label(m['accidental'])} key={m['keySig']} vs riffernal {rname} acc={acc_label(r.get('sheetAccidental'))} key={r.get('keySignature', 0)}")
        else:
            parts.append("graphic same")
        if pdiff:
            n_pitch += 1
            parts.append(f"PITCH DIFF: {m['midi']} vs {r.get('rawMidi')}")
        else:
            parts.append("pitch same")
        parts.append(f"onset {dms:+.2f} ms")
        parts.append(f"dur {ddur:+.2f} ms")
        status = 'MATCH' if not graphic_diff and not pdiff else ('GRAPHIC-DIFF' if not pdiff else 'PITCH-DIFF')
        if status == 'MATCH':
            n_same += 1
        parts.append(status)
        print(f"{i:>3}  {fmt_ms(m):<68}  {fmt_rif(r):<68}  {'; '.join(parts)}")
    print()
    print(f"full matches={n_same} graphic-diffs={n_graphic} pitch-diffs={n_pitch} missing={n_missing} extra={n_extra}")
    ds = [abs(m['onset'] - r['time']) for mi, ri, m, r, _ in rows if m is not None and r is not None]
    if ds:
        print(f"onset delta: max={max(ds)*1000:.2f}ms mean={sum(ds)/len(ds)*1000:.2f}ms")
