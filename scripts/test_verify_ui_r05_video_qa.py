#!/usr/bin/env python3
"""Exercise the independent screenshot verifier using real FFmpeg decoding."""
import copy
import hashlib
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET
import zlib
from types import SimpleNamespace

import verify_ui_r05_video_qa as video


def png_chunk(name, payload):
    return (struct.pack(">I", len(payload)) + name + payload
            + struct.pack(">I", zlib.crc32(name + payload) & 0xffffffff))


def screenshot_png(corrupt_pixels=False):
    width, height = 720, 1200
    header = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    # Both fixtures have valid PNG chunks and CRCs. The corrupt fixture has an
    # invalid zlib stream, so its header, dimensions and recorded hash still pass.
    pixels = (b"invalid-zlib-stream-" * 12 if corrupt_pixels else
              zlib.compress((b"\x00" + b"\x00" * width) * height))
    return (video.PNG + png_chunk(b"IHDR", header) + png_chunk(b"IDAT", pixels)
            + png_chunk(b"IEND", b""))


class ScreenshotEvidenceTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.directory = Path(self.temporary.name)
        self.path = self.directory / "video-detail.png"

    def write_evidence(self, png, xml="<hierarchy><node /></hierarchy>"):
        self.path.write_bytes(png)
        self.path.with_suffix(".xml").write_text(xml, encoding="utf-8")
        self.path.with_suffix(".json").write_text(json.dumps({
            "status": "captured", "sha256": hashlib.sha256(png).hexdigest(),
        }), encoding="utf-8")

    def test_valid_original_png_and_hierarchy_keep_existing_output(self):
        png = screenshot_png()
        self.write_evidence(png)
        result = video.png_verified(self.path)
        self.assertEqual(result, {"screen": "video-detail", "width": 720, "height": 1200})
        self.assertEqual(self.path.read_bytes(), png)

    def test_same_hash_with_corrupt_compressed_pixels_is_rejected(self):
        png = screenshot_png(corrupt_pixels=True)
        self.write_evidence(png)
        metadata = json.loads(self.path.with_suffix(".json").read_text(encoding="utf-8"))
        self.assertEqual(metadata["sha256"], hashlib.sha256(png).hexdigest())
        with self.assertRaisesRegex(AssertionError, "PNG decode"):
            video.png_verified(self.path)

    def test_parseable_xml_without_android_hierarchy_root_is_rejected(self):
        self.write_evidence(screenshot_png(), "<layout><node /></layout>")
        with self.assertRaisesRegex(AssertionError, "hierarchy"):
            video.png_verified(self.path)

    def test_corrupt_png_causes_independent_audit_to_report_fail(self):
        root = self.directory / "native"
        profile = root / "phone-412dp"
        profile.mkdir(parents=True)
        self.path = profile / "video-export-completion.png"
        self.write_evidence(screenshot_png(corrupt_pixels=True))
        apk = self.directory / "qa.apk"
        apk.write_bytes(b"synthetic apk")
        (root / "ui-r05-native-qa.json").write_text(json.dumps({
            "status": "pass", "emulatorOnly": True, "syntheticData": True,
            "realARM64Playback": "NOT_TESTED", "apkSha256": hashlib.sha256(apk.read_bytes()).hexdigest(),
        }), encoding="utf-8")
        output = self.directory / "audit"
        with patch.object(sys, "argv", ["verify_ui_r05_video_qa.py", "--root", str(root),
                                       "--apk", str(apk), "--output", str(output)]):
            with self.assertRaises(SystemExit) as result:
                video.main()
        self.assertEqual(result.exception.code, 1)
        report = json.loads((output / "ui-r05-native-audit.json").read_text(encoding="utf-8"))
        self.assertEqual(report["status"], "FAIL")
        self.assertIn("PNG decode", report["errors"][0])

    def test_invalid_xml_and_mismatched_hash_are_rejected(self):
        png = screenshot_png()
        self.write_evidence(png, "<hierarchy>")
        with self.assertRaises(ET.ParseError):
            video.png_verified(self.path)
        self.write_evidence(png)
        self.path.with_suffix(".json").write_text(json.dumps({"status": "captured", "sha256": "0" * 64}),
                                                  encoding="utf-8")
        with self.assertRaisesRegex(AssertionError, "hash mismatch"):
            video.png_verified(self.path)


class LegacyIndependentVideoAuditTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        folder = Path(self.temporary.name)
        self.root = folder / "native"
        self.profile = self.root / "phone-412dp"
        self.profile.mkdir(parents=True)
        self.apk = folder / "qa.apk"
        self.apk.write_bytes(b"synthetic apk")
        mp4 = b"\x00\x00\x00\x20ftypmp42" + b"synthetic video bytes" * 4
        (self.profile / "native-video-smoke.mp4").write_bytes(mp4)
        digest = hashlib.sha256(mp4).hexdigest()
        app = "/data/data/com.haebi.photoguide"
        path = app + "/files/made-videos/123-demo.mp4"
        alternate = "/data/user/0/com.haebi.photoguide/files/made-videos/123-demo.mp4"
        self.success = {
            "screen": "video-native-export", "status": "captured", "createClicks": 1,
            "albumSaved": True, "firstFrameDecoded": True, "intervalPixelEvidence": [{}, {}, {}],
            "guestQuotaAfter": {"count": 1}, "sha256": digest, "bytes": len(mp4),
            "video": {"id": "123-demo", "projectId": "qa-demo-project", "uri": "file://" + alternate,
                      "photoIds": ["qa-demo-photo-1", "qa-demo-photo-2", "qa-demo-photo-3"]},
            "videoPathEvidence": {
                "status": "verified-api26-fd", "pathSyntaxValidated": True, "androidSdk": 26,
                "appUid": 10077, "appStopped": True, "shellTransportVerified": True,
                "appPrivateDirectory": app, "persistedVideoUri": "file://" + alternate,
                "uriVideoDirectory": alternate.rsplit("/", 1)[0], "appVideoDirectory": app + "/files/made-videos",
                "negativeProbes": {"wrongUid": True, "wrongFile": True},
                "capture": {"device": "253", "inode": "3412", "mode": "8180", "appUid": 10077,
                            "hardLinks": 1, "byteCount": len(mp4), "sha256": digest, "remoteSha256": digest,
                            "fd3Target": path, "fd4Target": alternate},
            },
        }
        self.write_results()

    def write_results(self, action=None):
        other = [{"screen": screen, "status": "captured", "createClicks": 1,
                  "videosUnchanged": True, "guestQuotaUnchanged": True}
                 for screen in ("video-missing-original", "video-corrupt-original", "video-background-cancel")]
        report = {"status": "pass", "emulatorOnly": True, "syntheticData": True,
                  "realARM64Playback": "NOT_TESTED", "apkSha256": hashlib.sha256(self.apk.read_bytes()).hexdigest(),
                  "captures": other + [self.success]}
        (self.root / "ui-r05-native-qa.json").write_text(json.dumps(report), encoding="utf-8")
        (self.profile / "video-native-export.json").write_text(json.dumps(self.success if action is None else action),
                                                                encoding="utf-8")

    def audit(self, expected_sdk):
        probe = {"streams": [{"codec_type": "video", "codec_name": "h264", "width": 720, "height": 960,
                               "nb_read_frames": "9"}], "format": {"duration": "0.3"}}
        with patch.object(video, "png_verified", return_value={}), \
                patch.object(video.subprocess, "run", return_value=SimpleNamespace(stdout=json.dumps(probe).encode())):
            return video.verify(self.root, self.apk, expected_sdk)

    def test_api26_valid_fd_evidence_passes_and_missing_probes_fail(self):
        self.assertEqual(self.audit(26)["status"], "PASS")
        del self.success["videoPathEvidence"]["negativeProbes"]
        self.write_results()
        with self.assertRaisesRegex(ValueError, "negative probes"):
            self.audit(26)

    def test_api26_requires_separate_action_record_and_explicit_actual_sdk(self):
        self.write_results(action={})
        with self.assertRaisesRegex(AssertionError, "differs from its summary"):
            self.audit(26)
        self.success["videoPathEvidence"]["androidSdk"] = 35
        self.write_results()
        with self.assertRaisesRegex(ValueError, "API 26"):
            self.audit(26)

    def test_each_legacy_sdk_requires_matching_fd_evidence_and_unmodified_mp4(self):
        baseline = copy.deepcopy(self.success)
        for sdk in (26, 27, 28):
            with self.subTest(sdk=sdk):
                self.success = copy.deepcopy(baseline)
                evidence = self.success["videoPathEvidence"]
                evidence.update(status=f"verified-api{sdk}-fd", androidSdk=sdk)
                self.write_results()
                self.assertEqual(self.audit(sdk)["status"], "PASS")
                valid = copy.deepcopy(self.success)
                other_sdk = 27 if sdk == 26 else 26
                changes = (
                    ("missing evidence", lambda row: row.pop("videoPathEvidence")),
                    ("wrong status", lambda row: row["videoPathEvidence"].update(status="verified-exact")),
                    ("another SDK status", lambda row: row["videoPathEvidence"].update(status=f"verified-api{other_sdk}-fd")),
                    ("another matching evidence SDK", lambda row: row["videoPathEvidence"].update(
                        status=f"verified-api{other_sdk}-fd", androidSdk=other_sdk)),
                    ("another SDK number", lambda row: row["videoPathEvidence"].update(androidSdk=35)),
                    ("string SDK", lambda row: row["videoPathEvidence"].update(androidSdk=str(sdk))),
                    ("missing negative probes", lambda row: row["videoPathEvidence"].pop("negativeProbes")),
                    ("failed wrong-file probe", lambda row: row["videoPathEvidence"]["negativeProbes"].update(wrongFile=False)),
                    ("different FD path", lambda row: row["videoPathEvidence"]["capture"].update(fd4Target="/sdcard/other.mp4")),
                    ("remote hash mismatch", lambda row: row["videoPathEvidence"]["capture"].update(remoteSha256="0" * 64)),
                    ("received byte count mismatch", lambda row: row["videoPathEvidence"]["capture"].update(byteCount=1)),
                )
                for label, change in changes:
                    self.success = copy.deepcopy(valid)
                    change(self.success)
                    self.write_results()
                    with self.subTest(sdk=sdk, case=label), self.assertRaises(ValueError):
                        self.audit(sdk)
                self.success = valid
                self.write_results(action={})
                with self.assertRaisesRegex(AssertionError, "differs from its summary"):
                    self.audit(sdk)

    def test_legacy_api35_audit_remains_compatible_without_fd_evidence(self):
        del self.success["videoPathEvidence"]
        self.write_results()
        self.assertEqual(self.audit(29)["status"], "PASS")
        self.assertEqual(self.audit(35)["status"], "PASS")
        self.assertEqual(self.audit(None)["status"], "PASS")

    def test_cli_forwards_expected_sdk_and_reports_missing_fd_evidence(self):
        del self.success["videoPathEvidence"]
        self.write_results()
        for sdk in (26, 27, 28):
            output = Path(self.temporary.name) / f"result-{sdk}"
            args = ["verify_ui_r05_video_qa.py", "--root", str(self.root), "--apk", str(self.apk),
                    "--output", str(output), "--expected-sdk", str(sdk)]
            with self.subTest(sdk=sdk), patch.object(sys, "argv", args), \
                    patch.object(video, "png_verified", return_value={}):
                with self.assertRaises(SystemExit) as result:
                    video.main()
                self.assertEqual(result.exception.code, 1)
                report = json.loads((output / "ui-r05-native-audit.json").read_text(encoding="utf-8"))
                self.assertEqual(report["status"], "FAIL")
                self.assertIn(f"API {sdk} FD", report["errors"][0])


if __name__ == "__main__":
    unittest.main()
