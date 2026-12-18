#!/usr/bin/env python3
"""Independent, fixed-coverage checks for Body Frame Android OS evidence."""
import argparse
from collections import Counter
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import struct
import subprocess
import sys
import xml.etree.ElementTree as ET

NATIVE_PROFILES = ("mobile", "tablet")
NATIVE_GEOMETRY = {"mobile": (720, 1600, 320), "tablet": (1200, 1920, 240)}
NATIVE_SCREENS = (
    "create-project", "create-project-large-font-keyboard", "create-project-large-font-submitted",
    "camera", "records", "project", "project-metrics", "project-stats", "project-settings",
    "project-reminder", "photo", "photo-measurement", "edit-login-required", "compare",
    "measurements", "measurement-create", "video", "video-create", "video-photos",
    "video-interval", "video-quality", "video-ratio", "video-overlay", "video-library",
    "settings", "settings-reference", "legacy-studio", "legacy-advanced-settings", "account",
    "capture-preview", "onboarding-welcome-large-font", "onboarding-scroll-large-font",
    "video-missing-original-result", "video-missing-original",
    "video-corrupt-original-result", "video-corrupt-original",
    "video-background-cancel-result", "video-background-cancel",
    "video-export-completion", "video-library-populated", "video-detail", "video-native-export",
)
NATIVE_ACTION_RESULTS = {
    "video-missing-original", "video-corrupt-original", "video-background-cancel",
    "video-native-export",
}
STAGE6_PROFILES = {"phone-360dp": 360, "phone-412dp": 412, "tablet-600dp": 600, "tablet-750dp": 750}
STAGE6_GEOMETRY = {"phone-360dp": (720, 1600, 320), "phone-412dp": (824, 1832, 320),
                   "tablet-600dp": (900, 1600, 240), "tablet-750dp": (1200, 1920, 256)}
STAGE6_VARIANTS = {
    "dark-100": ("dark", "medium", 1.0), "light-130": ("light", "large", 1.3),
    "dark-150": ("dark", "large", 1.5), "light-150": ("light", "large", 1.5),
}
STAGE6_SCREENS = (
    "camera", "records", "project", "compare", "measurements", "video-home",
    "video-create", "video-library", "settings", "account", "project-settings", "video-photos",
)
STAGE13_PROFILES = ("phone-360dp", "phone-412dp", "tablet-600dp", "tablet-750dp")
SHA256 = re.compile(r"^[a-f0-9]{64}$")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def load_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise ValueError(f"Missing or invalid evidence JSON: {path}") from error


def parse_android_density(raw):
    """Parse the actual wm density output; an override supersedes physical density."""
    if not isinstance(raw, str):
        raise ValueError("Android density readback is missing")
    values = {}
    for line in raw.splitlines():
        if not line.strip():
            continue
        match = re.fullmatch(r"\s*(Physical|Override) density:\s*(\d+)\s*", line)
        if not match or match.group(1) in values or int(match.group(2)) <= 0:
            raise ValueError("Android density readback is malformed or contradictory")
        values[match.group(1)] = int(match.group(2))
    if "Physical" not in values:
        raise ValueError("Physical Android density was not recorded")
    return {"raw": raw, "physicalDpi": values["Physical"], "overrideDpi": values.get("Override"),
            "observedDpi": values.get("Override", values["Physical"])}


def valid_native_duration(value):
    return (type(value) in (int, float) and math.isfinite(value)
            and abs(value - 0.3) <= 1 / 30 + 0.0001)


def decode_png(png):
    """Require FFmpeg to decode the complete PNG, with decoding errors fatal."""
    try:
        subprocess.run(["ffmpeg", "-v", "error", "-xerror", "-err_detect", "explode", "-threads", "1",
                        "-i", str(png), "-frames:v", "1", "-f", "null", "-"],
                       capture_output=True, check=True, timeout=20)
    except (OSError, subprocess.SubprocessError) as error:
        raise ValueError(f"PNG decode failed: {png}") from error


def verify_device_display(path, geometry, expected_sdk):
    try:
        data = path.read_text(encoding="utf-8")
    except OSError as error:
        raise ValueError(f"Missing Android device display evidence: {path}") from error
    sizes = re.findall(r"(?m)^(Physical|Override) size:[ \t]*(\d+)x(\d+)[ \t]*\r?$", data)
    densities = re.findall(r"(?m)^(Physical|Override) density:[ \t]*(\d+)[ \t]*\r?$", data)
    size_values = [item for item in sizes if item[0] == "Override"] or [item for item in sizes if item[0] == "Physical"]
    density_values = [item for item in densities if item[0] == "Override"] or [item for item in densities if item[0] == "Physical"]
    sdks = re.findall(r"(?m)^(\d+)[ \t]*\r?$", data)
    require(len(size_values) == 1 and len(density_values) == 1 and len(sdks) == 1,
            f"Ambiguous Android device display evidence: {path}")
    observed = (int(size_values[0][1]), int(size_values[0][2]), int(density_values[0][1]))
    require(observed == geometry and int(sdks[0]) == expected_sdk,
            f"Android display or SDK mismatch: {path}")


