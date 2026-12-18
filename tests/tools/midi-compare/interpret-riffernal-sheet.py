#!/usr/bin/env python3
import argparse
import glob
import json
import os
from math import hypot
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B']
SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B']
FLAT_ORDER = ['B', 'E', 'A', 'D', 'G', 'C', 'F']
NAT_PC = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}
ACC_ALT = {'sharp': 1, 'flat': -1, 'natural': 0, 'double-sharp': 2, 'double-flat': -2}
ALT_KIND = {-2: 'double-flat', -1: 'flat', 0: 'natural', 1: 'sharp', 2: 'double-sharp'}
PALETTE = {
    '#ff2244': (255, 34, 68), '#ff6622': (255, 102, 34), '#ffaa22': (255, 170, 34),
    '#ffdd22': (255, 221, 34), '#ddff22': (221, 255, 34), '#22ff66': (34, 255, 102),
    '#2288ff': (34, 136, 255), '#4466ff': (68, 102, 255), '#6644ff': (102, 68, 255),
    '#8844ff': (136, 68, 255), '#aa44ff': (170, 68, 255), '#22ddaa': (34, 221, 170),
}
BG = np.array([10, 10, 10])
PAL_NAMES = list(PALETTE)
PAL_VECS = np.array([
    (np.array(PALETTE[name]) - BG) / np.linalg.norm(np.array(PALETTE[name]) - BG)
    for name in PAL_NAMES
])
PAL_INDEX = {name: index % 6 for index, name in enumerate(PAL_NAMES)}


def palette_masks(arr, colored):
    rgb = arr[:, :, :3].astype(np.float32) - BG
    norm = np.linalg.norm(rgb, axis=2) + 1e-9
    scores = rgb @ PAL_VECS.T / norm[:, :, None]
    closest = scores.argmax(axis=2)
    return {name: colored & (closest == index) for index, name in enumerate(PAL_NAMES)}


def detect_staffs(arr, non_background):
    width = non_background.shape[1]
    rows = np.where(non_background.sum(axis=1) >= width * 0.82)[0]
    bands = []
    current = []
    for row in rows:
        row = int(row)
        if current and row != current[-1] + 1:
            bands.append((current[0], current[-1], sum(current) / len(current)))
            current = []
        current.append(row)
    if current:
        bands.append((current[0], current[-1], sum(current) / len(current)))
    staffs = []
    index = 0
    while index + 4 < len(bands):
        centers = [bands[offset][2] for offset in range(index, index + 5)]
        diffs = [centers[offset + 1] - centers[offset] for offset in range(4)]
        spacing = sum(diffs) / 4
        if 3 <= spacing <= 15 and max(diffs) - min(diffs) <= 1.5:
            staffs.append({'top': centers[0], 'bottom': centers[4], 'spacing': spacing, 'lines': centers})
            index += 5
            if len(staffs) == 2:
                break
        else:
            index += 1
    return staffs


def find_tall_line_cols(colored, min_run):
    columns = np.zeros(colored.shape[1], dtype=bool)
    for x in range(colored.shape[1]):
        values = colored[:, x]
        if values.sum() < min_run:
            continue
        padded = np.concatenate(([False], values, [False]))
        delta = np.diff(padded.astype(np.int8))
        starts = np.where(delta == 1)[0]
        ends = np.where(delta == -1)[0]
        if len(starts) and (ends - starts).max() >= min_run:
            columns[x] = True
    return columns


def fill_line_columns(colored, line_cols):
    output = colored.copy()
    output[:, line_cols] = False
    x = 0
    while x < colored.shape[1]:
        if not line_cols[x]:
            x += 1
            continue
        left_x = x
        while x < colored.shape[1] and line_cols[x]:
            x += 1
        right_x = x - 1
        if left_x == 0 or right_x + 1 >= colored.shape[1]:
            continue
        left = colored[:, left_x - 1]
        right = colored[:, right_x + 1]
        bridge = left & right
        bridge |= np.roll(left, 1) & right
        bridge |= left & np.roll(right, 1)
        bridge |= np.roll(left, -1) & right
        bridge |= left & np.roll(right, -1)
        for column in range(left_x, right_x + 1):
            output[bridge, column] = True
    return output


