#!/usr/bin/env bash
set -u

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$SCRIPT_DIR/../../.." && pwd)"
CACHE="${MIDI_COMPARE_CACHE:-$HOME/.cache/opencode-midi-compare-rerun}"
FIXTURE_LIST="$SCRIPT_DIR/fixtures.txt"
OUT="$CACHE/musescore"
LOG="${MIDI_COMPARE_OUT:-/tmp/opencode/midi-compare-rerun}/logs/musescore-export.log"
XML_OUT="${MUSESCORE_XML_OUT:-$CACHE/musescore-xml}"
IMPORT_OPTIONS="${MUSESCORE_IMPORT_OPTIONS:-$SCRIPT_DIR/midi-import-options.xml}"
mkdir -p "$OUT" "$XML_OUT"

while IFS= read -r fixture_path || [[ -n "$fixture_path" ]]; do
  fixture_path="${fixture_path%%$'\r'}"
  [[ -z "$fixture_path" || "$fixture_path" == \#* ]] && continue

  f="$(basename "$fixture_path")"
  title="${f%.*}"
  input="$REPO/$fixture_path"
  case "$f" in
    simple.mid|chord.mid|out-of-range.mid|tempo-change.mid|two-tracks.mid|three-tracks.mid)
      input="$CACHE/patched/$f"
      kind=patched-EOT
      ;;
    *)
      kind=original
      ;;
  esac
  echo "$(date -Iseconds) START $f source=$kind input=$input"
  flatpak run org.musescore.MuseScore -o "$OUT/$title.png" -r 150 -T 10 "$input" >/dev/null 2>&1
  png_code=$?
  flatpak run org.musescore.MuseScore -M "$IMPORT_OPTIONS" -o "$XML_OUT/$title.musicxml" "$input" >/dev/null 2>&1
  xml_code=$?
  pages=$(ls "$OUT/$title"-*.png 2>/dev/null | wc -l)
  xml=missing
  [[ -s "$XML_OUT/$title.musicxml" ]] && xml=ok
  echo "$(date -Iseconds) DONE  $f png=$png_code xml=$xml_code musicxml=$xml pages=$pages"
done < "$FIXTURE_LIST"

echo "$(date -Iseconds) ALL MUSESCORE EXPORTS DONE"
