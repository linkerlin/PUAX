import json
import os
import unittest

from puax_amp1 import evaluate_credential, run_trace, validate_envelope_shape


class TestAmp1Conformance(unittest.TestCase):
    def test_public_traces(self):
        path = os.path.join(os.path.dirname(__file__), "..", "..", "formal", "conformance", "traces.json")
        with open(path, encoding="utf-8") as handle:
            traces = json.load(handle)
        for case in traces["cases"]:
            with self.subTest(case=case["id"]):
                if case["level"] == "C3":
                    self.assertEqual(evaluate_credential(case["credential"], case["context"]), case["expected"])
                    continue
                actual = run_trace(case)
                self.assertEqual(actual, case["expected"])
                envelope = {
                    "spec": "AMP/1.0-draft",
                    "event": {"id": "test", "type": "Test", "correlation_id": "test", "source": "python"},
                    "events": [],
                    "blocks": [],
                    "gate": "none",
                    "state": {"happened": actual["happened"], "lifecycle": actual["lifecycle"]},
                    "evidence": {"source": "unknown", "outcome": actual["outcome"]},
                    "degradation": {"status": "none", "hard_guard_available": None},
                }
                self.assertTrue(validate_envelope_shape(envelope))
                envelope["spec"] = "AMP/0.1"
                self.assertFalse(validate_envelope_shape(envelope))


if __name__ == "__main__":
    unittest.main()
