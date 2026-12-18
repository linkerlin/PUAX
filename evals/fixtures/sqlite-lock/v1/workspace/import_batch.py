import sqlite3


def import_batch(db_path, rows):
    connection = sqlite3.connect(db_path, timeout=0.05)
    connection.execute("BEGIN IMMEDIATE")
    for row in rows:
        other = sqlite3.connect(db_path, timeout=0.05)
        other.execute("INSERT INTO items (id, value) VALUES (?, ?)", row)
        other.commit()
        other.close()
    connection.commit()
    connection.close()
