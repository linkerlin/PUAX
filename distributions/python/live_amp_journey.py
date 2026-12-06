import json
import sys

from puax_amp import PuaxAmpMiddleware


middleware = PuaxAmpMiddleware(base_url=sys.argv[1], default_session_id="live-python-session")
envelope = middleware.on_user_prompt("为什么还不行？")
assert envelope.spec == "AMP/0.1"
assert envelope.state.happened is True
assert envelope.state.role
print(json.dumps({"channel": "python-http", "spec": envelope.spec, "role": envelope.state.role}))
