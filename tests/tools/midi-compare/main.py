#!/usr/bin/env python3
import argparse
import importlib.util
import json
import sys
from collections import Counter
from pathlib import Path

import numpy as np
from scipy.optimize import linear_sum_assignment

ROOT = Path(__file__).resolve().parents[3]
TOOLS = Path(__file__).resolve().parent


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


sheet = load_module('interpret_riffernal_sheet', TOOLS / 'interpret-riffernal-sheet.py')
score = load_module('musicxml_notes', TOOLS / 'musicxml-notes.py')


def flatten_notes(layout):
    by_index = {}
    for page in layout['pageData']:
        for note in page['notes']:
            by_index.setdefault(note['index'], note)
    return sorted(by_index.values(), key=lambda note: (note['time'], note['rawMidi'], note['index']))


def pair_pixels(expected, detected):
    costs = np.full((len(expected), len(detected)), 1000.0)
    for row, note in enumerate(expected):
        for column, image_note in enumerate(detected):
            dx = abs(image_note['cx'] - note['pixel']['x'])
            dy = abs(image_note['cy'] - note['pixel']['y'])
            if dx <= 3 and dy <= 3:
                costs[row, column] = (dx + dy) * 5
    if not expected or not detected:
        return {}
    rows, columns = linear_sum_assignment(costs)
    return {int(row): detected[int(column)] for row, column in zip(rows, columns) if costs[row, column] < 500}


def format_accidental(value):
    return value if value else 'none'


def format_muse_note(note):
    if note is None:
        return '-'
    return f"{note['spelled']} [acc {format_accidental(note['accidental'])}; key {note['keySig']}; MIDI {note['midi']}]"


def format_riffernal_note(note):
    return (
        f"{note.get('sheetKey') or note['key']} "
        f"[acc {format_accidental(note.get('sheetAccidental'))}; key {note.get('keySignature', 0)}; "
        f"MIDI {note.get('rawMidi')}]"
    )


def format_image_note(note):
    if note is None:
        return '-'
    return f"{note['written']} [acc {format_accidental(note['accidental'])}; key {note.get('keySignature', '?')}]"


def pair_muse_score(musescore, riffernal, tolerance):
    rows = []
    used_riff = set()
    for muse_index, muse in enumerate(musescore):
        candidates = [
            (abs(muse['onset'] - note['time']), riff_index)
            for riff_index, note in enumerate(riffernal)
            if riff_index not in used_riff and note.get('rawMidi') == muse['midi'] and abs(muse['onset'] - note['time']) <= tolerance
        ]
        if candidates:
            riff_index = min(candidates)[1]
            rows.append((muse_index, riff_index))
            used_riff.add(riff_index)
            continue
        onset = [
            (abs(muse['onset'] - note['time']), riff_index)
            for riff_index, note in enumerate(riffernal)
            if riff_index not in used_riff and abs(muse['onset'] - note['time']) <= tolerance
        ]
        if onset:
            riff_index = min(onset)[1]
            rows.append((muse_index, riff_index))
            used_riff.add(riff_index)
        else:
            rows.append((muse_index, None))
    used_muse = {muse_index for muse_index, _ in rows}
    for riff_index in range(len(riffernal)):
        if riff_index not in used_riff:
            rows.append((None, riff_index))
    return rows, used_muse, used_riff


