#!/usr/bin/env python3
"""Contract tests for combining independently captured Android evidence."""
import hashlib
import importlib.util
import json
from pathlib import Path
import struct
import tempfile
import unittest

import combine_os_qa_captures as combine
import verify_body_frame_os_qa as verifier


APK = "a" * 64
stage6_spec = importlib.util.spec_from_file_location(
    "stage6_checker", Path(__file__).with_name("check-stage6-visual-artifacts.py"))
stage6_checker = importlib.util.module_from_spec(stage6_spec)
stage6_spec.loader.exec_module(stage6_checker)


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


def sample_png(width, height):
    # Only a synthetic header is needed here; real PNG decoding is a separate CI gate.
    return b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\x0dIHDR" + struct.pack(">II", width, height)


def make_action(profile, screen, directory):
    record = {"profile": profile, "screen": screen, "status": "captured", "createClicks": 1}
    if screen != "video-native-export":
        record.update(videosUnchanged=True, guestQuotaUnchanged=True)
    if screen == "video-background-cancel":
        record.update(encoderStartObserved=True, markerAcknowledgement={"markerObserved": True},
                      pidBefore="123", pidAfter="123")
    if screen == "video-native-export":
        data = b"synthetic mp4 evidence"
        (directory / "native-video-smoke.mp4").write_bytes(data)
        record.update(sha256=hashlib.sha256(data).hexdigest(), albumSaved=True, firstFrameDecoded=True,
                      expectedPhotos=3, expectedFrames=9, expectedDuration=0.3,
                      guestQuotaAfter={"count": 1},
                      video={"photoIds": ["qa-demo-photo-1", "qa-demo-photo-2", "qa-demo-photo-3"]},
                      probe={"codec": "h264", "width": 720, "height": 960, "duration": 0.3, "frames": 9},
                      intervalPixelEvidence=[{}, {}, {}])
    write_json(directory / f"{screen}.json", record)
    return record


def make_screenshot(directory, profile, screen, geometry, variant=None):
    directory.mkdir(parents=True, exist_ok=True)
    data = sample_png(*geometry[:2])
    (directory / f"{screen}.png").write_bytes(data)
    (directory / f"{screen}.xml").write_text("<hierarchy />", encoding="utf-8")
    record = {"profile": profile, "screen": screen, "status": "captured", "width": geometry[0],
              "height": geometry[1], "sha256": hashlib.sha256(data).hexdigest(), "foreground": "test app"}
    if variant:
        record["variant"] = variant
    write_json(directory / f"{screen}.json", record)
    return record


def make_part(parts, scenario, profile):
    root = parts / (("native-" if scenario == "all" else "stage6-") + profile)
    directory = root / profile
    directory.mkdir(parents=True)
    geometry = (verifier.NATIVE_GEOMETRY if scenario == "all" else verifier.STAGE6_GEOMETRY)[profile]
    (directory / "device.txt").write_text(
        f"Physical size: {geometry[0]}x{geometry[1]}\nPhysical density: {geometry[2]}\n35\n", encoding="utf-8")
    records = []
    if scenario == "all":
        for screen in verifier.NATIVE_SCREENS:
            if screen in verifier.NATIVE_ACTION_RESULTS:
                records.append(make_action(profile, screen, directory))
            else:
                records.append(make_screenshot(directory, profile, screen, geometry))
    else:
        for variant in verifier.STAGE6_VARIANTS:
            screens = list(verifier.STAGE6_SCREENS)
            if variant == "dark-100":
                screens.append("empty-projects")
            if variant == "dark-150":
                screens.append("onboarding-large-font")
            for screen in screens:
                records.append(make_screenshot(directory / variant, profile, screen, geometry, variant))
    manifest = {"scenario": scenario, "selectedProfile": profile, "apkSha256": APK,
                "package": "com.haebi.photoguide", "captures": records, "captured": len(records), "failed": 0}
    if scenario == "visual":
        manifest["visualDesignMatrix"] = {
            "profiles": [{"name": profile, "size": f"{geometry[0]}x{geometry[1]}",
                          "density": geometry[2], "widthDp": verifier.STAGE6_PROFILES[profile]}],
            "variants": [{"name": name, "theme": values[0], "appFont": values[1], "systemFontScale": values[2]}
                         for name, values in verifier.STAGE6_VARIANTS.items()],
            "screens": list(verifier.STAGE6_SCREENS), "screenshotsAreActualAndroid": True,
            "designGuideMatchRequiresVisualReview": True, "notTested": ["synthetic fixture"],
            "displaySettleEvidence": {profile: {"requestedPixels": list(geometry[:2]),
                                                  "observedPixels": list(geometry[:2]), "density": geometry[2]}},
        }
    write_json(root / "capture-manifest.json", manifest)
    return root


class CombineCaptureTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.output = Path(self.temp.name) / "capture"
        self.parts = self.output / "parts"
        for profile in verifier.NATIVE_PROFILES:
            make_part(self.parts, "all", profile)
        for profile in verifier.STAGE6_PROFILES:
            make_part(self.parts, "visual", profile)

    def manifest(self, part):
        return json.loads((self.parts / part / "capture-manifest.json").read_text(encoding="utf-8"))

    def put_manifest(self, part, data):
        write_json(self.parts / part / "capture-manifest.json", data)

    def test_combined_evidence_preserves_bytes_and_passes_existing_structure_checks(self):
        original = self.parts / "stage6-phone-360dp" / "phone-360dp" / "dark-100" / "camera.png"
        raw = original.read_bytes()
        original_xml = original.with_suffix(".xml").read_bytes()
        original_manifest = (self.parts / "native-mobile" / "capture-manifest.json").read_bytes()
        video = (self.parts / "native-mobile" / "mobile" / "native-video-smoke.mp4").read_bytes()
        combine.combine(self.parts, self.output, APK)
        self.assertEqual(raw, (self.output / "stage6" / "phone-360dp" / "dark-100" / "camera.png").read_bytes())
        self.assertEqual(original_xml, (self.output / "stage6" / "phone-360dp" / "dark-100" / "camera.xml").read_bytes())
        self.assertEqual(original_manifest, (self.output / "native" / "part-manifests" / "mobile.json").read_bytes())
        self.assertEqual(video, (self.output / "native" / "mobile" / "native-video-smoke.mp4").read_bytes())
        native = json.loads((self.output / "native" / "capture-manifest.json").read_text(encoding="utf-8"))
        visual = json.loads((self.output / "stage6" / "capture-manifest.json").read_text(encoding="utf-8"))
        self.assertNotIn("selectedProfile", native)
        self.assertNotIn("selectedProfile", visual)
        self.assertEqual((native["captured"], visual["captured"]), (84, 200))
        self.assertEqual(len(visual["visualDesignMatrix"]["profiles"]), 4)
        # Synthetic fixtures have only PNG headers, so the CI FFmpeg decode gate remains separate.
        result = verifier.verify_capture_sets(self.output / "native", self.output / "stage6", APK, 35,
                                              screenshot_check=lambda *_: None)
        self.assertEqual(result, {"nativeRecords": 84, "stage6Records": 200})
        problems, observations, _ = stage6_checker.inspect(self.output / "stage6")
        self.assertEqual(problems, [])
        self.assertEqual(len(observations), 200)

    def test_wrong_identity_failure_or_duplicate_never_creates_output(self):
        part = "native-mobile"
        baseline = self.manifest(part)
        cases = [
            ("scenario", "visual"), ("selectedProfile", "tablet"), ("apkSha256", "b" * 64),
            ("captured", 41), ("failed", 1), ("fatalError", "capture failed"),
            ("diagnosticErrors", {"logcat": "failed"}),
        ]
        for key, value in cases:
            with self.subTest(key=key):
                changed = dict(baseline)
                changed[key] = value
                self.put_manifest(part, changed)
                with self.assertRaises(ValueError):
                    combine.combine(self.parts, self.output, APK)
                self.assertFalse((self.output / "native").exists())
                self.assertFalse((self.output / "stage6").exists())
        changed = dict(baseline)
        changed["captures"] = list(baseline["captures"])
        changed["captures"][1] = changed["captures"][0]
        self.put_manifest(part, changed)
        with self.assertRaises(ValueError):
            combine.combine(self.parts, self.output, APK)
        self.assertFalse((self.output / "native").exists())

    def test_inconsistent_visual_variants_and_missing_screen_are_rejected(self):
        part = "stage6-phone-412dp"
        baseline = self.manifest(part)
        changed = json.loads(json.dumps(baseline))
        changed["visualDesignMatrix"]["variants"][0]["theme"] = "light"
        self.put_manifest(part, changed)
        with self.assertRaises(ValueError):
            combine.combine(self.parts, self.output, APK)
        changed = json.loads(json.dumps(baseline))
        changed["visualDesignMatrix"]["screens"].pop()
        self.put_manifest(part, changed)
        with self.assertRaises(ValueError):
            combine.combine(self.parts, self.output, APK)
        self.assertFalse((self.output / "native").exists())

    def test_missing_png_xml_action_or_video_is_rejected_before_output(self):
        paths = [
            ("stage6-phone-360dp/phone-360dp/dark-100/camera.png"),
            ("stage6-phone-360dp/phone-360dp/dark-100/camera.xml"),
            ("native-mobile/mobile/video-background-cancel.json"),
            ("native-mobile/mobile/native-video-smoke.mp4"),
        ]
        for relative in paths:
            with self.subTest(path=relative):
                path = self.parts / relative
                contents = path.read_bytes()
                path.unlink()
                with self.assertRaises(ValueError):
                    combine.combine(self.parts, self.output, APK)
                self.assertFalse((self.output / "native").exists())
                self.assertFalse((self.output / "stage6").exists())
                path.write_bytes(contents)

    def test_tampered_capture_action_or_mixed_android_sdk_is_rejected(self):
        image = self.parts / "stage6-phone-360dp" / "phone-360dp" / "dark-100" / "camera.png"
        raw = image.read_bytes()
        image.write_bytes(raw + b"tampered")
        with self.assertRaises(ValueError):
            combine.combine(self.parts, self.output, APK)
        image.write_bytes(raw)

        action = self.parts / "native-mobile" / "mobile" / "video-background-cancel.json"
        raw = action.read_bytes()
        changed = json.loads(raw.decode("utf-8"))
        changed["videosUnchanged"] = False
        write_json(action, changed)
        with self.assertRaises(ValueError):
            combine.combine(self.parts, self.output, APK)
        action.write_bytes(raw)

        device = self.parts / "native-tablet" / "tablet" / "device.txt"
        device.write_text(device.read_text(encoding="utf-8").replace("\n35\n", "\n26\n"), encoding="utf-8")
        with self.assertRaises(ValueError):
            combine.combine(self.parts, self.output, APK)
        self.assertFalse((self.output / "native").exists())
        self.assertFalse((self.output / "stage6").exists())

    def test_existing_output_is_never_overwritten(self):
        existing = self.output / "stage6"
        existing.mkdir()
        sentinel = existing / "existing.txt"
        sentinel.write_text("keep", encoding="utf-8")
        with self.assertRaises(ValueError):
            combine.combine(self.parts, self.output, APK)
        self.assertEqual(sentinel.read_text(encoding="utf-8"), "keep")
        self.assertFalse((self.output / "native").exists())


if __name__ == "__main__":
    unittest.main()