def verify_physical_device_display(path, geometry, expected_sdk):
    """Require the real physical and effective display to match the selected profile."""
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except (OSError, UnicodeError) as error:
        raise ValueError(f"Missing Android device display evidence: {path}") from error
    sizes, densities, sdks = {}, {}, []
    for line in lines:
        line = line.strip()
        if not line:
            continue
        size = re.fullmatch(r"(Physical|Override) size:\s*(\d+)x(\d+)", line)
        density = re.fullmatch(r"(Physical|Override) density:\s*(\d+)", line)
        if size:
            require(size[1] not in sizes, f"Duplicate Android display size: {path}")
            sizes[size[1]] = (int(size[2]), int(size[3]))
        elif density:
            require(density[1] not in densities, f"Duplicate Android display density: {path}")
            densities[density[1]] = int(density[2])
        elif re.fullmatch(r"\d+", line):
            sdks.append(int(line))
        else:
            raise ValueError(f"Malformed Android display evidence: {path}")
    width, height, dpi = geometry
    require(sizes.get("Physical") == (width, height)
            and sizes.get("Override", (width, height)) == (width, height)
            and densities.get("Physical") == dpi and densities.get("Override", dpi) == dpi
            and sdks == [expected_sdk], f"Physical/effective Android display or SDK mismatch: {path}")


def verify_screenshot(root, record, parts, expected_size):
    directory = root.joinpath(*parts)
    name = record["screen"]
    png = directory / (name + ".png")
    xml = directory / (name + ".xml")
    try:
        data = png.read_bytes()
        parsed = ET.parse(xml).getroot()
    except (OSError, ET.ParseError) as error:
        raise ValueError(f"Missing or invalid PNG/XML for {'/'.join((*parts, name))}") from error
    require(len(data) >= 24 and data.startswith(b"\x89PNG\r\n\x1a\n"), f"Invalid PNG: {png}")
    width, height = struct.unpack(">II", data[16:24])
    require((width, height) == expected_size and (record.get("width"), record.get("height")) == expected_size,
            f"PNG dimensions do not match the device profile: {png}")
    require(parsed.tag == "hierarchy", f"Invalid Android hierarchy: {xml}")
    require(isinstance(record.get("sha256"), str) and SHA256.fullmatch(record["sha256"])
            and hashlib.sha256(data).hexdigest() == record["sha256"], f"PNG hash mismatch: {png}")
    decode_png(png)


def verify_single_visual(stage6, profile, apk_sha, expected_sdk, screenshot_check=verify_screenshot):
    """Audit all original screenshots in one selected Stage 6 Android profile."""
    require(profile in STAGE6_GEOMETRY, "A valid Stage6 profile is required")
    require(isinstance(apk_sha, str) and SHA256.fullmatch(apk_sha), "Expected APK SHA-256 is required")
    require(type(expected_sdk) is int and expected_sdk >= 26, "Expected Android SDK is required")
    manifest = load_json(stage6 / "capture-manifest.json")
    require(isinstance(manifest, dict) and manifest.get("scenario") == "visual"
            and manifest.get("selectedProfile") == profile and manifest.get("apkSha256") == apk_sha,
            "Single Stage6 capture identity or APK does not match")
    records = manifest.get("captures")
    require(type(manifest.get("captured")) is int and manifest["captured"] == 50
            and type(manifest.get("failed")) is int and manifest["failed"] == 0
            and not manifest.get("fatalError") and not manifest.get("fatalKind")
            and not manifest.get("diagnosticErrors") and isinstance(records, list) and len(records) == 50
            and all(isinstance(row, dict) and row.get("status") == "captured" for row in records),
            "Single Stage6 capture failed or is incomplete")
    expected = {(profile, variant, screen) for variant in STAGE6_VARIANTS for screen in STAGE6_SCREENS}
    expected.update({(profile, "dark-100", "empty-projects"),
                     (profile, "dark-150", "onboarding-large-font")})
    seen = Counter((row.get("profile"), row.get("variant"), row.get("screen")) for row in records)
    require(len(expected) == 50 and set(seen) == expected and all(count == 1 for count in seen.values()),
            "Single Stage6 screenshot set is missing, duplicated or unexpected")
    matrix = manifest.get("visualDesignMatrix")
    require(isinstance(matrix, dict), "Single Stage6 visual matrix is missing")
    width, height, density = STAGE6_GEOMETRY[profile]
    declared = {"name": profile, "size": f"{width}x{height}", "density": density,
                "widthDp": STAGE6_PROFILES[profile]}
    settled = {"requestedPixels": [width, height], "observedPixels": [width, height], "density": density}
    variants = [{"name": name, "theme": values[0], "appFont": values[1], "systemFontScale": values[2]}
                for name, values in STAGE6_VARIANTS.items()]
    require(matrix.get("profiles") == [declared] and matrix.get("displaySettleEvidence") == {profile: settled}
            and matrix.get("variants") == variants and matrix.get("screens") == list(STAGE6_SCREENS)
            and matrix.get("screenshotsAreActualAndroid") is True,
            "Single Stage6 profile, display or matrix definitions differ")
    verify_physical_device_display(stage6 / profile / "device.txt", (width, height, density), expected_sdk)
    for record in records:
        screenshot_check(stage6, record, (profile, record["variant"]), (width, height))
    return {"profile": profile, "androidSdk": expected_sdk, "apkSha256": apk_sha,
            "stage6Records": len(records), "physicalPixels": [width, height], "densityDpi": density}


