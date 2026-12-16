#!/usr/bin/env python3
"""Host-only tests for strict C7 Android visual evidence review."""
import importlib.util
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from test_verify_body_frame_os_qa import valid_png

SCRIPT = Path(__file__).resolve().with_name("verify-frame-journal-c7.py")
SPEC = importlib.util.spec_from_file_location("frame_journal_c7", SCRIPT)
c7 = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(c7)


class FrameJournalC7Test(unittest.TestCase):
    def test_all_fixed_variant_screens_are_required_once(self):
        cases = [{"variant": variant, "screen": screen}
                 for variant, screens in c7.EXPECTED_BY_VARIANT.items() for screen in screens]
        self.assertEqual(len(cases), 176)
        self.assertEqual({name: len(screens) for name, screens in c7.EXPECTED_BY_VARIANT.items()},
                         {"dark-100": 43, "light-100": 42, "dark-130": 25,
                          "light-130": 25, "dark-150": 19, "light-150": 22})
        problems = []
        c7.inspect_capture_matrix("phone-360dp", cases, problems)
        self.assertEqual(problems, [])
        for variant, screen in (("dark-130", "video-library"), ("light-150", "project-stats")):
            incomplete = [row for row in cases if row != {"variant": variant, "screen": screen}]
            problems = []
            c7.inspect_capture_matrix("phone-360dp", incomplete, problems)
            self.assertTrue(any(variant in item and screen in item for item in problems))
        for altered in (cases[:-1] + [cases[0]], cases[:-1] + [{"variant": "dark-130", "screen": "undefined"}]):
            problems = []
            c7.inspect_capture_matrix("phone-360dp", altered, problems)
            self.assertTrue(problems)

    def test_non_action_account_xml_must_be_a_valid_android_hierarchy(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            folder = root / "dark-100"
            folder.mkdir()
            png = valid_png()
            (folder / "account.png").write_bytes(png)
            record = {"screen": "account", "width": 1, "height": 1, "sha256": hashlib.sha256(png).hexdigest()}
            for content in ("", "<hierarchy", "<not-hierarchy/>"):
                (folder / "account.xml").write_text(content, encoding="utf-8")
                with self.assertRaises(ValueError):
                    c7.os_qa.verify_screenshot(root, record, ("dark-100",), (1, 1))

    def test_profile_rejects_wrong_observed_pixels_or_density(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "phone-360dp"
            folder.mkdir()
            data = {"profile": "phone-360dp", "pixelSize": "720x1600", "densityDpi": 320,
                    "screenWidthDp": 360, "displayEvidence": {"requestedPixels": [720, 1600],
                    "observedPixels": [720, 1600], "density": 320,
                    "densityReadback": c7.os_qa.parse_android_density("Physical density: 420\nOverride density: 320\n")}, "sourceCommit": "a" * 40,
                    "prHeadCommit": "a" * 40, "apkSha256": "b" * 64,
                    "captureMatrix": list(c7.VARIANTS), "passed": 0, "failed": 0, "captures": []}
            for key, value in (("density", 240), ("observedPixels", [824, 1832])):
                original = data["displayEvidence"][key]
                data["displayEvidence"][key] = value
                (folder / "capture-manifest.json").write_text(json.dumps(data), encoding="utf-8")
                problems = []
                c7.analyze_profile(folder, problems)
                self.assertTrue(any("display geometry" in problem for problem in problems))
                data["displayEvidence"][key] = original
            valid = data["displayEvidence"]["densityReadback"]
            for good in (valid, c7.os_qa.parse_android_density("Physical density: 320\n")):
                data["displayEvidence"]["densityReadback"] = good
                (folder / "capture-manifest.json").write_text(json.dumps(data), encoding="utf-8")
                problems = []
                c7.analyze_profile(folder, problems)
                self.assertFalse(any("actual Android density" in problem for problem in problems))
            for bad in (None, {**valid, "observedDpi": 240},
                        {**valid, "raw": "Physical density: 420\nOverride density: 240\n"},
                        {**valid, "raw": "Physical density: 420\nOverride density: 320\nOverride density: 240\n"}):
                data["displayEvidence"]["densityReadback"] = bad
                (folder / "capture-manifest.json").write_text(json.dumps(data), encoding="utf-8")
                problems = []
                c7.analyze_profile(folder, problems)
                self.assertTrue(any("actual Android density" in problem for problem in problems))

    def test_report_binds_all_profiles_to_expected_actual_sdk_source_and_apk(self):
        source, apk = "a" * 40, "b" * 64

        def result(directory, problems):
            return {"profile": directory.name, "captures": 176,
                    "variantCounts": {variant: 1 for variant in c7.VARIANTS},
                    "sourceCommit": source, "prHeadCommit": source, "apkSha256": apk,
                    "androidDevice": {"sdk": 26, "release": "8.0.0", "buildFingerprint": "test"}}

        with tempfile.TemporaryDirectory() as tmp, patch.object(c7, "analyze_profile", side_effect=result):
            root = Path(tmp)
            report = c7.build_report(root, root / "ok", 26, source, apk)
            self.assertEqual(report["result"], "PASS")
            self.assertEqual(report["androidSdk"], 26)
            self.assertIn("SDK 26", report["limitations"][0])
            for args in ((35, source, apk), (26, "c" * 40, apk), (26, source, "d" * 64)):
                report = c7.build_report(root, root / "wrong", *args)
                self.assertEqual(report["result"], "FAIL")

    def test_old_report_does_not_claim_api_35_without_device_evidence(self):
        def result(directory, problems):
            return {"profile": directory.name, "captures": 176,
                    "variantCounts": {variant: 1 for variant in c7.VARIANTS},
                    "sourceCommit": "a" * 40, "prHeadCommit": "a" * 40,
                    "apkSha256": "b" * 64, "androidDevice": None}

        with tempfile.TemporaryDirectory() as tmp, patch.object(c7, "analyze_profile", side_effect=result):
            root = Path(tmp)
            report = c7.build_report(root, root / "old")
            self.assertIsNone(report["androidSdk"])
            self.assertIn("not recorded", report["limitations"][0])
            report = c7.build_report(root, root / "strict", 35)
            self.assertEqual(report["result"], "FAIL")

    def test_matrix_is_complete_and_contains_main_four_tabs(self):
        self.assertEqual(len(c7.PROFILES) * len(c7.VARIANTS), 24)
        self.assertEqual(set(c7.VARIANTS), {
            "dark-100", "light-100", "dark-130", "light-130", "dark-150", "light-150"
        })
        self.assertTrue({"camera", "records", "video-home", "settings"}.issubset(c7.PRIMARY))
        self.assertIn("measurements", c7.PRIMARY)
        self.assertIn("plans", c7.PRIMARY)
        self.assertIn("camera-color-panel", c7.FULL_EXTRA)
        self.assertIn("camera-permission-denied", c7.ACTION_REQUIREMENTS)

    def test_real_clickable_button_bounds_are_required(self):
        xml = (
            '<hierarchy>'
            '<node text="시작하기" enabled="true" clickable="true" bounds="[12,50][210,110]"/>'
            '</hierarchy>'
        )
        self.assertEqual(c7.native_action_bounds(xml, "시작하기", 360, 640), [12, 50, 210, 110])
        with self.assertRaisesRegex(ValueError, "Enabled on-screen"):
            c7.native_action_bounds(xml, "나중에 보기", 360, 640)
        invalid = xml.replace('enabled="true"', 'enabled="false"')
        with self.assertRaisesRegex(ValueError, "Enabled on-screen"):
            c7.native_action_bounds(invalid, "시작하기", 360, 640)
        offscreen = xml.replace("[12,50][210,110]", "[12,630][210,670]")
        with self.assertRaisesRegex(ValueError, "Enabled on-screen"):
            c7.native_action_bounds(offscreen, "시작하기", 360, 640)

    def test_large_font_create_project_button_must_not_split_into_two_lines(self):
        def text_node(top, bottom):
            return (
                '<hierarchy><node class="android.widget.TextView" text="프로젝트 만들기" '
                f'enabled="true" bounds="[396,{top}][660,{bottom}]"/></hierarchy>'
            )
        self.assertEqual(c7.project_create_button_text_height_dp(text_node(1400, 1452), 320), 26)
        with self.assertRaisesRegex(ValueError, "still wraps"):
            c7.project_create_button_text_height_dp(text_node(1386, 1524), 320)
        records_xml = (
            '<hierarchy><node class="android.widget.TextView" text="새 프로젝트" '
            'bounds="[80,461][284,660]"/></hierarchy>'
        )
        records_one_line_xml = (
            '<hierarchy><node class="android.widget.TextView" text="새 프로젝트" '
            'bounds="[120,461][340,594]"/></hierarchy>'
        )
        self.assertEqual(
            c7.project_create_button_text_height_dp(records_one_line_xml, 320, "새 프로젝트"),
            66.5,
        )
        with self.assertRaisesRegex(ValueError, "still wraps"):
            c7.project_create_button_text_height_dp(records_xml, 320, "새 프로젝트")
        with self.assertRaisesRegex(ValueError, "text node"):
            c7.project_create_button_text_height_dp('<hierarchy/>', 320)

    def test_missing_profile_fails_and_preserves_failure_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            root, output = Path(tmp) / "capture", Path(tmp) / "reports"
            root.mkdir()
            report = c7.build_report(root, output)
            self.assertEqual(report["result"], "FAIL")
            self.assertEqual(report["actualCells"], 0)
            self.assertTrue(any("missing capture-manifest.json" in problem for problem in report["problems"]))
            self.assertTrue((output / "c7-report.json").is_file())
            self.assertTrue((output / "c7-report.md").is_file())

    def test_mismatched_native_commit_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            profile = root / "phone-360dp"
            profile.mkdir()
            (profile / "capture-manifest.json").write_text(json.dumps({
                "profile": "phone-360dp",
                "sourceCommit": "local",
                "prHeadCommit": "unknown",
                "captureMatrix": ["dark-100"],
                "passed": 0,
                "failed": 0,
                "captures": [],
            }), encoding="utf-8")
            problems = []
            result = c7.analyze_profile(profile, problems)
            self.assertIsNotNone(result)
            self.assertTrue(any("source commit" in p for p in problems))
            self.assertTrue(any("HEAD commit" in p for p in problems))
            self.assertTrue(any("six C7 variants" in p for p in problems))

if __name__ == "__main__":
    unittest.main()
