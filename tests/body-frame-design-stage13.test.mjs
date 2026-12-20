import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (name) => readFileSync(new URL("../" + name, import.meta.url), "utf8");

const preview = read("app/capture-preview.tsx");
assert.match(preview, /primaryButton:\s*\{[^}]*backgroundColor:\s*bodyFrameDarkColors\.text/);
assert.match(preview, /primaryButtonText:\s*\{[^}]*color:\s*bodyFrameDarkColors\.inverse/);
assert.doesNotMatch(preview, /bodyFrameAccent/);
assert.match(preview, /disabled=\{isSaving \|\| !previewUri\}/);
assert.match(preview, /onPress=\{usePhoto\}/);
assert.match(preview, /onPress=\{retakePhoto\}/);

const workflow = read(".github/workflows/body-frame-device-qa.yml");
assert.match(workflow, /stage13-design-captures:/);
assert.match(workflow, /fail-fast:\s*false/);
for (const size of ["phone-360dp", "phone-412dp", "tablet-600dp", "tablet-750dp"]) {
  assert.ok(workflow.includes(size), size);
}
assert.ok(workflow.includes("capture-stage13-android.py"));
assert.ok(workflow.includes("Save every screenshot, gallery, UI XML and failure report"));
assert.ok(workflow.includes("retention-days: 90"));
const stage13Job = workflow.split("  stage13-design-captures:")[1]?.split("  stage6-design-matrix:")[0];
assert.ok(stage13Job && stage13Job.includes("target: google_apis"));
assert.ok(stage13Job.includes("fix/body-frame-stage13-"));
assert.ok(stage13Job.includes("swiftshader_indirect"));
assert.ok(!stage13Job.includes("target: google_atd"));


const capture = read("scripts/capture-stage13-android.py");
const sharedCapture = read("scripts/capture-android-qa.py");
for (const label of [
  "project-metrics", "project-stats", "project-reminder", "compare",
  "photo-measurement", "video-photos", "video-interval",
  "video-quality", "video-ratio", "video-overlay",
  "empty-projects", "onboarding-welcome", "onboarding-first-run",
]) {
  assert.ok(capture.includes(label), label);
}
assert.ok(capture.includes("ro.kernel.qemu"));
const stage13Main = capture.split("\ndef main():")[1] ?? "";
assert.ok(stage13Main.includes("qa.disable_wifi_for_android_qa(device)"));
assert.ok(stage13Main.indexOf("qa.disable_wifi_for_android_qa(device)") < stage13Main.indexOf("device.seed("));
const wifiHelper = sharedCapture.split("def disable_wifi_for_android_qa(device, sdk=None):")[1]?.split("\nclass EmulatorConsoleError")[0] ?? "";
const api26Wifi = wifiHelper.split("if str(sdk) == '26':")[1]?.split("\n    return device.shell('svc'")[0] ?? "";
const emulatorGuard = sharedCapture.split("def hosted_emulator_serial(device):")[1]?.split("\ndef disable_wifi_for_android_qa")[0] ?? "";
assert.ok(wifiHelper.includes("return device.shell('svc', 'wifi', 'disable', timeout=30)"));
assert.ok(api26Wifi.includes("hosted_emulator_serial(device)"));
assert.ok(api26Wifi.includes("build_type != 'userdebug' or debuggable != '1'"));
assert.ok(api26Wifi.includes("device.shell('getprop', 'ro.build.type', timeout=10)"));
assert.ok(api26Wifi.includes("device.shell('getprop', 'ro.debuggable', timeout=10)"));
assert.ok(api26Wifi.includes("device.shell('su', '0', 'svc', 'wifi', 'disable', timeout=30)"));
assert.ok(api26Wifi.indexOf("hosted_emulator_serial(device)") < api26Wifi.indexOf("device.shell('su'"));
assert.ok(api26Wifi.indexOf("build_type != 'userdebug'") < api26Wifi.indexOf("device.shell('su'"));
for (const required of [
  "os.environ.get('GITHUB_ACTIONS') != 'true'",
  "os.environ.get('RUNNER_ENVIRONMENT') != 'github-hosted'",
  "os.environ.get('GITHUB_REPOSITORY') != 'hebi10/travelframe'",
  "os.environ.get('GITHUB_EVENT_NAME') != 'workflow_dispatch'",
  "os.environ.get('GITHUB_WORKFLOW') not in allowed_workflows",
  "Body Frame recapture verified existing APK", "Body Frame exact-main Android OS QA",
  "os.environ.get('ANDROID_SERIAL', '')", "if not match", "device.prefix not in",
  "device.shell('getprop', 'ro.kernel.qemu', timeout=10).strip() != '1'",
  "device.run('get-state', timeout=10).strip() != 'device'",
]) {
  assert.ok(emulatorGuard.includes(required), "emulator guard missing: " + required);
}
assert.ok(emulatorGuard.includes("re.fullmatch(r'emulator-(\\d+)', serial)"));
assert.ok(capture.includes('"data", "disable"'));
assert.ok(capture.includes("gallery.html"));
assert.ok(capture.includes("screen-index.csv"));
assert.ok(capture.includes("capture-manifest.json"));
assert.ok(capture.includes("rgb_preview_is_reviewable"));
assert.ok(capture.includes("Unusable Android screenshot"));
assert.ok(capture.includes("verified_capture(device"));

console.log("Stage 13 screenshot matrix and monochrome preview CTA: PASS");