def verify_legacy_video_fd(record, mp4_data, expected_sdk):
    """Compare API 26-28 same-FD evidence with the externally selected SDK and MP4."""
    require(type(expected_sdk) is int and expected_sdk in (26, 27, 28),
            "Expected Android SDK for same-FD verification must be 26, 27 or 28")
    evidence = record.get("videoPathEvidence") if isinstance(record, dict) else None
    require(isinstance(evidence, dict) and evidence.get("status") == f"verified-api{expected_sdk}-fd"
            and evidence.get("pathSyntaxValidated") is True
            and type(evidence.get("androidSdk")) is int and evidence["androidSdk"] == expected_sdk
            and type(evidence.get("appUid")) is int and 10000 <= evidence["appUid"] <= 19999
            and evidence.get("appStopped") is True and evidence.get("shellTransportVerified") is True,
            f"API {expected_sdk} FD video identity or safety evidence is incomplete")
    negative = evidence.get("negativeProbes")
    require(isinstance(negative, dict) and negative.get("wrongUid") is True and negative.get("wrongFile") is True,
            f"API {expected_sdk} FD negative probes are incomplete")
    capture = evidence.get("capture")
    video = record.get("video")
    require(isinstance(capture, dict) and isinstance(video, dict), f"API {expected_sdk} FD capture or video record is missing")
    video_id = video.get("id")
    require(isinstance(video_id, str) and re.fullmatch(r"[A-Za-z0-9_-]+", video_id)
            and video.get("projectId") == "qa-demo-project", f"API {expected_sdk} synthetic video identity is invalid")
    roots = ("/data/data/com.haebi.photoguide", "/data/user/0/com.haebi.photoguide")
    files = {root + "/files/made-videos/" + video_id + ".mp4" for root in roots}
    uri = evidence.get("persistedVideoUri")
    app = evidence.get("appPrivateDirectory")
    fd3, fd4 = capture.get("fd3Target"), capture.get("fd4Target")
    require(isinstance(app, str) and app in roots and isinstance(uri, str) and uri.startswith("file://") and uri[7:] in files
            and video.get("uri") == uri and evidence.get("uriVideoDirectory") == uri[7:].rsplit("/", 1)[0]
            and evidence.get("appVideoDirectory") == app + "/files/made-videos"
            and isinstance(fd3, str) and fd3 in files and isinstance(fd4, str) and fd4 in files,
            f"API {expected_sdk} FD video paths do not match the recorded app-private video")
    device, inode, mode = capture.get("device"), capture.get("inode"), capture.get("mode")
    require(isinstance(device, str) and re.fullmatch(r"[0-9]+", device)
            and isinstance(inode, str) and re.fullmatch(r"[0-9]+", inode) and int(inode) > 0
            and isinstance(mode, str) and re.fullmatch(r"8[0-9a-fA-F]{3}", mode)
            and type(capture.get("appUid")) is int and capture["appUid"] == evidence["appUid"]
            and type(capture.get("hardLinks")) is int and capture["hardLinks"] == 1,
            f"API {expected_sdk} FD file identity or ownership is invalid")
    require(isinstance(mp4_data, bytes) and 0 < len(mp4_data) <= 16 * 1024 * 1024
            and type(capture.get("byteCount")) is int and capture["byteCount"] == len(mp4_data)
            and type(record.get("bytes")) is int and record["bytes"] == len(mp4_data),
            f"API {expected_sdk} FD byte count does not match the MP4")
    actual = hashlib.sha256(mp4_data).hexdigest()
    require(record.get("sha256") == actual and capture.get("sha256") == actual
            and capture.get("remoteSha256") == actual, f"API {expected_sdk} FD remote or host MP4 hash mismatch")


