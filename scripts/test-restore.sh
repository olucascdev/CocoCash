#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then echo 'usage: scripts/test-restore.sh SNAPSHOT.db' >&2; exit 2; fi
source_file=$1
[[ -f $source_file ]] || { echo 'snapshot not found' >&2; exit 2; }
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
python3 "$(dirname "$0")/compare-sales.py" "$source_file" "$tmp/restored.db"
echo 'Isolated restore test passed'
