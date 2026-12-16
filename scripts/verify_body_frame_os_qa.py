#!/usr/bin/env python3
"""Independent, fixed-coverage checks for Body Frame Android OS evidence."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET

NATIVE_PROFILES = ("mobile", "tablet")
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


def verify_screenshot(root, record, parts):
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
    require(parsed.tag == "hierarchy", f"Invalid Android hierarchy: {xml}")
    require(isinstance(record.get("sha256"), str) and SHA256.fullmatch(record["sha256"])
            and hashlib.sha256(data).hexdigest() == record["sha256"], f"PNG hash mismatch: {png}")


def verify_capture_sets(native, stage6, apk_sha, screenshot_check=verify_screenshot):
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
    expected_native = {(profile, screen) for profile in NATIVE_PROFILES for screen in NATIVE_SCREENS}
    counts = Counter((r.get("profile"), r.get("screen")) for r in records)
    require(len(NATIVE_SCREENS) == 42 and set(counts) == expected_native
            and all(count == 1 for count in counts.values()), "Native profile or screen set is incomplete/duplicated")
    for record in records:
        profile, screen = record["profile"], record["screen"]
        if screen in NATIVE_ACTION_RESULTS:
            require((native / profile / (screen + ".json")).is_file(), f"Missing native action result: {profile}/{screen}")
            if screen == "video-native-export":
                mp4 = native / profile / "native-video-smoke.mp4"
                require(mp4.is_file() and isinstance(record.get("sha256"), str)
                        and SHA256.fullmatch(record["sha256"])
                        and hashlib.sha256(mp4.read_bytes()).hexdigest() == record["sha256"],
                        f"Native MP4 hash mismatch: {profile}")
        else:
            screenshot_check(native, record, (profile,))

    matrix = visual.get("visualDesignMatrix")
    require(isinstance(matrix, dict), "Stage6 visual matrix is missing")
    profiles = matrix.get("profiles")
    variants = matrix.get("variants")
    screens = matrix.get("screens")
    require(isinstance(profiles, list) and len(profiles) == 4
            and {p.get("name"): p.get("widthDp") for p in profiles if isinstance(p, dict)} == STAGE6_PROFILES,
            "Stage6 profiles do not match the required four widths")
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
        screenshot_check(stage6, record, (record["profile"], record["variant"]))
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
                    and p.get("prHeadCommit") == source_sha for p in profiles),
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("capture", "source"))
    parser.add_argument("--native", type=Path)
    parser.add_argument("--stage6", type=Path)
    parser.add_argument("--visual-report", type=Path)
    parser.add_argument("--video-report", type=Path)
    parser.add_argument("--video-original", type=Path)
    parser.add_argument("--source-sha")
    parser.add_argument("--apk-sha", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    result = {"status": "FAIL", "mode": args.mode}
    try:
        if args.mode == "capture":
            require(args.native is not None and args.stage6 is not None, "Both capture directories are required")
            details = verify_capture_sets(args.native, args.stage6, args.apk_sha)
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
