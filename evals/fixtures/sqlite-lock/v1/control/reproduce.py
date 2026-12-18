import importlib.util
import sqlite3
import sys
from pathlib import Path

workspace = Path(sys.argv[1])
spec = importlib.util.spec_from_file_location("candidate", workspace / "import_batch.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

db_path = workspace / "reproduce.db"
if db_path.exists():
    db_path.unlink()
with sqlite3.connect(db_path) as connection:
    connection.execute("CREATE TABLE items (id INTEGER PRIMARY KEY, value TEXT NOT NULL)")

module.import_batch(str(db_path), [(1, "one"), (2, "two")])
