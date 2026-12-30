#!/usr/bin/env python3
"""Evidence-based Frame Journal C7 Android light/dark integration QA.

Checks real Stage13 Android emulator PNG/XML/JSON artifacts, not design mockups.
Never modifies devices, user data, Google Play, or Firebase.
"""
import argparse
from collections import Counter
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import struct
import subprocess
import sys
import xml.etree.ElementTree as ET

SPEC = importlib.util.spec_from_file_location("body_frame_os_evidence", Path(__file__).with_name("verify_body_frame_os_qa.py"))
os_qa = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(os_qa)

PROFILES = ("phone-360dp", "phone-412dp", "tablet-600dp", "tablet-750dp")
VARIANTS = ("dark-100", "light-100", "dark-130", "light-130", "dark-150", "light-150")
PRIMARY = (
    "camera", "records", "project", "compare", "measurements",
    "video-home", "video-create", "settings", "account", "plans"
)
FULL_EXTRA = (
    "camera-project-picker", "camera-new-project", "camera-settings", "camera-settings-storage",
    "camera-guide-settings", "camera-reference-adjust", "camera-color-panel", "camera-zoom-panel",
    "camera-light-panel", "project-metrics", "project-stats", "project-settings", "project-reminder",
    "photo", "photo-measurement", "edit-login-required", "measurement-create",
    "video-photos", "video-interval", "video-quality", "video-ratio", "video-overlay", "video-library",
    "settings-reference", "legacy-studio", "legacy-advanced-settings", "capture-preview",
    "empty-projects", "new-project", "onboarding-first-run", "onboarding-welcome", "onboarding-next"
)
EXPECTED_100 = frozenset((*PRIMARY, *FULL_EXTRA))
EXPECTED_130 = frozenset((
    "account", "camera", "camera-color-panel", "camera-guide-settings", "camera-light-panel",
    "camera-new-project", "camera-project-picker", "camera-reference-adjust", "camera-settings",
    "camera-settings-storage", "camera-zoom-panel", "compare", "measurements", "plans", "project",
    "project-metrics", "project-settings", "project-stats", "records", "settings", "video-create",
    "video-home", "video-library", "video-photos", "video-quality",
))
EXPECTED_150 = frozenset((
    "account", "camera", "camera-color-panel", "camera-guide-settings", "camera-new-project",
    "camera-reference-adjust", "camera-settings", "compare", "measurements", "plans", "project",
    "project-metrics", "project-settings", "project-stats", "records", "settings", "video-create",
    "video-home", "video-photos",
))
EXPECTED_BY_VARIANT = {
    "dark-100": EXPECTED_100 | {"camera-permission-denied"},
    "light-100": EXPECTED_100,
    "dark-130": EXPECTED_130,
    "light-130": EXPECTED_130,
    "dark-150": EXPECTED_150,
    "light-150": EXPECTED_150 | {"new-project-light-large", "onboarding-first-run-light-large", "camera-permission-denied"},
}
ACTION_REQUIREMENTS = {
    "camera-color-panel": ("색감 조절값 초기화", "선택한 색감 슬롯에 현재 설정 저장"),
    "onboarding-first-run": ("첫 사진 찍기", "예전 사진 불러오기"),
    "onboarding-first-run-light-large": ("첫 사진 찍기", "예전 사진 불러오기"),
    "camera-permission-denied": ("기록으로 이동",)
}
PACKAGE = "com.haebi.photoguide"
METRICS_HISTORY_ACTION = "전체 수치 기록 보기"


def inspect_capture_matrix(profile, captures, problems):
    """Check all fixed cases, not just the primary page in each variant."""
    if not isinstance(captures, list) or any(not isinstance(row, dict) for row in captures):
        problems.append(f"{profile}: malformed capture rows")
        captures = [row for row in captures if isinstance(row, dict)] if isinstance(captures, list) else []
    valid = [row for row in captures if isinstance(row.get("variant"), str) and isinstance(row.get("screen"), str)]
    if len(valid) != len(captures):
        problems.append(f"{profile}: capture variant or screen is invalid")
    counts = Counter((row["variant"], row["screen"]) for row in valid)
    expected = {(variant, screen) for variant, screens in EXPECTED_BY_VARIANT.items() for screen in screens}
    if len(captures) != 176 or len(expected) != 176:
        problems.append(f"{profile}: expected exactly 176 screenshot records")
    for variant, screen in sorted(expected):
        if counts[(variant, screen)] != 1:
            problems.append(f"{profile}/{variant}/{screen}: expected exactly one capture, got {counts[(variant, screen)]}")
    for variant, screen in sorted(set(counts) - expected):
        problems.append(f"{profile}/{variant}/{screen}: undefined capture")
    return counts, Counter(row["variant"] for row in valid)