def verify_capture_sets(native, stage6, apk_sha, expected_sdk, screenshot_check=verify_screenshot):
    require(bool(SHA256.fullmatch(apk_sha or "")), "Expected APK SHA-256 is required")
    original = load_json(native / "capture-manifest.json")
    visual = load_json(stage6 / "capture-manifest.json")
    for data, scenario, expected in ((original, "all", 84), (visual, "visual", 200)):
        require(data.get("scenario") == scenario and data.get("apkSha256") == apk_sha,
                f"{scenario}: APK or scenario mismatch")
        require(data.get("captured") == expected and data.get("failed") == 0
                and not data.get("fatalError") and not data.get("fatalKind"),
                f"{scenario}: capture totals or fatal status are invalid")
        require(isinstance(data.get("captures"), list) and len(data["captures"]) == expected,
                f"{scenario}: expected exactly {expected} capture records")
        require(all(isinstance(record, dict) and record.get("status") == "captured"
                    for record in data["captures"]), f"{scenario}: failed or malformed capture")

    records = original["captures"]
    require(type(expected_sdk) is int and expected_sdk >= 26, "Expected Android SDK is required")
    for profile, geometry in NATIVE_GEOMETRY.items():
        verify_device_display(native / profile / "device.txt", geometry, expected_sdk)
    expected_native = {(profile, screen) for profile in NATIVE_PROFILES for screen in NATIVE_SCREENS}
    counts = Counter((r.get("profile"), r.get("screen")) for r in records)
    require(len(NATIVE_SCREENS) == 42 and set(counts) == expected_native
            and all(count == 1 for count in counts.values()), "Native profile or screen set is incomplete/duplicated")
    for record in records:
        profile, screen = record["profile"], record["screen"]
        if screen in NATIVE_ACTION_RESULTS:
            action = load_json(native / profile / (screen + ".json"))
            require(action == record and action.get("status") == "captured" and action.get("createClicks") == 1,
                    f"Native action result differs from its manifest: {profile}/{screen}")
            if screen != "video-native-export":
                require(action.get("videosUnchanged") is True and action.get("guestQuotaUnchanged") is True,
                        f"Native failure/cancellation changed stored videos or quota: {profile}/{screen}")
            if screen == "video-background-cancel":
                require(action.get("encoderStartObserved") is True and isinstance(action.get("markerAcknowledgement"), dict)
                        and action["markerAcknowledgement"].get("markerObserved") is True
                        and action.get("pidBefore") and action.get("pidBefore") == action.get("pidAfter"),
                        f"Native in-flight cancellation evidence is incomplete: {profile}")
            if screen == "video-native-export":
                mp4 = native / profile / "native-video-smoke.mp4"
                probe = action.get("probe", {})
                require(isinstance(probe, dict) and isinstance(action.get("guestQuotaAfter"), dict)
                        and isinstance(action.get("video"), dict)
                        and action.get("albumSaved") is True and action.get("firstFrameDecoded") is True
                        and action.get("expectedPhotos") == 3 and action.get("expectedFrames") == 9
                        and action.get("expectedDuration") == 0.3 and action.get("guestQuotaAfter", {}).get("count") == 1
                        and action.get("video", {}).get("photoIds") == [f"qa-demo-photo-{i}" for i in (1, 2, 3)]
                        and probe.get("codec") == "h264" and (probe.get("width"), probe.get("height")) == (720, 960)
                        and valid_native_duration(probe.get("duration")) and str(probe.get("frames")) == "9"
                        and isinstance(action.get("intervalPixelEvidence"), list) and len(action["intervalPixelEvidence"]) == 3,
                        f"Native completed MP4 evidence is incomplete: {profile}")
                require(mp4.is_file() and isinstance(record.get("sha256"), str)
                        and SHA256.fullmatch(record["sha256"])
                        and hashlib.sha256(mp4.read_bytes()).hexdigest() == record["sha256"],
                        f"Native MP4 hash mismatch: {profile}")
                if expected_sdk in (26, 27, 28):
                    verify_legacy_video_fd(record, mp4.read_bytes(), expected_sdk)
        else:
            screenshot_check(native, record, (profile,), NATIVE_GEOMETRY[profile][:2])

    matrix = visual.get("visualDesignMatrix")
    require(isinstance(matrix, dict), "Stage6 visual matrix is missing")
    profiles = matrix.get("profiles")
    variants = matrix.get("variants")
    screens = matrix.get("screens")
    require(isinstance(profiles, list) and len(profiles) == 4
            and {p.get("name"): p.get("widthDp") for p in profiles if isinstance(p, dict)} == STAGE6_PROFILES,
            "Stage6 profiles do not match the required four widths")
    for profile in profiles:
        width, height, density = STAGE6_GEOMETRY[profile["name"]]
        require(profile.get("size") == f"{width}x{height}" and profile.get("density") == density,
                f"Stage6 declared geometry mismatch: {profile['name']}")
        settle = matrix.get("displaySettleEvidence", {}).get(profile["name"], {})
        require(settle.get("requestedPixels") == [width, height] and settle.get("observedPixels") == [width, height]
                and settle.get("density") == density, f"Stage6 measured geometry mismatch: {profile['name']}")
        verify_device_display(stage6 / profile["name"] / "device.txt", (width, height, density), expected_sdk)
    require(isinstance(variants, list) and len(variants) == 4
            and {v.get("name"): (v.get("theme"), v.get("appFont"), v.get("systemFontScale"))
                 for v in variants if isinstance(v, dict)} == STAGE6_VARIANTS,
            "Stage6 theme/font variants do not match the required four")
    require(isinstance(screens, list) and len(screens) == 12 and set(screens) == set(STAGE6_SCREENS),
            "Stage6 must contain the fixed 12 primary screens")
    expected_visual = {(profile, variant, screen)
                       for profile in STAGE6_PROFILES for variant in STAGE6_VARIANTS for screen in STAGE6_SCREENS}
    expected_visual.update((profile, "dark-100", "empty-projects") for profile in STAGE6_PROFILES)
    expected_visual.update((profile, "dark-150", "onboarding-large-font") for profile in STAGE6_PROFILES)
    visual_counts = Counter((r.get("profile"), r.get("variant"), r.get("screen")) for r in visual["captures"])
    require(len(expected_visual) == 200 and set(visual_counts) == expected_visual
            and all(count == 1 for count in visual_counts.values()), "Stage6 capture set is incomplete/duplicated")
    for record in visual["captures"]:
        screenshot_check(stage6, record, (record["profile"], record["variant"]), STAGE6_GEOMETRY[record["profile"]][:2])
    return {"nativeRecords": 84, "stage6Records": 200}