def interpret_layout(layout_path, output_dir):
    output_dir.mkdir(parents=True, exist_ok=True)
    layout = json.loads(layout_path.read_text())
    pages = []
    for page in layout['pageData']:
        cache_path = output_dir / (Path(page['file']).stem + '.json')
        if cache_path.exists():
            interpreted = json.loads(cache_path.read_text())
        else:
            interpreted = sheet.interpret_page(layout_path.parent / page['file'], page)
            cache_path.write_text(json.dumps(interpreted, indent=2) + '\n')
        image_by_note = pair_pixels(page['notes'], interpreted['notes'])
        pages.append({'page': page, 'interpretation': interpreted, 'pairs': image_by_note})
    image_by_index = {}
    for page in pages:
        for note_index, image_note in page['pairs'].items():
            original = page['page']['notes'][note_index]
            image_by_index.setdefault(original['index'], image_note)
    return layout, pages, image_by_index


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--capture-dir', default='/tmp/opencode/midi-compare-rerun/test-capture-all')
    parser.add_argument('--musicxml-dir', default='/tmp/opencode/midi-compare-rerun/musescore-xml')
    parser.add_argument('--out', default='/tmp/opencode/midi-compare-rerun/reports/midi-compare-all.txt')
    parser.add_argument('--cache-dir', default='/tmp/opencode/midi-compare-rerun/interpreted-all')
    parser.add_argument('--tol', type=float, default=0.05)
    args = parser.parse_args()
    capture_dir = Path(args.capture_dir)
    musicxml_dir = Path(args.musicxml_dir)
    cache_dir = Path(args.cache_dir)
    cache_dir.mkdir(parents=True, exist_ok=True)
    fixture_layouts = {}
    for layout_path in sorted(capture_dir.glob('*-layout.json')):
        title = layout_path.name.split('__', 1)[0]
        fixture_layouts.setdefault(title, []).append(layout_path)
    if not fixture_layouts:
        raise SystemExit(f'No layout files found in {capture_dir}')
    missing_xml = [
        musicxml_dir / f'{title}.musicxml'
        for title in fixture_layouts
        if not (musicxml_dir / f'{title}.musicxml').exists()
    ]
    if missing_xml:
        sys.stderr.write('Missing MuseScore MusicXML files:\n')
        for path in missing_xml:
            sys.stderr.write(f'  {path}\n')
        raise SystemExit(2)
    rows = []
    counts = Counter()
    for title, layout_paths in fixture_layouts.items():
        all_layouts = [path for path in layout_paths if '__all-layout.json' in path.name]
        selected_layouts = all_layouts or layout_paths
        expected_by_index = {}
        image_by_index = {}
        page_count = 0
        for layout_path in selected_layouts:
            layout, pages, page_images = interpret_layout(layout_path, cache_dir / title)
            page_count += len(pages)
            for note in flatten_notes(layout):
                expected_by_index.setdefault(note['index'], note)
            image_by_index.update(page_images)
        riffernal = sorted(expected_by_index.values(), key=lambda note: (note['time'], note['rawMidi'], note['index']))
        xml_path = musicxml_dir / f'{title}.musicxml'
        muse = score.parse_musicxml(xml_path)
        pairs, _, _ = pair_muse_score(muse['notes'], riffernal, args.tol)
        muse_by_riff = {riff_index: muse['notes'][muse_index] for muse_index, riff_index in pairs if riff_index is not None and muse_index is not None}
        for riff_index, note in enumerate(riffernal):
            image_note = image_by_index.get(note['index'])
            if image_note is not None:
                image_note = {**image_note, 'keySignature': note.get('keySignature', 0)}
            rows.append([title, f"{note['time']:.6f}s", format_muse_note(muse_by_riff.get(riff_index)), format_riffernal_note(note), format_image_note(image_note)])
            if note.get('sheetKey') and image_note and image_note['written'] == note['sheetKey'] and image_note['accidental'] == note.get('sheetAccidental'):
                counts['all_three'] += 1
            elif image_note:
                counts['graphic_mismatch'] += 1
            else:
                counts['image_miss'] += 1
        counts['fixtures'] += 1
        counts['pages'] += page_count
        counts['riffernal_notes'] += len(riffernal)
        counts['musescore_notes'] += len(muse['notes'])
    output = Path(args.out)
    output.parent.mkdir(parents=True, exist_ok=True)
    header = ['fixture', 'timestamp', 'MuseScore note graphic interpretation', 'riffernal parseMidi note', 'riffernal sheet graphic mode interpretation']
    widths = [max(len(header[index]), max((len(row[index]) for row in rows), default=0)) for index in range(len(header))]
    lines = [
        'MuseScore vs riffernal 4-column interpretation report',
        '=' * 78,
        f"Fixtures: {counts['fixtures']}; pages: {counts['pages']}; rows: {counts['riffernal_notes']}",
        f"Exact image/parse graphics: {counts['all_three']}; graphic mismatches: {counts['graphic_mismatch']}; image misses: {counts['image_miss']}",
        '',
        '  '.join(cell.ljust(widths[index]) for index, cell in enumerate(header)),
        '-' * (sum(widths) + 8),
    ]
    lines.extend('  '.join(cell.ljust(widths[index]) for index, cell in enumerate(row)) for row in rows)
    output.write_text('\n'.join(lines) + '\n')
    print(output)


if __name__ == '__main__':
    main()
