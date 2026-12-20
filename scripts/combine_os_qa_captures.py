#!/usr/bin/env python3
"""Combine separately captured Android profiles without modifying their evidence.

This is a structural and integrity check. The existing OS and Stage 6 validators
must still run on the combined result, including their full PNG decoding checks.
"""
import argparse
from collections import Counter
import copy
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import struct
import sys
import xml.etree.ElementTree as ET

import verify_body_frame_os_qa as verifier


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_json(path):
    try:
        raw = path.read_bytes()
        value = json.loads(raw.decode("utf-8"))
    except (OSError, UnicodeError, ValueError) as error:
        raise ValueError(f"Missing or invalid JSON: {path}") from error
    require(isinstance(value, dict), f"Expected JSON object: {path}")
    return raw, value


def check_regular_tree(root):
    require(root.is_dir() and not root.is_symlink(), f"Missing or unsafe profile directory: {root}")
    for parent, directories, files in os.walk(root, followlinks=False):
        for name in directories + files:
            path = Path(parent) / name
            mode = path.lstat().st_mode
            require(stat.S_ISDIR(mode) or stat.S_ISREG(mode), f"Unsupported evidence file: {path}")


def check_screenshot(directory, record, geometry):
    screen = record["screen"]
    png = directory / f"{screen}.png"
    xml = directory / f"{screen}.xml"
    _, detail = read_json(directory / f"{screen}.json")
    require(detail.get("screen") == screen and detail.get("status") == "captured",
            f"Screenshot detail does not match: {directory}/{screen}")
    try:
        data = png.read_bytes()
        root = ET.parse(xml).getroot()
    except (OSError, ET.ParseError) as error:
        raise ValueError(f"Missing or invalid PNG/XML: {directory}/{screen}") from error
    require(len(data) >= 24 and data[:8] == b"\x89PNG\r\n\x1a\n" and data[12:16] == b"IHDR",
            f"Invalid PNG header: {png}")
    size = struct.unpack(">II", data[16:24])
    require(size == geometry[:2] and (record.get("width"), record.get("height")) == size,
            f"Wrong screenshot dimensions: {png}")
    require(root.tag == "hierarchy" and bool(record.get("foreground")),
            f"Missing Android hierarchy or foreground evidence: {directory}/{screen}")
    require(isinstance(record.get("sha256"), str) and verifier.SHA256.fullmatch(record["sha256"])
            and hashlib.sha256(data).hexdigest() == record["sha256"], f"Screenshot hash mismatch: {png}")


def check_action(directory, record):
    screen = record["screen"]
    _, action = read_json(directory / f"{screen}.json")
    require(action == record and action.get("status") == "captured" and action.get("createClicks") == 1,
            f"Native action does not match manifest: {directory}/{screen}")
    if screen != "video-native-export":
        require(action.get("videosUnchanged") is True and action.get("guestQuotaUnchanged") is True,
                f"Missing failure/cancellation preservation evidence: {directory}/{screen}")
    if screen == "video-background-cancel":
        acknowledgement = action.get("markerAcknowledgement")
        require(action.get("encoderStartObserved") is True and isinstance(acknowledgement, dict)
                and acknowledgement.get("markerObserved") is True and action.get("pidBefore")
                and action.get("pidBefore") == action.get("pidAfter"),
                f"Missing background cancellation evidence: {directory}")
    if screen == "video-native-export":
        path = directory / "native-video-smoke.mp4"
        try:
            data = path.read_bytes()
        except OSError as error:
            raise ValueError(f"Missing original MP4: {path}") from error
        require(isinstance(action.get("sha256"), str) and verifier.SHA256.fullmatch(action["sha256"])
                and hashlib.sha256(data).hexdigest() == action["sha256"], f"MP4 hash mismatch: {path}")
        probe = action.get("probe")
        quota = action.get("guestQuotaAfter")
        video = action.get("video")
        require(isinstance(probe, dict) and isinstance(quota, dict) and isinstance(video, dict)
                and action.get("albumSaved") is True and action.get("firstFrameDecoded") is True
                and action.get("expectedPhotos") == 3 and action.get("expectedFrames") == 9
                and action.get("expectedDuration") == 0.3 and quota.get("count") == 1
                and video.get("photoIds") == [f"qa-demo-photo-{i}" for i in (1, 2, 3)]
                and probe.get("codec") == "h264" and (probe.get("width"), probe.get("height")) == (720, 960)
                and verifier.valid_native_duration(probe.get("duration")) and str(probe.get("frames")) == "9"
                and isinstance(action.get("intervalPixelEvidence"), list) and len(action["intervalPixelEvidence"]) == 3,
                f"Incomplete native video evidence: {directory}")


