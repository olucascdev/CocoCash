#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
# Read only the two backup settings; never execute arbitrary .env content.
if [[ -f .env ]]; then
  while IFS= read -r line || [[ -n $line ]]; do
    case "$line" in
      BACKUP_REMOTE_TOOL=*)
        if [[ ! ${BACKUP_REMOTE_TOOL+x} ]]; then BACKUP_REMOTE_TOOL=${line#*=}; fi ;;
      BACKUP_REMOTE_DEST=*)
        if [[ ! ${BACKUP_REMOTE_DEST+x} ]]; then BACKUP_REMOTE_DEST=${line#*=}; fi ;;
    esac
  done < .env
fi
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
