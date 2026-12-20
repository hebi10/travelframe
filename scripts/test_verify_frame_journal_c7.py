#!/usr/bin/env python3
"""Host-only tests for strict C7 Android visual evidence review."""
import importlib.util
import copy
import hashlib
import json
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET
import zlib
from test_verify_body_frame_os_qa import valid_png

SCRIPT = Path(__file__).resolve().with_name("verify-frame-journal-c7.py")
SPEC = importlib.util.spec_from_file_location("frame_journal_c7", SCRIPT)
c7 = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(c7)


def patterned_png(width, height, solid=False):
    def chunk(kind, payload):
        body = kind + payload
        return struct.pack(">I", len(payload)) + body + struct.pack(">I", zlib.crc32(body) & 0xffffffff)

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    if solid:
        row = b"\0" + bytes((255, 0, 0)) * width
    else:
        row = b"\0" + bytes((0, 0, 0)) * (width // 2) + bytes((255, 255, 255)) * (width - width // 2)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header)
            + chunk(b"IDAT", zlib.compress(row * height)) + chunk(b"IEND", b""))


class FrameJournalC7Test(unittest.TestCase):
    def metrics_fixture(self, root, profile="phone-360dp", variant="dark-150", png=None):
        width, height, density = c7.os_qa.STAGE6_GEOMETRY[profile]
        directory = root / profile
        variant_dir = directory / variant
        diagnostics = variant_dir / "diagnostics" / "project-metrics"
        action_dir = variant_dir / "diagnostics" / "hierarchy-dumps"
        diagnostics.mkdir(parents=True, exist_ok=True)
        action_dir.mkdir(parents=True, exist_ok=True)
        png = valid_png(width, height) if png is None else png
        text_values = lambda xml: [value for node in ET.fromstring(xml).iter("node")
                                   for key in ("text", "content-desc") if (value := node.get(key, ""))]
        selected = ('<node package="com.haebi.photoguide" content-desc="수치" '
                    'clickable="true" enabled="true" visible-to-user="true" selected="true"/>')
        title_attributes = 'package="com.haebi.photoguide" visible-to-user="true"'
        upper_xml = (f'<hierarchy>{selected}<node {title_attributes} text="QA 데모 · 몸의 변화"/>'
                     f'<node {title_attributes} text="수치 기록"/></hierarchy>')
        history_xml = (f'<hierarchy><node {title_attributes} content-desc="프로젝트로 돌아가기" '
                       f'clickable="true" enabled="true" bounds="[32,96][128,192]"/>'
                       f'<node {title_attributes} text="수치 기록"/>'
                       f'<node {title_attributes} text="QA 데모 · 몸의 변화"/></hierarchy>')
        minimum = (48 * density + 159) // 160
        bounds = [48, height // 2, width - 48, height // 2 + minimum + 16]
        rectangle = f"[{bounds[0]},{bounds[1]}][{bounds[2]},{bounds[3]}]"
        label = "전체 수치 기록 보기"
        button_xml = (f'<hierarchy><node package="com.haebi.photoguide" content-desc="{label}" '
                      f'clickable="true" enabled="true" visible-to-user="true" '
                      f'bounds="{rectangle}" raw-bounds="{rectangle}">'
                      f'<node text="{label}"/></node></hierarchy>')
        foreground = 'topResumedActivity=ActivityRecord{u0 com.haebi.photoguide/.MainActivity}'

        def frame(name, xml, second):
            image_path, xml_path = diagnostics / f"{name}.png", diagnostics / f"{name}.xml"
            image_path.write_bytes(png)
            xml_path.write_text(xml, encoding="utf-8")
            return {"png": image_path.relative_to(variant_dir).as_posix(),
                    "xml": xml_path.relative_to(variant_dir).as_posix(),
                    "pngSha256": hashlib.sha256(png).hexdigest(),
                    "xmlSha256": hashlib.sha256(xml.encode()).hexdigest(),
                    "width": width, "height": height, "visibleText": text_values(xml),
                    "foreground": foreground, "capturedAt": f"2026-12-16T08:00:0{second}+00:00"}

        attributes = {"action": "accessibility-click", "requested-click-label": label,
                      "click-target-bounds": rectangle, "activation-policy": "strict-full-visible",
                      "click-window-package": "com.haebi.photoguide", "click-action-count": "1",
                      "preclick-screenshot-at-ms": "1797408001000"}
        action_root = ET.Element("hierarchy", attributes)
        action_root.append(ET.fromstring(button_xml)[0])
        action_xml = ET.tostring(action_root, encoding="unicode")
        action_xml_path = action_dir / "action-0005.xml"
        action_png = action_dir / "action-0005.preclick.png"
        action_xml_path.write_text(action_xml, encoding="utf-8")
        action_png.write_bytes(png)
        proof = {"sequence": 5, "backend": "native-no-idle", "requestedClickLabel": label,
                 "acknowledged": True, "nativeActionCount": 1, "nativeClickActionCount": 1,
                 "nativeShowOnScreenActionCount": 0, "rootAttributes": attributes,
                 "xmlSha256": hashlib.sha256(action_xml.encode()).hexdigest(),
                 "preactionXml": action_xml_path.relative_to(variant_dir).as_posix(),
                 "preclickScreenshot": {"png": action_png.relative_to(variant_dir).as_posix(),
                                        "sha256": hashlib.sha256(png).hexdigest(),
                                        "width": width, "height": height,
                                        "activationPolicy": "strict-full-visible",
                                        "capturedAtMs": 1797408001000}}
        button = {"label": label, "bounds": bounds, "viewport": [0, 24, width, height - 24],
                  "point": [(bounds[0] + bounds[2]) // 2, (bounds[1] + bounds[3]) // 2],
                  "minTouchPixels": minimum, "scrollGestures": [], "frame": frame("button", button_xml, 1)}
        action = {"upper": frame("upper", upper_xml, 0), "button": button,
                  "activation": {"method": "AccessibilityNodeInfo.ACTION_CLICK", "label": label,
                                 "nativeActionCount": 1, "nativeClickActionCount": 1,
                                 "nativeShowOnScreenActionCount": 0, "preactionAttributes": attributes,
                                 "hierarchyAction": proof},
                  "history": frame("history", history_xml, 2), "restoredProjectMetrics": True}
        (variant_dir / "project-metrics.png").write_bytes(png)
        (variant_dir / "project-metrics.xml").write_text(upper_xml, encoding="utf-8")
        record = {"profile": profile, "variant": variant, "screen": "project-metrics",
                  "status": "captured", "pixelEvidenceValid": True, "width": width, "height": height,
                  "sha256": hashlib.sha256(png).hexdigest(), "actionEvidence": action}
        self.write_metrics_record(directory, record)
        return directory, record, upper_xml, text_values

    @staticmethod
    def write_metrics_record(directory, record):
        (directory / record["variant"] / "project-metrics.json").write_text(
            json.dumps(record, ensure_ascii=False), encoding="utf-8")

    @patch.object(c7, "verify_project_metrics_pixels", new=lambda path: None)
    def test_metrics_evidence_is_required_for_every_profile_and_variant(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(c7.os_qa, "decode_png"):
            root = Path(tmp)
            for profile in c7.PROFILES:
                width, height, density = c7.os_qa.STAGE6_GEOMETRY[profile]
                png = valid_png(width, height)
                for variant in c7.VARIANTS:
                    with self.subTest(profile=profile, variant=variant):
                        directory, record, _, _ = self.metrics_fixture(root, profile, variant, png)
                        c7.verify_project_metrics_evidence(directory, record, (width, height, density))
                        bad = copy.deepcopy(record)
                        del bad["actionEvidence"]["history"]
                        self.write_metrics_record(directory, bad)
                        with self.assertRaises(ValueError):
                            c7.verify_project_metrics_evidence(directory, bad, (width, height, density))

    @patch.object(c7, "verify_project_metrics_pixels", new=lambda path: None)
    def test_metrics_rejects_missing_or_inconsistent_action_proof(self):
        def drop_upper(row): del row["actionEvidence"]["upper"]
        def wrong_path(row): row["actionEvidence"]["button"]["frame"]["png"] = "../button.png"
        def wrong_hash(row): row["actionEvidence"]["history"]["xmlSha256"] = "0" * 64
        def bad_viewport(row): row["actionEvidence"]["button"]["viewport"] = [0, 0, 1, 1]
        def bad_point(row): row["actionEvidence"]["button"]["point"] = [0, 0]
        def small_target(row): row["actionEvidence"]["button"]["bounds"] = [48, 800, 90, 840]
        def missing_click(row): row["actionEvidence"]["activation"]["nativeActionCount"] = 0
        def wrong_click_bounds(row): row["actionEvidence"]["activation"]["preactionAttributes"]["click-target-bounds"] = "[0,0][1,1]"
        def not_restored(row): row["actionEvidence"]["restoredProjectMetrics"] = False
        def bad_proof_hash(row): row["actionEvidence"]["activation"]["hierarchyAction"]["xmlSha256"] = "0" * 64
        def bad_gesture(row): row["actionEvidence"]["button"]["scrollGestures"] = [{"x": 9999}]
        def reversed_time(row): row["actionEvidence"]["history"]["capturedAt"] = "2026-12-16T07:59:59+00:00"
        for change in (drop_upper, wrong_path, wrong_hash, bad_viewport, bad_point, small_target,
                       missing_click, wrong_click_bounds, not_restored, bad_proof_hash, bad_gesture, reversed_time):
            with self.subTest(change=change.__name__), tempfile.TemporaryDirectory() as tmp, \
                    patch.object(c7.os_qa, "decode_png"):
                directory, record, _, _ = self.metrics_fixture(Path(tmp))
                change(record)
                self.write_metrics_record(directory, record)
                with self.assertRaises(ValueError):
                    c7.verify_project_metrics_evidence(directory, record, (720, 1600, 320))

    @patch.object(c7, "verify_project_metrics_pixels", new=lambda path: None)
    def test_metrics_rejects_real_sub_48dp_bounds_even_when_metadata_agrees(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(c7.os_qa, "decode_png"):
            directory, record, _, strings = self.metrics_fixture(Path(tmp))
            button = record["actionEvidence"]["button"]
            frame = button["frame"]
            old = "[48,800][672,912]"
            small = "[48,800][128,880]"
            path = directory / record["variant"] / frame["xml"]
            altered = path.read_text(encoding="utf-8").replace(old, small)
            path.write_text(altered, encoding="utf-8")
            frame["xmlSha256"] = hashlib.sha256(altered.encode()).hexdigest()
            frame["visibleText"] = strings(altered)
            button["bounds"] = [48, 800, 128, 880]
            button["point"] = [88, 840]
            activation = record["actionEvidence"]["activation"]
            activation["preactionAttributes"]["click-target-bounds"] = small
            proof = activation["hierarchyAction"]
            action_path = directory / record["variant"] / proof["preactionXml"]
            action_root = ET.parse(action_path).getroot()
            action_root.attrib.update(activation["preactionAttributes"])
            action_target = action_root.find("node")
            action_target.set("bounds", small)
            action_target.set("raw-bounds", small)
            action_xml = ET.tostring(action_root, encoding="unicode")
            action_path.write_text(action_xml, encoding="utf-8")
            proof["xmlSha256"] = hashlib.sha256(action_xml.encode()).hexdigest()
            self.write_metrics_record(directory, record)
            with self.assertRaisesRegex(ValueError, "too small"):
                c7.verify_project_metrics_evidence(directory, record, (720, 1600, 320))

    @patch.object(c7, "verify_project_metrics_pixels", new=lambda path: None)
    def test_metrics_rejects_invalid_preaction_targets_even_with_matching_hash(self):
        def empty(root, node):
            root.remove(node)

        def duplicate(root, node):
            root.append(copy.deepcopy(node))

        def wrong_label(root, node):
            node.set("content-desc", "다른 버튼")

        def wrong_package(root, node):
            node.set("package", "other.package")

        def disabled(root, node):
            node.set("enabled", "false")

        def not_clickable(root, node):
            node.set("clickable", "false")

        def hidden(root, node):
            node.set("visible-to-user", "false")

        def clipped(root, node):
            node.set("raw-bounds", "[48,799][672,912]")

        def missing_raw_bounds(root, node):
            del node.attrib["raw-bounds"]

        def moved(root, node):
            node.set("bounds", "[49,800][672,912]")
            node.set("raw-bounds", "[49,800][672,912]")

        for change in (empty, duplicate, wrong_label, wrong_package, disabled, not_clickable,
                       hidden, clipped, missing_raw_bounds, moved):
            with self.subTest(change=change.__name__), tempfile.TemporaryDirectory() as tmp, \
                    patch.object(c7.os_qa, "decode_png"):
                directory, record, _, _ = self.metrics_fixture(Path(tmp))
                proof = record["actionEvidence"]["activation"]["hierarchyAction"]
                path = directory / record["variant"] / proof["preactionXml"]
                root = ET.parse(path).getroot()
                node = root.find("node")
                change(root, node)
                altered = ET.tostring(root, encoding="utf-8")
                path.write_bytes(altered)
                proof["xmlSha256"] = hashlib.sha256(altered).hexdigest()
                self.write_metrics_record(directory, record)
                with self.assertRaisesRegex(ValueError, "native action target"):
                    c7.verify_project_metrics_evidence(directory, record, (720, 1600, 320))

    @patch.object(c7, "verify_project_metrics_pixels", new=lambda path: None)
    def test_metrics_rejects_hidden_or_foreign_titles_even_with_matching_hash(self):
        for frame_name, label, attribute, replacement in (
            ("upper", "QA 데모", "visible-to-user", "false"),
            ("upper", "수치 기록", "visible-to-user", "false"),
            ("upper", "QA 데모", "package", "other.package"),
            ("history", "QA 데모", "visible-to-user", "false"),
            ("history", "수치 기록", "package", "other.package"),
        ):
            with self.subTest(frame=frame_name, label=label, attribute=attribute), \
                    tempfile.TemporaryDirectory() as tmp, patch.object(c7.os_qa, "decode_png"):
                directory, record, _, strings = self.metrics_fixture(Path(tmp))
                frame = record["actionEvidence"][frame_name]
                path = directory / record["variant"] / frame["xml"]
                root = ET.parse(path).getroot()
                node = next(node for node in root.iter("node") if label in node.get("text", ""))
                node.set(attribute, replacement)
                altered = ET.tostring(root, encoding="unicode")
                path.write_text(altered, encoding="utf-8")
                frame["xmlSha256"] = hashlib.sha256(altered.encode()).hexdigest()
                frame["visibleText"] = strings(altered)
                self.write_metrics_record(directory, record)
                with self.assertRaises(ValueError):
                    c7.verify_project_metrics_evidence(directory, record, (720, 1600, 320))

    @patch.object(c7, "verify_project_metrics_pixels", new=lambda path: None)
    def test_metrics_rejects_invalid_history_back_action_even_with_matching_hash(self):
        def duplicate(root, node): root.append(copy.deepcopy(node))
        def missing(root, node): root.remove(node)
        def hidden(root, node): node.set("visible-to-user", "false")
        def disabled(root, node): node.set("enabled", "false")
        def not_clickable(root, node): node.set("clickable", "false")
        def foreign(root, node): node.set("package", "other.package")
        def missing_bounds(root, node): del node.attrib["bounds"]
        def outside_screen(root, node): node.set("bounds", "[32,96][721,192]")

        for change in (duplicate, missing, hidden, disabled, not_clickable, foreign, missing_bounds, outside_screen):
            with self.subTest(change=change.__name__), tempfile.TemporaryDirectory() as tmp, \
                    patch.object(c7.os_qa, "decode_png"):
                directory, record, _, strings = self.metrics_fixture(Path(tmp))
                frame = record["actionEvidence"]["history"]
                path = directory / record["variant"] / frame["xml"]
                root = ET.parse(path).getroot()
                node = next(node for node in root.iter("node")
                            if node.get("content-desc") == "프로젝트로 돌아가기")
                change(root, node)
                altered = ET.tostring(root, encoding="unicode")
                path.write_text(altered, encoding="utf-8")
                frame["xmlSha256"] = hashlib.sha256(altered.encode()).hexdigest()
                frame["visibleText"] = strings(altered)
                self.write_metrics_record(directory, record)
                with self.assertRaisesRegex(ValueError, "history back action"):
                    c7.verify_project_metrics_evidence(directory, record, (720, 1600, 320))

    def test_metrics_requires_nonuniform_pixels_in_all_four_frames(self):
        width, height, density = 720, 1600, 320
        with tempfile.TemporaryDirectory() as tmp, patch.object(c7.os_qa, "decode_png"):
            root = Path(tmp)
            varied = patterned_png(width, height)
            directory, record, _, _ = self.metrics_fixture(root / "valid", png=varied)
            c7.verify_project_metrics_evidence(directory, record, (width, height, density))
            for name in ("upper", "button", "history", "preclick"):
                with self.subTest(frame=name):
                    directory, record, _, _ = self.metrics_fixture(root / name, png=varied)
                    evidence = record["actionEvidence"]
                    if name == "preclick":
                        frame = evidence["activation"]["hierarchyAction"]["preclickScreenshot"]
                        hash_key = "sha256"
                    else:
                        frame = evidence["button"]["frame"] if name == "button" else evidence[name]
                        hash_key = "pngSha256"
                    blank = valid_png(width, height)
                    (directory / record["variant"] / frame["png"]).write_bytes(blank)
                    frame[hash_key] = hashlib.sha256(blank).hexdigest()
                    self.write_metrics_record(directory, record)
                    with self.assertRaisesRegex(ValueError, "blank or uniform"):
                        c7.verify_project_metrics_evidence(directory, record, (width, height, density))
            solid = root / "solid-red.png"
            solid.write_bytes(patterned_png(64, 64, solid=True))
            with self.assertRaisesRegex(ValueError, "blank or uniform"):
                c7.verify_project_metrics_pixels(solid)

    @patch.object(c7, "verify_project_metrics_pixels", new=lambda path: None)
    def test_metrics_rejects_xml_tampering_even_with_matching_hash(self):
        for frame_name, original, replacement in (
            ("upper", 'selected="true"', 'selected="false"'),
            ("button", 'enabled="true"', 'enabled="false"'),
            ("history", "프로젝트로 돌아가기", "닫기"),
        ):
            with self.subTest(frame=frame_name), tempfile.TemporaryDirectory() as tmp, \
                    patch.object(c7.os_qa, "decode_png"):
                directory, record, _, strings = self.metrics_fixture(Path(tmp))
                action = record["actionEvidence"]
                frame = action["button"]["frame"] if frame_name == "button" else action[frame_name]
                path = directory / record["variant"] / frame["xml"]
                altered = path.read_text(encoding="utf-8").replace(original, replacement)
                path.write_text(altered, encoding="utf-8")
                frame["xmlSha256"] = hashlib.sha256(altered.encode()).hexdigest()
                frame["visibleText"] = strings(altered)
                self.write_metrics_record(directory, record)
                with self.assertRaises(ValueError):
                    c7.verify_project_metrics_evidence(directory, record, (720, 1600, 320))

    @patch.object(c7, "verify_project_metrics_pixels", new=lambda path: None)
    def test_metrics_rejects_case_manifest_disagreement_and_corrupt_png(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(c7.os_qa, "decode_png"):
            directory, record, _, _ = self.metrics_fixture(Path(tmp))
            case_path = directory / record["variant"] / "project-metrics.json"
            case_path.write_text('{}', encoding="utf-8")
            with self.assertRaises(ValueError):
                c7.verify_project_metrics_evidence(directory, record, (720, 1600, 320))
        with tempfile.TemporaryDirectory() as tmp, patch.object(c7.os_qa, "decode_png"):
            directory, record, _, _ = self.metrics_fixture(Path(tmp))
            missing = record["actionEvidence"]["button"]["frame"]["xml"]
            (directory / record["variant"] / missing).unlink()
            with self.assertRaises(ValueError):
                c7.verify_project_metrics_evidence(directory, record, (720, 1600, 320))
        with tempfile.TemporaryDirectory() as tmp, patch.object(c7.os_qa, "decode_png"):
            directory, record, _, _ = self.metrics_fixture(Path(tmp))
            missing = record["actionEvidence"]["activation"]["hierarchyAction"]["preclickScreenshot"]["png"]
            (directory / record["variant"] / missing).unlink()
            with self.assertRaises(ValueError):
                c7.verify_project_metrics_evidence(directory, record, (720, 1600, 320))
        with tempfile.TemporaryDirectory() as tmp:
            directory, record, _, _ = self.metrics_fixture(Path(tmp))
            frame = record["actionEvidence"]["upper"]
            path = directory / record["variant"] / frame["png"]
            corrupt = path.read_bytes()[:24]
            path.write_bytes(corrupt)
            frame["pngSha256"] = hashlib.sha256(corrupt).hexdigest()
            self.write_metrics_record(directory, record)
            with self.assertRaises(ValueError):
                c7.verify_project_metrics_evidence(directory, record, (720, 1600, 320))

    @patch.object(c7, "verify_project_metrics_pixels", new=lambda path: None)
    def test_profile_reports_missing_project_metrics_navigation_evidence(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(c7.os_qa, "decode_png"):
            directory, record, _, _ = self.metrics_fixture(Path(tmp))
            del record["actionEvidence"]["history"]
            self.write_metrics_record(directory, record)
            manifest = {"profile": "phone-360dp", "pixelSize": "720x1600", "densityDpi": 320,
                        "screenWidthDp": 360, "displayEvidence": {"requestedPixels": [720, 1600],
                        "observedPixels": [720, 1600], "density": 320,
                        "densityReadback": c7.os_qa.parse_android_density("Physical density: 320\n")},
                        "sourceCommit": "a" * 40, "prHeadCommit": "a" * 40, "apkSha256": "b" * 64,
                        "captureMatrix": list(c7.VARIANTS), "passed": 1, "failed": 0, "captures": [record]}
            (directory / "capture-manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            problems = []
            c7.analyze_profile(directory, problems)
            self.assertTrue(any("project metrics action evidence failed" in problem for problem in problems))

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

    def test_tablet_750dp_evidence_rejects_old_or_rounded_geometry(self):
        self.assertEqual(c7.os_qa.STAGE6_GEOMETRY["tablet-750dp"], (1200, 1920, 256))
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "tablet-750dp"
            folder.mkdir()
            valid = {
                "profile": "tablet-750dp", "pixelSize": "1200x1920", "densityDpi": 256,
                "screenWidthDp": 750, "displayEvidence": {
                    "requestedPixels": [1200, 1920], "observedPixels": [1200, 1920], "density": 256,
                    "densityReadback": c7.os_qa.parse_android_density("Physical density: 256\n"),
                },
                "sourceCommit": "a" * 40, "prHeadCommit": "a" * 40, "apkSha256": "b" * 64,
                "captureMatrix": list(c7.VARIANTS), "passed": 0, "failed": 0, "captures": [],
            }
            def problems_for(data):
                (folder / "capture-manifest.json").write_text(json.dumps(data), encoding="utf-8")
                problems = []
                c7.analyze_profile(folder, problems)
                return problems

            self.assertFalse(any("display geometry" in issue or "actual Android density" in issue
                                 for issue in problems_for(valid)))
            for key, value in (("requestedPixels", [1125, 1800]), ("observedPixels", [1126, 1800]),
                               ("observedPixels", [1201, 1920]), ("density", 240)):
                changed = copy.deepcopy(valid)
                changed["displayEvidence"][key] = value
                with self.subTest(key=key, value=value):
                    self.assertTrue(any("display geometry" in issue for issue in problems_for(changed)))
            changed = copy.deepcopy(valid)
            changed["displayEvidence"]["densityReadback"] = c7.os_qa.parse_android_density("Physical density: 240\n")
            self.assertTrue(any("actual Android density" in issue for issue in problems_for(changed)))

            (folder / "camera.xml").write_text("<hierarchy/>", encoding="utf-8")
            for width, height in ((1125, 1800), (1126, 1800), (1201, 1920)):
                image = valid_png(width, height)
                (folder / "camera.png").write_bytes(image)
                record = {"screen": "camera", "width": 1200, "height": 1920,
                          "sha256": hashlib.sha256(image).hexdigest()}
                with self.subTest(original_png=(width, height)), self.assertRaisesRegex(ValueError, "dimensions"):
                    c7.os_qa.verify_screenshot(folder, record, (), (1200, 1920))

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