def check_part(parts, scenario, profile, apk_sha):
    prefix = "native-" if scenario == "all" else "stage6-"
    part = parts / (prefix + profile)
    require(part.is_dir() and not part.is_symlink(), f"Missing or unsafe capture part: {part}")
    manifest_path = part / "capture-manifest.json"
    require(not manifest_path.is_symlink(), f"Unsafe manifest: {manifest_path}")
    raw, manifest = read_json(manifest_path)
    expected_count = 42 if scenario == "all" else 50
    require(manifest.get("scenario") == scenario and manifest.get("selectedProfile") == profile
            and manifest.get("apkSha256") == apk_sha, f"Capture identity mismatch: {part}")
    records = manifest.get("captures")
    require(type(manifest.get("captured")) is int and manifest["captured"] == expected_count
            and type(manifest.get("failed")) is int and manifest["failed"] == 0
            and not manifest.get("fatalError") and not manifest.get("fatalKind")
            and not manifest.get("diagnosticErrors") and isinstance(records, list)
            and len(records) == expected_count and all(isinstance(r, dict) and r.get("status") == "captured"
                                                       for r in records), f"Capture failed or incomplete: {part}")
    profile_dir = part / profile
    check_regular_tree(profile_dir)
    geometry = (verifier.NATIVE_GEOMETRY if scenario == "all" else verifier.STAGE6_GEOMETRY)[profile]
    device = profile_dir / "device.txt"
    try:
        device_data = device.read_text(encoding="utf-8")
    except (OSError, UnicodeError) as error:
        raise ValueError(f"Missing Android display evidence: {device}") from error
    sdk_values = re.findall(r"(?m)^(\d+)[ \t]*\r?$", device_data)
    require(len(sdk_values) == 1 and int(sdk_values[0]) >= 26, f"Missing or ambiguous Android SDK: {device}")
    sdk = int(sdk_values[0])
    verifier.verify_device_display(device, geometry, sdk)
    if scenario == "all":
        expected = {(profile, screen) for screen in verifier.NATIVE_SCREENS}
        seen = Counter((r.get("profile"), r.get("screen")) for r in records)
    else:
        expected = {(profile, variant, screen) for variant in verifier.STAGE6_VARIANTS
                    for screen in verifier.STAGE6_SCREENS}
        expected.update({(profile, "dark-100", "empty-projects"),
                         (profile, "dark-150", "onboarding-large-font")})
        seen = Counter((r.get("profile"), r.get("variant"), r.get("screen")) for r in records)
    require(set(seen) == expected and all(count == 1 for count in seen.values()),
            f"Unexpected, missing or duplicated capture: {part}")
    if scenario == "visual":
        matrix = manifest.get("visualDesignMatrix")
        require(isinstance(matrix, dict), f"Missing Stage 6 matrix: {part}")
        width, height, density = geometry
        declared = {"name": profile, "size": f"{width}x{height}", "density": density,
                    "widthDp": verifier.STAGE6_PROFILES[profile]}
        settle = {"requestedPixels": [width, height], "observedPixels": [width, height], "density": density}
        require(matrix.get("profiles") == [declared] and matrix.get("displaySettleEvidence") == {profile: settle},
                f"Stage 6 profile or display mismatch: {part}")
        variants = [{"name": name, "theme": values[0], "appFont": values[1], "systemFontScale": values[2]}
                    for name, values in verifier.STAGE6_VARIANTS.items()]
        require(matrix.get("variants") == variants and matrix.get("screens") == list(verifier.STAGE6_SCREENS)
                and matrix.get("screenshotsAreActualAndroid") is True,
                f"Stage 6 variant or screen definitions differ: {part}")
    for record in records:
        if scenario == "all" and record["screen"] in verifier.NATIVE_ACTION_RESULTS:
            check_action(profile_dir, record)
        else:
            directory = profile_dir / record["variant"] if scenario == "visual" else profile_dir
            check_screenshot(directory, record, geometry)
    return {"part": part, "profile": profile, "raw": raw, "manifest": manifest, "sdk": sdk}


