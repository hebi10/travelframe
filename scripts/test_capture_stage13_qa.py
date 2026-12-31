#!/usr/bin/env python3
"""Host-only checks for the Stage 13 screenshot matrix and gallery."""
import importlib.util
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
import struct
from types import SimpleNamespace
from unittest.mock import Mock, call, patch

SCRIPT = Path(__file__).resolve().with_name("capture-stage13-android.py")
SPEC = importlib.util.spec_from_file_location("body_frame_stage13_test_target", SCRIPT)
stage13 = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(stage13)


class FakeProjectMetricsDevice:
    """A scrollable project tab and a distinct history screen, without Android I/O."""
    def __init__(self, directory, bottom="valid", navigate=True, selected=True):
        self.capture_directory = directory
        self.search_diagnostics = []
        self.state = "project"
        self.bottom = bottom
        self.navigate = navigate
        self.selected = selected
        self.swipes = []
        self.activations = []
        self.opens = []
        self.image = b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\x0dIHDR" + struct.pack(">II", 720, 1600) + bytes(20)

    def open(self, route, restart=True):
        self.opens.append(route)
        self.state = "project"

    def tap(self, label, **kwargs):
        if label != "수치":
            raise AssertionError("Unexpected project tab")
        self.state = "upper"

    def dump(self):
        if self.state == "history":
            return '<hierarchy><node content-desc="프로젝트로 돌아가기"/><node text="수치 기록"/><node text="QA 데모"/></hierarchy>'
        if self.state == "project":
            return '<hierarchy><node text="QA 데모"/><node content-desc="수치"/></hierarchy>'
        selected = "true" if self.selected else "false"
        upper = (f'<node content-desc="수치" clickable="true" enabled="true" selected="{selected}"/>'
                 '<node text="QA 데모 · 몸의 변화"/><node text="수치 기록"/>')
        if self.state == "upper":
            return '<hierarchy>' + upper + '</hierarchy>'
        if self.bottom == "missing":
            return '<hierarchy><node text="몸무게"/></hierarchy>'
        bounds = "[32,1510][688,1550]" if self.bottom == "clipped" else "[32,1000][688,1120]"
        enabled = "false" if self.bottom == "disabled" else "true"
        return ('<hierarchy><node text="몸무게"/><node package="com.haebi.photoguide" class="android.widget.Button" '
                f'content-desc="전체 수치 기록 보기, icon" clickable="true" enabled="{enabled}" visible-to-user="true" '
                f'bounds="{bounds}" raw-bounds="{bounds}"><node text="전체 수치 기록 보기"/></node></hierarchy>')

    def ready(self, expected, **kwargs):
        xml = self.dump()
        strings = stage13.qa.ui_strings(xml)
        if not all(any(item in text for text in strings) for item in expected):
            raise RuntimeError("Expected screen absent")
        return xml

    def scroll_down(self, reverse=False):
        self.swipes.append(reverse)
        if self.state != "upper":
            return False
        self.state = "lower"
        self.last_scroll_gesture = {"startY": 1300, "endY": 400}
        return True

    def viewport(self):
        return (0, 48, 720, 1552)

    def activate(self, label, **kwargs):
        self.activations.append(label)
        if self.navigate:
            self.state = "history"
        return {"nativeActionCount": 1, "label": label, "preactionAttributes": {
            "activation-policy": "strict-full-visible", "click-target-bounds": "[32,1000][688,1120]"}}

    def shell(self, *args, **kwargs):
        if args == ("wm", "density"):
            return "Physical density: 320\n"
        if args == ("wm", "size"):
            return "Physical size: 720x1600\n"
        if args[:3] == ("dumpsys", "activity", "activities"):
            return "topResumedActivity=com.haebi.photoguide/.MainActivity"
        raise AssertionError(f"Unexpected shell call: {args}")

    def run(self, *args, **kwargs):
        if args == ("exec-out", "screencap", "-p"):
            return self.image
        raise AssertionError(f"Unexpected adb call: {args}")


