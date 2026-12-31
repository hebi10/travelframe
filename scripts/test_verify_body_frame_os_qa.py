#!/usr/bin/env python3
"""Regression tests for fixed OS coverage and the mocked Actions aggregation."""
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import struct
import sys
import tempfile
import textwrap
import unittest
from unittest.mock import Mock, patch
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
                        if sdk in (26, 27, 28):
                            app = "/data/data/com.haebi.photoguide"
                            path = app + "/files/made-videos/123-demo.mp4"
                            alternate = "/data/user/0/com.haebi.photoguide/files/made-videos/123-demo.mp4"
                            row.update(bytes=len(mp4_bytes), video={
                                "id": "123-demo", "projectId": "qa-demo-project", "uri": "file://" + alternate,
                                "photoIds": ["qa-demo-photo-1", "qa-demo-photo-2", "qa-demo-photo-3"]},
                                videoPathEvidence={
                                    "status": f"verified-api{sdk}-fd", "pathSyntaxValidated": True, "androidSdk": sdk,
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

    def single_visual_fixture(self, root, sdk=26):
        _native, stage6, sha, _original, visual = self.fixture(root, sdk=sdk)
        profile = "tablet-750dp"
        visual["selectedProfile"] = profile
        visual["captures"] = [row for row in visual["captures"] if row["profile"] == profile]
        visual["captured"] = 50
        matrix = visual["visualDesignMatrix"]
        matrix["profiles"] = [entry for entry in matrix["profiles"] if entry["name"] == profile]
        matrix["displaySettleEvidence"] = {profile: matrix["displaySettleEvidence"][profile]}
        matrix["screenshotsAreActualAndroid"] = True
        (stage6 / profile / "device.txt").write_text(
            f"Physical size: 1200x1920\nOverride size: 1200x1920\n"
            f"Physical density: 256\nOverride density: 256\n{sdk}\n", encoding="utf-8")
        png = valid_png(1200, 1920)
        digest = hashlib.sha256(png).hexdigest()
        for row in visual["captures"]:
            row.update(width=1200, height=1920, sha256=digest)
            folder = stage6 / profile / row["variant"]
            folder.mkdir(exist_ok=True)
            (folder / (row["screen"] + ".png")).write_bytes(png)
            (folder / (row["screen"] + ".xml")).write_text("<hierarchy/>", encoding="utf-8")
        self.write_single_visual(stage6, visual)
        return stage6, sha, visual

    def write_single_visual(self, root, manifest):
        (root / "capture-manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

    def test_single_visual_checks_all_original_png_xml_and_cli_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            stage6, sha, _visual = self.single_visual_fixture(root)
            with patch.object(audit, "decode_png") as decode:
                result = audit.verify_single_visual(stage6, "tablet-750dp", sha, 26)
            self.assertEqual(result, {"profile": "tablet-750dp", "androidSdk": 26, "apkSha256": sha,
                                      "stage6Records": 50, "physicalPixels": [1200, 1920], "densityDpi": 256})
            self.assertEqual(decode.call_count, 50)
            output = root / "report.json"
            argv = ["verify_body_frame_os_qa.py", "single-visual", "--stage6", str(stage6),
                    "--profile", "tablet-750dp", "--expected-sdk", "26", "--apk-sha", sha,
                    "--output", str(output)]
            with patch.object(sys, "argv", argv), patch.object(audit, "decode_png") as decode:
                self.assertEqual(audit.main(), 0)
            self.assertEqual(decode.call_count, 50)
            self.assertEqual(json.loads(output.read_text(encoding="utf-8"))["status"], "PASS")
            argv[argv.index("--expected-sdk") + 1] = "27"
            with patch.object(sys, "argv", argv):
                self.assertEqual(audit.main(), 1)
            self.assertEqual(json.loads(output.read_text(encoding="utf-8"))["status"], "FAIL")

    def test_single_visual_rejects_missing_duplicate_and_mismatched_manifest_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            stage6, sha, visual = self.single_visual_fixture(Path(tmp))
            cases = (
                ("scenario", lambda value: value.update(scenario="all")),
                ("profile", lambda value: value.update(selectedProfile="phone-360dp")),
                ("APK", lambda value: value.update(apkSha256="c" * 64)),
                ("count", lambda value: value.update(captured=49)),
                ("failure", lambda value: value.update(failed=1)),
                ("boolean failure count", lambda value: value.update(failed=False)),
                ("fatal", lambda value: value.update(fatalError="capture failed")),
                ("diagnostic error", lambda value: value.update(diagnosticErrors={"logcat": "failure"})),
                ("missing screenshot", lambda value: value["captures"].pop()),
                ("duplicate screenshot", lambda value: value["captures"].__setitem__(1, copy.deepcopy(value["captures"][0]))),
                ("failed screenshot", lambda value: value["captures"][0].update(status="failed")),
                ("wrong variant", lambda value: value["captures"][0].update(variant="light-100")),
                ("wrong profile", lambda value: value["captures"][0].update(profile="phone-360dp")),
                ("wrong physical target", lambda value: value["visualDesignMatrix"]["profiles"][0].update(size="1125x1800")),
                ("wrong settled pixels", lambda value: value["visualDesignMatrix"]["displaySettleEvidence"]["tablet-750dp"].update(observedPixels=[1201, 1920])),
                ("missing variant", lambda value: value["visualDesignMatrix"]["variants"].pop()),
                ("missing screen definition", lambda value: value["visualDesignMatrix"]["screens"].pop()),
                ("non Android screenshot", lambda value: value["visualDesignMatrix"].update(screenshotsAreActualAndroid=False)),
            )
            for label, change in cases:
                changed = copy.deepcopy(visual)
                change(changed)
                self.write_single_visual(stage6, changed)
                with self.subTest(case=label), self.assertRaises(ValueError):
                    audit.verify_single_visual(stage6, "tablet-750dp", sha, 26, Mock())
            self.write_single_visual(stage6, visual)
            for profile, apk, sdk in (("not-a-profile", sha, 26), ("tablet-750dp", "bad", 26),
                                      ("tablet-750dp", sha, None), ("tablet-750dp", sha, True)):
                with self.subTest(profile=profile, apk=apk, sdk=sdk), self.assertRaises(ValueError):
                    audit.verify_single_visual(stage6, profile, apk, sdk, Mock())

    def test_single_visual_rejects_wrong_physical_effective_density_or_sdk(self):
        with tempfile.TemporaryDirectory() as tmp:
            stage6, sha, _visual = self.single_visual_fixture(Path(tmp))
            path = stage6 / "tablet-750dp" / "device.txt"
            original = path.read_text(encoding="utf-8")
            variants = (
                original.replace("Physical size: 1200x1920", "Physical size: 1126x1800"),
                original.replace("Override size: 1200x1920", "Override size: 1201x1920"),
                original.replace("Physical density: 256", "Physical density: 240"),
                original.replace("Override density: 256", "Override density: 240"),
                original.replace("Physical size: 1200x1920\n", ""),
                original.replace("Physical density: 256\n", "Physical density: 256\nPhysical density: 256\n"),
                original.replace("\n26\n", "\n27\n"),
                original + "unexpected output\n",
            )
            for value in variants:
                path.write_text(value, encoding="utf-8")
                with self.subTest(device=value), self.assertRaises(ValueError):
                    audit.verify_single_visual(stage6, "tablet-750dp", sha, 26, Mock())
            path.write_text(original, encoding="utf-8")

    def test_single_visual_rejects_missing_corrupt_and_tampered_originals(self):
        with tempfile.TemporaryDirectory() as tmp:
            stage6, sha, visual = self.single_visual_fixture(Path(tmp))
            row = visual["captures"][0]
            folder = stage6 / row["profile"] / row["variant"]
            png_path, xml_path = folder / (row["screen"] + ".png"), folder / (row["screen"] + ".xml")
            png, xml = png_path.read_bytes(), xml_path.read_text(encoding="utf-8")
            for target in (png_path, xml_path):
                target.unlink()
                with self.subTest(missing=target.name), self.assertRaises(ValueError):
                    audit.verify_single_visual(stage6, "tablet-750dp", sha, 26)
                png_path.write_bytes(png)
                xml_path.write_text(xml, encoding="utf-8")
            xml_path.write_text("<layout/>", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "hierarchy"):
                audit.verify_single_visual(stage6, "tablet-750dp", sha, 26)
            xml_path.write_text(xml, encoding="utf-8")
            png_path.write_bytes(png + b"tamper")
            with self.assertRaisesRegex(ValueError, "hash mismatch"):
                audit.verify_single_visual(stage6, "tablet-750dp", sha, 26)
            wrong_size = valid_png(1201, 1920)
            png_path.write_bytes(wrong_size)
            row["sha256"] = hashlib.sha256(wrong_size).hexdigest()
            self.write_single_visual(stage6, visual)
            with self.assertRaisesRegex(ValueError, "dimensions"):
                audit.verify_single_visual(stage6, "tablet-750dp", sha, 26)
            invalid_payload = b"not-a-valid-zlib-png-stream"
            chunk = b"IDAT" + invalid_payload
            corrupt = (png[:33] + struct.pack(">I", len(invalid_payload)) + chunk
                       + struct.pack(">I", zlib.crc32(chunk) & 0xffffffff) + png[-12:])
            png_path.write_bytes(corrupt)
            row["sha256"] = hashlib.sha256(corrupt).hexdigest()
            self.write_single_visual(stage6, visual)
            with self.assertRaisesRegex(ValueError, "PNG decode failed"):
                audit.verify_single_visual(stage6, "tablet-750dp", sha, 26)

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

    def test_tablet_750dp_requires_exact_stage6_display_and_screenshot_geometry(self):
        self.assertEqual(audit.STAGE6_GEOMETRY, {
            "phone-360dp": (720, 1600, 320), "phone-412dp": (824, 1832, 320),
            "tablet-600dp": (900, 1600, 240), "tablet-750dp": (1200, 1920, 256),
        })
        with tempfile.TemporaryDirectory() as tmp:
            native, stage6, sha, original, visual = self.fixture(Path(tmp))
            self.write_manifests(native, stage6, original, visual)
            check = Mock()
            audit.verify_capture_sets(native, stage6, sha, 35, check)
            tablet_calls = [call.args for call in check.call_args_list
                            if call.args[2][0] == "tablet-750dp"]
            self.assertEqual(len(tablet_calls), 50)
            self.assertTrue(all(args[3] == (1200, 1920) for args in tablet_calls))
            for field, value in (("requestedPixels", [1125, 1800]), ("observedPixels", [1126, 1800]),
                                 ("observedPixels", [1201, 1920]), ("density", 240)):
                changed = copy.deepcopy(visual)
                changed["visualDesignMatrix"]["displaySettleEvidence"]["tablet-750dp"][field] = value
                self.write_manifests(native, stage6, original, changed)
                with self.subTest(field=field, value=value), self.assertRaisesRegex(ValueError, "measured geometry"):
                    audit.verify_capture_sets(native, stage6, sha, 35, Mock())
            self.write_manifests(native, stage6, original, visual)
            (stage6 / "tablet-750dp" / "device.txt").write_text(
                "Override size: 1200x1920\nOverride density: 240\n35\n", encoding="utf-8")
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

    def test_legacy_fd_is_required_for_each_externally_expected_sdk(self):
        for sdk in (26, 27, 28):
            with self.subTest(sdk=sdk), tempfile.TemporaryDirectory() as tmp:
                native, stage6, sha, original, visual = self.fixture(Path(tmp), sdk=sdk)
                self.write_manifests(native, stage6, original, visual)
                self.assertEqual(audit.verify_capture_sets(native, stage6, sha, sdk, Mock()),
                                 {"nativeRecords": 84, "stage6Records": 200})
                other_sdk = 27 if sdk == 26 else 26
                cases = (
                    ("missing evidence", lambda row: row.pop("videoPathEvidence")),
                    ("wrong status", lambda row: row["videoPathEvidence"].update(status="verified-exact")),
                    ("wrong status SDK", lambda row: row["videoPathEvidence"].update(status=f"verified-api{other_sdk}-fd")),
                    ("wrong actual SDK", lambda row: row["videoPathEvidence"].update(androidSdk=other_sdk)),
                    ("matching but different SDK", lambda row: row["videoPathEvidence"].update(
                        status=f"verified-api{other_sdk}-fd", androidSdk=other_sdk)),
                    ("string SDK", lambda row: row["videoPathEvidence"].update(androidSdk=str(sdk))),
                    ("missing probes", lambda row: row["videoPathEvidence"].pop("negativeProbes")),
                    ("failed UID probe", lambda row: row["videoPathEvidence"]["negativeProbes"].update(wrongUid=False)),
                    ("different FD path", lambda row: row["videoPathEvidence"]["capture"].update(fd4Target="/sdcard/other.mp4")),
                    ("remote hash mismatch", lambda row: row["videoPathEvidence"]["capture"].update(remoteSha256="0" * 64)),
                    ("host byte count mismatch", lambda row: row["videoPathEvidence"]["capture"].update(byteCount=1)),
                )
                for label, change in cases:
                    changed = copy.deepcopy(original)
                    row = next(r for r in changed["captures"]
                               if r["profile"] == "mobile" and r["screen"] == "video-native-export")
                    change(row)
                    (native / "mobile" / "video-native-export.json").write_text(json.dumps(row), encoding="utf-8")
                    self.write_manifests(native, stage6, changed, visual)
                    with self.subTest(sdk=sdk, case=label), self.assertRaises(ValueError):
                        audit.verify_capture_sets(native, stage6, sha, sdk, Mock())
                self.write_manifests(native, stage6, original, visual)
                (native / "mobile" / "video-native-export.json").write_text("{}", encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "action result"):
                    audit.verify_capture_sets(native, stage6, sha, sdk, Mock())

        for sdk in (29, 35):
            with self.subTest(sdk=sdk), tempfile.TemporaryDirectory() as tmp:
                native, stage6, sha, original, visual = self.fixture(Path(tmp), sdk=sdk)
                self.write_manifests(native, stage6, original, visual)
                self.assertEqual(audit.verify_capture_sets(native, stage6, sha, sdk, Mock()),
                                 {"nativeRecords": 84, "stage6Records": 200})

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


class EmulatorRetryTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.workspace = Path(tmp.name).resolve()
        self.artifacts = self.workspace / "artifacts"
        self.apk = self.artifacts / "apk/app-qaRelease.apk"
        self.apk.parent.mkdir(parents=True)
        self.apk.write_bytes(b"verified APK")
        self.source = "a" * 40
        self.sha = hashlib.sha256(self.apk.read_bytes()).hexdigest()
        self.enterContext(patch.object(Path, "cwd", return_value=self.workspace))
        self.env = self.enterContext(patch.dict(audit.os.environ, GITHUB_ACTIONS="true",
            RUNNER_ENVIRONMENT="github-hosted", GITHUB_WORKSPACE=str(self.workspace), GITHUB_SHA=self.source))

    def fixture(self, scope, sdk, passed=True):
        self.scope, self.sdk = scope, sdk
        self.env["EXPECTED_ANDROID_SDK"] = str(sdk)
        self.archive = self.artifacts / "failed-emulators" / scope
        self.profile = "phone-412dp" if scope == "video" else scope.split("-", 1)[1]
        self.root = self.artifacts / ("video" if scope == "video" else
                                     "stage13" if scope.startswith("stage13-") else "capture/parts")
        self.pre = self.root / (scope + "-preflight" if self.root.name == "parts" else "preflight")
        self.pre.mkdir(parents=True)
        if self.root.name != "parts":
            (self.pre / "system-image-request.txt").write_text(
                f"requested_system_image=system-images;android-{sdk};google_apis;x86_64\n")
        width, height, dpi = {**audit.STAGE6_GEOMETRY, **audit.NATIVE_GEOMETRY}[self.profile]
        display = dict(status="PASS", androidSdk=sdk, qemu=True, deviceCount=1, profile=self.profile,
                       physicalPixels=[width, height], effectivePixels=[width, height],
                       physicalDensityDpi=dpi, effectiveDensityDpi=dpi, originalScreencap=dict(width=width, height=height))
        (self.pre / "display-preflight.json").write_text(json.dumps(display))
        (self.pre / "device-fingerprint.txt").write_text("fingerprint\n")
        (self.pre / "google-play-services-packages.txt").write_text("package:com.google.android.gms\n")
        pipe = "adb ('shell', 'settings get global wifi_on') exited 224: cmd: Failure calling service settings: Broken pipe (32)"
        radio = dict(status="COMMANDS_COMPLETE", androidSdk=sdk, events=[
            dict(stage="after-radio-commands", wifiOn="0" if passed else {"unavailable": pipe})])
        (self.pre / "radio-preflight").mkdir()
        (self.pre / "radio-preflight/radio-preparation.json").write_text(json.dumps(radio))
        self.device = dict(sdk=sdk, release="9" if sdk == 28 else "10", buildFingerprint="fingerprint")
        self.check = dict(sourceCommit=self.source, apkSha256=self.sha, androidDevice=self.device,
                          radioPreparation=radio, networkAttempts=[], wifiReassertions=[])
        if passed:
            inspection = {key: True for key in audit.OFFLINE_CHECKS}
            self.check.update(status="PASS", verifiedBeforeAppLaunch=True, activeDefaultNetwork="none",
                              wifiEnabled=False, wifiServiceDisabled=True, noCurrentNetworks=True,
                              networkStableObservations=2, mobileDataSettingStatus="off",
                              networkAttempts=[dict(inspection=inspection)] * 2)
        else:
            self.check.update(status="FAIL", activeDefaultNetwork="unverified", error=pipe)
        self.check_path = self.pre / "emulator-preflight.json"
        self.check_path.write_text(json.dumps(self.check))

    def retry(self):
        audit.retry_emulator(self.scope, self.sdk, self.source, self.sha)

    def test_prelaunch_pipe_preserves_original_and_never_replaces_an_archive(self):
        self.fixture("stage13-tablet-750dp", 29, False)
        self.retry()
        self.assertEqual(list(self.pre.iterdir()), [self.pre / "system-image-request.txt"])
        original = self.archive / "preflight/emulator-preflight.json"
        self.assertEqual(audit.load_json(original), self.check)
        self.assertEqual((self.archive / "preflight/system-image-request.txt").read_bytes(),
                         (self.pre / "system-image-request.txt").read_bytes())
        with self.assertRaises((ValueError, OSError)):
            self.retry()
        self.assertEqual(audit.load_json(original), self.check)

    def test_wrong_origin_unrelated_errors_and_existing_or_unsafe_paths_never_move(self):
        self.fixture("video", 29, False)
        for change in [dict(apkSha256="c" * 64), dict(sourceCommit="d" * 40), dict(verifiedBeforeAppLaunch=True),
                       dict(error=self.check["error"].replace("224", "1")), dict(networkAttempts=[{}])]:
            self.check_path.write_text(json.dumps(dict(self.check, **change)))
            with self.assertRaises(ValueError):
                self.retry()
        self.check_path.write_text(json.dumps(self.check))
        with patch.dict(self.env, GITHUB_ACTIONS="false"), self.assertRaises(ValueError):
            self.retry()
        with self.assertRaises(ValueError):
            audit.retry_emulator("../video", 29, self.source, self.sha)
        self.archive.mkdir(parents=True)
        with self.assertRaises((ValueError, OSError)):
            self.retry()
        self.assertTrue(self.check_path.is_file())
        self.assertFalse(any(self.archive.iterdir()))

    def test_broken_pipe_after_capture_or_with_foreign_files_is_rejected(self):
        self.fixture("native-mobile", 29, False)
        (self.root / self.scope).mkdir()
        with self.assertRaises(ValueError):
            self.retry()
        self.assertFalse(self.archive.exists())

    def test_preflight_refuses_changed_apk_or_linked_evidence(self):
        self.fixture("stage6-tablet-750dp", 29, False)
        self.apk.write_bytes(b"changed")
        with self.assertRaises(ValueError):
            self.retry()
        self.apk.write_bytes(b"verified APK")
        (self.pre / "foreign").symlink_to(self.apk)
        with self.assertRaises(ValueError):
            self.retry()
        self.assertTrue(self.check_path.is_file())
        self.assertFalse(self.archive.exists())

    def test_stage6_requires_zero_frames_and_system_server_settings_provider_oom(self):
        self.fixture("stage6-phone-360dp", 29)
        data = self.root / self.scope
        data.mkdir()
        other = self.root / "native-tablet"
        other.mkdir()
        manifest = dict(package="com.haebi.photoguide", scenario="visual", selectedProfile=self.profile,
                        apkSha256=self.sha, captures=[], captured=0, failed=0,
                        fatalError="adb ('shell', 'am force-stop com.haebi.photoguide') exited 224: cmd: Failure calling service activity: Broken pipe (32)")
        log = ("12-18 03:38:57.546  1897  2002 W system_server: Throwing OutOfMemoryError\n"
               "12-18 03:38:57.810  1897  2002 E AndroidRuntime: *** FATAL EXCEPTION IN SYSTEM PROCESS: SettingsProvider\n"
               "12-18 03:38:57.810  1897  2002 E AndroidRuntime: java.lang.OutOfMemoryError: Failed to allocate\n")
        for change, logs in [({}, log.replace("SettingsProvider", "other")), (dict(captured=1), log),
                             (dict(diagnosticErrors={"logcat": "unrelated"}), log),
                             (dict(package="other"), log), ({}, log + "ANR in com.haebi.photoguide")]:
            (data / "capture-manifest.json").write_text(json.dumps(dict(manifest, **change)))
            (data / "logcat.txt").write_text(logs)
            with self.assertRaises(ValueError):
                self.retry()
        (data / "logcat.txt").write_text(log)
        self.check_path.write_text(json.dumps(dict(self.check, networkStableObservations=1)))
        with self.assertRaises(ValueError):
            self.retry()
        self.check_path.write_text(json.dumps(self.check))
        self.retry()
        self.assertTrue(other.is_dir())
        self.assertFalse(data.exists())
        self.assertTrue((self.archive / self.scope / "logcat.txt").is_file())

    def test_stage13_accepts_only_read_only_snapshot_timeout_after_every_case(self):
        self.check_stage13_read_only_failure(28)

    def test_stage13_accepts_only_read_only_empty_snapshot_on_android_10(self):
        self.check_stage13_read_only_failure(29)

    def check_stage13_read_only_failure(self, sdk):
        self.fixture("stage13-tablet-600dp", sdk)
        cases = audit.stage13_verifier().EXPECTED_BY_VARIANT
        data = self.root / self.profile
        tools = self.root / "host-tools/hierarchy"
        tools.mkdir(parents=True)
        jar = tools / "body-frame-qa-hierarchy.jar"
        jar.write_bytes(b"hierarchy")
        digest = hashlib.sha256(jar.read_bytes()).hexdigest()
        png = valid_png(900, 1600)
        rows = [dict(profile=self.profile, variant=v, screen=s, status="captured", pixelEvidenceValid=True,
                     width=900, height=1600, sha256=hashlib.sha256(png).hexdigest(),
                     foreground="com.haebi.photoguide/.MainActivity") for v, screens in cases.items() for s in screens]
        error = (f"adb ('shell', 'env CLASSPATH=/data/local/tmp/body-frame-qa-hierarchy-{digest[:16]}.jar app_process "
                 "/system/bin BodyFrameQaHierarchy /data/local/tmp/body-frame-qa-" + "0" * 32 + ".xml') exited 1: "
                 "BODY_FRAME_QA_HIERARCHY_FAILED java.io.IOException: No refreshed visible active-window root within 8 seconds\n"
                 "java.io.IOException: No refreshed visible active-window root within 8 seconds\n"
                 "\tat BodyFrameQaHierarchy.freshRoot(BodyFrameQaHierarchy.java:231)\n"
                 "\tat BodyFrameQaHierarchy.snapshot(BodyFrameQaHierarchy.java:156)\n"
                 "\tat BodyFrameQaHierarchy.main(BodyFrameQaHierarchy.java:78)\n"
                 "\tat com.android.internal.os.RuntimeInit.nativeFinishInit(Native Method)\n"
                 "\tat com.android.internal.os.RuntimeInit.main(RuntimeInit.java:340)")
        if sdk == 29:
            error = error.replace("No refreshed visible active-window root within 8 seconds",
                                  "No refreshed nodes in the active window").replace(
                "\tat BodyFrameQaHierarchy.freshRoot(BodyFrameQaHierarchy.java:231)\n", "")
        rows[0] = dict(profile=self.profile, variant=rows[0]["variant"], screen=rows[0]["screen"], status="failed", error=error)
        for row in rows:
            folder = data / row["variant"]
            folder.mkdir(parents=True, exist_ok=True)
            (folder / (row["screen"] + ".json")).write_text(json.dumps(row))
            stem = row["screen"] + (".failure" if row["status"] == "failed" else "")
            (folder / (stem + ".png")).write_bytes(png)
            (folder / (stem + ".xml")).write_text('<hierarchy><node package="com.haebi.photoguide"/></hierarchy>')
        manifest = dict(sourceCommit=self.source, prHeadCommit=self.source, androidDevice=self.device,
                        apkSha256=self.sha, profile=self.profile, passed=175, failed=1, captures=rows,
                        hierarchyBackend=dict(backend="native-no-idle", jarSha256=digest), captureMatrix=list(cases))
        (data / "logcat.txt").write_text("healthy")
        path = data / "capture-manifest.json"
        self.enterContext(patch.object(audit, "decode_png"))
        for change in [dict(captures=rows[:-1]), dict(captures=rows[:-1] + [rows[1]]), dict(fatalError="unrelated"),
                       dict(failed=2), dict(prHeadCommit="d" * 40)]:
            path.write_text(json.dumps(dict(manifest, **change)))
            with self.assertRaises(ValueError):
                self.retry()
        for candidate in [error.replace(".xml'", ".xml --click-label confirm'"), error + "\nBODY_FRAME_QA_HIERARCHY_CLICKED",
                          error.replace("snapshot", "acquireClick"), error.replace("No refreshed", "Unexpected"), error]:
            rows[0]["error"] = candidate
            path.write_text(json.dumps(manifest))
            (data / rows[0]["variant"] / (rows[0]["screen"] + ".json")).write_text(json.dumps(rows[0]))
            if candidate == error:
                self.retry()
            else:
                with self.assertRaises(ValueError):
                    self.retry()
        self.assertTrue((self.archive / self.profile / "capture-manifest.json").is_file())
        self.assertTrue((self.archive / "host-tools/hierarchy/body-frame-qa-hierarchy.jar").is_file())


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
      listJobsForWorkflowRunAttempt: async opts => {
        if (opts.attempt_number !== input.attempt) throw Error('Wrong attempt');
        return {data:input.jobs};
      },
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

    def test_full_rerun_cannot_borrow_one_artifact_from_an_earlier_attempt(self):
        fixture = self.fixture()
        fixture["attempt"] = 2
        for item in fixture["artifacts"][1:]:
            item["name"] = item["name"][:-1] + "2"
        report = self.run_mock(fixture)["report"]
        self.assertEqual(report["result"], "FAIL")
        self.assertEqual(report["missingArtifacts"], ["os-qa-provenance-701-2"])
        fixture["artifacts"][0]["name"] = "os-qa-provenance-701-2"
        self.assertEqual(self.run_mock(fixture)["report"]["result"], "PASS")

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
