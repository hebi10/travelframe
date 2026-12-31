#!/usr/bin/env python3
"""Stage 13: reproducible Android page-by-page screenshots using offline synthetic fixtures.

This is an emulator-only capture workflow. It never loads user photos, signs in,
purchases a product, writes a cloud record, or changes a production release.
"""
import argparse
import csv
from datetime import datetime, timezone
import hashlib
from html import escape
import importlib.util
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import sys
import time

BASE = Path(__file__).resolve().with_name("capture-android-qa.py")
SPEC = importlib.util.spec_from_file_location("travel_frame_android_qa", BASE)
qa = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(qa)
DENSITY_SPEC = importlib.util.spec_from_file_location("body_frame_density_evidence", Path(__file__).resolve().with_name("verify_body_frame_os_qa.py"))
density_evidence = importlib.util.module_from_spec(DENSITY_SPEC)
DENSITY_SPEC.loader.exec_module(density_evidence)

ALL_PROFILES = {name: (size, dpi) for name, size, dpi in qa.DESIGN_PROFILES}
ALL_VARIANTS = {name: (theme, font, scale) for name, theme, font, scale in qa.DESIGN_VARIANTS}
ALL_VARIANTS.update({
    "light-100": ("light", "medium", 1.0),
    "dark-130": ("dark", "large", 1.3),
})
C7_VARIANTS = ("dark-100", "light-100", "dark-130", "light-130", "dark-150", "light-150")

P = qa.PROJECT
F = qa.PHOTO

def open_camera_project_picker(device):
    device.ready(["프로젝트 선택", "사진 촬영"])
    device.open_control("프로젝트 선택", ["내 프로젝트", "프로젝트 관리"])

def open_camera_new_project(device):
    open_camera_project_picker(device)
    device.open_control("+ 새 프로젝트", ["프로젝트 이름", "목표 기록 수", "프로젝트 만들기"])

def open_camera_settings(device):
    device.ready(["프로젝트 선택", "사진 촬영"])
    device.open_control("촬영 설정 열기", ["촬영 도구", "촬영 옵션"])

def open_camera_save_targets(device):
    open_camera_settings(device)
    device.find_control("앱 + 기기 앨범", search="below")

def open_camera_guide_settings(device):
    open_camera_settings(device)
    # The focused size editor can scroll the body away from its first row.
    # Confirm transition via the fixed close action before inspecting the body.
    xml = device.open_control("라인 가이드 설정 열기", ["가이드 설정 닫기"])
    for attempt in range(4):
        qa.target_bounds(xml, "가이드 설정 닫기", viewport=device.viewport())
        if {"가이드 설정", "가이드라인"}.issubset(qa.ui_strings(xml)):
            return {"guideScrollsToTop": attempt}
        if attempt == 3 or not device.scroll_down(reverse=True):
            break
        xml = device.dump()
    raise RuntimeError("Guide settings opened without a reachable heading and guideline row")

def open_camera_reference_setup(device):
    device.ready(["프로젝트 선택", "사진 촬영"])
    deadline = time.monotonic() + 12
    viewport = device.viewport()
    while True:
        xml = device.dump()
        matches = []
        for node in qa.ET.fromstring(xml).iter("node"):
            label = node.get("content-desc", "")
            if not label.startswith("기준 사진 투명도 ") or node.get("visible-to-user") == "false":
                continue
            # Count the actual Android buttons. Two nodes can have the same label.
            if node.get("clickable") != "true" or node.get("enabled") != "true":
                continue
            try:
                qa.target_bounds(qa.ET.tostring(node), label, viewport=viewport)
            except RuntimeError:
                continue
            matches.append(label)
        if len(matches) == 1:
            modal = device.open_control(matches[0], ["기준 사진 조정", "확인"])
            qa.target_bounds(modal, "기준 사진 위치 및 투명도 설정 완료", viewport=viewport)
            return
        if time.monotonic() >= deadline:
            warning = "카메라 노출을 적용하지 못했습니다" in xml
            raise RuntimeError(f"Exactly one reference photo opacity control must be visible; "
                               f"found {len(matches)}, exposure warning={warning}")
        time.sleep(0.5)

def open_camera_color_panel(device):
    open_camera_settings(device)
    device.open_control("색감 설정 열기", ["색감", "저장 슬롯", "설정 저장"])
    xml = device.dump()
    qa.target_bounds(
        xml, "선택한 색감 슬롯에 현재 설정 저장", viewport=device.viewport()
    )
    qa.target_bounds(xml, "색감 조절값 초기화", viewport=device.viewport())
    root = qa.ET.fromstring(xml)
    if not any("ScrollView" in node.get("class", "") for node in root.iter("node")):
        raise RuntimeError("Color panel must keep a native scroll area above the pinned footer")

def open_camera_zoom_panel(device):
    open_camera_settings(device)
    device.open_control("확대 설정 열기", ["확대", "1x"])

def open_camera_light_panel(device):
    open_camera_settings(device)
    device.open_control("라이트 설정 열기", ["조명", "끄기", "켜기"])