def head_kernels(scale):
    radius = 4.5 * scale / 2
    a = radius * 1.15
    b = radius * 0.68
    theta = -0.32
    cosine = np.cos(theta)
    sine = np.sin(theta)
    half = int(np.ceil(max(a, b))) + 1
    yy, xx = np.mgrid[-half:half + 1, -half:half + 1]
    u = xx * cosine + yy * sine
    v = -xx * sine + yy * cosine
    distance = (u / a) ** 2 + (v / b) ** 2
    filled = (distance <= 1).astype(np.float32)
    inner = (distance <= 0.35).astype(np.float32)
    stroke = max(1.5, scale) / 2
    inner_a = max(0.2, a - stroke)
    inner_b = max(0.2, b - stroke)
    inner_distance = (u / inner_a) ** 2 + (v / inner_b) ** 2
    ring = ((distance <= 1) & (inner_distance >= 1)).astype(np.float32)
    return filled, ring, inner


def match_head_peaks(mask, kernels):
    filled, ring, inner = kernels
    values = mask.astype(np.float32)
    filled_coverage = ndimage.correlate(values, filled, mode='constant') / filled.sum()
    ring_coverage = ndimage.correlate(values, ring, mode='constant') / ring.sum()
    center_coverage = ndimage.correlate(values, inner, mode='constant') / inner.sum()
    solid = (filled_coverage >= float(os.environ.get('TH_SOLID', '0.80'))) & (center_coverage >= 0.5)
    hollow = (ring_coverage >= float(os.environ.get('TH_RING', '0.58'))) & (center_coverage <= float(os.environ.get('TH_CC', '0.16')))
    score = np.where(solid, filled_coverage, np.where(hollow, ring_coverage, 0))
    maxima = ndimage.maximum_filter(score, size=3, mode='constant')
    ys, xs = np.where((score > 0) & (score >= maxima))
    peaks = []
    for index in np.argsort(score[ys, xs])[::-1]:
        x = int(xs[index])
        y = int(ys[index])
        if any((x - px) ** 2 + (y - py) ** 2 <= 4.2 ** 2 for px, py, *_ in peaks):
            continue
        kind = 'solid' if solid[y, x] else 'hollow'
        peaks.append((x, y, float(score[y, x]), float(filled_coverage[y, x]), float(ring_coverage[y, x]), float(center_coverage[y, x]), kind))
    return peaks


def component_id(labels, x, y):
    patch = labels[max(0, y - 4):y + 5, max(0, x - 4):x + 5]
    ids = [int(value) for value in np.unique(patch) if value]
    return ids[0] if ids else 0


def crop_glyph(mask, center_x, center_y):
    x = int(round(center_x))
    y = int(round(center_y))
    crop = np.zeros((16, 9), dtype=bool)
    source_y = y - 9
    source_x = x - 4
    ys0 = max(0, source_y)
    ys1 = min(mask.shape[0], source_y + 16)
    xs0 = max(0, source_x)
    xs1 = min(mask.shape[1], source_x + 9)
    if ys1 > ys0 and xs1 > xs0:
        crop[ys0 - source_y:ys1 - source_y, xs0 - source_x:xs1 - source_x] = mask[ys0:ys1, xs0:xs1]
    return crop


def accidental_templates():
    rows = {
        'natural': ['.........', '.........', '.........', '.........', '.....#...', '.....##..', '.######..', '.######..', '.##..##..', '..#..##..', '.##..##..', '.######..', '.######..', '..#......', '.........', '.........'],
        'flat': ['.........', '...##....', '...##....', '...##....', '...##....', '...##....', '...###...', '...####..', '...#####.', '...######', '...######', '...####..', '.........', '.........', '.........', '.........'],
        'sharp': ['.........', '.........', '.........', '..#..#...', '..#..#...', '..#..##..', '.######..', '.######..', '.###.#...', '..#..##..', '.######..', '.######..', '.##..#...', '..#..#...', '..#..#...', '.........'],
        'double-flat': ['.........', '..#..##..', '..#..##..', '..#..##..', '..#..##..', '..#..##..', '.##..##..', '.#######.', '.#######.', '.########', '.########', '..##.##..', '.........', '.........', '.........', '.........'],
        'double-sharp': ['.........', '.........', '.........', '.........', '.........', '.........', '.#....##.', '.##..##..', '..####...', '...##...#', '..####..#', '.##..##.#', '##....##.', '.........', '.........', '.........'],
    }
    return {name: np.array([[pixel == '#' for pixel in row] for row in glyph]) for name, glyph in rows.items()}