def verify_source_reports(visual, video, native_video, mp4, source_sha, apk_sha):
    require(re.fullmatch(r"[a-f0-9]{40}", source_sha or "") is not None, "Expected source SHA is required")
    require(SHA256.fullmatch(apk_sha or "") is not None, "Expected APK SHA is required")
    require(visual.get("result") == "PASS" and visual.get("captures") == 704
            and visual.get("requiredCells") == 24 and visual.get("actualCells") == 24
            and visual.get("problems") == [], "Prior API35 visual report did not fully pass")
    profiles = visual.get("profiles")
    require(isinstance(profiles, list) and len(profiles) == 4
            and {p.get("profile") for p in profiles if isinstance(p, dict)} == set(STAGE13_PROFILES)
            and all(p.get("captures") == 176 and p.get("sourceCommit") == source_sha
                    and p.get("prHeadCommit") == source_sha and p.get("apkSha256") == apk_sha
                    and isinstance(p.get("androidDevice"), dict) and p["androidDevice"].get("sdk") == 35
                    for p in profiles),
            "Prior API35 visual profiles do not match the exact source")
    require(video.get("status") == "PASS" and video.get("sha256") == apk_sha
            and isinstance(video.get("mp4Sha256"), str) and SHA256.fullmatch(video["mp4Sha256"]),
            "Prior API35 independent video report is missing PASS or APK/MP4 hashes")
    require(native_video.get("status") == "pass" and native_video.get("sourceHead") == source_sha
            and native_video.get("apkSha256") == apk_sha, "Prior API35 native video source/APK mismatch")
    try:
        actual = hashlib.sha256(mp4.read_bytes()).hexdigest()
    except OSError as error:
        raise ValueError("Prior API35 original MP4 is missing") from error
    require(actual == video["mp4Sha256"], "Prior API35 original MP4 hash does not match independent report")
    return {"sourceSha": source_sha, "apkSha256": apk_sha, "visualCaptures": 704, "mp4Sha256": actual}


RETRY_SCOPES = ({"native-" + p for p in NATIVE_PROFILES} | {"video"}
                | {stage + "-" + p for stage in ("stage6", "stage13") for p in STAGE13_PROFILES})
OFFLINE_CHECKS = ("verified", "wifiSettingOff", "wifiServiceDisabled", "wifiServiceExactDisabled",
                  "gsmDataUnregistered", "mobileDataSettingsReadable", "noActiveDefaultNetwork",
                  "noCurrentNetworks", "currentNetworksParsed", "uniqueDefaultNetworkHeader",
                  "uniqueCurrentNetworksHeader", "defaultNetworkExactlyNone")


