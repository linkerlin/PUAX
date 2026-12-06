"""AMP/1.0-draft 公共符合性状态机（无第三方依赖）。"""


def evaluate_credential(credential, context):
    status = credential.get("status", "unknown")
    if status == "revoked":
        return {"valid": False, "reason": "revoked"}
    if status == "stale":
        return {"valid": False, "reason": credential.get("invalidation_reason") or "stale"}
    if status != "active":
        return {"valid": False, "reason": "unknown"}
    if (
        credential.get("contract_revision") != context.get("contract_revision")
        or credential.get("code_revision") != context.get("code_revision")
    ):
        return {"valid": False, "reason": "合同或代码 revision 已变化"}
    return {"valid": True, "reason": "active"}


def validate_envelope_shape(envelope):
    required = {"spec", "event", "events", "blocks", "gate", "state", "evidence", "degradation"}
    return (
        isinstance(envelope, dict)
        and required.issubset(envelope)
        and envelope.get("spec") == "AMP/1.0-draft"
        and isinstance(envelope.get("events"), list)
        and isinstance(envelope.get("blocks"), list)
        and isinstance(envelope.get("state"), dict)
    )


class Amp1Conformance:
    def __init__(self):
        self.lifecycle = "active"
        self.processed = set()

    def apply(self, event):
        event_id = event["event_id"]
        if event_id in self.processed:
            return {"happened": False, "lifecycle": self.lifecycle, "outcome": "not_proposed", "disposition": "duplicate"}
        event_type = event["event"]
        if self.lifecycle == "stopped" and event_type not in {"SessionStart", "UserPromptSubmit"}:
            return {"happened": False, "lifecycle": "stopped", "outcome": "unknown", "disposition": "session_stopped"}
        if self.lifecycle == "stopped" and event_type in {"SessionStart", "UserPromptSubmit"}:
            self.lifecycle = "active"
        happened = False
        outcome = "not_proposed"
        if event_type == "Stop":
            self.lifecycle = "stopped"
            outcome = "unknown"
        elif event_type == "UserPromptSubmit" and "user_frustration" in event.get("detected_triggers", []):
            happened = True
        self.processed.add(event_id)
        return {
            "happened": happened,
            "lifecycle": self.lifecycle,
            "outcome": outcome,
            "disposition": "applied" if happened else "silent",
        }


def run_trace(case):
    machine = Amp1Conformance()
    result = machine.apply({"event_id": "unused", "event": "SessionStart", "session_id": "unused"})
    for step in case["steps"]:
        result = machine.apply(step)
    return result
