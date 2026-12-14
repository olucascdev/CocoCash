#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 || ! $1 =~ ^cococash-[0-9]{8}-[0-9]{6}\.db$ ]]; then
  echo 'usage: scripts/restore.sh cococash-YYYYMMDD-HHMMSS.db' >&2
  exit 2
fi

cd "$(dirname "${BASH_SOURCE[0]}")/.."
backup_file="/backups/$1"

# Verify while the backend is still running, before the maintenance window.
docker compose run --rm --no-deps --entrypoint /app/backup backend verify "$backup_file"
docker compose stop backend

# A one-off container shares the data and backup volumes with the backend.
# Copy first; then preserve the old database and any WAL/SHM sidecars.
docker compose run --rm --no-deps --entrypoint /bin/sh \
  -e "BACKUP_FILE=$backup_file" backend -ec '
    set -eu
    database_path=${SQLITE_PATH:-/data/cococash.db}
    stamp=$(date -u +%Y%m%d-%H%M%S)
    candidate="$database_path.restore-$stamp.tmp"
    cp "$BACKUP_FILE" "$candidate"
    chmod 600 "$candidate"
    /app/backup verify "$candidate"
    if [ -e "$database_path" ]; then
      mv "$database_path" "$database_path.pre-restore-$stamp"
    fi
    for suffix in -wal -shm; do
      if [ -e "$database_path$suffix" ]; then
        mv "$database_path$suffix" "$database_path$suffix.pre-restore-$stamp"
      fi
    done
    mv "$candidate" "$database_path"
  '

docker compose up -d backend
docker compose ps backend