def project_metrics_selected(xml):
    """Require the project metrics tab itself, not similarly named text elsewhere."""
    root = qa.ET.fromstring(xml)
    matches = [node for node in root.iter("node") if node.get("content-desc") == "수치"
               and node.get("clickable") == "true" and node.get("enabled") == "true"
               and node.get("selected") == "true"]
    if len(matches) != 1:
        raise RuntimeError("Project metrics tab was not uniquely selected")


def project_metrics_button(xml, viewport, minimum):
    """Find one enabled, fully visible history action with a safe touch target."""
    target = "전체 수치 기록 보기"
    root = qa.ET.fromstring(xml)
    parents = {child: parent for parent in root.iter() for child in parent}
    candidates = []
    seen = set()
    for node in root.iter("node"):
        desc = node.get("content-desc", "")
        if node.get("text", "") != target and desc != target and not desc.startswith(target + ", "):
            continue
        ancestor = node
        while ancestor.tag == "node" and ancestor.get("clickable") != "true":
            if ancestor.get("enabled") == "false":
                break
            ancestor = parents.get(ancestor, root)
        if ancestor.tag != "node" or ancestor.get("clickable") != "true" or id(ancestor) in seen:
            continue
        seen.add(id(ancestor))
        if (ancestor.get("package") != qa.PACKAGE or ancestor.get("enabled") != "true"
                or ancestor.get("visible-to-user") != "true"):
            continue
        visible = ancestor.get("bounds", "")
        if ancestor.get("raw-bounds") != visible:
            continue
        match = re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", visible)
        if not match:
            continue
        x1, y1, x2, y2 = map(int, match.groups())
        left, top, right, bottom = viewport
        if not (left <= x1 < x2 <= right and top <= y1 < y2 <= bottom
                and x2 - x1 >= minimum and y2 - y1 >= minimum):
            continue
        label = ancestor.get("content-desc") or ancestor.get("text") or ""
        if label != target and not label.startswith(target + ", "):
            continue
        candidates.append({"label": label, "bounds": [x1, y1, x2, y2], "viewport": list(viewport),
                           "point": [(x1 + x2) // 2, (y1 + y2) // 2], "minTouchPixels": minimum})
    if len(candidates) > 1:
        raise RuntimeError("Multiple visible project measurement history actions")
    return candidates[0] if candidates else None


def save_project_metrics_frame(device, name, xml, section="project-metrics"):
    """Retain the actual hierarchy and original pixels as ancillary evidence."""
    directory = getattr(device, "capture_directory", None)
    if directory is None or qa.ET.fromstring(xml).tag != "hierarchy":
        raise RuntimeError("Project metrics evidence directory or Android hierarchy is missing")
    directory = Path(directory)
    folder = directory / "diagnostics" / section
    folder.mkdir(parents=True, exist_ok=True)
    image = device.run("exec-out", "screencap", "-p", binary=True)
    sizes = re.findall(r"(\d+)x(\d+)", device.shell("wm", "size"))
    if (not isinstance(image, bytes) or len(image) < 33 or image[:8] != b"\x89PNG\r\n\x1a\n"
            or image[12:16] != b"IHDR" or not sizes):
        raise RuntimeError("Project metrics evidence is not a native PNG")
    width, height = struct.unpack(">II", image[16:24])
    if (width, height) != tuple(map(int, sizes[-1])):
        raise RuntimeError("Project metrics evidence PNG dimensions differ from the device")
    foreground = device.shell("dumpsys", "activity", "activities")
    resumed = "\n".join(line for line in foreground.splitlines()
                        if "ResumedActivity" in line or "topResumedActivity" in line)
    if qa.PACKAGE not in resumed:
        raise RuntimeError("Project metrics evidence does not show the app foreground")
    png, hierarchy = folder / f"{name}.png", folder / f"{name}.xml"
    png.write_bytes(image)
    xml_bytes = xml.encode("utf-8")
    hierarchy.write_bytes(xml_bytes)
    density_evidence.decode_png(png)
    return {"png": png.relative_to(directory).as_posix(), "xml": hierarchy.relative_to(directory).as_posix(),
            "pngSha256": hashlib.sha256(image).hexdigest(), "xmlSha256": hashlib.sha256(xml_bytes).hexdigest(),
            "width": width, "height": height, "visibleText": qa.ui_strings(xml),
            "foreground": resumed, "capturedAt": datetime.now(timezone.utc).isoformat()}


def open_project_stats(device):
    device.ready(["QA 데모"])
    xml = device.open_control("통계", ["QA 데모", "기록 달성률"])
    if any("촬영 알림" in text for text in qa.ui_strings(xml)):
        return {"scrolls": 0}
    # A wrapped date can push the next row just below a 360dp display. Keep
    # the initial frame as well as the final frame showing all three markers.
    top = save_project_metrics_frame(device, "top", xml, section="project-stats")
    root = qa.ET.fromstring(xml)
    areas = [node.get("bounds", "") for node in root.iter("node")
             if node.get("scrollable") == "true" and node.get("package") == qa.PACKAGE
             and node.get("class") == "android.widget.ScrollView"]
    area = re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", areas[0]) if len(areas) == 1 else None
    if not area:
        raise RuntimeError("Expected one project statistics scroll view")
    x1, y1, x2, y2 = map(int, area.groups())
    left, upper, right, lower = device.viewport()
    x, y = (x1 + x2) // 2, (y1 + y2) // 2
    end = y - (y2 - y1) // 12
    if not (max(x1, left) < x < min(x2, right) and max(y1, upper) < end < y < min(y2, lower)):
        raise RuntimeError("Statistics gesture would be outside the visible app")
    device.shell("input", "swipe", x, y, x, end, 550)
    time.sleep(0.6)
    device.ready(["QA 데모", "기록 달성률", "촬영 알림"])
    return {"scrolls": 1, "top": top, "gesture": [x, y, x, end]}


def open_project_metrics(device):
    """Verify upper content, find and activate history, then restore the project tab."""
    device.ready(["QA 데모"])
    device.tap("수치")
    initial = device.ready(["QA 데모", "수치 기록"])
    project_metrics_selected(initial)
    upper = save_project_metrics_frame(device, "upper", initial)
    density = density_evidence.parse_android_density(device.shell("wm", "density"))["observedDpi"]
    minimum = (48 * density + 159) // 160
    gestures = []
    for attempt in range(9):
        xml = device.dump()
        button = project_metrics_button(xml, device.viewport(), minimum)
        if button:
            break
        if attempt == 8 or not device.scroll_down():
            raise RuntimeError("Project measurement history action could not be fully reached by scrolling")
        gestures.append(getattr(device, "last_scroll_gesture", None))
    button["frame"] = save_project_metrics_frame(device, "button", xml)
    button["scrollGestures"] = gestures
    activation = device.activate(button["label"], prequery=False)
    attributes = activation.get("preactionAttributes") if isinstance(activation, dict) else None
    if (not isinstance(activation, dict) or activation.get("nativeActionCount") != 1
            or not isinstance(attributes, dict) or attributes.get("activation-policy") != "strict-full-visible"):
        raise RuntimeError("Project measurement history action was not acknowledged exactly once")
    native_bounds = re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", attributes.get("click-target-bounds", ""))
    if not native_bounds or list(map(int, native_bounds.groups())) != button["bounds"]:
        raise RuntimeError("Project measurement history action moved after its safe-bound verification")
    history_xml = device.ready(["프로젝트로 돌아가기", "수치 기록", "QA 데모"])
    history = save_project_metrics_frame(device, "history", history_xml)
    device.open(f"project/{P}")
    device.ready(["QA 데모"])
    device.tap("수치")
    restored = device.ready(["QA 데모", "수치 기록"])
    project_metrics_selected(restored)
    return {"upper": upper, "button": button, "activation": activation, "history": history,
            "restoredProjectMetrics": True}


def capture_camera_permission_denied(device, directory):
    """Capture an actual Android permission-denied state; restore emulator permission afterward."""
    device.shell("am", "force-stop", qa.PACKAGE)
    device.shell("pm", "revoke", qa.PACKAGE, "android.permission.CAMERA")
    try:
        record = verified_capture(
            device, directory, "camera-permission-denied", "camera",
            ["카메라 접근 권한이 필요합니다.", "기록으로 이동"]
        )
        xml = device.dump()
        controls = qa.ui_strings(xml)
        primary = (
            "카메라 권한 허용"
            if any("카메라 권한 허용" in item for item in controls)
            else "앱 설정에서 권한 허용"
        )
        qa.target_bounds(xml, primary, viewport=device.viewport())
        qa.target_bounds(xml, "기록으로 이동", viewport=device.viewport())
        record["permissionActionEvidence"] = {"primary": primary, "fixedActionsVisible": True}
        return record
    finally:
        device.shell("pm", "grant", qa.PACKAGE, "android.permission.CAMERA", check=False)
        device.shell("am", "force-stop", qa.PACKAGE, check=False)


CASES = [
    ("camera", "촬영", "camera", ["프로젝트 선택", "사진 촬영"], None),
    ("camera-project-picker", "촬영 프로젝트 선택", "camera",
     ["내 프로젝트", "프로젝트 관리"], open_camera_project_picker),
    ("camera-new-project", "촬영 새 프로젝트", "camera",
     ["프로젝트 이름", "목표 기록 수", "프로젝트 만들기"], open_camera_new_project),
    ("camera-settings", "촬영 설정·도구", "camera", ["촬영 도구", "촬영 옵션"], open_camera_settings),
    ("camera-settings-storage", "촬영 설정·저장 위치", "camera",
     ["앱에만 저장", "앱 + 기기 앨범"], open_camera_save_targets),
    ("camera-guide-settings", "촬영 가이드 설정", "camera",
     ["가이드 설정", "가이드라인"], open_camera_guide_settings),
    ("camera-reference-adjust", "촬영 기준 사진 위치·투명도", "camera",
     ["기준 사진 조정", "확인"], open_camera_reference_setup),
    ("camera-color-panel", "촬영 색감·슬롯·고정 저장", "camera",
     ["색감", "저장 슬롯", "설정 저장"], open_camera_color_panel),
    ("camera-zoom-panel", "촬영 확대 배율", "camera",
     ["확대", "1x"], open_camera_zoom_panel),
    ("camera-light-panel", "촬영 손전등 선택", "camera",
     ["조명", "끄기", "켜기"], open_camera_light_panel),
    ("records", "기록·프로젝트 목록", "studio", ["QA 데모", "내 프로젝트"], None),
    ("project", "프로젝트 상세·기록", f"project/{P}", ["QA 데모", "프로젝트 설정 열기"], None),
    ("project-metrics", "프로젝트 상세·수치 탭", f"project/{P}", ["QA 데모", "수치 기록"], open_project_metrics),
    ("project-stats", "프로젝트 상세·통계 탭", f"project/{P}", ["QA 데모", "기록 달성률", "촬영 알림"], open_project_stats),
    ("project-settings", "프로젝트 설정 시트", f"project/{P}", ["프로젝트 설정", "변경 저장", "이름"], (["프로젝트 설정 열기"], "프로젝트 설정 열기")),
    ("project-reminder", "촬영 알림 시트", f"project/{P}", ["촬영 알림 설정 닫기", "촬영 알림", "요일"], qa.open_project_reminder),
    ("photo", "사진 상세", f"photo/{F}", ["기록 상세"], None),
    ("photo-measurement", "사진별 수치 입력", f"photo/{F}?measurement=1", ["몸무게", "체지방률", "저장"], None),
    ("edit-login-required", "편집 로그인 안내", f"edit?photoId={F}", ["로그인이 필요합니다", "사진 편집은 무료 로그인부터"], None),
    ("compare", "전후 사진 비교", f"project/{P}/compare", ["전후 사진 비교", "이전 · #1", "현재 · #3"], None),
    ("measurements", "전체 수치 기록", f"project/{P}/measurements", ["수치 기록", "QA 데모"], None),
    ("measurement-create", "수치 추가 시트", f"project/{P}/measurements?add=1", ["몸무게", "저장"], None),
    ("video-home", "영상 홈", "trip-clip", ["변화 영상 만들기"], None),
    ("video-create", "영상 만들기", "video-create", ["변화 영상 만들기", "QA 데모"], None),
    ("video-photos", "영상 사진 선택", "video-create", ["사진 선택", "전체 선택"], (["변화 영상 만들기"], "사진 수", "summary")),
    ("video-interval", "영상 간격 옵션", "video-create", ["사진 간격", "적용"], (["변화 영상 만들기"], "사진 간격", "summary")),
    ("video-quality", "영상 화질 옵션", "video-create", ["영상 화질", "적용"], (["변화 영상 만들기"], "화질", "summary")),
    ("video-ratio", "영상 비율 옵션", "video-create", ["화면 비율", "적용"], (["변화 영상 만들기"], "화면 비율", "summary")),
    ("video-overlay", "영상 오버레이 옵션", "video-create", ["텍스트 오버레이", "적용"], (["변화 영상 만들기"], "텍스트", "summary")),
    ("video-library", "영상 보관함", "video-library", ["영상 관리", "저장한 영상"], None),
    ("plans", "플랜 비교", "plans", ["플랜", "내 멤버십"], None),
    ("settings", "설정", "settings", ["설정", "기준 사진 표시"], None),
    ("settings-reference", "기준 사진 설정 시트", "settings", ["기준 사진 표시", "닫기"], (["기준 사진 표시"], "기준 사진 표시", "summary")),
    ("legacy-studio", "레거시 스튜디오", "legacy-studio", ["사진과 영상을 관리하세요."], None),
    ("legacy-advanced-settings", "고급 설정", "advanced-settings", ["기본값 설정"], None),
    ("account", "계정", "account", ["로그인하고 기록을 보호하세요."], None),
    ("capture-preview", "촬영 후 미리보기", f"capture-preview?id={F}", ["촬영 미리보기", "다시 촬영"], None),
]
CORE = {
    "camera", "camera-project-picker", "camera-new-project", "camera-settings", "camera-settings-storage", "camera-guide-settings", "camera-reference-adjust", "camera-color-panel", "camera-zoom-panel", "camera-light-panel", "records", "project", "project-metrics", "project-stats", "compare",
    "measurements", "video-home", "video-create", "video-library",
    "settings", "account", "plans", "project-settings", "video-photos", "video-quality",
}
LARGE_TEXT = {
    "camera", "camera-new-project", "camera-settings", "camera-guide-settings", "camera-reference-adjust",
    "camera-color-panel", "records", "project", "project-metrics", "project-stats", "compare",
    "video-home", "video-create", "settings", "account", "plans", "project-settings", "video-photos",
}
# Cover the same primary navigation pages in all 24 theme/font/device combinations.
C7_PRIMARY = {
    "camera", "records", "project", "compare", "measurements",
    "video-home", "video-create", "settings", "account", "plans"
}
if not C7_PRIMARY.issubset(CORE):
    raise RuntimeError("C7 primary routes must be present in the core screenshot list")
LARGE_TEXT.update(C7_PRIMARY)

ADDITIONAL = [
    ("empty-projects", "기록 빈 상태", "studio", ["내 프로젝트"], None),
    ("new-project", "새 프로젝트 생성", "studio", ["프로젝트 이름", "목표 기록 수"], (["내 프로젝트"], "새 프로젝트 만들기")),
    ("onboarding-welcome", "설정에서 여는 가이드", "settings", ["첫 사진을 남겨 보세요", "다음"], qa.onboarding_welcome),
    ("onboarding-next", "온보딩 다음 화면", "settings", ["프로젝트별 기록", "다음"], qa.onboarding_scrolled),
]


def cases_for_variant(variant):
    if variant in ("dark-100", "light-100"):
        return CASES
    elif variant in ("light-130", "dark-130"):
        return [case for case in CASES if case[0] in CORE]
    return [case for case in CASES if case[0] in LARGE_TEXT]


def rgb_preview_is_reviewable(pixels):
    """Reject a solid black/monochrome emulator frame even if UI hierarchy is valid."""
    if len(pixels) != 32 * 32 * 3:
        return False
    return max(pixels) - min(pixels) >= 18


def verified_capture(device, directory, name, route, expected, action=None):
    """Keep failed screenshots and never claim that a blank PNG verifies the UI."""
    record = qa.capture(device, directory, name, route, expected, action)
    if record.get("status") != "captured":
        return record
    screenshot = directory / f"{name}.png"
    try:
        result = subprocess.run(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-i", str(screenshot),
             "-vf", "scale=32:32,format=rgb24", "-frames:v", "1",
             "-f", "rawvideo", "pipe:1"],
            capture_output=True, check=True, timeout=20
        )
        if not rgb_preview_is_reviewable(result.stdout):
            raise ValueError("screen pixels are blank or uniform")
    except Exception as error:
        failed_screenshot = directory / f"{name}.failure.png"
        screenshot.replace(failed_screenshot)
        record.update(
            status="failed",
            error=f"Unusable Android screenshot: {error}. Check emulator GPU/target; UI text alone is not visual proof.",
            pixelEvidenceValid=False,
        )
    else:
        record["pixelEvidenceValid"] = True
    return record


def android_device_evidence(device, expected_sdk=None):
    """Record the actual emulator SDK; never substitute the requested SDK."""
    sdk = device.shell("getprop", "ro.build.version.sdk").strip()
    if not sdk.isdecimal() or int(sdk) < 26:
        raise RuntimeError(f"Invalid or unsupported Android emulator SDK: {sdk!r}")
    if expected_sdk and sdk != str(expected_sdk):
        raise RuntimeError(f"Android emulator SDK mismatch: expected {expected_sdk}, got {sdk}")
    evidence = {
        "sdk": int(sdk),
        "release": device.shell("getprop", "ro.build.version.release").strip(),
        "buildFingerprint": device.shell("getprop", "ro.build.fingerprint").strip(),
    }
    if not evidence["release"] or not evidence["buildFingerprint"]:
        raise RuntimeError("Android release and build fingerprint are required")
    return evidence


def require_expected_density(readback, expected):
    if readback["observedDpi"] != expected:
        raise RuntimeError(f"Android density mismatch: expected {expected}, observed {readback['observedDpi']}")


def emulator_preflight(device, output, apk, expected_sdk, expected_source, expected_apk_sha256):
    """Verify a disposable emulator and its network before the app can start."""
    output.mkdir(parents=True, exist_ok=True)
    evidence = {"status": "FAIL", "activeDefaultNetwork": "unverified"}

    class RecordingNetworkDevice:
        def __init__(self):
            self.readbacks = {}
            self.attempt = 0

        def shell(self, *command, **kwargs):
            value = device.shell(*command, **kwargs)
            self.readbacks[command] = value
            filename = {
                ("dumpsys", "wifi"): "wifi-before-app.txt",
                ("dumpsys", "connectivity"): "connectivity-before-app.txt",
            }.get(command)
            if filename is not None:
                (output / filename).write_text(value, encoding="utf-8")
                stem, suffix = filename.rsplit(".", 1)
                (output / f"{stem}-{self.attempt:02d}.{suffix}").write_text(value, encoding="utf-8")
            return value

    try:
        if not re.fullmatch(r"[0-9]+", str(expected_sdk or "")):
            raise RuntimeError("Expected Android SDK is required")
        if not re.fullmatch(r"[a-f0-9]{40}", expected_source or ""):
            raise RuntimeError("Expected source SHA is required")
        if not re.fullmatch(r"[a-f0-9]{64}", expected_apk_sha256 or ""):
            raise RuntimeError("Expected APK SHA-256 is required")
        if os.environ.get("GITHUB_SHA") != expected_source:
            raise RuntimeError("Workflow source SHA does not match expected main")
        apk_sha = hashlib.sha256(apk.read_bytes()).hexdigest()
        if apk_sha != expected_apk_sha256:
            raise RuntimeError("APK SHA-256 does not match selected native QA build")
        if device.shell("getprop", "ro.kernel.qemu").strip() != "1":
            raise RuntimeError("Preflight refuses a physical Android device")
        evidence.update(androidDevice=android_device_evidence(device, expected_sdk),
                        sourceCommit=expected_source, apkSha256=apk_sha)
        evidence["radioPreparation"] = qa.prepare_hosted_emulator_radios(device, output / "radio-preflight")
        network_device = RecordingNetworkDevice()
        evidence["networkAttempts"] = []
        evidence["wifiReassertions"] = []
        consecutive_verified = 0
        airplane_attempted = False
        wifi_disabled_after_reassertion = False
        for attempt in range(20):
            network_device.attempt = attempt + 1
            network = qa.inspect_project_capture_network(network_device)
            wifi_dump = network_device.readbacks.get(("dumpsys", "wifi"), "")
            connectivity = network_device.readbacks.get(("dumpsys", "connectivity"), "")
            wifi_states = re.findall(r"(?im)^Wi-Fi is (enabled|disabled|enabling|disabling)[ \t]*\r?$", wifi_dump)
            defaults = re.findall(r"(?im)^Active default network:[ \t]*(\S.*?)[ \t]*\r?$", connectivity)
            current_headers = re.findall(r"(?im)^Current Networks:[ \t]*\r?$", connectivity)
            network["wifiServiceExactDisabled"] = [state.lower() for state in wifi_states] == ["disabled"]
            network["uniqueDefaultNetworkHeader"] = len(defaults) == 1
            network["uniqueCurrentNetworksHeader"] = len(current_headers) == 1
            network["defaultNetworkExactlyNone"] = [state.strip().lower() for state in defaults] == ["none"]
            console_error = None
            try:
                gsm = qa.hosted_emulator_gsm_status(device)
            except qa.AdbTransportError:
                raise
            except qa.EmulatorConsoleError as error:
                console_error = error
                gsm = {"raw": error.response, "dataState": "unknown",
                       "dataStateUnambiguous": False, "error": str(error)}
            network["gsmStatus"] = gsm
            network["gsmDataUnregistered"] = (gsm.get("dataStateUnambiguous") is True
                                               and gsm.get("dataState") in ("unregistered", "off"))
            network["verified"] = (network.get("verified") is True and network["wifiServiceExactDisabled"]
                                   and network["uniqueDefaultNetworkHeader"]
                                   and network["uniqueCurrentNetworksHeader"]
                                   and network["defaultNetworkExactlyNone"]
                                   and network["gsmDataUnregistered"])
            evidence["networkInspection"] = network
            evidence["networkAttempts"].append({"attempt": attempt + 1,
                                                "at": datetime.now(timezone.utc).isoformat(),
                                                "inspection": network})
            (output / "emulator-preflight.json").write_text(
                json.dumps(evidence, indent=2, ensure_ascii=False), encoding="utf-8"
            )
            if console_error is not None:
                raise RuntimeError("GSM status console response rejected") from console_error
            wifi_state = wifi_states[0].lower() if len(wifi_states) == 1 else None
            if wifi_state in ("enabled", "enabling"):
                if evidence["wifiReassertions"] and wifi_disabled_after_reassertion:
                    raise RuntimeError("Wi-Fi reactivated again after the bounded disable request")
                if not evidence["wifiReassertions"]:
                    reassertion = {"afterObservation": attempt + 1, "observedWifiState": wifi_state,
                                   "requestedAt": datetime.now(timezone.utc).isoformat(), "outcome": "pending"}
                    evidence["wifiReassertions"].append(reassertion)
                    try:
                        qa.hosted_emulator_serial(device)
                        response = qa.disable_wifi_for_android_qa(device, str(evidence["androidDevice"]["sdk"]))
                        reassertion.update(outcome="success", response=response)
                    except Exception as error:
                        reassertion.update(outcome="failure", error=str(error))
                        raise RuntimeError(f"Bounded Wi-Fi disable request failed: {error}") from error
                    finally:
                        reassertion["completedAt"] = datetime.now(timezone.utc).isoformat()
                        (output / "emulator-preflight.json").write_text(
                            json.dumps(evidence, indent=2, ensure_ascii=False), encoding="utf-8"
                        )
            elif wifi_state == "disabled" and evidence["wifiReassertions"]:
                wifi_disabled_after_reassertion = True
            if network.get("verified") is True:
                consecutive_verified += 1
            else:
                consecutive_verified = 0
            if consecutive_verified == 2:
                evidence.update(wifiEnabled=False, wifiServiceDisabled=True,
                                mobileDataSettingValue=network["mobileDataSettingValue"],
                                mobileDataSettingStatus=network["mobileDataSettingStatus"],
                                activeDefaultNetwork="none",
                                noCurrentNetworks=True, verifiedBeforeAppLaunch=True,
                                networkStableObservations=2,
                                networkScope="Two observations before app launch; continuous isolation not proven",
                                status="PASS")
                break
            if (attempt >= 2 and not airplane_attempted and evidence["androidDevice"]["sdk"] >= 35
                    and network["wifiServiceExactDisabled"] and network["gsmDataUnregistered"]
                    and network["uniqueDefaultNetworkHeader"] and network["uniqueCurrentNetworksHeader"]
                    and network["currentNetworksParsed"] and network["mobileDataSettingsReadable"]
                    and (not network["noActiveDefaultNetwork"] or not network["noCurrentNetworks"])):
                airplane_attempted = True
                evidence["airplaneAttempt"] = qa.enable_hosted_emulator_airplane_mode(device, output / "radio-preflight")
            if attempt < 19:
                time.sleep(1)
        else:
            raise RuntimeError(f"Offline emulator not verified: {network}")
    except Exception as error:
        evidence["error"] = str(error)
        raise
    finally:
        (output / "emulator-preflight.json").write_text(
            json.dumps(evidence, indent=2, ensure_ascii=False), encoding="utf-8"
        )
    return evidence

def write_report(output, manifest):
    records = manifest["captures"]
    rows = []
    for r in records:
        variant, name = r["variant"], r["screen"]
        png = f"{variant}/{name}.png" if r["status"] == "captured" else f"{variant}/{name}.failure.png"
        src = output / png
        rows.append({
            "profile": manifest["profile"], "variant": variant, "screen": name,
            "page_label": r["label"], "route": r["route"], "status": r["status"],
            "image": png if src.exists() else "", "xml": f"{variant}/{name}.xml",
            "width": r.get("width", ""), "height": r.get("height", ""),
            "error": r.get("error", ""),
        })
    with (output / "screen-index.csv").open("w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]) if rows else [])
        writer.writeheader()
        writer.writerows(rows)
    cards = []
    for r in rows:
        img = f'<a href="{escape(r["image"])}"><img loading="lazy" src="{escape(r["image"])}" alt="{escape(r["page_label"])}"></a>' if r["image"] else "<p>캡처 없음</p>"
        error = f'<p class="error">{escape(r["error"][:260])}</p>' if r["error"] else ""
        cards.append(f'<article><h2>{escape(r["page_label"])}</h2><p>{escape(r["variant"])} · {escape(r["screen"])} · {escape(r["status"])}</p>{img}{error}</article>')
    html = """<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>TravelFrame Stage 13 Android Screens</title><style>
:root{color-scheme:dark}*{box-sizing:border-box}body{background:#0b0b0c;color:#f5f5f5;margin:24px;font:14px/1.5 system-ui,sans-serif}
header{max-width:900px;margin:0 auto 24px}h1{font-size:24px}h2{font-size:14px}p{color:#aaa}a{color:#ddd}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:16px}
article{background:#18181a;border:1px solid #38383a;padding:12px;min-width:0}img{display:block;width:100%;height:auto;max-height:460px;object-fit:contain}
.error{color:#fb8484;overflow-wrap:anywhere}small{color:#aaa}</style></head><body>"""
    html += f'<header><h1>TravelFrame Stage 13 · {escape(manifest["profile"])}</h1><p>실제 Android 에뮬레이터에서 캡처한 PNG. 사용자 사진이 아닌 1·2·3 합성 이미지입니다.</p><p>APK SHA-256: <small>{manifest["apkSha256"]}</small></p><p>실제 인물 사진, TalkBack 음성 순서, 결제·백업은 이 자료로 검증하지 않습니다.</p></header>'
    html += "<main>" + "".join(cards) + "</main></body></html>"
    (output / "gallery.html").write_text(html, encoding="utf-8")
    (output / "capture-manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--profile", choices=list(ALL_PROFILES))
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--preflight", action="store_true")
    args = parser.parse_args()
    if args.preflight:
        try:
            emulator_preflight(qa.Device(), args.output, args.apk,
                               os.environ.get("EXPECTED_ANDROID_SDK"),
                               os.environ.get("EXPECTED_MAIN_SHA"),
                               os.environ.get("EXPECTED_APK_SHA256"))
        except Exception as error:
            print(f"Emulator preflight failed: {error}", file=sys.stderr)
            sys.exit(1)
        return
    if not args.profile:
        parser.error("--profile is required for screenshot capture")
    args.output.mkdir(parents=True, exist_ok=True)
    output = args.output / args.profile
    output.mkdir(parents=True, exist_ok=True)
    size, density = ALL_PROFILES[args.profile]
    manifest = {
        "profile": args.profile,
        "screenWidthDp": round(int(size.split("x")[0]) * 160 / density),
        "pixelSize": size,
        "densityDpi": density,
        "sourceCommit": os.environ.get("GITHUB_SHA", "local"),
        "prHeadCommit": os.environ.get("C7_HEAD_SHA", "unknown"),
        "captureMatrix": list(C7_VARIANTS),
        "integrationStage": "Frame Journal C7 — 24 theme/font/width combinations",
        "apkSha256": hashlib.sha256(args.apk.read_bytes()).hexdigest(),
        "capturedAt": datetime.now(timezone.utc).isoformat(),
        "syntheticData": "Local-only synthetic sample; network state observed before app launch only; cards 1/2/3; no production login, purchase, cloud or private media",
        "unverified": ["Pixel-identical to Drive reference", "Real body photos", "TalkBack speech order", "Live Play Billing", "Video render equivalence"],
        "captures": [],
    }
    device = qa.Device()
    try:
        if device.shell("getprop", "ro.kernel.qemu").strip() != "1":
            raise RuntimeError("Stage 13 capture is emulator-only: never seed a physical device")
        manifest["androidDevice"] = android_device_evidence(device, os.environ.get("EXPECTED_ANDROID_SDK"))
        device.run("install", "-r", "-g", args.apk.resolve())
        manifest["hierarchyBackend"] = qa.prepare_native_hierarchy(device, args.output)
        qa.disable_wifi_for_android_qa(device)
        device.shell("svc", "data", "disable")
        device.shell("input", "keyevent", "KEYCODE_WAKEUP")
        device.shell("wm", "dismiss-keyguard")
        device.shell("am", "force-stop", qa.PACKAGE)
        device.shell("wm", "size", size)
        device.shell("wm", "density", density)
        manifest["displayEvidence"] = qa.wait_for_visual_profile(device, size, density)
        readback = density_evidence.parse_android_density(device.shell("wm", "density"))
        manifest["displayEvidence"]["densityReadback"] = readback
        require_expected_density(readback, density)
        if manifest["androidDevice"]["sdk"] == 35:
            # A stalled home screen can cover the entire suite before the app starts.
            manifest["systemLauncherHealth"] = qa.recover_launcher_anr(device, output / "system-diagnostics")
        for variant in C7_VARIANTS:
            theme, font, scale = ALL_VARIANTS[variant]
            directory = output / variant
            directory.mkdir(exist_ok=True)
            device.shell("settings", "put", "system", "font_scale", scale)
            device.seed(True, font, theme_mode=theme)
            for name, label, route, expected, action in cases_for_variant(variant):
                record = verified_capture(device, directory, name, route, expected, action)
                record.update(profile=args.profile, variant=variant, label=label)
                manifest["captures"].append(record)
                (directory / f"{name}.json").write_text(json.dumps(record, indent=2, ensure_ascii=False), encoding="utf-8")
                if "isn't responding" in record.get("error", "") or "Pixel Launcher ANR" in record.get("error", ""):
                    raise RuntimeError("Android emulator System UI is not responding; review failure screenshot before retry")
                if record.get("pixelEvidenceValid") is False:
                    raise RuntimeError("Aborting because the Android emulator produced a blank screenshot; see the failed PNG.")
            if variant == "light-150":
                device.seed(False, font, theme_mode=theme)
                large_creation = verified_capture(
                    device, directory, "new-project-light-large", "studio",
                    ["프로젝트 이름", "목표 기록 수", "프로젝트 만들기"],
                    (["내 프로젝트"], "새 프로젝트 만들기")
                )
                large_creation.update(profile=args.profile, variant=variant,
                                      label="라이트 테마 글자 150% 새 프로젝트")
                manifest["captures"].append(large_creation)
                (directory / "new-project-light-large.json").write_text(
                    json.dumps(large_creation, indent=2, ensure_ascii=False), encoding="utf-8"
                )
                device.seed(False, font, theme_mode=theme, intro_seen=False)
                large_welcome = verified_capture(
                    device, directory, "onboarding-first-run-light-large", "camera",
                    ["앱에만 저장", "첫 사진 찍기", "예전 사진 불러오기"]
                )
                large_welcome.update(profile=args.profile, variant=variant,
                                     label="라이트 테마 글자 150% 최초 실행")
                manifest["captures"].append(large_welcome)
                (directory / "onboarding-first-run-light-large.json").write_text(
                    json.dumps(large_welcome, indent=2, ensure_ascii=False), encoding="utf-8"
                )
            if variant in ("dark-100", "light-100"):
                device.seed(False, font, theme_mode=theme)
                for name, label, route, expected, action in ADDITIONAL[:2]:
                    record = verified_capture(device, directory, name, route, expected, action)
                    record.update(profile=args.profile, variant=variant, label=label)
                    manifest["captures"].append(record)
                    (directory / f"{name}.json").write_text(json.dumps(record, indent=2, ensure_ascii=False), encoding="utf-8")
                device.seed(False, font, theme_mode=theme, intro_seen=False)
                first_run = verified_capture(
                    device, directory, "onboarding-first-run", "camera",
                    ["앱에만 저장", "첫 사진 찍기", "예전 사진 불러오기"]
                )
                first_run.update(profile=args.profile, variant=variant, label="최초 실행 환영 화면")
                manifest["captures"].append(first_run)
                (directory / "onboarding-first-run.json").write_text(
                    json.dumps(first_run, indent=2, ensure_ascii=False), encoding="utf-8"
                )
                device.seed(True, font, theme_mode=theme)
                for name, label, route, expected, action in ADDITIONAL[2:]:
                    record = verified_capture(device, directory, name, route, expected, action)
                    record.update(profile=args.profile, variant=variant, label=label)
                    manifest["captures"].append(record)
                    (directory / f"{name}.json").write_text(json.dumps(record, indent=2, ensure_ascii=False), encoding="utf-8")
            if variant in ("dark-100", "light-150"):
                device.seed(True, font, theme_mode=theme)
                permission = capture_camera_permission_denied(device, directory)
                permission.update(profile=args.profile, variant=variant, label="Android 카메라 권한 거절")
                manifest["captures"].append(permission)
                (directory / "camera-permission-denied.json").write_text(
                    json.dumps(permission, indent=2, ensure_ascii=False), encoding="utf-8"
                )
    except Exception as error:
        manifest["fatalError"] = str(error)
    finally:
        manifest["passed"] = sum(r.get("status") == "captured" for r in manifest["captures"])
        manifest["failed"] = sum(r.get("status") != "captured" for r in manifest["captures"])
        try:
            (output / "logcat.txt").write_text(device.run("logcat", "-d", check=False), encoding="utf-8")
            device.shell("am", "force-stop", qa.PACKAGE, check=False)
            device.shell("wm", "size", "reset", check=False)
            device.shell("wm", "density", "reset", check=False)
            device.shell("settings", "put", "system", "font_scale", "1.0", check=False)
        except Exception as error:
            manifest.setdefault("cleanupError", str(error))
        write_report(output, manifest)
    print(f"{args.profile}: {manifest['passed']} captured; {manifest['failed']} failed", flush=True)
    if manifest.get("fatalError") or manifest["failed"]:
        sys.exit(1)

if __name__ == "__main__":
    main()
