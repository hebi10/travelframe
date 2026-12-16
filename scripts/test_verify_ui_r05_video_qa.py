#!/usr/bin/env python3
"""Exercise the independent screenshot verifier using real FFmpeg decoding."""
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


if __name__ == "__main__":
    unittest.main()
