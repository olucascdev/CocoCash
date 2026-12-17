#!/usr/bin/env python3
"""Read-only comparison of sale counts and totals by account and status."""
import sqlite3
import sys


def totals(path):
    db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        return db.execute("""SELECT user_id, status, COUNT(*), COALESCE(SUM(amount_cents), 0)
                             FROM sales GROUP BY user_id, status ORDER BY user_id, status""").fetchall()
    finally:
        db.close()


if len(sys.argv) != 3:
    raise SystemExit("usage: compare-sales.py BEFORE.db AFTER.db")
before, after = map(totals, sys.argv[1:])
if before != after:
    print("Sales differ:", before, after, file=sys.stderr)
    raise SystemExit(1)
print(f"Sales match across {len(before)} account/status groups")
