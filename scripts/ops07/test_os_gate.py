import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import check_os_qa_gate as gate
import stage13_shutdown as shutdown


class OSChecks(unittest.TestCase):
    def test_latest_manual_run_blocks_until_success(self):
        sha = "a" * 40
        runs = []

        def query(path):
            if path == "git/ref/heads/main":
                return {"object": {"sha": sha}}
            self.assertIn("head_sha=" + sha, path)
            return {"workflow_runs": runs, "total_count": len(runs)}

        gate.verify(sha, query)
        run = dict(head_sha=sha, head_branch="main", path=".github/workflows/" + gate.WORKFLOW,
                   event="workflow_dispatch", run_number=1, status="completed", conclusion="success")
        runs.append(run)
        for state in ["cancelled", "failure", None]:
            runs.insert(0, dict(run, run_number=2, conclusion=state,
                                status="completed" if state else "in_progress"))
            with self.assertRaisesRegex(ValueError, "blocked"):
                gate.verify(sha, query)
            runs.pop(0)
        gate.verify(sha, query)
        with self.assertRaises(ValueError):
            gate.verify(sha, lambda path: {"total_count": 1, "workflow_runs": []})

    def test_delayed_shutdown_fails_without_destroying_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            manifest = root / "capture-manifest.json"
            manifest.write_text(json.dumps(dict(captures=[{}] * 176, passed=176, failed=0)))
            with patch.object(shutdown.time, "monotonic", side_effect=[1, 2, 125, 10]):
                shutdown.record(root)
                shutdown.verify(root, "success")
                for state in ("success", "failure"):
                    with self.assertRaisesRegex(ValueError, "176 successful captures"):
                        shutdown.verify(root, state)
                    self.assertTrue(json.loads((root / "shutdown.json").read_text())["failed"])
                    self.assertEqual(json.loads(manifest.read_text())["passed"], 176)