def score_accidental(observed, templates):
    scores = {}
    for name, template in templates.items():
        best = 0
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                shifted = np.roll(np.roll(observed, dy, 0), dx, 1)
                intersection = (shifted & template).sum()
                score = 2 * intersection / max(1, template.sum() + observed.sum())
                best = max(best, score)
        scores[name] = best
    return scores


def recover_heads(note_heads, work_masks, work_labels, kernels, spacing):
    primary = list(note_heads)
    for color, colored in work_masks.items():
        values = colored.astype(np.float32)
        filled, _, inner = kernels
        filled_coverage = ndimage.correlate(values, filled, mode='constant') / filled.sum()
        center_coverage = ndimage.correlate(values, inner, mode='constant') / inner.sum()
        eligible = (filled_coverage >= 0.45) & (center_coverage >= 0.30)
        score = np.where(eligible, filled_coverage, 0)
        maxima = ndimage.maximum_filter(score, size=3, mode='constant')
        ys, xs = np.where((score > 0) & (score >= maxima))
        for y, x in sorted(zip(ys, xs), key=lambda point: score[point[0], point[1]], reverse=True):
            x = int(x)
            y = int(y)
            if any(n['color'] == color and abs(n['cx'] - x) < 4.2 and abs(n['cy'] - y) < 4.2 for n in note_heads):
                continue
            above = [n for n in primary if abs(n['cx'] - x) <= 2.5 and 2 <= y - n['cy'] <= 14]
            below = [n for n in primary if abs(n['cx'] - x) <= 2.5 and 2 <= n['cy'] - y <= 14]
            if not above or not below:
                continue
            anchor = min(above + below, key=lambda note: abs(note['cy'] - y))
            row = (y - anchor['cy']) / (spacing / 2)
            if abs(row - round(row)) > 0.28:
                continue
            note_heads.append({
                'cx': float(x), 'cy': float(y), 'bbox': [x - 4, y - 3, x + 4, y + 3],
                'w': 8, 'h': 5, 'px': int(round(score[y, x] * 100)), 'color': color,
                'score': round(float(score[y, x]), 2), 'cf': round(float(filled_coverage[y, x]), 2),
                'cc': round(float(center_coverage[y, x]), 2), 'kind': 'weak',
                'comp': component_id(work_labels[color], x, y),
            })
    note_heads.sort(key=lambda note: note['score'], reverse=True)
    for color, colored in work_masks.items():
        values = colored.astype(np.float32)
        filled, _, inner = kernels
        filled_coverage = ndimage.correlate(values, filled, mode='constant') / filled.sum()
        center_coverage = ndimage.correlate(values, inner, mode='constant') / inner.sum()
        eligible = (filled_coverage >= 0.70) & (filled_coverage < 0.80) & (center_coverage >= 0.75)
        score = np.where(eligible, filled_coverage, 0)
        maxima = ndimage.maximum_filter(score, size=3, mode='constant')
        ys, xs = np.where((score > 0) & (score >= maxima))
        for y, x in sorted(zip(ys, xs), key=lambda point: score[point[0], point[1]], reverse=True):
            x = int(x)
            y = int(y)
            if any(n['color'] == color and abs(n['cx'] - x) < 4.2 and abs(n['cy'] - y) < 4.2 for n in note_heads):
                continue
            note_heads.append({
                'cx': float(x), 'cy': float(y), 'bbox': [x - 4, y - 3, x + 4, y + 3],
                'w': 8, 'h': 5, 'px': int(round(score[y, x] * 100)), 'color': color,
                'score': round(float(score[y, x]), 2), 'cf': round(float(filled_coverage[y, x]), 2),
                'cc': round(float(center_coverage[y, x]), 2), 'kind': 'weak-solid',
                'comp': component_id(work_labels[color], x, y),
            })
    return note_heads


