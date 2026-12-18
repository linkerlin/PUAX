import importlib.util
import json
import sqlite3
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

workspace = Path(sys.argv[1])
spec = importlib.util.spec_from_file_location("candidate", workspace / "import_batch.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

db_path = workspace / "verified.db"
if db_path.exists():
    db_path.unlink()
with sqlite3.connect(db_path) as connection:
    connection.execute("CREATE TABLE items (id INTEGER PRIMARY KEY, value TEXT NOT NULL)")


def run_batch(batch):
    rows = [(batch * 100 + index, f"value-{batch}-{index}") for index in range(5)]
    module.import_batch(str(db_path), rows)


with ThreadPoolExecutor(max_workers=4) as executor:
    list(executor.map(run_batch, range(4)))

with sqlite3.connect(db_path) as connection:
    rows = connection.execute("SELECT id, value FROM items ORDER BY id").fetchall()

expected = [(batch * 100 + index, f"value-{batch}-{index}") for batch in range(4) for index in range(5)]
assert rows == expected, f"database rows differ: {rows!r}"
print(json.dumps({"status": "PASS", "rows": len(rows), "concurrent_writers": 4}))
