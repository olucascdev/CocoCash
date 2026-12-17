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


allow_empty = "--allow-empty" in sys.argv[1:]
paths = [arg for arg in sys.argv[1:] if arg != "--allow-empty"]
if len(paths) != 2:
    raise SystemExit("usage: compare-sales.py [--allow-empty] BEFORE.db AFTER.db")
before, after = map(totals, paths)
if not before and not allow_empty:
    raise SystemExit("No sales found; pass --allow-empty only for an intentionally empty database")
for user_id, status, count, cents in before:
    print(f"{user_id} {status}: count={count} amount_cents={cents}")
if before != after:
    print("Sales differ:", before, after, file=sys.stderr)
    raise SystemExit(1)
print(f"Sales match across {len(before)} account/status groups")