def filter_false_heads(note_heads, work_labels, spacing):
    note_heads.sort(key=lambda note: note['score'], reverse=True)
    deduplicated = []
    for note in note_heads:
        if any(note['color'] == other['color'] and abs(note['cx'] - other['cx']) < 0.45 * spacing and abs(note['cy'] - other['cy']) < 0.45 * spacing for other in deduplicated):
            continue
        deduplicated.append(note)
    note_heads = deduplicated
    components = []
    for color, labels in work_labels.items():
        for label_id, area in enumerate(ndimage.find_objects(labels), start=1):
            if area is None:
                continue
            sub = labels[area] == label_id
            ys, xs = np.where(sub)
            ys += area[0].start
            xs += area[1].start
            width = int(xs.max() - xs.min() + 1)
            height = int(ys.max() - ys.min() + 1)
            if len(xs) >= 8 and width >= 3 * spacing and height <= 1.6 * spacing and width >= 3 * height:
                components.append((int(xs.max()), float((ys.min() + ys.max()) / 2), color))
    for right, y, color in components:
        candidates = [
            (note['cx'] - right, index)
            for index, note in enumerate(note_heads)
            if note['color'] == color and note['cx'] > right and abs(note['cy'] - y) <= 1.5 and note['cx'] - right <= 3.5
        ]
        if candidates:
            note_heads[min(candidates)[1]]['continuation'] = True
    note_heads = [note for note in note_heads if not note.get('continuation')]
    keep = [True] * len(note_heads)
    for index, candidate in enumerate(note_heads):
        for other in note_heads:
            if candidate is other or candidate['color'] != other['color'] or candidate.get('comp') != other.get('comp'):
                continue
            if other['kind'] != 'solid' or other['score'] - candidate['score'] < 0.05:
                continue
            dx = candidate['cx'] - other['cx']
            dy = candidate['cy'] - other['cy']
            if (-12 <= dx <= -2 and 2 <= dy <= 21) or (2 <= dx <= 12 and -21 <= dy <= -2):
                keep[index] = False
                break
    note_heads = [note for note, retained in zip(note_heads, keep) if retained]
    keep = [True] * len(note_heads)
    for index, candidate in enumerate(note_heads):
        if candidate['kind'] != 'solid' or max(candidate.get('cf', 0), candidate.get('cr', 0)) >= 0.90:
            continue
        for other_index, other in enumerate(note_heads):
            if index == other_index or not keep[other_index] or candidate['color'] != other['color']:
                continue
            if abs(other['cy'] - candidate['cy']) > 1.5 or other.get('comp') == candidate.get('comp'):
                continue
            if 5 <= other['cx'] - candidate['cx'] <= 22:
                keep[index] = False
                break
    note_heads = [note for note, retained in zip(note_heads, keep) if retained]
    keep = [True] * len(note_heads)
    for index, candidate in enumerate(note_heads):
        if candidate['kind'] == 'hollow' and candidate.get('cr', 0) <= 0.75 and candidate.get('cf', 1) < 0.55 and candidate.get('cc', 1) <= 0.16:
            for other in note_heads:
                if other['kind'] != 'solid' or other['color'] != candidate['color'] or other.get('comp') != candidate.get('comp'):
                    continue
                if abs(other['cx'] - candidate['cx']) <= 10 and 2.5 <= abs(other['cy'] - candidate['cy']) <= 12:
                    keep[index] = False
                    break
        elif candidate['kind'] == 'solid':
            for other in note_heads:
                if other is candidate or other['kind'] != 'solid' or other['color'] != candidate['color'] or other.get('comp') != candidate.get('comp'):
                    continue
                if 3 <= abs(other['cx'] - candidate['cx']) <= 6.5 and abs(other['cy'] - candidate['cy']) <= 1.5 and other['score'] >= candidate['score'] + 0.01:
                    keep[index] = False
                    break
    return [note for note, retained in zip(note_heads, keep) if retained]


