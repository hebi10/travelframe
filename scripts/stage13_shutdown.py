"""Persist capture evidence before the emulator action starts teardown."""
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
import time


def record(root):
    data = json.loads((root / "capture-manifest.json").read_text())
    if data.get("fatalError") or data["failed"] or not data["passed"] or data["passed"] != len(data["captures"]):
        raise ValueError("Stage13 capture is incomplete")
    marker = dict(captured=data["passed"], completedAt=datetime.now(timezone.utc).isoformat(),
                  monotonic=time.monotonic())
    (root / "capture-completed.json").write_text(json.dumps(marker) + "\n")
    print(marker, flush=True)


def verify(root, outcome):
    path = root / "capture-completed.json"
    if not path.exists():
        if outcome == "success":
            raise ValueError("Capture evidence missing")
        return  # Only pre-completion errors are eligible for transport classification.
    marker = json.loads(path.read_text())
    elapsed = time.monotonic() - marker["monotonic"]
    failed = outcome != "success" or not 0 <= elapsed <= 120
    result = dict(elapsedSeconds=elapsed, outcome=outcome, limitSeconds=120, failed=failed)
    (root / "shutdown.json").write_text(json.dumps(result) + "\n")
    if failed:
        raise ValueError(f"Emulator shutdown failed after {marker['captured']} successful captures: {result}")


if __name__ == "__main__":
    directory = Path("artifacts/stage13") / sys.argv[2]
    if sys.argv[1] == "record":
        record(directory)
    else:
        verify(directory, sys.argv[3])