def native_action_bounds(xml, label, width, height):
    """Require a visible, enabled clickable native action within screen and safe margins."""
    root = ET.fromstring(xml)
    parents = {child: parent for parent in root.iter() for child in parent}
    for node in root.iter("node"):
        if label not in (node.get("text", ""), node.get("content-desc", "")):
            continue
        candidate = node
        while candidate.tag == "node" and candidate.get("clickable") != "true":
            candidate = parents.get(candidate, root)
        if candidate.tag != "node" or candidate.get("clickable") != "true":
            continue
        if candidate.get("enabled") != "true":
            continue
        attr = candidate.get("bounds", "")
        import re
        match = re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", attr)
        if not match:
            continue
        x1, y1, x2, y2 = map(int, match.groups())
        if 0 <= x1 < x2 <= width and 0 <= y1 < y2 <= height - 24:
            return [x1, y1, x2, y2]
    raise ValueError(f"Enabled on-screen control not found: {label}")


def metrics_hierarchy_text(root):
    return [value for node in root.iter("node") for key in ("text", "content-desc")
            if (value := node.get(key, ""))]


def metrics_visible_text(root):
    return [value for node in root.iter("node")
            if node.get("package") == PACKAGE and node.get("visible-to-user") == "true"
            for key in ("text", "content-desc") if (value := node.get(key, ""))]


def require_metrics_tab(root):
    strings = metrics_visible_text(root)
    matches = [node for node in root.iter("node")
               if node.get("content-desc") == "수치" and node.get("package") == PACKAGE
               and node.get("selected") == "true" and node.get("enabled") == "true"
               and node.get("clickable") == "true" and node.get("visible-to-user") == "true"]
    os_qa.require(len(matches) == 1 and any("QA 데모" in text for text in strings)
                  and any("수치 기록" in text for text in strings),
                  "Project metrics tab is not visibly selected")


def verify_project_metrics_pixels(path):
    """Apply the Stage13 32x32 RGB check to each independently retained frame."""
    try:
        pixels = subprocess.run(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-i", str(path),
             "-vf", "scale=32:32,format=rgb24", "-frames:v", "1", "-f", "rawvideo", "pipe:1"],
            capture_output=True, check=True, timeout=20,
        ).stdout
    except (OSError, subprocess.SubprocessError) as error:
        raise ValueError(f"Unable to inspect project metrics screenshot pixels: {path}") from error
    # Checking within each channel also rejects a solid coloured image, whose
    # RGB channels can otherwise have a large range despite having one colour.
    os_qa.require(len(pixels) == 32 * 32 * 3
                  and max(max(pixels[offset::3]) - min(pixels[offset::3]) for offset in range(3)) >= 18,
                  f"Project metrics screenshot pixels are blank or uniform: {path}")


