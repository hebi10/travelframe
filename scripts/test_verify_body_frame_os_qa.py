#!/usr/bin/env python3
"""Regression tests for fixed OS coverage and the mocked Actions aggregation."""
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import struct
import tempfile
import textwrap
import unittest
from unittest.mock import Mock
import zlib

ROOT = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("os_qa", ROOT / "verify_body_frame_os_qa.py")
audit = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(audit)


def valid_png(width=1, height=1):
    def chunk(kind, payload):
        body = kind + payload
        return struct.pack(">I", len(payload)) + body + struct.pack(">I", zlib.crc32(body) & 0xffffffff)
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    rows = (b"\0" + bytes(width * 3)) * height
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


class FixedEvidenceCoverageTest(unittest.TestCase):
    def test_native_duration_matches_single_frame_tolerance(self):
        tolerance = 1 / 30 + 0.0001
        for value in (0.3, 0.3 + tolerance - 1e-12, 0.3 - tolerance + 1e-12):
            self.assertTrue(audit.valid_native_duration(value), value)
        for value in (0.3 + tolerance + 1e-6, 0.3 - tolerance - 1e-6, None, float("nan"), True):
            self.assertFalse(audit.valid_native_duration(value), value)

    def fixture(self, root, sdk=35):
        native, stage6 = root / "native", root / "stage6"
        native.mkdir()
        stage6.mkdir()
        apk_sha = "b" * 64
        mp4_bytes = b"synthetic mp4"
        mp4_sha = hashlib.sha256(mp4_bytes).hexdigest()
        native_records = []
        for profile in audit.NATIVE_PROFILES:
            directory = native / profile
            directory.mkdir()
            width, height, density = audit.NATIVE_GEOMETRY[profile]
            (directory / "device.txt").write_text(f"Override size: {width}x{height}\nOverride density: {density}\n{sdk}\n")
            (directory / "native-video-smoke.mp4").write_bytes(mp4_bytes)
            for screen in audit.NATIVE_SCREENS:
                row = {"profile": profile, "screen": screen, "status": "captured", "sha256": "1" * 64}
                if screen in audit.NATIVE_ACTION_RESULTS:
                    row["createClicks"] = 1
                    if screen == "video-native-export":
                        row.update(sha256=mp4_sha, albumSaved=True, firstFrameDecoded=True, expectedPhotos=3,
                                   expectedFrames=9, expectedDuration=0.3, guestQuotaAfter={"count": 1},
                                   video={"photoIds": ["qa-demo-photo-1", "qa-demo-photo-2", "qa-demo-photo-3"]},
                                   probe={"codec": "h264", "width": 720, "height": 960, "duration": 0.3, "frames": "9"},
                                   intervalPixelEvidence=[{}, {}, {}])
                        if sdk == 26:
                            app = "/data/data/com.haebi.photoguide"
                            path = app + "/files/made-videos/123-demo.mp4"
                            alternate = "/data/user/0/com.haebi.photoguide/files/made-videos/123-demo.mp4"
                            row.update(bytes=len(mp4_bytes), video={
                                "id": "123-demo", "projectId": "qa-demo-project", "uri": "file://" + alternate,
                                "photoIds": ["qa-demo-photo-1", "qa-demo-photo-2", "qa-demo-photo-3"]},
                                videoPathEvidence={
                                    "status": "verified-api26-fd", "pathSyntaxValidated": True, "androidSdk": 26,
                                    "appUid": 10077, "appStopped": True, "shellTransportVerified": True,
                                    "appPrivateDirectory": app, "persistedVideoUri": "file://" + alternate,
                                    "uriVideoDirectory": alternate.rsplit("/", 1)[0],
                                    "appVideoDirectory": app + "/files/made-videos",
                                    "negativeProbes": {"wrongUid": True, "wrongFile": True},
                                    "capture": {"device": "253", "inode": "3412", "mode": "8180",
                                                "appUid": 10077, "hardLinks": 1, "byteCount": len(mp4_bytes),
                                                "sha256": mp4_sha, "remoteSha256": mp4_sha,
                                                "fd3Target": path, "fd4Target": alternate},
                                })
                    else:
                        row.update(videosUnchanged=True, guestQuotaUnchanged=True)
                        if screen == "video-background-cancel":
                            row.update(encoderStartObserved=True, markerAcknowledgement={"markerObserved": True},
                                       pidBefore="123", pidAfter="123")
                    (directory / (screen + ".json")).write_text(json.dumps(row), encoding="utf-8")
                native_records.append(row)
        native_manifest = {"scenario": "all", "apkSha256": apk_sha, "captured": 84, "failed": 0,
                           "captures": native_records}
        visual_records = [{"profile": p, "variant": v, "screen": s, "status": "captured", "sha256": "2" * 64}
                          for p in audit.STAGE6_PROFILES for v in audit.STAGE6_VARIANTS for s in audit.STAGE6_SCREENS]
        for profile in audit.STAGE6_PROFILES:
            visual_records.extend([
                {"profile": profile, "variant": "dark-100", "screen": "empty-projects", "status": "captured", "sha256": "2" * 64},
                {"profile": profile, "variant": "dark-150", "screen": "onboarding-large-font", "status": "captured", "sha256": "2" * 64},
            ])
        matrix = {
            "profiles": [{"name": name, "widthDp": width,
                          "size": f"{audit.STAGE6_GEOMETRY[name][0]}x{audit.STAGE6_GEOMETRY[name][1]}",
                          "density": audit.STAGE6_GEOMETRY[name][2]}
                         for name, width in audit.STAGE6_PROFILES.items()],
            "variants": [{"name": name, "theme": value[0], "appFont": value[1], "systemFontScale": value[2]}
                         for name, value in audit.STAGE6_VARIANTS.items()],
            "screens": list(audit.STAGE6_SCREENS),
            "displaySettleEvidence": {name: {"requestedPixels": [geom[0], geom[1]],
                                               "observedPixels": [geom[0], geom[1]], "density": geom[2]}
                                      for name, geom in audit.STAGE6_GEOMETRY.items()},
        }
        for name, (width, height, density) in audit.STAGE6_GEOMETRY.items():
            folder = stage6 / name
            folder.mkdir()
            (folder / "device.txt").write_text(f"Override size: {width}x{height}\nOverride density: {density}\n{sdk}\n")
        visual_manifest = {"scenario": "visual", "apkSha256": apk_sha, "captured": 200, "failed": 0,
                           "visualDesignMatrix": matrix, "captures": visual_records}
        return native, stage6, apk_sha, native_manifest, visual_manifest

    def write_manifests(self, native, stage6, original, visual):
        (native / "capture-manifest.json").write_text(json.dumps(original), encoding="utf-8")
        (stage6 / "capture-manifest.json").write_text(json.dumps(visual), encoding="utf-8")

    def test_fixed_84_and_200_records_require_all_profiles_and_screens(self):
        with tempfile.TemporaryDirectory() as tmp:
            native, stage6, sha, original, visual = self.fixture(Path(tmp))
            self.write_manifests(native, stage6, original, visual)
            screenshot = Mock()
            self.assertEqual(audit.verify_capture_sets(native, stage6, sha, 35, screenshot),
                             {"nativeRecords": 84, "stage6Records": 200})
            self.assertEqual(screenshot.call_count, 276)
            cases = []
            changed = copy.deepcopy(original)
            changed["captures"][0] = copy.deepcopy(changed["captures"][1])
            cases.append((changed, visual))
            changed = copy.deepcopy(original)
            changed["captures"][0]["status"] = "failed"
            cases.append((changed, visual))
            changed = copy.deepcopy(visual)
            changed["visualDesignMatrix"]["screens"].remove("account")
            cases.append((original, changed))
            changed = copy.deepcopy(visual)
            changed["captures"][0] = copy.deepcopy(changed["captures"][1])
            cases.append((original, changed))
            changed = copy.deepcopy(visual)
            changed["visualDesignMatrix"]["variants"][0]["systemFontScale"] = 1.5
            cases.append((original, changed))
            changed = copy.deepcopy(visual)
            changed["visualDesignMatrix"]["displaySettleEvidence"]["phone-360dp"]["density"] = 240
            cases.append((original, changed))
            changed = copy.deepcopy(visual)
            changed["visualDesignMatrix"]["profiles"][0]["size"] = "824x1832"
            cases.append((original, changed))
            for old, new in cases:
                self.write_manifests(native, stage6, old, new)
                with self.subTest(old=old is original, new=new is visual), self.assertRaises(ValueError):
                    audit.verify_capture_sets(native, stage6, sha, 35, Mock())
            self.write_manifests(native, stage6, original, visual)
            action = native / "mobile" / "video-missing-original.json"
            action.write_text("{}", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "action result"):
                audit.verify_capture_sets(native, stage6, sha, 35, Mock())
            row = next(r for r in original["captures"] if r["profile"] == "mobile" and r["screen"] == "video-missing-original")
            action.write_text(json.dumps(dict(row, status="failed")), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "action result"):
                audit.verify_capture_sets(native, stage6, sha, 35, Mock())
            row["guestQuotaUnchanged"] = False
            action.write_text(json.dumps(row), encoding="utf-8")
            self.write_manifests(native, stage6, original, visual)
            with self.assertRaisesRegex(ValueError, "changed stored videos or quota"):
                audit.verify_capture_sets(native, stage6, sha, 35, Mock())
            row["guestQuotaUnchanged"] = True
            action.write_text(json.dumps(row), encoding="utf-8")
            self.write_manifests(native, stage6, original, visual)
            (native / "mobile" / "device.txt").write_text("Override size: 720x1600\nOverride density: 240\n35\n")
            with self.assertRaisesRegex(ValueError, "display or SDK mismatch"):
                audit.verify_capture_sets(native, stage6, sha, 35, Mock())

    def test_screenshot_requires_original_png_hash_and_android_xml(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            directory = root / "mobile"
            directory.mkdir()
            png = valid_png()
            (directory / "camera.png").write_bytes(png)
            (directory / "camera.xml").write_text("<hierarchy/>", encoding="utf-8")
            record = {"screen": "camera", "sha256": hashlib.sha256(png).hexdigest(), "width": 1, "height": 1}
            audit.verify_screenshot(root, record, ("mobile",), (1, 1))
            with self.assertRaisesRegex(ValueError, "dimensions"):
                audit.verify_screenshot(root, record, ("mobile",), (2, 1))
            record["sha256"] = "0" * 64
            with self.assertRaisesRegex(ValueError, "hash mismatch"):
                audit.verify_screenshot(root, record, ("mobile",), (1, 1))
            record["sha256"] = hashlib.sha256(png).hexdigest()
            (directory / "camera.xml").write_text("<bad/>", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "hierarchy"):
                audit.verify_screenshot(root, record, ("mobile",), (1, 1))
            (directory / "camera.xml").write_text("<hierarchy/>", encoding="utf-8")
            broken = b"\x89PNG\r\n\x1a\n" + bytes(8) + struct.pack(">II", 1, 1) + bytes(20)
            (directory / "camera.png").write_bytes(broken)
            record["sha256"] = hashlib.sha256(broken).hexdigest()
            with self.assertRaisesRegex(ValueError, "PNG decode failed"):
                audit.verify_screenshot(root, record, ("mobile",), (1, 1))

    def test_api26_fd_evidence_must_match_the_actual_mp4_and_record(self):
        with tempfile.TemporaryDirectory() as tmp:
            native, stage6, sha, original, visual = self.fixture(Path(tmp), sdk=26)
            self.write_manifests(native, stage6, original, visual)
            self.assertEqual(audit.verify_capture_sets(native, stage6, sha, 26, Mock()),
                             {"nativeRecords": 84, "stage6Records": 200})
            cases = [
                ("missing evidence", lambda r: r.pop("videoPathEvidence")),
                ("wrong status", lambda r: r["videoPathEvidence"].update(status="verified-exact")),
                ("claimed wrong sdk", lambda r: r["videoPathEvidence"].update(androidSdk=35)),
                ("wrong uid", lambda r: r["videoPathEvidence"].update(appUid=0)),
                ("uid mismatch", lambda r: r["videoPathEvidence"]["capture"].update(appUid=10078)),
                ("app running", lambda r: r["videoPathEvidence"].update(appStopped=False)),
                ("unknown transport", lambda r: r["videoPathEvidence"].update(shellTransportVerified=False)),
                ("missing negative probes", lambda r: r["videoPathEvidence"].pop("negativeProbes")),
                ("wrong uid probe", lambda r: r["videoPathEvidence"]["negativeProbes"].update(wrongUid=False)),
                ("wrong file probe", lambda r: r["videoPathEvidence"]["negativeProbes"].update(wrongFile=False)),
                ("missing capture", lambda r: r["videoPathEvidence"].pop("capture")),
                ("unsafe fd", lambda r: r["videoPathEvidence"]["capture"].update(fd3Target="/sdcard/123-demo.mp4")),
                ("other filename", lambda r: r["videoPathEvidence"]["capture"].update(
                    fd4Target="/data/data/com.haebi.photoguide/files/made-videos/other.mp4")),
                ("bad uri", lambda r: r["videoPathEvidence"].update(persistedVideoUri="file:///sdcard/123-demo.mp4")),
                ("video uri mismatch", lambda r: r["video"].update(uri="file:///sdcard/123-demo.mp4")),
                ("different video", lambda r: r["video"].update(id="other")),
                ("remote hash", lambda r: r["videoPathEvidence"]["capture"].update(remoteSha256="0" * 64)),
                ("host hash", lambda r: r["videoPathEvidence"]["capture"].update(sha256="0" * 64)),
                ("short data", lambda r: r["videoPathEvidence"]["capture"].update(byteCount=1)),
                ("record size", lambda r: r.update(bytes=1)),
                ("symlink mode", lambda r: r["videoPathEvidence"]["capture"].update(mode="a1ff")),
                ("hard links", lambda r: r["videoPathEvidence"]["capture"].update(hardLinks=2)),
                ("invalid inode", lambda r: r["videoPathEvidence"]["capture"].update(inode="0")),
            ]
            for name, change in cases:
                with self.subTest(name=name):
                    changed = copy.deepcopy(original)
                    row = next(r for r in changed["captures"]
                               if r["profile"] == "mobile" and r["screen"] == "video-native-export")
                    change(row)
                    (native / "mobile" / "video-native-export.json").write_text(json.dumps(row), encoding="utf-8")
                    self.write_manifests(native, stage6, changed, visual)
                    with self.assertRaises(ValueError):
                        audit.verify_capture_sets(native, stage6, sha, 26, Mock())

            changed = copy.deepcopy(original)
            row = next(r for r in changed["captures"]
                       if r["profile"] == "mobile" and r["screen"] == "video-native-export")
            mp4 = native / "mobile" / "native-video-smoke.mp4"
            tampered = b"altered video"
            mp4.write_bytes(tampered)
            row["bytes"] = len(tampered)
            row["sha256"] = hashlib.sha256(tampered).hexdigest()
            row["videoPathEvidence"]["capture"].update(byteCount=len(tampered), sha256=row["sha256"])
            (native / "mobile" / "video-native-export.json").write_text(json.dumps(row), encoding="utf-8")
            self.write_manifests(native, stage6, changed, visual)
            with self.assertRaisesRegex(ValueError, "remote or host MP4 hash mismatch"):
                audit.verify_capture_sets(native, stage6, sha, 26, Mock())

    def test_prior_api35_requires_exact_visual_source_apk_and_mp4(self):
        source, apk = "a" * 40, "b" * 64
        with tempfile.TemporaryDirectory() as tmp:
            mp4 = Path(tmp) / "actual.mp4"
            mp4.write_bytes(b"synthetic mp4")
            mp4_sha = hashlib.sha256(mp4.read_bytes()).hexdigest()
            visual = {"result": "PASS", "captures": 704, "requiredCells": 24, "actualCells": 24, "problems": [],
                      "profiles": [{"profile": p, "captures": 176, "sourceCommit": source, "prHeadCommit": source,
                                    "apkSha256": apk, "androidDevice": {"sdk": 35}}
                                   for p in audit.STAGE13_PROFILES]}
            video = {"status": "PASS", "sha256": apk, "mp4Sha256": mp4_sha}
            native = {"status": "pass", "sourceHead": source, "apkSha256": apk}
            self.assertEqual(audit.verify_source_reports(visual, video, native, mp4, source, apk)["visualCaptures"], 704)
            bad_visual = copy.deepcopy(visual)
            bad_visual["profiles"][0]["sourceCommit"] = "c" * 40
            no_apk = copy.deepcopy(visual)
            del no_apk["profiles"][0]["apkSha256"]
            wrong_sdk = copy.deepcopy(visual)
            wrong_sdk["profiles"][0]["androidDevice"]["sdk"] = 36
            no_sdk = copy.deepcopy(visual)
            del no_sdk["profiles"][0]["androidDevice"]
            wrong_apk = copy.deepcopy(visual)
            wrong_apk["profiles"][0]["apkSha256"] = "c" * 64
            bad_video = dict(video, sha256="c" * 64)
            for v, r, n in ((bad_visual, video, native), (no_apk, video, native), (wrong_apk, video, native),
                            (no_sdk, video, native), (wrong_sdk, video, native), (visual, bad_video, native),
                            (visual, video, dict(native, sourceHead="c" * 40))):
                with self.assertRaises(ValueError):
                    audit.verify_source_reports(v, r, n, mp4, source, apk)
            mp4.write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "MP4 hash"):
                audit.verify_source_reports(visual, video, native, mp4, source, apk)


