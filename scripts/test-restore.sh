#!/usr/bin/env bash
set -euo pipefail

allow_empty=()
if [[ ${1:-} == --allow-empty ]]; then allow_empty=(--allow-empty); shift; fi
if [[ $# -ne 2 ]]; then echo 'usage: scripts/test-restore.sh [--allow-empty] SNAPSHOT.db REFERENCE.db' >&2; exit 2; fi
source_file=$1
reference_file=$2
[[ -f $source_file && -f $reference_file ]] || { echo 'snapshot or reference not found' >&2; exit 2; }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp "$source_file" "$tmp/restored.db"
python3 - "$tmp/restored.db" <<'PY'
import sqlite3, sys
db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
assert db.execute("SELECT COUNT(*) FROM schema_migrations").fetchone()[0] >= 1
db.close()
PY
python3 "$(dirname "$0")/compare-sales.py" "${allow_empty[@]}" "$reference_file" "$tmp/restored.db"
echo 'Isolated restore test passed'