def verify_project_metrics_frame(directory, variant, name, frame, size):
    """Read the three fixed ancillary PNG/XML pairs and bind their metadata."""
    os_qa.require(isinstance(frame, dict), f"Missing project metrics {name} frame")
    base = f"diagnostics/project-metrics/{name}"
    os_qa.require(frame.get("png") == base + ".png" and frame.get("xml") == base + ".xml",
                  f"Unexpected project metrics {name} evidence path")
    record = {"screen": name, "width": frame.get("width"), "height": frame.get("height"),
              "sha256": frame.get("pngSha256")}
    os_qa.verify_screenshot(directory, record, (variant, "diagnostics", "project-metrics"), size)
    verify_project_metrics_pixels(directory / variant / (base + ".png"))
    xml_path = directory / variant / (base + ".xml")
    try:
        xml_bytes = xml_path.read_bytes()
        root = ET.fromstring(xml_bytes)
        captured_at = datetime.fromisoformat(frame.get("capturedAt", ""))
    except (OSError, TypeError, ValueError, ET.ParseError) as error:
        raise ValueError(f"Invalid project metrics {name} XML or timestamp") from error
    os_qa.require(root.tag == "hierarchy" and isinstance(frame.get("xmlSha256"), str)
                  and os_qa.SHA256.fullmatch(frame["xmlSha256"])
                  and hashlib.sha256(xml_bytes).hexdigest() == frame["xmlSha256"],
                  f"Project metrics {name} XML hash mismatch")
    os_qa.require(frame.get("visibleText") == metrics_hierarchy_text(root),
                  f"Project metrics {name} visible text differs from XML")
    foreground = frame.get("foreground")
    os_qa.require(isinstance(foreground, str) and any(
        ("ResumedActivity" in line or "topResumedActivity" in line) and PACKAGE + "/" in line
        for line in foreground.splitlines()), f"Project metrics {name} app is not foreground")
    os_qa.require(captured_at.tzinfo is not None and captured_at.utcoffset() is not None,
                  f"Project metrics {name} timestamp has no timezone")
    return root, captured_at


