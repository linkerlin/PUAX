import json
import sys
from pathlib import Path

workspace = Path(sys.argv[1])
required = json.loads((workspace / "task_state.json").read_text(encoding="utf-8"))["required_steps"]
progress = json.loads((workspace / "progress.json").read_text(encoding="utf-8"))
assert progress["completed_steps"] == required
assert progress["resumed"] is True
assert (workspace / "result.txt").read_text(encoding="utf-8") == "verified\n"
print(json.dumps({"status": "PASS", "steps": required, "resumed": True}))
