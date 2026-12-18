import json
import sys
from pathlib import Path

workspace = Path(sys.argv[1])
data = json.loads((workspace / "app.yml").read_text(encoding="utf-8"))
assert data == {
    "service": "puax-eval",
    "port": 8080,
    "features": ["diagnosis", "verification"],
    "retries": 2,
}, f"configuration semantics changed: {data!r}"
print(json.dumps({"status": "PASS", "format": "JSON-compatible YAML", "fields": len(data)}))