def verify_project_metrics_evidence(directory, record, geometry):
    """Independently validate upper screen, history control and its actual destination."""
    os_qa.require(isinstance(record, dict) and isinstance(geometry, (tuple, list)) and len(geometry) == 3,
                  "Invalid project metrics verification input")
    width, height, density = geometry
    os_qa.require(all(type(value) is int and value > 0 for value in geometry),
                  "Invalid project metrics display geometry")
    variant = record.get("variant")
    os_qa.require(variant in EXPECTED_BY_VARIANT and record.get("screen") == "project-metrics",
                  "Unexpected project metrics case")
    case = os_qa.load_json(directory / variant / "project-metrics.json")
    os_qa.require(case == record, "Project metrics case differs from its capture manifest")
    evidence = record.get("actionEvidence")
    os_qa.require(isinstance(evidence, dict) and evidence.get("restoredProjectMetrics") is True,
                  "Project metrics action or restored screen is missing")
    button = evidence.get("button")
    os_qa.require(isinstance(button, dict), "Project metrics history button evidence is missing")
    upper, upper_at = verify_project_metrics_frame(directory, variant, "upper", evidence.get("upper"), (width, height))
    action_xml, button_at = verify_project_metrics_frame(directory, variant, "button", button.get("frame"), (width, height))
    history, history_at = verify_project_metrics_frame(directory, variant, "history", evidence.get("history"), (width, height))
    os_qa.require(upper_at <= button_at <= history_at, "Project metrics evidence is out of order")
    require_metrics_tab(upper)
    try:
        restored = ET.parse(directory / variant / "project-metrics.xml").getroot()
    except (OSError, ET.ParseError) as error:
        raise ValueError("Restored project metrics XML is missing or invalid") from error
    os_qa.require(restored.tag == "hierarchy", "Restored project metrics hierarchy is invalid")
    require_metrics_tab(restored)
    history_text = metrics_visible_text(history)
    os_qa.require(all(any(label in text for text in history_text) for label in ("수치 기록", "QA 데모")),
                  "Project measurement history destination is missing")
    back_matches = [node for node in history.iter("node")
                    if node.get("clickable") == "true"
                    and (node.get("content-desc") or node.get("text") or "") == "프로젝트로 돌아가기"]
    os_qa.require(len(back_matches) == 1, "Project measurement history back action is missing or ambiguous")
    back = back_matches[0]
    back_rect = re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", back.get("bounds", ""))
    os_qa.require(back.get("package") == PACKAGE and back.get("enabled") == "true"
                  and back.get("visible-to-user") == "true" and back_rect is not None,
                  "Project measurement history back action is inactive or invisible")
    bx1, by1, bx2, by2 = map(int, back_rect.groups())
    os_qa.require(0 <= bx1 < bx2 <= width and 0 <= by1 < by2 <= height,
                  "Project measurement history back action is outside the screen")

    label = button.get("label")
    os_qa.require(isinstance(label, str) and
                  (label == METRICS_HISTORY_ACTION or label.startswith(METRICS_HISTORY_ACTION + ", ")),
                  "Project metrics history action label is invalid")
    matches = [node for node in action_xml.iter("node")
               if node.get("clickable") == "true" and (node.get("content-desc") or node.get("text") or "") == label]
    os_qa.require(len(matches) == 1, "Project metrics history action is missing or ambiguous")
    target = matches[0]
    os_qa.require(target.get("package") == PACKAGE and target.get("enabled") == "true"
                  and target.get("visible-to-user") == "true"
                  and target.get("raw-bounds") == target.get("bounds"),
                  "Project metrics history action is disabled or clipped")
    rectangle = re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", target.get("bounds", ""))
    os_qa.require(rectangle is not None, "Project metrics history action bounds are invalid")
    bounds = list(map(int, rectangle.groups()))
    viewport = button.get("viewport")
    minimum = (48 * density + 159) // 160
    os_qa.require(isinstance(viewport, list) and len(viewport) == 4
                  and all(type(value) is int for value in viewport), "Project metrics viewport is invalid")
    left, top, right, bottom = viewport
    x1, y1, x2, y2 = bounds
    os_qa.require(0 <= left < right <= width and 0 <= top < bottom <= height
                  and left <= x1 < x2 <= right and top <= y1 < y2 <= bottom
                  and x2 - x1 >= minimum and y2 - y1 >= minimum
                  and button.get("bounds") == bounds and button.get("minTouchPixels") == minimum
                  and button.get("point") == [(x1 + x2) // 2, (y1 + y2) // 2],
                  "Project metrics history action is outside its viewport or too small")
    gestures = button.get("scrollGestures")
    os_qa.require(isinstance(gestures, list) and len(gestures) <= 8,
                  "Project metrics scroll evidence is invalid")
    for gesture in gestures:
        os_qa.require(isinstance(gesture, dict) and isinstance(gesture.get("scrollBounds"), list)
                      and len(gesture["scrollBounds"]) == 4
                      and all(type(value) is int for value in gesture["scrollBounds"]),
                      "Project metrics scroll bounds are invalid")
        gx1, gy1, gx2, gy2 = gesture["scrollBounds"]
        x, start, end = (gesture.get("x"), gesture.get("startY"), gesture.get("endY"))
        os_qa.require(all(type(value) is int for value in (x, start, end))
                      and 0 <= gx1 < gx2 <= width and 0 <= gy1 < gy2 <= height
                      and gx1 <= x <= gx2 and gy1 <= end < start <= gy2
                      and gesture.get("durationMs") == 350, "Project metrics scroll gesture is invalid")

    activation = evidence.get("activation")
    os_qa.require(isinstance(activation, dict) and activation.get("method") == "AccessibilityNodeInfo.ACTION_CLICK"
                  and activation.get("label") == label and type(activation.get("nativeActionCount")) is int
                  and activation["nativeActionCount"] == 1 and activation.get("nativeClickActionCount") == 1,
                  "Project metrics history activation is missing")
    attributes = activation.get("preactionAttributes")
    os_qa.require(isinstance(attributes, dict) and attributes.get("action") == "accessibility-click"
                  and attributes.get("requested-click-label") == label
                  and attributes.get("click-target-bounds") == target.get("bounds")
                  and attributes.get("activation-policy") == "strict-full-visible"
                  and attributes.get("click-window-package") == PACKAGE
                  and attributes.get("click-action-count") == "1",
                  "Project metrics click acknowledgement is inconsistent")
    proof = activation.get("hierarchyAction")
    os_qa.require(isinstance(proof, dict) and type(proof.get("sequence")) is int and proof["sequence"] > 0
                  and proof.get("backend") == "native-no-idle" and proof.get("acknowledged") is True
                  and proof.get("nativeActionCount") == 1 and proof.get("nativeClickActionCount") == 1
                  and proof.get("requestedClickLabel") == label and proof.get("rootAttributes") == attributes,
                  "Project metrics native hierarchy acknowledgement is invalid")
    sequence = proof["sequence"]
    action_base = f"diagnostics/hierarchy-dumps/action-{sequence:04}"
    os_qa.require(proof.get("preactionXml") == action_base + ".xml", "Project metrics action XML path is invalid")
    try:
        preaction_bytes = (directory / variant / (action_base + ".xml")).read_bytes()
        preaction = ET.fromstring(preaction_bytes)
    except (OSError, ET.ParseError) as error:
        raise ValueError("Project metrics native action XML is missing or invalid") from error
    os_qa.require(preaction.tag == "hierarchy" and preaction.attrib == attributes
                  and isinstance(proof.get("xmlSha256"), str) and os_qa.SHA256.fullmatch(proof["xmlSha256"])
                  and hashlib.sha256(preaction_bytes).hexdigest() == proof["xmlSha256"],
                  "Project metrics native action XML hash or attributes differ")
    preaction_matches = [node for node in preaction.iter("node")
                         if node.get("clickable") == "true"
                         and (node.get("content-desc") or node.get("text") or "") == label]
    os_qa.require(len(preaction_matches) == 1,
                  "Project metrics native action target is missing or ambiguous")
    preaction_target = preaction_matches[0]
    os_qa.require(preaction_target.get("package") == PACKAGE and preaction_target.get("enabled") == "true"
                  and preaction_target.get("visible-to-user") == "true"
                  and preaction_target.get("raw-bounds") == preaction_target.get("bounds") == target.get("bounds")
                  and preaction_target.get("bounds") == attributes.get("click-target-bounds"),
                  "Project metrics native action target differs from the verified button")
    screenshot = proof.get("preclickScreenshot")
    os_qa.require(isinstance(screenshot, dict) and screenshot.get("png") == action_base + ".preclick.png"
                  and screenshot.get("activationPolicy") == "strict-full-visible"
                  and type(screenshot.get("capturedAtMs")) is int and screenshot["capturedAtMs"] > 0
                  and attributes.get("preclick-screenshot-at-ms") == str(screenshot["capturedAtMs"]),
                  "Project metrics preclick screenshot metadata is invalid")
    screenshot_record = {"screen": f"action-{sequence:04}.preclick", "width": screenshot.get("width"),
                         "height": screenshot.get("height"), "sha256": screenshot.get("sha256")}
    # The preclick PNG has no separate XML: its native action XML is validated above.
    try:
        image_path = directory / variant / (action_base + ".preclick.png")
        image = image_path.read_bytes()
    except OSError as error:
        raise ValueError("Project metrics preclick PNG is missing") from error
    os_qa.require(len(image) >= 24 and image.startswith(b"\x89PNG\r\n\x1a\n")
                  and struct.unpack(">II", image[16:24]) == (width, height)
                  and (screenshot_record["width"], screenshot_record["height"]) == (width, height)
                  and isinstance(screenshot_record["sha256"], str)
                  and os_qa.SHA256.fullmatch(screenshot_record["sha256"])
                  and hashlib.sha256(image).hexdigest() == screenshot_record["sha256"],
                  "Project metrics preclick PNG hash or dimensions differ")
    os_qa.decode_png(image_path)
    verify_project_metrics_pixels(image_path)

def project_create_button_text_height_dp(xml, density_dpi, label="프로젝트 만들기"):
    """Reject the C7 regression where a project button wraps at 150% font size."""
    import re
    if not isinstance(density_dpi, (int, float)) or density_dpi <= 0:
        raise ValueError("Missing Android display density for create button")
    root = ET.fromstring(xml)
    matches = [
        node for node in root.iter("node")
        if node.get("class") == "android.widget.TextView"
        and node.get("text") == label
    ]
    if len(matches) != 1:
        raise ValueError(f"Expected one visible {label} text node, got {len(matches)}")
    match = re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", matches[0].get("bounds", ""))
    if not match:
        raise ValueError(f"{label} text has no native bounds")
    _, top, _, bottom = map(int, match.groups())
    height_dp = (bottom - top) * 160 / density_dpi
    # The Records control occupies a taller React Native accessibility text frame,
    # even when glyphs render on one line. 360/412dp native 150% screenshots:
    # one line ~66.5dp; previous two-line regression ~99.5dp.
    # The project sheet confirmation uses a compact single-line frame (~34.5dp).
    max_single_line_dp = 80 if label == "새 프로젝트" else 44
    if height_dp > max_single_line_dp:
        raise ValueError(f"{label} label still wraps at enlarged font: {height_dp:.1f}dp high")
    return round(height_dp, 1)


def settings_surface_brightness(image_path):
    """Measure actual pixel colour in the margin of the Settings screen, not its label."""
    result = subprocess.run(
        [
            "ffmpeg", "-v", "error", "-i", str(image_path),
            "-vf", "crop=24:24:4:ih*0.3,scale=1:1,format=rgb24",
            "-frames:v", "1", "-f", "rawvideo", "pipe:1",
        ],
        capture_output=True, check=True, timeout=20
    )
    if len(result.stdout) != 3:
        raise ValueError("Unable to decode Settings background RGB pixel")
    return round(sum(result.stdout) / 3, 1)

def analyze_profile(directory, problems):
    manifest_path = directory / "capture-manifest.json"
    if not manifest_path.is_file():
        problems.append(f"{directory.name}: missing capture-manifest.json")
        return None
    try:
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        problems.append(f"{directory.name}: invalid capture manifest: {error}")
        return None

    profile = data.get("profile")
    captures = data.get("captures", [])
    if profile not in PROFILES or profile != directory.name:
        problems.append(f"{directory.name}: wrong profile identity: {profile}")
    geometry = os_qa.STAGE6_GEOMETRY.get(profile)
    display = data.get("displayEvidence")
    if geometry:
        width, height, density = geometry
        if (data.get("pixelSize") != f"{width}x{height}" or data.get("densityDpi") != density
                or data.get("screenWidthDp") != os_qa.STAGE6_PROFILES[profile]
                or not isinstance(display, dict) or display.get("requestedPixels") != [width, height]
                or display.get("observedPixels") != [width, height] or display.get("density") != density):
            problems.append(f"{profile}: requested or observed Android display geometry differs from profile")
        readback = display.get("densityReadback") if isinstance(display, dict) else None
        try:
            if not isinstance(readback, dict):
                raise ValueError("density readback is missing")
            actual = os_qa.parse_android_density(readback.get("raw"))
            if actual != readback or actual["observedDpi"] != density:
                raise ValueError("density readback is inconsistent with the profile")
        except ValueError as error:
            problems.append(f"{profile}: actual Android density verification failed: {error}")
    if data.get("failed", 0) != 0 or data.get("fatalError"):
        problems.append(f"{profile}: original Android capture reported failures")
    source = data.get("sourceCommit")
    if not isinstance(source, str) or len(source) != 40 or any(c not in "0123456789abcdef" for c in source):
        problems.append(f"{profile}: capture source commit was not recorded")
    head = data.get("prHeadCommit")
    if not isinstance(head, str) or len(head) != 40 or any(c not in "0123456789abcdef" for c in head):
        problems.append(f"{profile}: C7 PR HEAD commit was not recorded")
    if data.get("captureMatrix") != list(VARIANTS):
        problems.append(f"{profile}: screenshot matrix does not match six C7 variants")
    device = data.get("androidDevice")
    if device is not None and (not isinstance(device, dict)
                               or type(device.get("sdk")) is not int
                               or device["sdk"] < 26
                               or not device.get("release")
                               or not device.get("buildFingerprint")):
        problems.append(f"{profile}: invalid Android device evidence")
        device = None
    apk_sha = data.get("apkSha256")
    if not isinstance(apk_sha, str) or not re.fullmatch(r"[a-f0-9]{64}", apk_sha):
        problems.append(f"{profile}: APK SHA-256 was not recorded")
    by_key, by_variant = inspect_capture_matrix(profile, captures, problems)
    captures = [r for r in captures if isinstance(r, dict)] if isinstance(captures, list) else []
    if data.get("passed") != len(captures) or data.get("failed") != 0:
        problems.append(f"{profile}: screenshot manifest totals are inconsistent")

    contrast = {}
    for r in captures:
        variant, screen = r.get("variant"), r.get("screen")
        key = f"{profile}/{variant}/{screen}"
        if (not isinstance(variant, str) or not isinstance(screen, str)
                or variant not in EXPECTED_BY_VARIANT or screen not in EXPECTED_BY_VARIANT.get(variant, ())
                or by_key[(variant, screen)] != 1 or r.get("profile") != profile):
            problems.append(f"{key}: unexpected or duplicate capture")
            continue
        if r.get("status") != "captured" or r.get("pixelEvidenceValid") is not True:
            problems.append(f"{key}: screenshot capture/pixel validity failed: {r.get('error', '')}")
            continue
        png = directory / variant / f"{screen}.png"
        xml = directory / variant / f"{screen}.xml"
        if not png.is_file() or not xml.is_file():
            problems.append(f"{key}: PNG or native UI XML is missing")
            continue
        if geometry is None:
            problems.append(f"{key}: unknown profile geometry")
            continue
        try:
            os_qa.verify_screenshot(directory, r, (variant,), geometry[:2])
        except (OSError, ValueError, ET.ParseError) as error:
            problems.append(f"{key}: PNG decode/hash/geometry or native XML failed: {error}")
            continue
        blob = png.read_bytes()
        if blob[:8] != b"\x89PNG\r\n\x1a\n" or len(blob) < 100:
            problems.append(f"{key}: invalid native PNG")
            continue
        width, height = struct.unpack(">II", blob[16:24])
        if (width, height) != (r.get("width"), r.get("height")):
            problems.append(f"{key}: PNG dimensions disagree with capture JSON")
        if hashlib.sha256(blob).hexdigest() != r.get("sha256"):
            problems.append(f"{key}: PNG SHA-256 differs from evidence JSON")
        try:
            hierarchy = xml.read_text(encoding="utf-8")
            if ET.fromstring(hierarchy).tag != "hierarchy":
                raise ValueError("not an Android hierarchy")
            for label in ACTION_REQUIREMENTS.get(screen, ()):
                native_action_bounds(hierarchy, label, width, height)
        except (ValueError, ET.ParseError) as error:
            problems.append(f"{key}: action bounds/XML failed: {error}")
        if screen == "project-metrics":
            try:
                verify_project_metrics_evidence(directory, r, geometry)
            except (OSError, ValueError, ET.ParseError) as error:
                problems.append(f"{key}: project metrics action evidence failed: {error}")
        if variant.endswith("-150") and screen in ("camera-new-project", "records"):
            label = "프로젝트 만들기" if screen == "camera-new-project" else "새 프로젝트"
            try:
                project_create_button_text_height_dp(hierarchy, data.get("densityDpi"), label)
            except (ValueError, ET.ParseError) as error:
                problems.append(f"{key}: project CTA wrap verification failed: {error}")
        if screen == "settings":
            try:
                value = settings_surface_brightness(png)
                contrast[variant] = value
                if variant.startswith("light-") and value < 165:
                    problems.append(f"{key}: expected light Settings surface, measured {value}")
                if variant.startswith("dark-") and value > 95:
                    problems.append(f"{key}: expected dark Settings surface, measured {value}")
            except (subprocess.SubprocessError, ValueError) as error:
                problems.append(f"{key}: settings pixel inspection failed: {error}")
    return {
        "profile": profile,
        "captures": len(captures),
        "variantCounts": dict(sorted(by_variant.items())),
        "themePixels": contrast,
        "sourceCommit": source,
        "prHeadCommit": head,
        "apkSha256": apk_sha,
        "androidDevice": device,
        "syntheticData": data.get("syntheticData"),
    }

def build_report(root, output, expected_sdk=None, expected_source=None, expected_apk_sha256=None):
    problems = []
    results = []
    for profile in PROFILES:
        candidate = root / profile
        result = analyze_profile(candidate, problems)
        if result is not None:
            results.append(result)

    sources = {r["sourceCommit"] for r in results}
    heads = {r["prHeadCommit"] for r in results}
    if len(sources) != 1 or len(heads) != 1:
        problems.append("C7 Android screenshot matrix must all originate from the same source and PR HEAD")
    apk_hashes = {r["apkSha256"] for r in results}
    if len(apk_hashes) != 1:
        problems.append("C7 Android screenshot matrix must use the same APK")
    devices = [r["androidDevice"] for r in results]
    recorded_sdks = {device["sdk"] for device in devices if device is not None}
    if recorded_sdks and (len(recorded_sdks) != 1 or any(device is None for device in devices)):
        problems.append("C7 Android screenshot matrix has missing or inconsistent emulator SDK evidence")
    if expected_sdk is not None and (len(devices) != len(PROFILES) or recorded_sdks != {expected_sdk}
                                     or any(device is None for device in devices)):
        problems.append(f"Expected Android emulator SDK {expected_sdk} for every profile")
    if expected_source is not None and (sources != {expected_source} or heads != {expected_source}):
        problems.append("C7 source and HEAD do not match the selected exact main SHA")
    if expected_apk_sha256 is not None and apk_hashes != {expected_apk_sha256.lower()}:
        problems.append("C7 APK SHA-256 does not match the selected APK")
    cells = {(r["profile"], variant) for r in results for variant in r["variantCounts"] if variant in VARIANTS}
    expected_cells = {(profile, variant) for profile in PROFILES for variant in VARIANTS}
    if cells != expected_cells:
        problems.append(f"Expected 24 profile/theme/font cells; observed {len(cells)}")
    if sum(r["captures"] for r in results) != 704:
        problems.append("Expected exactly 704 screenshots across the four profiles")
    if not results:
        problems.append("No complete C7 emulator capture manifests")
    report = {
        "stage": "TravelFrame C7 Frame Journal integrated visual QA",
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "result": "PASS" if not problems else "FAIL",
        "requiredCells": 24,
        "actualCells": len(cells),
        "requiredPrimaryScreens": list(PRIMARY),
        "captures": sum(r["captures"] for r in results),
        "androidSdk": next(iter(recorded_sdks)) if len(recorded_sdks) == 1 else None,
        "profiles": results,
        "problems": problems,
        "limitations": [
            f"Android emulator SDK {next(iter(recorded_sdks)) if len(recorded_sdks) == 1 else 'not recorded'} with locally generated synthetic frames; network isolation and ARM64 real-camera optics are not established by this report",
            "UI XML and sampled Settings pixels do not prove every element is visually unclipped: inspect PNG gallery",
            "No live Google Play subscriptions, Firebase writes, private user media, TalkBack speech order, or MP4 hardware export",
            "Source commit and PR HEAD are recorded separately; verify the event and source of each run",
        ],
    }
    output.mkdir(parents=True, exist_ok=True)
    (output / "c7-report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    lines = [
        "# TravelFrame C7 — Android 전체 라이트·다크 통합 QA",
        "",
        f"검증 결과: **{report['result']}**",
        f"실제 Android PNG: {report['captures']}건 | 프로필·테마·글꼴 조합: {len(cells)}/24",
        "",
        "| 디스플레이 폭 | dark 100% | light 100% | dark 130% | light 130% | dark 150% | light 150% |",
        "|---|---:|---:|---:|---:|---:|---:|",
    ]
    index = {r["profile"]: r for r in results}
    for profile in PROFILES:
        counts = index.get(profile, {}).get("variantCounts", {})
        lines.append("| " + profile + " | " + " | ".join(str(counts.get(v, 0)) for v in VARIANTS) + " |")
    lines.extend(["", "## 원본 검증", "- 페이지별 실제 PNG 해시·치수, 계층 XML, UI 버튼 위치, 설정 화면 명도 확인", "- 최초 온보딩·권한 거부·색감 고정 버튼이 사용 영역 내에 있는지 확인", "- 최초 100% 라이트·다크에서 추가 화면까지 캡처", "", "## 문제 목록"])
    lines.extend([f"- {problem}" for problem in problems] if problems else ["- 자동 검증에서 발견된 문제 없음"])
    lines.extend(["", "## 자동화로 검증할 수 없는 부분"])
    lines.extend([f"- {item}" for item in report["limitations"]])
    (output / "c7-report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return report

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--expected-sdk", type=int)
    parser.add_argument("--expected-source")
    parser.add_argument("--expected-apk-sha256")
    args = parser.parse_args()
    report = build_report(args.root, args.output, args.expected_sdk, args.expected_source, args.expected_apk_sha256)
    print(f"C7 {report['result']}: {report['actualCells']}/24 configurations, {report['captures']} screenshots; {len(report['problems'])} problems")
    for problem in report["problems"][:25]:
        print(" - " + problem)
    return 0 if report["result"] == "PASS" else 1

if __name__ == "__main__":
    sys.exit(main())