NODE_AGGREGATE_HARNESS = r"""
const realFs = require('fs');
const input = JSON.parse(realFs.readFileSync(0, 'utf8'));
const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
let report = null;
let failure = null;
const fakeFs = {
  mkdirSync() {},
  writeFileSync(path, contents) { report = JSON.parse(contents); },
  readFileSync() { return Buffer.from('synthetic apk'); }
};
const fakeCrypto = {
  createHash() {
    return {update() {return {digest() {return input.actualApk;}};}};
  }
};
const fakeChildProcess = {execFileSync() {return input.checkout + '\n';}};
function fakeRequire(name) {
  if (name === 'fs') return fakeFs;
  if (name === 'crypto') return fakeCrypto;
  if (name === 'child_process') return fakeChildProcess;
  throw new Error('Unexpected dependency: ' + name);
}
const github = {
  rest: {
    git: {getRef: async () => ({data:{object:{sha:input.main}}})},
    actions: {
      getWorkflowRun: async () => ({data:input.native}),
      listJobsForWorkflowRun: async () => ({data:input.jobs}),
      listWorkflowRunArtifacts: async () => ({})
    }
  },
  paginate: async () => input.artifacts
};
const context = {runId:701, sha:input.contextSha, ref:'refs/heads/main', repo:{owner:'hebi10', repo:'travelframe'}};
const core = {setFailed(message) {failure = message;}};
const fakeProcess = {env:{
  EXPECTED_MAIN_SHA:input.source, EXPECTED_APK_SHA256:input.apk,
  NATIVE_RUN_ID:'700', NATIVE_RUN_ATTEMPT:'1', GITHUB_RUN_ATTEMPT:String(input.attempt),
  JOB_RESULTS:JSON.stringify(input.needs)
}};
(async () => {
  await new AsyncFunction('require','github','context','core','process', input.script)(
    fakeRequire, github, context, core, fakeProcess
  );
  realFs.writeFileSync(1, JSON.stringify({report, failure}));
})().catch(error => {realFs.writeFileSync(2, String(error)); process.exit(1);});
"""


class MockedGithubAggregateTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        workflow = (ROOT.parent / ".github/workflows/body-frame-os-qa.yml").read_text(encoding="utf-8")
        aggregate = workflow.split("\n  aggregate:\n", 1)[1]
        cls.script = textwrap.dedent(aggregate.split("          script: |\n", 1)[1]
                                     .split("\n      - name: Preserve OS matrix aggregate result", 1)[0])

    def fixture(self):
        apis = ["26", "27", "28", "29", "30", "31", "32", "33", "34", "36", "37.0"]
        source, apk, run, attempt = "a" * 40, "b" * 64, 701, 1
        jobs = [{"name": "prepare", "status": "completed", "conclusion": "success"}]
        artifacts = [{"name": f"os-qa-provenance-{run}-{attempt}", "expired": False, "size_in_bytes": 10}]
        for api in apis:
            for job in ("capture", "visual", "video", "video-verify"):
                jobs.append({"name": f"os-{job}-{api}", "status": "completed", "conclusion": "success"})
            for kind in ("capture", "visual", "video", "video-audit"):
                artifacts.append({"name": f"os-qa-{kind}-{api}-{run}-{attempt}", "expired": False, "size_in_bytes": 10})
            for profile in audit.STAGE13_PROFILES:
                jobs.append({"name": f"os-stage13-{api}-{profile}", "status": "completed", "conclusion": "success"})
                artifacts.append({"name": f"os-qa-stage13-{api}-{profile}-{run}-{attempt}", "expired": False, "size_in_bytes": 10})
        jobs.append({"name": "aggregate", "status": "in_progress", "conclusion": None})
        return {"script": self.script, "source": source, "apk": apk, "actualApk": apk,
                "checkout": source, "main": source, "contextSha": source, "attempt": attempt,
                "native": {"head_sha": source, "head_branch": "main", "status": "completed",
                           "conclusion": "success", "run_attempt": 1},
                "jobs": {"total_count": 90, "jobs": jobs}, "artifacts": artifacts,
                "needs": {name: {"result": "success"} for name in
                          ("prepare", "capture", "stage13", "visual", "video", "video_verify")}}

    def run_mock(self, fixture):
        result = subprocess.run(["node", "-e", NODE_AGGREGATE_HARNESS], input=json.dumps(fixture),
                                text=True, capture_output=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_requires_all_90_jobs_and_89_uploaded_artifacts(self):
        fixture = self.fixture()
        result = self.run_mock(fixture)
        self.assertEqual(result["report"]["result"], "PASS")
        self.assertEqual(result["report"]["requiredJobs"], 89)
        self.assertEqual(result["report"]["requiredUploadedArtifacts"], 89)
        self.assertIsNone(result["failure"])

    def test_fail_closed_on_job_and_artifact_loss_failure_expiry_or_duplication(self):
        cases = []
        fixture = self.fixture()
        fixture["jobs"]["jobs"].pop(1)
        cases.append(fixture)
        fixture = self.fixture()
        fixture["jobs"]["jobs"][1]["conclusion"] = "failure"
        cases.append(fixture)
        fixture = self.fixture()
        fixture["jobs"]["jobs"][1]["conclusion"] = "skipped"
        cases.append(fixture)
        fixture = self.fixture()
        fixture["artifacts"].pop()
        cases.append(fixture)
        fixture = self.fixture()
        fixture["artifacts"][0]["expired"] = True
        cases.append(fixture)
        fixture = self.fixture()
        fixture["artifacts"][0]["size_in_bytes"] = 0
        cases.append(fixture)
        fixture = self.fixture()
        del fixture["artifacts"][0]["size_in_bytes"]
        cases.append(fixture)
        fixture = self.fixture()
        duplicate = dict(fixture["artifacts"][0], expired=True)
        fixture["artifacts"].append(duplicate)
        cases.append(fixture)
        for fixture in cases:
            with self.subTest(case=cases.index(fixture)):
                result = self.run_mock(fixture)
                self.assertEqual(result["report"]["result"], "FAIL")
                self.assertIsNotNone(result["failure"])

    def test_fail_closed_on_source_hash_or_attempt_changes(self):
        cases = []
        for field in ("main", "checkout", "contextSha", "actualApk"):
            fixture = self.fixture()
            fixture[field] = "c" * (64 if field == "actualApk" else 40)
            cases.append(fixture)
        fixture = self.fixture()
        fixture["native"]["run_attempt"] = 2
        cases.append(fixture)
        fixture = self.fixture()
        fixture["native"]["head_sha"] = "c" * 40
        cases.append(fixture)
        fixture = self.fixture()
        fixture["needs"]["stage13"]["result"] = "skipped"
        cases.append(fixture)
        fixture = self.fixture()
        fixture["attempt"] = 2
        cases.append(fixture)
        for fixture in cases:
            result = self.run_mock(fixture)
            self.assertEqual(result["report"]["result"], "FAIL")
            self.assertIsNotNone(result["failure"])


if __name__ == "__main__":
    unittest.main()
