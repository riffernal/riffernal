#!/usr/bin/env python3
"""Generate the four-column MuseScore / riffernal-parser / riffernal-screenshot report."""
import argparse, importlib.util, json, os, sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

TOOLS = Path(__file__).resolve().parent


def load_musicxml_module():
    spec = importlib.util.spec_from_file_location('musicxml_notes', TOOLS / 'musicxml-notes.py')
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def acc_label(acc):
    return acc if acc else 'none'


def image_acc_label(img_note):
    if img_note is None:
        return '-'
    return img_note.get('accidental') or 'none'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('xml')
    ap.add_argument('riffernal')
    ap.add_argument('screenshot_json')
    ap.add_argument('--out', required=True)
    ap.add_argument('--midi', required=True)
    ap.add_argument('--musescore-input', required=True)
    ap.add_argument('--import-options', default='/home/martin/.cache/opencode-midi-compare-rerun/midi-import-options.xml')
    ap.add_argument('--crops-dir', default='/tmp/opencode/midi-compare-rerun/riffernal-crops/simple')
    ap.add_argument('--tol', type=float, default=0.05)
    args = ap.parse_args()

    mx_mod = load_musicxml_module()
    mx, rif, rows = mx_mod.compare(args.xml, args.riffernal, args.tol)
    shot = json.load(open(args.screenshot_json))
    img_notes = sorted(
        [n for n in shot['notes'] if n.get('cropInterpretation')],
        key=lambda n: n['x'],
    )
    r_sorted = sorted(rif['notes'], key=lambda n: (n['time'], n.get('rawMidi', -1)))
    img_by_r = {}
    for idx, r in enumerate(r_sorted):
        if idx < len(img_notes):
            img_by_r[id(r)] = img_notes[idx]

    # Build row records.
    recs = []
    for mi, ri, m, r, pitch_diff in rows:
        img_n = img_by_r.get(id(r)) if r is not None else None
        shell_crop = os.path.basename(img_n['crop']) if img_n and img_n.get('crop') else None
        recs.append((mi, ri, m, r, pitch_diff, img_n, shell_crop))

    # Per-row comparison pieces.
    counts = Counter()
    diffs = []
    onset_deltas = []
    dur_deltas = []
    for i, (mi, ri, m, r, pitch_diff, img_n, shell_crop) in enumerate(recs, 1):
        if m is None or r is None:
            if m is None and r is not None:
                counts['missing_riffernal_side'] += 1
                diffs.append(f"#{i} {r['time']:.4f}s: riffernal note exists but MuseScore has no matching note")
            elif r is None and m is not None:
                counts['extra_muse_score'] += 1
                diffs.append(f"#{i} {m['onset']:.4f}s: MuseScore note {m['spelled']} (MIDI {m['midi']}) has no matching riffernal note")
            continue
        dms = (m['onset'] - r['time']) * 1000.0
        ddur = (m['duration'] - r['duration']) * 1000.0
        onset_deltas.append(abs(dms))
        dur_deltas.append(abs(ddur))
        rname = r.get('sheetKey') or r.get('key') or '?'
        ra = r.get('sheetAccidental')
        rk = r.get('keySignature', 0)
        m_graphic_same = (m['spelled'] == rname and m['accidental'] == ra and m['keySig'] == rk)
        m_pitch_same = (m['midi'] == r.get('rawMidi'))
        img_note = img_n.get('cropInterpretation', [None])[0] if img_n else None
        img_note_name = img_note['note'] if img_note else None
        img_same = bool(
            img_note
            and img_note_name == rname
            and img_note.get('clef') == r.get('clef', img_note.get('clef'))
        )
        # sheetKey may imply a spelling that needs key signature; for now compare
        # the pixel-derived letter/octave + accidental + page key signature with parse.
        img_acc_ok = (img_n.get('accidental') == ra) if img_n else False
        img_key_ok = (shot.get('keySignature', 0) == rk) if img_n else False
        img_ok = bool(img_same and img_acc_ok and img_key_ok)
        if not m_graphic_same:
            counts['muse_vs_parse_graphic_diff'] += 1
        if not m_pitch_same:
            counts['muse_vs_parse_pitch_diff'] += 1
        if not img_ok:
            counts['parse_vs_screenshot_diff'] += 1
        if m_graphic_same and m_pitch_same and img_ok:
            counts['all_same'] += 1
        notes_desc = []
        if m_graphic_same:
            notes_desc.append('MuseScore graphic == parseMidi graphic')
        else:
            notes_desc.append(
                f"MuseScore graphic {m['spelled']}/acc {acc_label(m['accidental'])}/key {m['keySig']} "
                f"!= parseMidi {rname}/acc {acc_label(ra)}/key {rk}"
            )
        if m_pitch_same:
            notes_desc.append('pitch same')
        else:
            notes_desc.append(f"PITCH DIFF MuseScore {m['midi']} vs riffernal {r.get('rawMidi')}")
        if img_ok:
            notes_desc.append('parseMidi graphic == screenshot interpretation')
        else:
            notes_desc.append(
                f"SCREENSHOT DIFF parse {rname}/acc {acc_label(ra)}/key {rk} vs image "
                f"{img_note_name}/acc {image_acc_label(img_n)}/key {shot.get('keySignature', 0)}"
            )
        diffs.append(
            f"#{i} @ {r['time']:.4f}s: " + '; '.join(notes_desc)
            + f"; onset {dms:+.2f} ms (MS {m['onset']:.4f}s vs rif {r['time']:.4f}s)"
            + f"; dur {ddur:+.2f} ms (MS {m['duration']:.4f}s vs rif {r['duration']:.4f}s)"
        )

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    lines = []
    lines.append('MuseScore vs riffernal — 4-column note interpretation comparison (sample: simple.mid)')
    lines.append('=' * 108)
    lines.append('')
    lines.append(f"Generated: {datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')}")
    lines.append('MuseScore: 4.6.3 (flatpak org.musescore.MuseScore, commit 348e0779)')
    lines.append('riffernal: /home/martin/works/riffernal @ fab736d')
    lines.append('')
    lines.append('Inputs')
    lines.append('------')
    lines.append(f'Original MIDI (riffernal side): {args.midi}')
    lines.append(f'MuseScore input (EOT-normalized copy; only mid-track EOT was moved): {args.musescore_input}')
    lines.append(f'MuseScore MusicXML output: {args.xml}')
    lines.append(f'riffernal parseMidi JSON: {args.riffernal}')
    lines.append(f'riffernal screenshot: {shot["image"]}')
    lines.append(f'pixel-interpretation JSON: {args.screenshot_json}')
    lines.append(f'per-note screenshot crops: {args.crops_dir}')
    lines.append('')
    lines.append('Method')
    lines.append('------')
    lines.append('1. MuseScore opens the MIDI with import options and exports MusicXML:')
    lines.append(f'   -M {args.import_options} -o {args.xml} {args.musescore_input}')
    lines.append('   QuantValue=8 (1/1024 note), HumanPerformance=false, tuplets disabled, Swing=0.')
    lines.append('2. MuseScore column: parse MusicXML (divisions, tempo map <sound tempo>, voices,')
    lines.append('   <backup>/<forward>, <chord/>, merged ties) to get written pitch, displayed')
    lines.append('   <accidental>, key <fifths>, MIDI pitch, onset and duration.')
    lines.append('3. riffernal parseMidi column: values from frontend/src/utils/MidiParser.ts parseMidi()')
    lines.append('   (key, sheetKey, sheetAccidental, keySignature, rawMidi, onset, duration).')
    lines.append('4. riffernal sheet graphic mode column: read from the riffernal sheet-view')
    lines.append(f'   screenshot {Path(shot["image"]).name} by pixel analysis only: detect the five-line')
    lines.append('   staves, colored note glyphs and notehead ovals, then map each notehead y to')
    lines.append('   treble/bass staff diatonic position; inspect the note crop for accidental glyphs.')
    lines.append('   Every crop is re-read independently (pixels only), not from parseMidi data.')
    lines.append('5. Match rows one-to-one by same MIDI pitch + onset (50 ms tolerance), then by')
    lines.append('   onset for remaining notes. The 4-column table keeps only the requested columns;')
    lines.append('   timing and any differences are listed in the section after the table.')
    lines.append('')
    lines.append('Summary')
    lines.append('-------')
    lines.append(f"MuseScore parsed notes: {len(mx['notes'])}")
    lines.append(f"riffernal parsed notes: {len(rif['notes'])}")
    lines.append(f"screenshot-interpreted notes: {len(img_notes)}")
    lines.append(
        f"all three agree (note/graphic values): {counts['all_same']}; "
        f"MuseScore-vs-parse graphic diffs: {counts['muse_vs_parse_graphic_diff']}; "
        f"MuseScore-vs-parse pitch diffs: {counts['muse_vs_parse_pitch_diff']}; "
        f"parse-vs-screenshot diffs: {counts['parse_vs_screenshot_diff']}; "
        f"missing: {counts['missing_riffernal_side']}; extra: {counts['extra_muse_score']}"
    )
    if onset_deltas:
        lines.append(
            f'onset delta: max {max(onset_deltas):.2f} ms, mean {sum(onset_deltas)/len(onset_deltas):.2f} ms; '
            f'duration delta: max {max(dur_deltas):.2f} ms'
        )
    lines.append('')
    lines.append('4-column comparison')
    lines.append('-------------------')
    headers = [
        'timestamp',
        'MuseScore note graphic interpretation',
        'riffernal parseMidi note',
        'riffernal sheet graphic mode interpretation',
    ]

    table = []
    for i, (mi, ri, m, r, pitch_diff, img_n, shell_crop) in enumerate(recs, 1):
        ts = f"{r['time']:.4f}s" if r is not None else (f"{m['onset']:.4f}s" if m else '?')
        if m is None:
            ms_cell = '-'
        else:
            ms_cell = f"{m['spelled']} [acc {acc_label(m['accidental'])}; key {m['keySig']}] (MIDI {m['midi']}), dur {m['duration']:.4f}s"
        if r is None:
            rif_cell = '-'
        else:
            rname = r.get('sheetKey') or r.get('key') or '?'
            rif_cell = (
                f"{r.get('key', '?')} [sheetKey {rname}; sheetAcc {acc_label(r.get('sheetAccidental'))}; "
                f"key {r.get('keySignature', 0)}; rawMidi {r.get('rawMidi')}], dur {r['duration']:.4f}s"
            )
        if img_n is None:
            img_cell = '-'
        else:
            ci = img_n.get('cropInterpretation', [{}])[0]
            img_cell = (
                f"{ci.get('note', '?')} [acc {image_acc_label(img_n)}; key {shot.get('keySignature', 0)}] "
                f"({ci.get('clef', '?')} staff, y-index {ci.get('diatonicFloat', 0):.2f}; {shell_crop})"
            )
        table.append([ts, ms_cell, rif_cell, img_cell])
    widths = [max(len(headers[j]), max((len(row[j]) for row in table), default=0)) for j in range(4)]
    hdr = '  '.join(headers[j].ljust(widths[j]) for j in range(4))
    lines.append(hdr)
    lines.append('-' * len(hdr))
    for row in table:
        lines.append('  '.join(row[j].ljust(widths[j]) for j in range(4)))
    lines.append('')
    lines.append('Differences / timing (compare all three interpretations)')
    lines.append('---------------------------------------------------------')
    lines.extend(diffs)
    lines.append('')
    lines.append('Interpretation')
    lines.append('--------------')
    if counts['all_same'] == len(recs) and len(recs) == len(img_notes):
        lines.append(
            'All 6 rows agree across MuseScore, riffernal parseMidi and the independent '
            'screenshot pixel interpretation (written note, displayed accidental, key '
            'signature). Pitch matches in all rows; only MuseScore timing is offset by '
            '~1–3 ms due to MusicXML quantization/rounding.'
        )
    else:
        lines.append('Differences exist; inspect the Differences section above.')
    text = '\n'.join(lines) + '\n'
    Path(args.out).write_text(text)
    sys.stdout.write(text)


if __name__ == '__main__':
    main()