def stage13_verifier():
    # Import lazily: the C7 verifier itself imports our screenshot helpers.
    spec = importlib.util.spec_from_file_location("c7", Path(__file__).with_name("verify-frame-journal-c7.py"))
    verifier = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(verifier)
    return verifier


def check_read_only_hierarchy_failure(data, manifest, profile, source, device):
    c7 = stage13_verifier()
    rows, problems = manifest["captures"], []
    c7.inspect_capture_matrix(profile, rows, problems)
    require(not problems and manifest["profile"] == profile and manifest["captureMatrix"] == list(c7.VARIANTS)
            and manifest["sourceCommit"] == manifest["prHeadCommit"] == source and manifest["androidDevice"] == device
            and manifest["passed"] == 175 and manifest["failed"] == 1
            and sum(r["status"] == "failed" for r in rows) == 1 and "diagnosticErrors" not in manifest,
            "Expected 176 unique C7 cases with only one failed observation")
    jar = data.parent / "host-tools/hierarchy/body-frame-qa-hierarchy.jar"
    digest = hashlib.sha256(jar.read_bytes()).hexdigest()
    require(manifest["hierarchyBackend"]["backend"] == "native-no-idle"
            and manifest["hierarchyBackend"]["jarSha256"] == digest, "Unverified hierarchy helper")
    if device["sdk"] == 28:
        message = "java.io.IOException: No refreshed visible active-window root within 8 seconds"
        methods = ("freshRoot", "snapshot", "main")
    else:  # Only API 29 can reach this branch in retry_emulator.
        message = "java.io.IOException: No refreshed nodes in the active window"
        methods = ("snapshot", "main")
    # Only the one-argument snapshot command can match. Clicks, ambiguous acknowledgements
    # and additional exceptions (including disconnect failures) must stop the job.
    error = (r"adb \('shell', 'env CLASSPATH=/data/local/tmp/body-frame-qa-hierarchy-" + digest[:16]
             + r"\.jar app_process /system/bin BodyFrameQaHierarchy /data/local/tmp/body-frame-qa-[a-f0-9]{32}\.xml'\)"
             + r" exited 1: BODY_FRAME_QA_HIERARCHY_FAILED " + re.escape(message + "\n" + message)
             + "".join(r"\n\tat BodyFrameQaHierarchy\." + method + r"\(BodyFrameQaHierarchy\.java:\d+\)"
                       for method in methods)
             + r"\n\tat com\.android\.internal\.os\.RuntimeInit\.nativeFinishInit\(Native Method\)"
             + r"\n\tat com\.android\.internal\.os\.RuntimeInit\.main\(RuntimeInit\.java:\d+\)")
    for row in rows:
        folder, name = data / row["variant"], row["screen"]
        require(row["profile"] == profile and load_json(folder / (name + ".json")) == row,
                "C7 record does not match its profile or manifest")
        if row["status"] == "failed":
            require(set(row) <= {"profile", "variant", "screen", "route", "expected", "startedAt", "status",
                                 "error", "controlSearchDiagnostics", "label"} and re.fullmatch(error, row["error"])
                    and (folder / (name + ".failure.png")).read_bytes().startswith(b"\x89PNG\r\n\x1a\n")
                    and any(node.get("package") == c7.PACKAGE for node in
                            ET.parse(folder / (name + ".failure.xml")).iter("node")),
                    "Expected a recognized read-only hierarchy failure in the QA app")
        else:
            require(row["status"] == "captured" and row["pixelEvidenceValid"] is True and "error" not in row
                    and re.search(r"(?:^|\s)" + re.escape(c7.PACKAGE) + "/", row["foreground"]),
                    "Unrelated C7 capture failure")
            verify_screenshot(data, row, (row["variant"],), STAGE6_GEOMETRY[profile][:2])


def check_settings_oom(data, manifest, profile, logs):
    require(manifest["scenario"] == "visual" and manifest["package"] == "com.haebi.photoguide"
            and manifest["selectedProfile"] == profile and manifest["captures"] == []
            and manifest["captured"] == manifest["failed"] == 0 and "fatalKind" not in manifest
            and manifest["fatalError"] == "adb ('shell', 'am force-stop com.haebi.photoguide') exited 224: "
                                         "cmd: Failure calling service activity: Broken pipe (32)"
            and all(p.name in {"capture-manifest.json", "logcat.txt", "host-tools"} for p in data.iterdir()),
            "Expected the activity service to die before the first Stage 6 capture")
    cleanup = {"am force-stop com.haebi.photoguide": "activity", "wm size reset": "window",
               "wm density reset": "window", "settings put system font_scale 1.0": "settings"}
    for command, message in manifest.get("diagnosticErrors", {}).items():
        require(command in cleanup and message ==
                f"adb ('shell', '{command}') exited 20: cmd: Can't find service: {cleanup[command]}",
                "Unexpected cleanup error")
    crash = re.search(r" (\d+) +(\d+) E AndroidRuntime: \*\*\* FATAL EXCEPTION IN SYSTEM PROCESS: SettingsProvider\n"
                      r"[^\n]+ \1 +\2 E AndroidRuntime: java\.lang\.OutOfMemoryError: Failed to allocate", logs)
    require(crash and re.search(rf" {crash[1]} +{crash[2]} W system_server: Throwing OutOfMemoryError",
                                logs[:crash.start()]), "Missing system_server SettingsProvider OOM")