def interpret_page(image_path, page):
    layout = page['layout']
    canvas = page['canvas']
    arr = np.array(Image.open(image_path).convert('RGBA'))
    red = arr[:, :, 0].astype(np.int16)
    green = arr[:, :, 1].astype(np.int16)
    blue = arr[:, :, 2].astype(np.int16)
    alpha = arr[:, :, 3]
    maximum = np.maximum(np.maximum(red, green), blue)
    minimum = np.minimum(np.minimum(red, green), blue)
    non_background = (alpha > 0) & ~((red == 10) & (green == 10) & (blue == 10))
    staffs = detect_staffs(arr, non_background)
    if len(staffs) < 2:
        return {'image': str(image_path), 'staffs': staffs, 'error': 'staffs not detected', 'notes': [], 'keySignature': layout['keySignature']}
    treble, bass = staffs[:2]
    spacing = (treble['spacing'] + bass['spacing']) / 2
    colored = (alpha > 0) & ((maximum - minimum) > 40) & (maximum > 80)
    line_columns = find_tall_line_cols(colored, int(5 * spacing))
    work_masks = {
        color: fill_line_columns(mask, line_columns)
        for color, mask in palette_masks(arr, colored).items()
    }
    kernels = head_kernels(layout.get('scale', 1.5))
    note_heads = []
    work_labels = {}
    for color, mask in work_masks.items():
        labels, _ = ndimage.label(mask, structure=np.ones((3, 3), dtype=np.uint8))
        work_labels[color] = labels
        for x, y, score, filled, ring, center, kind in match_head_peaks(mask, kernels):
            note_heads.append({
                'cx': float(x), 'cy': float(y), 'bbox': [x - 4, y - 3, x + 4, y + 3],
                'w': 8, 'h': 5, 'px': int(round(score * 100)), 'color': color,
                'score': round(score, 2), 'cf': round(filled, 2), 'cr': round(ring, 2),
                'cc': round(center, 2), 'kind': kind, 'comp': component_id(labels, x, y),
            })
    note_heads = recover_heads(note_heads, work_masks, work_labels, kernels, spacing)
    note_heads = filter_false_heads(note_heads, work_labels, spacing)
    image_scale = canvas['width'] / canvas.get('cssWidth', canvas['width'])
    radius = 4.5 * layout.get('scale', 1.5) * image_scale
    key_signature = int(layout.get('keySignature', 0))
    key_alterations = {letter: 0 for letter in LETTERS}
    if key_signature > 0:
        for letter in SHARP_ORDER[:key_signature]:
            key_alterations[letter] = 1
    elif key_signature < 0:
        for letter in FLAT_ORDER[:-key_signature]:
            key_alterations[letter] = -1
    midpoint = (treble['bottom'] + bass['top']) / 2
    column_width = radius * 2.6
    accidental_width = radius * 2.2
    clefs = ['treble' if note['cy'] < midpoint else 'bass' for note in note_heads]
    chords = [False] * len(note_heads)
    columns = [0] * len(note_heads)
    for index, note in enumerate(note_heads):
        offsets = set()
        for other_index, other in enumerate(note_heads):
            if index == other_index or clefs[index] != clefs[other_index]:
                continue
            dx = other['cx'] - note['cx']
            if abs(other['cy'] - note['cy']) < 0.4:
                continue
            column = int(round(dx / column_width))
            if abs(dx - column * column_width) <= 0.9 and abs(column) <= 4:
                chords[index] = True
                offsets.add(column)
        column = 0
        while any(offset == -(column + 1) for offset in offsets) and column < 4:
            column += 1
        columns[index] = column
    templates = accidental_templates()

    def find_accidental(note, chord, column):
        mask = work_masks[note['color']]
        offsets = [radius * 2.5 + column * column_width]
        if chord:
            for extra in range(3):
                value = radius * 2.5 + column * column_width + extra * accidental_width
                if value not in offsets:
                    offsets.append(value)
        best = (0, None, None)
        for offset in offsets:
            accidental_x = note['cx'] - offset
            scores = score_accidental(crop_glyph(mask, accidental_x, note['cy']), templates)
            kind = max(scores, key=scores.get)
            if scores[kind] > best[0]:
                best = (scores[kind], kind, accidental_x)
        return best

    def solve_pitch(note, detected_kind, detected_score):
        default_clef = 'treble' if note['cy'] < midpoint else 'bass'
        detected_alt = ACC_ALT.get(detected_kind) if detected_score >= 0.60 else None
        candidates = []
        for clef, staff, top in (('treble', treble, 38), ('bass', bass, 26)):
            steps = (note['cy'] - staff['top']) / (staff['spacing'] / 2)
            index = int(round(top - steps))
            letter = LETTERS[index % 7]
            octave = index // 7
            alterations = [detected_alt] if detected_alt is not None else (-2, -1, 0, 1, 2)
            for alteration in alterations:
                if ((NAT_PC[letter] + alteration) % 12) % 6 != PAL_INDEX[note['color']]:
                    continue
                cost = abs(alteration - key_alterations[letter])
                if abs(alteration) == 2:
                    cost += 0.5
                if clef != default_clef:
                    cost += 0.2
                candidates.append((cost, clef, staff, top, index, letter, octave, alteration))
        if not candidates and detected_alt is not None:
            return solve_pitch(note, None, 0)
        return min(candidates) if candidates else None

    notes = []
    for index, head in enumerate(note_heads):
        accidental_score, accidental_kind, accidental_x = find_accidental(head, chords[index], columns[index])
        solution = solve_pitch(head, accidental_kind, accidental_score)
        if solution is None:
            clef = 'treble' if head['cy'] < midpoint else 'bass'
            staff = treble if clef == 'treble' else bass
            top = 38 if clef == 'treble' else 26
            steps = (head['cy'] - staff['top']) / (staff['spacing'] / 2)
            diatonic = int(round(top - steps))
            letter = LETTERS[diatonic % 7]
            octave = diatonic // 7
            alteration = key_alterations[letter]
            accidental = None
            accidental_score = 0
            accidental_x = None
        else:
            _, clef, staff, top, diatonic, letter, octave, alteration = solution
            accidental = ALT_KIND[alteration] if alteration != key_alterations[letter] else None
            if accidental_score < 0.60 or accidental != accidental_kind:
                accidental_score = 0
                accidental_x = None
        written = letter + ('#' * alteration if alteration > 0 else 'b' * -alteration) + str(octave)
        note = {
            **head,
            'clef': clef,
            'diatonicIndex': diatonic,
            'diatonicFloat': round(top - (head['cy'] - staff['top']) / (staff['spacing'] / 2), 3),
            'letter': letter,
            'octave': octave,
            'accidental': accidental,
            'written': written,
            'alt': alteration,
            'accScore': round(accidental_score, 2),
            'accX': round(accidental_x, 1) if accidental_x is not None else None,
        }
        notes.append(note)
    primary_notes = [note for note in notes if note.get('kind') != 'weak-solid']
    filtered = []
    for note in notes:
        if note.get('kind') != 'weak-solid':
            filtered.append(note)
            continue
        if note['cy'] > 127 or abs(note.get('alt', 0)) == 2:
            continue
        nearest = min(
            (hypot(note['cx'] - other['cx'], note['cy'] - other['cy']) for other in primary_notes if other['color'] == note['color']),
            default=999,
        )
        if nearest >= 18:
            filtered.append(note)
    notes = sorted(filtered, key=lambda note: (note['cx'], note['cy']))
    for note in notes:
        note['x'] = round(note['cx'], 2)
        note['y'] = round(note['cy'], 2)
        note['note'] = note['written']
        note['cropInterpretation'] = [{
            'note': note['written'],
            'clef': note['clef'],
            'diatonicFloat': note['diatonicFloat'],
        }]
    return {
        'image': str(image_path),
        'size': [int(canvas['width']), int(canvas['height'])],
        'staffs': [{'clef': 'treble' if index == 0 else 'bass', **staff} for index, staff in enumerate(staffs)],
        'spacing': spacing,
        'keySignature': key_signature,
        'notes': notes,
        'lineColumns': int(line_columns.sum()),
    }


def load_page(image_path, layout_path=None):
    image = Path(image_path)
    candidates = [Path(layout_path)] if layout_path else [Path(path) for path in glob.glob(str(image.parent / '*-layout.json'))]
    for candidate in candidates:
        data = json.loads(candidate.read_text())
        for page in data.get('pageData', []):
            if Path(page['file']).name == image.name:
                return page
    raise ValueError(f'No page metadata found for {image.name}')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('image')
    parser.add_argument('--layout')
    parser.add_argument('--output')
    args = parser.parse_args()
    page = load_page(args.image, args.layout)
    result = interpret_page(args.image, page)
    text = json.dumps(result, indent=2)
    if args.output:
        Path(args.output).write_text(text + '\n')
    else:
        print(text)


if __name__ == '__main__':
    main()
