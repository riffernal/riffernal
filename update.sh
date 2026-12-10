#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
BUN="${BUN:-/root/.bun/bin/bun}"
SERVICE="${RIFFERNAL_SERVICE:-riffernal}"
SKIP_BACKUP=0

usage() {
  cat <<EOF
Usage: sudo $0 [options]

Pull the latest master, rebuild and restart the riffernal service.

Options:
  --skip-backup   Do not snapshot data/riffernal.db before updating
  -h, --help      Show this help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --skip-backup) SKIP_BACKUP=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "update.sh: unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

if [ "$(id -u)" -ne 0 ]; then
  echo "update.sh: must run as root (try: sudo $0)" >&2
  exit 1
fi

if [ ! -x "$BUN" ]; then
  echo "update.sh: bun not found at $BUN (override with BUN=/path/to/bun)" >&2
  exit 1
fi

if ! systemctl cat "$SERVICE" >/dev/null 2>&1; then
  echo "update.sh: systemd service '$SERVICE' not found" >&2
  exit 1
fi

cd "$APP_DIR"

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "update.sh: tracked files have local changes; commit or stash them first" >&2
  git status --short --untracked-files=no >&2
  exit 1
fi

OLD_REV="$(git rev-parse HEAD)"
OLD_SHORT="$(git rev-parse --short HEAD)"
OLD_VERSION="$("$BUN" -e 'console.log(require("./package.json").version)')"

if [ "$SKIP_BACKUP" -eq 0 ]; then
  mkdir -p backups
  BACKUP="backups/riffernal-$(date +%Y%m%d-%H%M%S).db"
  echo "==> Backing up database to $BACKUP"
  if ! "$BUN" run scripts/db-backup.ts >"$BACKUP"; then
    rm -f "$BACKUP"
    echo "update.sh: database backup failed; aborting" >&2
    exit 1
  fi
else
  echo "==> Skipping database backup (--skip-backup)"
fi

echo "==> Pulling latest changes"
git pull --ff-only

NEW_REV="$(git rev-parse HEAD)"
NEW_SHORT="$(git rev-parse --short HEAD)"
NEW_VERSION="$("$BUN" -e 'console.log(require("./package.json").version)')"
if [ "$OLD_REV" = "$NEW_REV" ]; then
  echo "==> Already at v$NEW_VERSION ($NEW_SHORT); redeploying anyway"
else
  echo "==> Updating v$OLD_VERSION ($OLD_SHORT) -> v$NEW_VERSION ($NEW_SHORT)"
fi

echo "==> Installing dependencies"
"$BUN" install --frozen-lockfile

DIST_BACKUP="$(mktemp -d)"
if [ -d dist ]; then
  cp -a dist/. "$DIST_BACKUP"/
fi

restore_dist() {
  rm -rf dist
  if [ -n "$(ls -A "$DIST_BACKUP" 2>/dev/null)" ]; then
    cp -a "$DIST_BACKUP"/. dist/
  fi
  rm -rf "$DIST_BACKUP"
}

echo "==> Building"
if ! "$BUN" run build; then
  echo "update.sh: build failed; restoring previous dist/" >&2
  restore_dist
  exit 1
fi
rm -rf "$DIST_BACKUP"

echo "==> Restarting $SERVICE"
systemctl restart "$SERVICE"

PORT="${PORT:-}"
if [ -z "$PORT" ]; then
  PORT="$(systemctl show "$SERVICE" -p Environment --value 2>/dev/null | tr ' ' '\n' | sed -n 's/^PORT=//p' | tail -n 1)"
fi
PORT="${PORT:-3000}"

EXPECTED_VERSION="\"version\":\"$NEW_VERSION\""

echo "==> Waiting for https://127.0.0.1:$PORT/api/status (expecting v$NEW_VERSION)"
healthy=0
for _ in $(seq 1 60); do
  if body="$(curl -fsSk --max-time 2 "https://127.0.0.1:$PORT/api/status" 2>/dev/null)" && [[ "$body" == *'"status":"ok"'* && "$body" == *"$EXPECTED_VERSION"* ]]; then
    healthy=1
    break
  fi
  if body="$(curl -fsS --max-time 2 "http://127.0.0.1:$PORT/api/status" 2>/dev/null)" && [[ "$body" == *'"status":"ok"'* && "$body" == *"$EXPECTED_VERSION"* ]]; then
    healthy=1
    break
  fi
  sleep 1
done

if [ "$healthy" -ne 1 ]; then
  echo "update.sh: health check failed after restart" >&2
  echo "  expected version: v$NEW_VERSION" >&2
  if [ -n "${body:-}" ]; then
    echo "  last response:    $body" >&2
  fi
  echo "  service: $(systemctl is-active "$SERVICE" 2>/dev/null || true)" >&2
  echo "  logs:    journalctl -u $SERVICE -n 50 --no-pager" >&2
  echo "  rollback:" >&2
  echo "    cd $APP_DIR && git reset --hard $OLD_REV && $BUN install --frozen-lockfile && $BUN run build && systemctl restart $SERVICE" >&2
  exit 1
fi

echo "==> Updated to v$NEW_VERSION ($NEW_SHORT); $SERVICE is healthy"