def merged_manifest(entries, scenario):
    result = copy.deepcopy(entries[0]["manifest"])
    result.pop("selectedProfile", None)
    # These are properties of each emulator, not a single combined emulator.
    result.pop("hierarchyBackend", None)
    result.pop("systemLauncherHealth", None)
    result["captures"] = [copy.deepcopy(record) for entry in entries for record in entry["manifest"]["captures"]]
    result["captured"] = len(result["captures"])
    result["failed"] = 0
    result["partManifests"] = [
        {"profile": entry["profile"], "path": f"part-manifests/{entry['profile']}.json",
         "sha256": hashlib.sha256(entry["raw"]).hexdigest()} for entry in entries
    ]
    if scenario == "visual":
        matrix = result["visualDesignMatrix"]
        matrix["profiles"] = [entry["manifest"]["visualDesignMatrix"]["profiles"][0] for entry in entries]
        matrix["displaySettleEvidence"] = {
            entry["profile"]: entry["manifest"]["visualDesignMatrix"]["displaySettleEvidence"][entry["profile"]]
            for entry in entries
        }
    return result


def combine(parts, output, apk_sha):
    parts, output = Path(parts), Path(output)
    require(isinstance(apk_sha, str) and verifier.SHA256.fullmatch(apk_sha), "Expected APK SHA-256 is required")
    require(parts.is_dir() and not parts.is_symlink(), f"Parts directory missing or unsafe: {parts}")
    require(not output.is_symlink() and (not output.exists() or output.is_dir()), f"Unsafe output directory: {output}")
    targets = (output / "native", output / "stage6")
    for target in targets:
        require(not os.path.lexists(target), f"Refusing to overwrite existing output: {target}")
    part_real = parts.resolve()
    for target in targets:
        target_real = target.resolve()
        require(target_real != part_real and target_real not in part_real.parents and part_real not in target_real.parents,
                f"Output overlaps source evidence: {target}")
    native = [check_part(parts, "all", profile, apk_sha) for profile in verifier.NATIVE_PROFILES]
    visual = [check_part(parts, "visual", profile, apk_sha) for profile in verifier.STAGE6_PROFILES]
    entries = native + visual
    require(len({entry["sdk"] for entry in entries}) == 1, "Mixed Android SDKs across capture parts")
    for group in (native, visual):
        for field in ("package", "fixture", "network", "limits"):
            require(all(entry["manifest"].get(field) == group[0]["manifest"].get(field) for entry in group),
                    f"Capture part metadata differs: {field}")
    reference_matrix = {key: value for key, value in visual[0]["manifest"]["visualDesignMatrix"].items()
                        if key not in ("profiles", "displaySettleEvidence")}
    for entry in visual[1:]:
        matrix = entry["manifest"]["visualDesignMatrix"]
        require({key: value for key, value in matrix.items() if key not in ("profiles", "displaySettleEvidence")}
                == reference_matrix, f"Stage 6 matrix definitions differ: {entry['part']}")
    require(native[0]["manifest"].get("package") == visual[0]["manifest"].get("package"),
            "Native and Stage 6 package mismatch")
    output.mkdir(parents=True, exist_ok=True)
    for target, group, scenario in zip(targets, (native, visual), ("all", "visual")):
        target.mkdir(exist_ok=False)
        manifest_dir = target / "part-manifests"
        manifest_dir.mkdir()
        for entry in group:
            shutil.copytree(entry["part"] / entry["profile"], target / entry["profile"])
            (manifest_dir / f"{entry['profile']}.json").write_bytes(entry["raw"])
        result = merged_manifest(group, scenario)
        (target / "capture-manifest.json").write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
    return {"nativeRecords": 84, "stage6Records": 200, "sdk": entries[0]["sdk"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--parts", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--apk-sha", required=True)
    args = parser.parse_args()
    try:
        result = combine(args.parts, args.output, args.apk_sha)
    except (OSError, ValueError, TypeError, KeyError) as error:
        print(f"Capture combination failed: {error}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
