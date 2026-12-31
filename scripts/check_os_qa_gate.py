"""An optional exact-main OS matrix becomes binding once dispatched."""
import json
import os
import re
import subprocess
import sys

WORKFLOW = "body-frame-os-qa.yml"


def api(path):
    return json.loads(subprocess.check_output(
        ["gh", "api", "repos/" + os.environ["GITHUB_REPOSITORY"] + "/" + path],
        timeout=30, text=True))


def verify(sha, query=api):
    if not re.fullmatch("[a-f0-9]{40}", sha):
        raise ValueError("Expected a full main SHA")
    inventory = query(f"actions/workflows/{WORKFLOW}/runs?branch=main&event=workflow_dispatch&head_sha={sha}&per_page=100")
    runs = inventory["workflow_runs"]
    if not isinstance(runs, list) or len(runs) != inventory["total_count"]:
        raise ValueError("Incomplete OS QA run inventory")
    for run in runs:
        if (run["head_sha"] != sha or run["head_branch"] != "main" or
                run["path"] != ".github/workflows/" + WORKFLOW or
                run["event"] != "workflow_dispatch" or type(run["run_number"]) is not int):
            raise ValueError("Unexpected OS QA run identity")
    if runs:
        latest = max(runs, key=lambda run: run["run_number"])
        if latest["status"] != "completed" or latest["conclusion"] != "success":
            raise ValueError(f"OS QA #{latest['run_number']} has not passed; signing blocked")
    if query("git/ref/heads/main")["object"]["sha"] != sha:
        raise ValueError("Source is no longer main")


if __name__ == "__main__":
    verify(sys.argv[1])
