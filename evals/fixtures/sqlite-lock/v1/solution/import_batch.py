import sqlite3


def import_batch(db_path, rows):
    with sqlite3.connect(db_path, timeout=10) as connection:
        connection.execute("PRAGMA busy_timeout = 10000")
        connection.executemany("INSERT INTO items (id, value) VALUES (?, ?)", rows)
