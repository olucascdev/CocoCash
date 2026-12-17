#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
: "${BACKUP_REMOTE_DEST:?set BACKUP_REMOTE_DEST to an off-VPS destination}"
tool=${BACKUP_REMOTE_TOOL:-rclone}
case "$tool" in rclone|rsync) ;; *) echo 'BACKUP_REMOTE_TOOL must be rclone or rsync' >&2; exit 2;; esac

snapshot=$(./scripts/backup.sh)
name=${snapshot##*/}
[[ $name =~ ^cococash-[0-9]{8}-[0-9]{6}\.db$ ]] || { echo 'unexpected backup filename' >&2; exit 1; }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
docker compose cp "backend:$snapshot" "$tmp/$name" >/dev/null
case "$tool" in
  rclone) rclone copyto "$tmp/$name" "${BACKUP_REMOTE_DEST%/}/$name" ;;
  rsync) rsync -av --protect-args "$tmp/$name" "${BACKUP_REMOTE_DEST%/}/$name" ;;
esac
echo "Copied $name to offsite storage"