def retry_emulator(scope, sdk, source, sha):
    """Quarantine the first attempt only on a disposable runner. Never mark a capture passed."""
    workspace = Path.cwd()
    require(scope in RETRY_SCOPES and sdk in (28, 29) and os.environ.get("GITHUB_ACTIONS") == "true"
            and os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted"
            and os.environ.get("GITHUB_WORKSPACE") == str(workspace)
            and os.environ.get("EXPECTED_ANDROID_SDK") == str(sdk) and os.environ.get("GITHUB_SHA") == source
            and re.fullmatch(r"[a-f0-9]{40}", source or "") and SHA256.fullmatch(sha),
            "Retry requires an exact hosted workspace, SDK, source and APK")
    artifacts = workspace / "artifacts"
    apk = artifacts / "apk/app-qaRelease.apk"
    archive = artifacts / "failed-emulators" / scope
    stage, _, profile = scope.partition("-")
    if stage == "video":
        profile = "phone-412dp"
    shared = stage in ("native", "stage6")
    base = artifacts / ("capture/parts" if shared else stage)
    pre = base / (scope + "-preflight" if shared else "preflight")
    data = base / (scope if shared else "native" if stage == "video" else profile)
    for target in (apk, archive, base):
        part = workspace
        for name in target.relative_to(workspace).parts:
            part /= name
            require(not part.is_symlink(), "Linked QA path")
    require(not archive.exists() and apk.is_file() and apk.stat().st_nlink == 1
            and hashlib.sha256(apk.read_bytes()).hexdigest() == sha,
            "Prior retry or changed APK")
    paths = [pre]
    if data.is_symlink() or data.exists():
        paths.append(data)
        if stage == "stage13":
            paths.append(base / "host-tools")
    require(shared or set(base.iterdir()) == set(paths), "Unexpected profile in job evidence")
    for path in paths:
        require(not path.is_symlink() and path.is_dir(), "Missing or linked QA directory")
        for item in path.rglob("*"):
            require(not item.is_symlink() and (item.is_dir() or (item.is_file() and item.stat().st_nlink == 1)),
                    "Linked or unsupported QA evidence")
    image = pre / "system-image-request.txt"
    files = {"radio-preflight", "device-fingerprint.txt", "display-preflight.json",
             "emulator-preflight.json", "google-play-services-packages.txt"}
    if not shared:
        files.add(image.name)
        require(image.read_text().startswith(f"requested_system_image=system-images;android-{sdk};google_apis;x86_64\n"),
                "Missing requested system image")
    display = load_json(pre / "display-preflight.json")
    width, height, dpi = (NATIVE_GEOMETRY if stage == "native" else STAGE6_GEOMETRY)[profile]
    require(display["status"] == "PASS" and display["profile"] == profile and display["androidSdk"] == sdk
            and display["qemu"] is True and display["deviceCount"] == 1
            and display["physicalPixels"] == display["effectivePixels"] == [width, height]
            and display["physicalDensityDpi"] == display["effectiveDensityDpi"] == dpi
            and (display["originalScreencap"]["width"], display["originalScreencap"]["height"]) == (width, height),
            "Invalid first-attempt emulator profile")
    check = load_json(pre / "emulator-preflight.json")
    device, radio = check["androidDevice"], check["radioPreparation"]
    require(check["sourceCommit"] == source and check["apkSha256"] == sha and device["sdk"] == sdk
            and device["buildFingerprint"] and device["buildFingerprint"] == (pre / "device-fingerprint.txt").read_text().strip()
            and (pre / "google-play-services-packages.txt").is_file()
            and radio == load_json(pre / "radio-preflight/radio-preparation.json")
            and radio["status"] == "COMMANDS_COMPLETE" and radio["androidSdk"] == sdk, "Unverified preflight")
    if sdk == 29 and check["status"] == "FAIL":
        require(paths == [pre] and {p.name for p in pre.iterdir()} == files
                and check["networkAttempts"] == [] and check["wifiReassertions"] == []
                and check["activeDefaultNetwork"] == "unverified" and "verifiedBeforeAppLaunch" not in check
                and check["error"] == "adb ('shell', 'settings get global wifi_on') exited 224: "
                                      "cmd: Failure calling service settings: Broken pipe (32)"
                and any(e["stage"] == "after-radio-commands" and e["wifiOn"] == {"unavailable": check["error"]}
                        for e in radio["events"]), "Unrecognized preflight failure")
    else:
        require(all(p.name in files or re.fullmatch(r"(?:wifi|connectivity)-before-app(?:-\d\d)?\.txt", p.name)
                    for p in pre.iterdir()), "Unexpected preflight evidence")
        require((sdk, stage) in ((28, "stage13"), (29, "stage13"), (29, "stage6")) and data in paths
                and check["status"] == "PASS" and "error" not in check and check["verifiedBeforeAppLaunch"] is True
                and check["activeDefaultNetwork"] == "none" and check["wifiEnabled"] is False
                and check["wifiServiceDisabled"] is True and check["noCurrentNetworks"] is True
                and check["mobileDataSettingStatus"] in ("on", "off", "unknown")
                and check["networkStableObservations"] == 2 and len(check["networkAttempts"]) >= 2
                and all(a["inspection"].get(k) is True for a in check["networkAttempts"][-2:] for k in OFFLINE_CHECKS),
                "Missing verified offline preflight or unsupported capture failure")
        manifest = load_json(data / "capture-manifest.json")
        logs = (data / "logcat.txt").read_text(encoding="utf-8")
        require(manifest["apkSha256"] == sha and "cleanupError" not in manifest and "error" not in manifest
                and logs.strip() and not re.search(r"(?:Process: |ANR in |Fatal signal[^\n]*)com\.haebi\.photoguide", logs),
                "Unverified APK, logcat or unrelated app failure")
        if stage == "stage13":
            require("fatalError" not in manifest, "Stage 13 fatal error")
            check_read_only_hierarchy_failure(data, manifest, profile, source, device)
        else:
            check_settings_oom(data, manifest, profile, logs)

    # Reserve before moving anything. A second call cannot replace the failed attempt.
    archive.mkdir(parents=True, exist_ok=False)
    for path in paths:
        path.rename(archive / path.name)
    if not shared:
        pre.mkdir()
        with image.open("xb") as stream:
            stream.write((archive / pre.name / image.name).read_bytes())
    print(f"Preserved first attempt in {archive}. Full emulator rerun required.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("capture", "single-visual", "source", "retry-emulator"))
    parser.add_argument("--scope", choices=sorted(RETRY_SCOPES))
    parser.add_argument("--native", type=Path)
    parser.add_argument("--stage6", type=Path)
    parser.add_argument("--visual-report", type=Path)
    parser.add_argument("--video-report", type=Path)
    parser.add_argument("--video-original", type=Path)
    parser.add_argument("--source-sha")
    parser.add_argument("--expected-sdk", type=int)
    parser.add_argument("--profile", choices=tuple(STAGE6_GEOMETRY))
    parser.add_argument("--apk-sha", required=True)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.mode == "retry-emulator":
        try:
            retry_emulator(args.scope, args.expected_sdk, args.source_sha, args.apk_sha)
            return 0
        except (OSError, ValueError, TypeError, KeyError, AttributeError, ET.ParseError) as error:
            print(f"Emulator retry refused: {error}", file=sys.stderr)
            return 1
    if args.output is None:
        parser.error("--output is required for evidence verification")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    result = {"status": "FAIL", "mode": args.mode}
    try:
        if args.mode == "capture":
            require(args.native is not None and args.stage6 is not None, "Both capture directories are required")
            details = verify_capture_sets(args.native, args.stage6, args.apk_sha, args.expected_sdk)
        elif args.mode == "single-visual":
            require(args.stage6 is not None, "Stage6 capture directory is required")
            details = verify_single_visual(args.stage6, args.profile, args.apk_sha, args.expected_sdk)
        else:
            require(args.visual_report is not None and args.video_report is not None
                    and args.video_original is not None, "All prior API35 evidence paths are required")
            details = verify_source_reports(load_json(args.visual_report), load_json(args.video_report),
                                            load_json(args.video_original / "ui-r05-native-qa.json"),
                                            args.video_original / "phone-412dp" / "native-video-smoke.mp4",
                                            args.source_sha, args.apk_sha)
        result.update(status="PASS", **details)
    except (OSError, ValueError, TypeError, KeyError) as error:
        result["error"] = str(error)
    args.output.write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
    if result["status"] != "PASS":
        print(result.get("error"), file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