class ProjectMetricsEvidenceTest(unittest.TestCase):
    def test_upper_scroll_button_history_and_restored_primary_are_all_retained(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            device = FakeProjectMetricsDevice(directory)
            record_case = next(case for case in stage13.CASES if case[0] == "project-metrics")
            preview = bytes([0]) * 1024 + bytes([220]) * 2048
            with patch.object(stage13.density_evidence, "decode_png"), \
                    patch.object(stage13.subprocess, "run", return_value=SimpleNamespace(stdout=preview)):
                record = stage13.verified_capture(device, directory, record_case[0], record_case[2],
                                                  record_case[3], record_case[4])
            self.assertEqual(record["status"], "captured")
            self.assertTrue(record["pixelEvidenceValid"])
            self.assertEqual(record["expected"], ["QA 데모", "수치 기록"])
            evidence = record["actionEvidence"]
            self.assertEqual(evidence["button"]["bounds"], [32, 1000, 688, 1120])
            self.assertEqual(evidence["button"]["viewport"], [0, 48, 720, 1552])
            self.assertEqual(evidence["button"]["minTouchPixels"], 96)
            self.assertEqual(device.swipes, [False])
            self.assertEqual(device.activations, ["전체 수치 기록 보기, icon"])
            self.assertEqual(device.opens, [f"project/{stage13.P}", f"project/{stage13.P}"])
            self.assertEqual(device.state, "upper")
            for stage in ("upper", "button", "history"):
                frame = evidence[stage]["frame"] if stage == "button" else evidence[stage]
                png = directory / frame["png"]
                xml = directory / frame["xml"]
                self.assertEqual(png.read_bytes(), device.image)
                self.assertEqual(frame["pngSha256"], hashlib.sha256(png.read_bytes()).hexdigest())
                self.assertEqual(frame["xmlSha256"], hashlib.sha256(xml.read_bytes()).hexdigest())
            self.assertIn("수치 기록", (directory / evidence["upper"]["xml"]).read_text(encoding="utf-8"))
            self.assertIn("전체 수치 기록 보기", (directory / evidence["button"]["frame"]["xml"]).read_text(encoding="utf-8"))
            self.assertIn("프로젝트로 돌아가기", (directory / evidence["history"]["xml"]).read_text(encoding="utf-8"))
            self.assertTrue((directory / "project-metrics.png").is_file())
            self.assertTrue((directory / "project-metrics.xml").is_file())

    def test_missing_clipped_or_disabled_button_never_claims_success(self):
        for state in ("missing", "clipped", "disabled"):
            with self.subTest(state=state), tempfile.TemporaryDirectory() as temporary:
                device = FakeProjectMetricsDevice(Path(temporary), bottom=state)
                with patch.object(stage13.density_evidence, "decode_png"), self.assertRaises(RuntimeError):
                    stage13.open_project_metrics(device)
                self.assertEqual(device.activations, [])

    def test_unselected_tab_or_no_history_navigation_fails(self):
        for selected, navigate in ((False, True), (True, False)):
            with self.subTest(selected=selected, navigate=navigate), tempfile.TemporaryDirectory() as temporary:
                device = FakeProjectMetricsDevice(Path(temporary), selected=selected, navigate=navigate)
                with patch.object(stage13.density_evidence, "decode_png"), self.assertRaises(RuntimeError):
                    stage13.open_project_metrics(device)

    def test_moved_or_unacknowledged_native_action_fails(self):
        replies = [{"nativeActionCount": 0, "preactionAttributes": {}},
                   {"nativeActionCount": 1, "preactionAttributes": {
                       "activation-policy": "strict-full-visible", "click-target-bounds": "[32,1100][688,1220]"}},
                   {"nativeActionCount": 1, "preactionAttributes": {
                       "activation-policy": "native-semantic-after-show", "click-target-bounds": "[32,1000][688,1120]"}}]
        for reply in replies:
            with self.subTest(reply=reply), tempfile.TemporaryDirectory() as temporary:
                device = FakeProjectMetricsDevice(Path(temporary))
                with patch.object(stage13.density_evidence, "decode_png"), \
                        patch.object(device, "activate", return_value=reply), self.assertRaises(RuntimeError):
                    stage13.open_project_metrics(device)


class Stage13CaptureTest(unittest.TestCase):
    def test_actual_density_prefers_override_and_rejects_missing_or_contradictory_output(self):
        parse = stage13.density_evidence.parse_android_density
        old = parse("Physical density: 320\n")
        self.assertEqual(old["observedDpi"], 320)
        self.assertIsNone(old["overrideDpi"])
        override = parse("Physical density: 420\r\nOverride density: 320\r\n")
        self.assertEqual((override["physicalDpi"], override["overrideDpi"], override["observedDpi"]), (420, 320, 320))
        stage13.require_expected_density(override, 320)
        with self.assertRaisesRegex(RuntimeError, "density mismatch"):
            stage13.require_expected_density(override, 240)
        for raw in ("", "Override density: 320\n", "Physical density: 0\n", "Physical density: 320\nPhysical density: 420\n",
                    "Physical density: 420\nOverride density: 320\nOverride density: 240\n", "Physical density: 320\nOverride density: invalid\n"):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                parse(raw)

    def test_android_device_evidence_uses_actual_sdk_and_rejects_mismatch(self):
        device = Mock()
        device.shell.side_effect = ["26\n", "8.0.0\n", "google/sdk/device:8.0\n"]
        evidence = stage13.android_device_evidence(device, "26")
        self.assertEqual(evidence, {"sdk": 26, "release": "8.0.0", "buildFingerprint": "google/sdk/device:8.0"})
        self.assertEqual(device.shell.call_args_list[0], call("getprop", "ro.build.version.sdk"))
        device.shell.side_effect = ["35\n"]
        with self.assertRaisesRegex(RuntimeError, "SDK mismatch"):
            stage13.android_device_evidence(device, "26")
        device.shell.side_effect = ["unknown\n"]
        with self.assertRaisesRegex(RuntimeError, "Invalid or unsupported"):
            stage13.android_device_evidence(device)

    def test_preflight_requires_same_apk_sdk_and_no_active_default_network(self):
        source = "a" * 40
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            apk = root / "app.apk"
            apk.write_bytes(b"synthetic apk")
            apk_sha = hashlib.sha256(apk.read_bytes()).hexdigest()
            device = Mock()
            replies = {("getprop", "ro.kernel.qemu"): "1", ("getprop", "ro.build.version.sdk"): "26",
                       ("getprop", "ro.build.version.release"): "8.0.0", ("getprop", "ro.build.fingerprint"): "fixture",
                       ("settings", "get", "global", "wifi_on"): "0",
                       ("settings", "get", "global", "mobile_data"): "0",
                       ("settings", "list", "global"): "mobile_data1=0\n",
                       ("dumpsys", "wifi"): "Wi-Fi is disabled\n",
                       ("dumpsys", "connectivity"): "Active default network: none\nCurrent Networks:\nNetwork Requests:\n"}
            device.shell.side_effect = lambda *args, **kwargs: replies.get(args, "")
            gsm_ok = {"raw": "gsm data state: unregistered\nOK\n", "dataState": "unregistered", "dataStateUnambiguous": True}
            with patch.dict(stage13.os.environ, {"GITHUB_SHA": source}), \
                    patch.object(stage13.qa, "prepare_hosted_emulator_radios", return_value={"status": "COMMANDS_COMPLETE"}) as prepare, \
                    patch.object(stage13.qa, "hosted_emulator_gsm_status", return_value=gsm_ok) as gsm, \
                    patch.object(stage13.qa, "hosted_emulator_serial", return_value="emulator-5554"), \
                    patch.object(stage13.qa, "disable_wifi_for_android_qa", return_value=""), \
                    patch.object(stage13.time, "sleep"):
                result = stage13.emulator_preflight(device, root / "pass", apk, "26", source, apk_sha)
                self.assertEqual(result["status"], "PASS")
                self.assertTrue(result["verifiedBeforeAppLaunch"])
                self.assertEqual(result["activeDefaultNetwork"], "none")
                self.assertTrue(result["wifiServiceDisabled"])
                self.assertTrue(result["noCurrentNetworks"])
                prepare.assert_called_once_with(device, root / "pass" / "radio-preflight")
                self.assertEqual(gsm.call_count, 2)
                self.assertEqual(result["networkStableObservations"], 2)
                self.assertEqual(len(result["networkAttempts"]), 2)
                self.assertEqual(result["mobileDataSettingStatus"], "off")
                self.assertNotIn("mobileDataEnabled", result)
                self.assertIn("continuous isolation not proven", result["networkScope"])
                self.assertTrue((root / "pass" / "wifi-before-app.txt").is_file())
                self.assertTrue((root / "pass" / "connectivity-before-app.txt").is_file())
                self.assertTrue((root / "pass" / "wifi-before-app-01.txt").is_file())
                self.assertTrue((root / "pass" / "wifi-before-app-02.txt").is_file())
                failures = [
                    (("settings", "get", "global", "mobile_data"), ""),
                    (("settings", "get", "global", "mobile_data"), "unexpected"),
                    (("settings", "list", "global"), "mobile_data1=0\nmobile_data1=1\n"),
                    (("dumpsys", "connectivity"), "Active default network: 100\nCurrent Networks:\nNetwork Requests:\n"),
                    (("dumpsys", "connectivity"), "Active default network: none\nCurrent Networks:\n  NetworkAgentInfo{ VPN }\nNetwork Requests:\n"),
                    (("dumpsys", "connectivity"), "Active default network: none\nCurrent Networks:\n  NetworkAgentInfo{ ETHERNET }\nNetwork Requests:\n"),
                    (("dumpsys", "connectivity"), "Active default network: none\nunknown network format\n"),
                    (("dumpsys", "wifi"), "Wi-Fi is enabled\n"),
                    (("dumpsys", "wifi"), "Wi-Fi is enabled\nWi-Fi is disabled\n"),
                    (("dumpsys", "wifi"), "Wi-Fi is disabled\nWi-Fi is enabled\n"),
                    (("dumpsys", "connectivity"), "Active default network: none\nActive default network: 100\nCurrent Networks:\nNetwork Requests:\n"),
                    (("dumpsys", "connectivity"), "Active default network: 100\nActive default network: none\nCurrent Networks:\nNetwork Requests:\n"),
                    (("dumpsys", "connectivity"), "Active default network: none\nCurrent Networks:\nNetwork Requests:\nCurrent Networks:\n  NetworkAgentInfo{ VPN }\nNetwork Requests:\n"),
                    (("dumpsys", "connectivity"), "Active default network: none\nCurrent Networks:\n  NetworkAgentInfo{ VPN }\nNetwork Requests:\nCurrent Networks:\nNetwork Requests:\n"),
                    (("dumpsys", "wifi"), "unknown Wi-Fi service state\n"),
                ]
                for index, (command, value) in enumerate(failures):
                    previous = replies[command]
                    replies[command] = value
                    folder = root / f"fail-{index}"
                    with self.subTest(value=value), patch.object(stage13.time, "sleep"), self.assertRaisesRegex(RuntimeError, "Offline emulator not verified"):
                        stage13.emulator_preflight(device, folder, apk, "26", source, apk_sha)
                    self.assertEqual(json.loads((folder / "emulator-preflight.json").read_text())["status"], "FAIL")
                    replies[command] = previous
                for value, status in [("1", "on"), ("null", "unknown")]:
                    replies[("settings", "get", "global", "mobile_data")] = value
                    result = stage13.emulator_preflight(device, root / ("setting-" + value), apk, "26", source, apk_sha)
                    self.assertEqual(result["mobileDataSettingValue"], value)
                    self.assertEqual(result["mobileDataSettingStatus"], status)
                    self.assertNotIn("mobileDataEnabled", result)
                replies[("settings", "get", "global", "mobile_data")] = "0"
                for state in ["unknown", "home", "roaming"]:
                    gsm.return_value = {"raw": state, "dataState": state, "dataStateUnambiguous": state != "unknown"}
                    folder = root / ("gsm-" + state)
                    with self.subTest(state=state), self.assertRaisesRegex(RuntimeError, "Offline emulator not verified"):
                        stage13.emulator_preflight(device, folder, apk, "26", source, apk_sha)
                    self.assertEqual(json.loads((folder / "emulator-preflight.json").read_text())["status"], "FAIL")
                gsm.side_effect = stage13.qa.EmulatorConsoleError("bad status", "KO: unsupported\n")
                folder = root / "gsm-console-error"
                with self.assertRaisesRegex(RuntimeError, "console response rejected"):
                    stage13.emulator_preflight(device, folder, apk, "26", source, apk_sha)
                failure = json.loads((folder / "emulator-preflight.json").read_text())
                self.assertEqual(failure["networkAttempts"][0]["inspection"]["gsmStatus"]["raw"], "KO: unsupported\n")
                gsm.side_effect = None
                gsm.return_value = gsm_ok
                disconnected = "Active default network: none\nCurrent Networks:\nNetwork Requests:\n"
                active = "Active default network: 100\nCurrent Networks:\n  NetworkAgentInfo{ MOBILE }\nNetwork Requests:\n"
                reads = iter([disconnected] + [active] * 19)
                device.shell.side_effect = lambda *args, **kwargs: next(reads) if args == ("dumpsys", "connectivity") else replies.get(args, "")
                with self.assertRaisesRegex(RuntimeError, "Offline emulator not verified"):
                    stage13.emulator_preflight(device, root / "not-stable", apk, "26", source, apk_sha)

    def test_observed_wifi_reactivation_has_one_hosted_retry_and_requires_two_offline_reads(self):
        source = "c" * 40
        active = "Active default network: 101\nCurrent Networks:\n  NetworkAgentInfo{ WIFI }\nStatus for known UIDs:\n"
        offline = "Active default network: none\nCurrent Networks:\nStatus for known UIDs:\n"
        disabled = "Wi-Fi is disabled\n"
        enabled = "Wi-Fi is enabled\n"
        conflicting = "Wi-Fi is enabled\nWi-Fi is disabled\n"
        cases = [
            ("recovers", [(disabled, active), (enabled, active), (disabled, offline), (disabled, offline)], None, 1),
            ("stays-enabled", [(enabled, active)], "Offline emulator not verified", 1),
            ("reactivates-again", [(enabled, active), (disabled, active), (enabled, active)], "reactivated again", 1),
            ("contradictory-wifi", [(conflicting, active)], "Offline emulator not verified", 0),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            apk = root / "app.apk"
            apk.write_bytes(b"synthetic apk")
            apk_sha = hashlib.sha256(apk.read_bytes()).hexdigest()
            gsm = {"raw": "gsm data state: unregistered\nOK\n", "dataState": "unregistered", "dataStateUnambiguous": True}
            for name, snapshots, error, request_count in cases:
                with self.subTest(name=name):
                    cursor = [0]
                    device = Mock()
                    def shell(*args, **kwargs):
                        wifi, connectivity = snapshots[min(cursor[0], len(snapshots) - 1)]
                        if args == ("dumpsys", "wifi"): return wifi
                        if args == ("dumpsys", "connectivity"):
                            cursor[0] += 1
                            return connectivity
                        if args == ("settings", "get", "global", "wifi_on"):
                            return "0" if wifi == disabled else "1"
                        return {("getprop", "ro.kernel.qemu"): "1", ("getprop", "ro.build.version.sdk"): "35",
                                ("getprop", "ro.build.version.release"): "15", ("getprop", "ro.build.fingerprint"): "fixture",
                                ("settings", "get", "global", "mobile_data"): "1",
                                ("settings", "list", "global"): "mobile_data1=1\n"}.get(args, "")
                    device.shell.side_effect = shell
                    folder = root / name
                    with patch.dict(stage13.os.environ, {"GITHUB_SHA": source}), \
                            patch.object(stage13.qa, "prepare_hosted_emulator_radios", return_value={"status": "COMMANDS_COMPLETE"}), \
                            patch.object(stage13.qa, "hosted_emulator_gsm_status", return_value=gsm), \
                            patch.object(stage13.qa, "hosted_emulator_serial", return_value="emulator-5554") as guard, \
                            patch.object(stage13.qa, "disable_wifi_for_android_qa", return_value="") as disable, \
                            patch.object(stage13.time, "sleep"):
                        if error:
                            with self.assertRaisesRegex(RuntimeError, error):
                                stage13.emulator_preflight(device, folder, apk, "35", source, apk_sha)
                        else:
                            proof = stage13.emulator_preflight(device, folder, apk, "35", source, apk_sha)
                            self.assertEqual(proof["networkStableObservations"], 2)
                            self.assertTrue(all(item["inspection"]["verified"] for item in proof["networkAttempts"][-2:]))
                            self.assertEqual(proof["wifiReassertions"][0]["afterObservation"], 2)
                            self.assertTrue((folder / "wifi-before-app-02.txt").is_file())
                        self.assertEqual(disable.call_count, request_count)
                        self.assertEqual(guard.call_count, request_count)
                        if request_count:
                            disable.assert_called_once_with(device, "35")
                    proof = json.loads((folder / "emulator-preflight.json").read_text())
                    self.assertEqual(len(proof["wifiReassertions"]), request_count)
                    if request_count:
                        self.assertEqual(proof["wifiReassertions"][0]["outcome"], "success")
                        self.assertTrue(proof["wifiReassertions"][0]["requestedAt"])
                        self.assertTrue(proof["wifiReassertions"][0]["completedAt"])
                    if error:
                        self.assertEqual(proof["status"], "FAIL")

    def test_wifi_reactivation_request_failure_preserves_diagnostics_and_stops(self):
        source = "d" * 40
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            apk = root / "app.apk"
            apk.write_bytes(b"synthetic apk")
            apk_sha = hashlib.sha256(apk.read_bytes()).hexdigest()
            device = Mock()
            replies = {("getprop", "ro.kernel.qemu"): "1", ("getprop", "ro.build.version.sdk"): "35",
                       ("getprop", "ro.build.version.release"): "15", ("getprop", "ro.build.fingerprint"): "fixture",
                       ("settings", "get", "global", "wifi_on"): "1", ("settings", "get", "global", "mobile_data"): "0",
                       ("settings", "list", "global"): "mobile_data1=0\n", ("dumpsys", "wifi"): "Wi-Fi is enabled\n",
                       ("dumpsys", "connectivity"): "Active default network: none\nCurrent Networks:\nStatus for known UIDs:\n"}
            device.shell.side_effect = lambda *args, **kwargs: replies.get(args, "")
            gsm = {"raw": "gsm data state: unregistered\nOK\n", "dataState": "unregistered", "dataStateUnambiguous": True}
            for failure in ("guard", "command"):
                folder = root / failure
                with patch.dict(stage13.os.environ, {"GITHUB_SHA": source}), \
                        patch.object(stage13.qa, "prepare_hosted_emulator_radios", return_value={"status": "COMMANDS_COMPLETE"}), \
                        patch.object(stage13.qa, "hosted_emulator_gsm_status", return_value=gsm), \
                        patch.object(stage13.qa, "hosted_emulator_serial", side_effect=RuntimeError("guard failed") if failure == "guard" else None) as guard, \
                        patch.object(stage13.qa, "disable_wifi_for_android_qa", side_effect=RuntimeError("command failed") if failure == "command" else None) as disable, \
                        patch.object(stage13.time, "sleep"):
                    with self.assertRaisesRegex(RuntimeError, "Bounded Wi-Fi disable request failed"):
                        stage13.emulator_preflight(device, folder, apk, "35", source, apk_sha)
                    guard.assert_called_once_with(device)
                    self.assertEqual(disable.call_count, 0 if failure == "guard" else 1)
                proof = json.loads((folder / "emulator-preflight.json").read_text())
                self.assertEqual(proof["status"], "FAIL")
                self.assertEqual(proof["wifiReassertions"][0]["outcome"], "failure")
                self.assertIn(failure + " failed", proof["wifiReassertions"][0]["error"])
                self.assertTrue((folder / "wifi-before-app-01.txt").is_file())

    def test_active_network_needs_real_disconnection_after_one_airplane_attempt(self):
        source = "b" * 40
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            apk = root / "app.apk"
            apk.write_bytes(b"synthetic apk")
            apk_sha = hashlib.sha256(apk.read_bytes()).hexdigest()
            active = "Active default network: 101\nCurrent Networks:\n  NetworkAgentInfo{ MOBILE }\nStatus for known UIDs:\n"
            offline = "Active default network: none\nCurrent Networks:\nStatus for known UIDs:\n"
            replies = {("getprop", "ro.kernel.qemu"): "1", ("getprop", "ro.build.version.sdk"): "35",
                       ("getprop", "ro.build.version.release"): "15", ("getprop", "ro.build.fingerprint"): "fixture",
                       ("settings", "get", "global", "wifi_on"): "0",
                       ("settings", "get", "global", "mobile_data"): "1",
                       ("settings", "list", "global"): "mobile_data1=1\n",
                       ("dumpsys", "wifi"): "Wi-Fi is disabled\n"}
            gsm = {"raw": "gsm data state: unregistered\nOK\n", "dataState": "unregistered", "dataStateUnambiguous": True}
            for persistent in (False, True):
                reads = iter([active] * (20 if persistent else 3) + ([] if persistent else [offline, offline]))
                device = Mock()
                device.shell.side_effect = lambda *args, **kwargs: next(reads) if args == ("dumpsys", "connectivity") else replies.get(args, "")
                with patch.dict(stage13.os.environ, {"GITHUB_SHA": source}), \
                        patch.object(stage13.qa, "prepare_hosted_emulator_radios", return_value={"status": "COMMANDS_COMPLETE"}), \
                        patch.object(stage13.qa, "hosted_emulator_gsm_status", return_value=gsm), \
                        patch.object(stage13.qa, "enable_hosted_emulator_airplane_mode", return_value={"status": "COMMAND_CONFIRMED"}) as airplane, \
                        patch.object(stage13.time, "sleep"):
                    if persistent:
                        with self.assertRaisesRegex(RuntimeError, "Offline emulator not verified"):
                            stage13.emulator_preflight(device, root / "persistent", apk, "35", source, apk_sha)
                    else:
                        proof = stage13.emulator_preflight(device, root / "cleared", apk, "35", source, apk_sha)
                        self.assertEqual(proof["networkStableObservations"], 2)
                        self.assertEqual(proof["mobileDataSettingStatus"], "on")
                        self.assertNotIn("mobileDataEnabled", proof)
                    self.assertEqual(airplane.call_count, 1)

    def test_all_four_android_screen_widths_have_expected_profiles(self):
        self.assertEqual(stage13.ALL_PROFILES, {
            "phone-360dp": ("720x1600", 320),
            "phone-412dp": ("824x1832", 320),
            "tablet-600dp": ("900x1600", 240),
            "tablet-750dp": ("1200x1920", 256),
        })
        self.assertEqual([
            round(int(size.split("x")[0]) * 160 / dpi)
            for size, dpi in stage13.ALL_PROFILES.values()
        ], [360, 412, 600, 750])

    def test_all_primary_pages_and_options_have_distinct_names(self):
        names = [case[0] for case in stage13.CASES]
        self.assertEqual(len(names), len(set(names)))
        self.assertGreaterEqual(len(names), 27)
        for needed in ("camera", "records", "project", "project-metrics", "project-stats",
                       "compare", "photo", "measurements", "video-home", "video-create",
                       "video-library", "settings", "account", "plans", "video-overlay"):
            self.assertIn(needed, names)
        self.assertTrue(stage13.CORE.issubset(set(names)))
        self.assertTrue(stage13.LARGE_TEXT.issubset(set(names)))
        self.assertIn("new-project", [item[0] for item in stage13.ADDITIONAL])
        self.assertIn("empty-projects", [item[0] for item in stage13.ADDITIONAL])
        self.assertIn("camera-project-picker", names)
        self.assertIn("camera-new-project", names)
        self.assertIn("camera-new-project", stage13.CORE)
        self.assertIn("camera-new-project", stage13.LARGE_TEXT)
        self.assertIn("plans", stage13.CORE)
        self.assertIn("plans", stage13.LARGE_TEXT)
        self.assertIn("plans", stage13.C7_PRIMARY)

    def test_ui_020_schedules_nine_screens_once_per_profile_theme_and_scale(self):
        screens = {
            "camera", "camera-reference-adjust", "records", "project", "compare",
            "measurements", "video-home", "video-create", "settings",
        }
        self.assertIn("camera-reference-adjust", stage13.LARGE_TEXT)
        scheduled = [
            (profile, variant, case[0])
            for profile in stage13.ALL_PROFILES
            for variant in stage13.C7_VARIANTS
            for case in stage13.cases_for_variant(variant)
            if case[0] in screens
        ]
        expected = {
            (profile, f"{theme}-{scale}", screen)
            for profile in stage13.ALL_PROFILES
            for theme in ("dark", "light")
            for scale in (100, 130, 150)
            for screen in screens
        }
        self.assertEqual(len(scheduled), 216)
        self.assertEqual(set(scheduled), expected)

    def test_compare_capture_requires_current_sequence_labels_not_hidden_slider_nodes(self):
        case = next(case for case in stage13.CASES if case[0] == "compare")
        self.assertEqual(case[3], ["전후 사진 비교", "이전 · #1", "현재 · #3"])
        self.assertIn("compare", stage13.C7_PRIMARY)
        self.assertIn("compare", stage13.CORE)
        self.assertIn("compare", stage13.LARGE_TEXT)

    def test_native_video_verifier_checks_both_host_tools_before_real_media_audit(self):
        workflow = (SCRIPT.parents[1] / ".github/workflows/body-frame-device-qa.yml").read_text(encoding="utf-8")
        independent = workflow.split("  ui-r05-native-verify:", 1)[1].split("  ui-r07-visual-verify:", 1)[0]
        self.assertIn("command -v ffmpeg", independent)
        self.assertIn("command -v ffprobe", independent)
        self.assertIn("timeout 600s", independent)
        self.assertIn("Acquire::Retries=2", independent)
        self.assertIn("scripts/verify_ui_r05_video_qa.py", independent)
        self.assertLess(independent.index("command -v ffmpeg"), independent.index("python3 scripts/verify_ui_r05_video_qa.py"))
        self.assertIn("inputs.release_qa == true", independent)

    def test_c2_camera_project_sheet_actions_follow_native_controls(self):
        device = Mock()
        stage13.open_camera_new_project(device)
        device.ready.assert_called_once_with(["프로젝트 선택", "사진 촬영"])
        self.assertEqual(device.open_control.call_args_list, [
            call("프로젝트 선택", ["내 프로젝트", "프로젝트 관리"]),
            call("+ 새 프로젝트", ["프로젝트 이름", "목표 기록 수", "프로젝트 만들기"]),
        ])

    def test_c3_camera_settings_capture_opens_real_native_sheet(self):
        device = Mock()
        stage13.open_camera_settings(device)
        device.ready.assert_called_once_with(["프로젝트 선택", "사진 촬영"])
        device.open_control.assert_called_once_with(
            "촬영 설정 열기", ["촬영 도구", "촬영 옵션"]
        )

    def test_c3_storage_capture_finds_enabled_project_local_option(self):
        device = Mock()
        stage13.open_camera_save_targets(device)
        device.find_control.assert_called_once_with("앱 + 기기 앨범", search="below")
        storage = next(case for case in stage13.CASES if case[0] == "camera-settings-storage")
        self.assertEqual(storage[3], ["앱에만 저장", "앱 + 기기 앨범"])
        names = [case[0] for case in stage13.CASES]
        for case in ("camera-settings", "camera-settings-storage"):
            self.assertIn(case, names)

    guide_header = ('<hierarchy><node text="가이드 설정"/><node content-desc="가이드 설정 닫기" '
                    'clickable="true" enabled="true" bounds="[674,374][762,462]"/>')
    guide_open = guide_header + '<node text="가이드라인"/></hierarchy>'

    def test_c4_camera_guide_settings_opens_from_native_camera_tools(self):
        device = Mock()
        device.viewport.return_value = (0, 48, 824, 1736)
        device.open_control.return_value = self.guide_open
        self.assertEqual(stage13.open_camera_guide_settings(device)["guideScrollsToTop"], 0)
        device.scroll_down.assert_not_called()
        self.assertEqual(device.open_control.call_args_list, [
            call("촬영 설정 열기", ["촬영 도구", "촬영 옵션"]),
            call("라인 가이드 설정 열기", ["가이드 설정 닫기"]),
        ])
        self.assertIn("camera-guide-settings", [item[0] for item in stage13.CASES])

    def test_guide_scroll_never_reopens_an_already_open_sheet(self):
        device = Mock()
        device.viewport.return_value = (0, 48, 824, 1736)
        device.open_control.return_value = self.guide_header + "</hierarchy>"
        device.dump.return_value = self.guide_open
        self.assertEqual(stage13.open_camera_guide_settings(device)["guideScrollsToTop"], 1)
        device.scroll_down.assert_called_once_with(reverse=True)
        self.assertEqual(device.open_control.call_count, 2)
        device.dump.return_value = self.guide_header + "</hierarchy>"
        with self.assertRaises(RuntimeError):
            stage13.open_camera_guide_settings(device)
        device.open_control.return_value = '<hierarchy><node text="가이드 설정"/><node text="가이드라인"/></hierarchy>'
        with self.assertRaises(RuntimeError):
            stage13.open_camera_guide_settings(device)

    def test_stats_preserves_top_and_requires_all_markers_after_short_scroll(self):
        xml = ('<hierarchy><node class="android.widget.ScrollView" scrollable="true" '
               'package="com.haebi.photoguide" bounds="[0,48][720,1504]">'
               '<node text="QA 데모"/><node text="기록 달성률"/></node></hierarchy>')
        device = Mock()
        device.viewport.return_value = (0, 48, 720, 1504)
        device.open_control.return_value = xml.replace("기록 달성률", "기록 달성률 촬영 알림")
        self.assertEqual(stage13.open_project_stats(device)["scrolls"], 0)
        device.shell.assert_not_called()
        device.open_control.return_value = xml
        with patch.object(stage13, "save_project_metrics_frame", return_value={"png": "top.png"}), \
                patch.object(stage13.time, "sleep"):
            self.assertEqual(stage13.open_project_stats(device)["top"]["png"], "top.png")
            device.shell.assert_called_once_with("input", "swipe", 360, 776, 360, 655, 550)
            device.ready.assert_called_with(["QA 데모", "기록 달성률", "촬영 알림"])
            device.open_control.return_value = xml.replace('scrollable="true"', 'scrollable="false"')
            with self.assertRaises(RuntimeError):
                stage13.open_project_stats(device)
            self.assertEqual(device.shell.call_count, 1)

    def test_c4_reference_adjustment_uses_existing_accessible_opacity_control(self):
        device = Mock()
        device.viewport.return_value = (0, 24, 720, 1500)
        button = ('<node content-desc="기준 사진 투명도 42퍼센트" clickable="true" '
                  'enabled="true" bounds="[100,100][400,200]"/>')
        device.dump.side_effect = ["<hierarchy/>", "<hierarchy>" + button +
                                   button.replace("100,100", "100,0") + "</hierarchy>"]
        device.open_control.return_value = button.replace(
            "기준 사진 투명도 42퍼센트", "기준 사진 위치 및 투명도 설정 완료")
        with patch.object(stage13.time, "sleep"):
            stage13.open_camera_reference_setup(device)
        device.open_control.assert_called_once_with(
            "기준 사진 투명도 42퍼센트", ["기준 사진 조정", "확인"]
        )
        self.assertIn("camera-reference-adjust", [item[0] for item in stage13.CASES])
        device.dump.side_effect = [button]
        device.open_control.return_value = "<hierarchy/>"
        with self.assertRaisesRegex(RuntimeError, "설정 완료"):
            stage13.open_camera_reference_setup(device)

    def test_c4_reference_adjustment_requires_one_unambiguous_source(self):
        button = ('<node content-desc="기준 사진 투명도 42퍼센트" clickable="true" '
                  'enabled="true" bounds="[100,100][400,200]"/>')
        for nodes in ["", button * 2, button.replace("true", "false"),
                      button.replace("100,100", "100,0"),
                      button.replace("<node", '<node visible-to-user="false"')]:
            with self.subTest(nodes=nodes), patch.object(stage13.time, "monotonic", side_effect=[0, 13]):
                device = Mock()
                device.viewport.return_value = (0, 24, 720, 1500)
                device.dump.return_value = "<hierarchy>" + nodes + "</hierarchy>"
                with self.assertRaisesRegex(RuntimeError, "Exactly one reference photo"):
                    stage13.open_camera_reference_setup(device)
                device.open_control.assert_not_called()

    def test_c5_color_save_and_reset_are_visible_without_scrolling(self):
        device = Mock()
        device.viewport.return_value = (0, 24, 720, 1500)
        device.dump.return_value = (
            '<hierarchy>'
            '<node content-desc="선택한 색감 슬롯에 현재 설정 저장" clickable="true" '
            'enabled="true" bounds="[12,1400][280,1460]"/>'
            '<node content-desc="색감 조절값 초기화" clickable="true" '
            'enabled="true" bounds="[300,1400][520,1460]"/>'
            '<node class="android.widget.ScrollView"/>'
            '</hierarchy>'
        )
        stage13.open_camera_color_panel(device)
        self.assertEqual(device.open_control.call_args_list, [
            call("촬영 설정 열기", ["촬영 도구", "촬영 옵션"]),
            call("색감 설정 열기", ["색감", "저장 슬롯", "설정 저장"]),
        ])
        device.viewport.assert_called()
        self.assertIn("camera-color-panel", stage13.CORE)
        self.assertIn("camera-color-panel", stage13.LARGE_TEXT)

    def test_c5_color_footer_outside_viewport_is_rejected(self):
        device = Mock()
        device.viewport.return_value = (0, 24, 720, 1500)
        device.dump.return_value = (
            '<hierarchy>'
            '<node content-desc="선택한 색감 슬롯에 현재 설정 저장" clickable="true" '
            'enabled="true" bounds="[12,1510][280,1560]"/>'
            '<node content-desc="색감 조절값 초기화" clickable="true" '
            'enabled="true" bounds="[300,1400][520,1460]"/>'
            '<node class="android.widget.ScrollView"/>'
            '</hierarchy>'
        )
        with self.assertRaisesRegex(RuntimeError, "outside the usable viewport"):
            stage13.open_camera_color_panel(device)

    def test_c5_zoom_and_light_open_from_camera_tools(self):
        zoom = Mock()
        stage13.open_camera_zoom_panel(zoom)
        self.assertEqual(zoom.open_control.call_args_list, [
            call("촬영 설정 열기", ["촬영 도구", "촬영 옵션"]),
            call("확대 설정 열기", ["확대", "1x"]),
        ])
        light = Mock()
        stage13.open_camera_light_panel(light)
        self.assertEqual(light.open_control.call_args_list, [
            call("촬영 설정 열기", ["촬영 도구", "촬영 옵션"]),
            call("라이트 설정 열기", ["조명", "끄기", "켜기"]),
        ])
        names = [case[0] for case in stage13.CASES]
        self.assertIn("camera-zoom-panel", names)
        self.assertIn("camera-light-panel", names)

    def test_stage_d_light_150_still_separates_first_install_and_replayed_guide(self):
        self.assertEqual(stage13.ALL_VARIANTS["light-150"], ("light", "large", 1.5))
        source = SCRIPT.read_text(encoding="utf-8")
        self.assertIn('"light-150"', source)
        self.assertIn('"onboarding-first-run-light-large"', source)
        self.assertIn('"new-project-light-large"', source)
        self.assertIn("intro_seen=False", source)
        self.assertIn("device.seed(False, font, theme_mode=theme)", source)
        self.assertIn("qa.onboarding_welcome", source)
        self.assertIn("emulator-only", source)

    def test_gallery_captures_success_and_failure_without_claiming_visual_pass(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            screen = out / "dark-100"
            screen.mkdir()
            (screen / "compare.png").write_bytes(b"fixture")
            (screen / "settings.failure.png").write_bytes(b"failure")
            manifest = {
                "profile": "phone-360dp",
                "apkSha256": "2" * 64,
                "captures": [
                    dict(screen="compare", variant="dark-100", label="전후 사진 비교",
                         route="project/qa-demo-project/compare", status="captured",
                         width=720, height=1600),
                    dict(screen="settings", variant="dark-100", label="설정",
                         route="settings", status="failed",
                         error="Expected UI did not appear"),
                ],
            }
            stage13.write_report(out, manifest)
            text = (out / "gallery.html").read_text(encoding="utf-8")
            self.assertIn("전후 사진 비교", text)
            self.assertIn("dark-100/compare.png", text)
            self.assertIn("dark-100/settings.failure.png", text)
            self.assertIn("실제 인물 사진", text)
            self.assertIn("Expected UI did not appear", text)
            data = json.loads((out / "capture-manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(data["captures"][1]["status"], "failed")
            self.assertEqual(len((out / "screen-index.csv").read_text(encoding="utf-8-sig").splitlines()), 3)

    def test_black_or_uniform_frame_cannot_pass_visual_capture(self):
        self.assertFalse(stage13.rgb_preview_is_reviewable(bytes(32 * 32 * 3)))
        self.assertFalse(stage13.rgb_preview_is_reviewable(bytes([18]) * (32 * 32 * 3)))
        self.assertFalse(stage13.rgb_preview_is_reviewable(bytes(50)))
        self.assertTrue(stage13.rgb_preview_is_reviewable(
            bytes([0]) * (32 * 32) + bytes([220]) * (32 * 32 * 2)
        ))

    def test_blank_capture_is_preserved_as_failed_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            screenshot = folder / "records.png"
            screenshot.write_bytes(b"PNG test content")
            with patch.object(stage13.qa, "capture", return_value={"status": "captured"}), \
                    patch.object(stage13.subprocess, "run",
                                 return_value=SimpleNamespace(stdout=bytes(32 * 32 * 3))):
                result = stage13.verified_capture(None, folder, "records", "studio", [])
            self.assertEqual(result["status"], "failed")
            self.assertIs(result["pixelEvidenceValid"], False)
            self.assertIn("Unusable Android screenshot", result["error"])
            self.assertTrue((folder / "records.failure.png").exists())
            self.assertFalse(screenshot.exists())

    def test_persistent_api35_launcher_anr_stops_before_the_first_capture(self):
        device = Mock()
        device.shell.side_effect = lambda *args, **kw: {
            ("getprop", "ro.kernel.qemu"): "1",
            ("wm", "density"): "Physical density: 320",
        }.get(args, "")
        device.dump.return_value = ('<hierarchy><node text="Pixel Launcher isn&#39;t responding"/>'
                                    '<node text="Close app"/><node text="Wait"/></hierarchy>')
        device.run.side_effect = lambda *args, **kw: b"\x89PNG\r\n\x1a\n" if args[0] == "exec-out" else ""
        device.seed.side_effect = AssertionError("Unexpected seed while the launcher is blocked")
        with tempfile.TemporaryDirectory() as tmp:
            args = ["capture", "--apk", str(SCRIPT), "--profile", "phone-360dp", "--output", tmp]
            with patch.object(stage13.sys, "argv", args), patch.object(stage13.qa, "Device", return_value=device), \
                    patch.object(stage13, "android_device_evidence", return_value={"sdk": 35}), \
                    patch.object(stage13.qa, "prepare_native_hierarchy", return_value={}), \
                    patch.object(stage13.qa, "disable_wifi_for_android_qa"), \
                    patch.object(stage13.qa, "wait_for_visual_profile", return_value={}), \
                    patch.object(stage13.qa.time, "sleep"), self.assertRaises(SystemExit):
                stage13.main()
            output = Path(tmp) / "phone-360dp"
            report = json.loads((output / "capture-manifest.json").read_text(encoding="utf-8"))
            self.assertIn("Pixel Launcher ANR persisted", report["fatalError"])
            self.assertEqual(report["captures"], [])
            self.assertTrue((output / "system-diagnostics/launcher-anr.before.png").is_file())
            device.seed.assert_not_called()

    def test_script_rejects_physical_devices_and_disables_network(self):
        contents = SCRIPT.read_text(encoding="utf-8")
        self.assertIn('device.shell("getprop", "ro.kernel.qemu")', contents)
        self.assertIn('qa.disable_wifi_for_android_qa(device)', contents)
        self.assertIn('device.shell("svc", "data", "disable")', contents)
        self.assertNotIn("purchase(", contents)
        self.assertNotIn("signIn(", contents)


if __name__ == "__main__":
    unittest.main()
