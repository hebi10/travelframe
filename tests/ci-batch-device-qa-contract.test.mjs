import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { load } from "js-yaml";

const read = (name) => readFileSync(name, "utf8");
const device = read(".github/workflows/body-frame-device-qa.yml");
const release = read(".github/workflows/release-build.yml");
const orchestrator = read("scripts/release/tf_release_orchestrator.py");
const osQa = read(".github/workflows/body-frame-os-qa.yml").replace(/\r\n/g, "\n");
const recapture = read(".github/workflows/body-frame-device-recapture.yml").replace(/\r\n/g, "\n");

test("final native Android QA runs only from exact frozen main", () => {
  const events = device.slice(device.indexOf("\non:\n") + 1, device.indexOf("\npermissions:"));
  assert.ok(events.includes("  workflow_dispatch:"), "manual trigger missing");
  assert.ok(!events.includes("  push:"), "automatic main QA must not repeat");
  assert.ok(!events.includes("  pull_request:"), "PR must not run full QA");
  assert.ok(events.includes("expected_main_sha:"), "exact source SHA input missing");
  assert.ok(device.includes("FULL_RELEASE_QA"), "full native video test required");
  assert.ok(device.includes('"$FULL_RELEASE_QA" == "true"'), "partial QA must not pass release");
  assert.ok(device.includes('"$EXPECTED_MAIN_SHA" == "$GITHUB_SHA"'), "selected SHA must match checkout");
  assert.ok(device.includes('gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main"'), "latest main must be verified");
  assert.ok(device.includes("cancel-in-progress: false"), "duplicate request must not cancel running QA");
});

test("existing approved release orchestrator passes the same full QA SHA", () => {
  assert.ok(orchestrator.includes('"release_qa": "true"'));
  assert.ok(orchestrator.includes('"expected_main_sha": sha'));
  assert.ok(orchestrator.includes('"release_request_id": request_id'));
});

test("signed release requires the actual successful nine-job native QA on exact main", () => {
  assert.ok(release.includes('REQUIRED_CI_JSON: \'["Quality","Secret Scan"]\''));
  assert.ok(release.includes('REQUIRED_MANUAL_QA_JSON: \'["Body Frame native device QA"]\''));
  assert.ok(release.includes('r.get("head_sha")==sha'));
  assert.ok(release.includes('r.get("head_branch")=="main"'));
  assert.ok(release.includes('r.get("event")=="workflow_dispatch"'));
  assert.ok(release.includes('len(found)!=1'));
  assert.ok(release.includes('found[0].get("conclusion")!="success"'));
  for (const job of [
    "build-apk", "capture-devices", "phone-360dp", "phone-412dp",
    "tablet-600dp", "tablet-750dp", "ui-r05-visual-verify",
    "UI-R05 native MP4 export", "UI-R05 independent MP4 hash"
  ]) {
    assert.ok(release.includes(job), "missing release-required job: " + job);
  }
});

test("OS QA retries only the selected APK download once before mandatory hash verification", () => {
  const { jobs } = load(osQa);
  for (const job of ["prepare", "capture", "stage13", "visual", "video", "video_verify", "aggregate"]) {
    const { steps } = jobs[job];
    const downloads = steps.filter(step => step.with?.name === "body-frame-native-qa-apk");
    assert.equal(downloads.length, 2, job);
    const [first, retry] = downloads;
    assert.equal(first.uses, "actions/download-artifact@v4");
    assert.equal(first.if, job === "prepare" ? undefined : "needs.prepare.result == 'success'");
    assert.equal(first.with.path, "artifacts/apk");
    assert.equal(first.with["run-id"], job === "prepare"
      ? "${{ steps.selected.outputs.native_run_id }}" : "${{ needs.prepare.outputs.native_run_id }}");
    assert.equal(first["continue-on-error"], true);
    assert.equal(retry["continue-on-error"], undefined);
    assert.ok(steps.filter(step => step["continue-on-error"]).every(step =>
      step === first || step.uses === "reactivecircus/android-emulator-runner@v2"), job);
    assert.equal(steps.indexOf(retry), steps.indexOf(first) + 1);
    assert.equal(retry.if, `steps.${first.id}.outcome == 'failure'`);
    assert.equal(retry.uses, first.uses);
    assert.deepEqual(retry.with, first.with);
    const later = steps.slice(steps.indexOf(retry) + 1);
    if (job === "aggregate") {
      const audit = later.find(step => step.uses === "actions/github-script@v7");
      assert.equal(audit.env.APK_DOWNLOAD_FAILED,
        "${{ steps.download_apk.outcome != 'success' && steps.retry_apk.outcome != 'success' }}");
      assert.ok(audit.with.script.includes("if (process.env.APK_DOWNLOAD_FAILED === 'true') report.problems.push("));
      assert.ok(audit.with.script.includes("if (actualApk !== apkSha) report.problems.push("));
    } else {
      const verify = later.find(step => step.run);
      assert.equal(verify.if, undefined);
      assert.ok(verify.run.includes('"$EXPECTED_APK_SHA256" artifacts/apk/app-qaRelease.apk | sha256sum --check -'), job);
    }
  }
});

test("OS QA selects the official default image only for API 27 and records each boot", () => {
  assert.ok(osQa.includes("requestedSystemImages:Object.fromEntries"));
  assert.ok(osQa.includes("${api === '27' ? 'default' : 'google_apis'}"));
  assert.ok(osQa.includes("Requested images only; see each emulator artifact for observed fingerprint and package listing."));
  assert.ok(osQa.includes("API 27 requests the default image; Google Play services functionality and Google APIs availability are not established"));
  for (const [job, nextJob, expectedBoots] of [
    ["capture", "stage13", 6], ["stage13", "visual", 1], ["video", "video_verify", 1],
  ]) {
    const section = osQa.split(`\n  ${job}:\n`)[1]?.split(`\n  ${nextJob}:\n`)[0];
    assert.ok(section, `Missing ${job} OS QA job`);
    const mapping = section.match(/SYSTEM_IMAGE_TARGET: \$\{\{ matrix\.api == '([^']+)' && '([^']+)' \|\| '([^']+)' \}\}/);
    assert.ok(mapping, `Missing API image mapping in ${job}`);
    for (const api of [...Array.from({ length: 9 }, (_, index) => String(index + 26)), "36", "37.0"]) {
      assert.equal(api === mapping[1] ? mapping[2] : mapping[3], api === "27" ? "default" : "google_apis", `${job} ${api}`);
    }
    assert.ok(section.includes("SYSTEM_IMAGE_API: ${{ matrix.api }}"));
    assert.ok(section.includes("requested_system_image=system-images;android-%s;%s;x86_64"));
    assert.ok(section.includes("Google Play services functionality is not established by image choice or package presence."));
    assert.ok(section.includes('test "$(git rev-parse HEAD)" = "$EXPECTED_MAIN_SHA"'));
    assert.ok(section.includes('sha256sum --check -'));
    const { steps } = load(osQa).jobs[job];
    const boots = steps.filter(step => step.uses === "reactivecircus/android-emulator-runner@v2");
    assert.equal(boots.length, 2 * expectedBoots, job);
    const scopeNames = job === "capture"
      ? ["native-mobile", "native-tablet", "stage6-phone-360dp", "stage6-phone-412dp", "stage6-tablet-600dp", "stage6-tablet-750dp"]
      : [job === "stage13" ? "stage13-${{ matrix.profile }}" : "video"];
    for (const [index, scope] of scopeNames.entries()) {
      const first = boots[index * 2];
      const position = steps.indexOf(first);
      const guardIndex = position + (job === "stage13" ? 2 : 1);
      const [guard, retry] = steps.slice(guardIndex, guardIndex + 2);
      if (job === "stage13") {
        for (const boot of [first, retry]) {
          const shutdown = steps[steps.indexOf(boot) + 1];
          assert.ok(boot.with.script.trimEnd().endsWith("&& python3 scripts/stage13_shutdown.py record ${{ matrix.profile }}"));
          assert.equal(shutdown.if, `always() && steps.${boot.id}.outcome != 'skipped'`);
          assert.equal(shutdown.run, "python3 scripts/stage13_shutdown.py verify ${{ matrix.profile }} ${{ steps." + boot.id + ".outcome }}");
          assert.equal(shutdown["continue-on-error"], undefined);
        }
      }
      assert.equal(first.if, undefined);
      assert.equal(first["continue-on-error"], job === "stage13"
        ? "${{ matrix.api == '28' || matrix.api == '29' }}" : "${{ matrix.api == '29' }}");
      assert.equal(guard.if, `steps.${first.id}.outcome == 'failure'`);
      assert.equal(guard.env.FAILED_SCOPE, scope);
      assert.equal(guard.run.trim(), 'python3 scripts/verify_body_frame_os_qa.py retry-emulator --scope "$FAILED_SCOPE" --expected-sdk "$EXPECTED_ANDROID_SDK" --source-sha "$EXPECTED_MAIN_SHA" --apk-sha "$EXPECTED_APK_SHA256"');
      assert.equal(guard["continue-on-error"], undefined);
      assert.equal(retry, boots[index * 2 + 1]);
      assert.equal(retry.if, `steps.${guard.id}.outcome == 'success'`);
      assert.equal(retry["continue-on-error"], undefined);
      assert.deepEqual(retry.with, first.with);
      assert.equal(first.with["force-avd-creation"], true);
      assert.match(first.with["emulator-options"], /-no-snapshot\b/);
      assert.equal(first.with["api-level"], "${{ matrix.api }}");
      assert.equal(first.with.target, "${{ env.SYSTEM_IMAGE_TARGET }}");
      assert.equal(first.with.arch, "x86_64");
      const script = first.with.script;
      assert.ok(script.includes("adb shell getprop ro.build.fingerprint >"));
      assert.ok(script.includes("grep -q '[^[:space:]]'"));
      assert.ok(script.includes("adb shell pm list packages com.google.android.gms >"));
      assert.ok(script.indexOf("ro.build.fingerprint") < script.indexOf("capture-stage13-android.py --preflight"));
      assert.ok(script.indexOf("capture-stage13-android.py --preflight") < script.lastIndexOf("--apk artifacts/apk/app-qaRelease.apk"));
    }
    const archive = steps.find(step => step.with?.path === "artifacts/failed-emulators/");
    assert.equal(archive.uses, "actions/upload-artifact@v4");
    assert.equal(archive.if, "always() && hashFiles('artifacts/failed-emulators/**') != ''");
    assert.equal(archive.with["if-no-files-found"], "error");
    assert.ok(archive.with.name.endsWith("-${{ github.run_id }}-${{ github.run_attempt }}"));
  }
});

test("existing-APK recapture selects the correct image for every supported API", async () => {
  const code = recapture.split("          script: |\n")[1]?.split("      - uses: actions/download-artifact")[0];
  assert.ok(code, "Missing reviewed APK selection script");
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const run = new AsyncFunction("require", "process", "core", "github", "context", code);
  const fs = { mkdirSync() {}, writeFileSync() {}, existsSync() { return false; } };
  const github = { rest: { actions: {
    async getWorkflowRun() { return { data: { repository: { full_name: "hebi10/travelframe" }, html_url: "https://example.invalid", head_sha: "a".repeat(40) } }; },
    async listJobsForWorkflowRun() { return { data: { jobs: [{ name: "build-apk", conclusion: "success", id: 1 }] } }; },
    async downloadJobLogsForWorkflowRun() { return { data: `git log -1 --format=%H\n${"b".repeat(40)}` }; },
  } } };
  for (let sdk = 26; sdk <= 37; sdk++) {
    const outputs = {};
    await run(() => fs, { env: { APK_RUN_ID: "123", APK_SHA256: "a".repeat(64),
      CAPTURE_API_LEVEL: String(sdk), CAPTURE_SCENARIO: "all", CAPTURE_PROFILE: "all" } },
      { setOutput(key, value) { outputs[key] = value; } }, github, { repo: { owner: "hebi10", repo: "travelframe" } });
    assert.equal(outputs.api_level, String(sdk));
    assert.equal(outputs.system_image_target, sdk === 27 ? "default" : "google_apis");
    assert.equal(outputs.system_image_api_level, sdk === 37 ? "37.0" : String(sdk));
  }
  assert.ok(recapture.includes("target: ${{ steps.selected.outputs.system_image_target }}"));
  assert.ok(recapture.includes("requested_system_image=system-images;android-%s;%s;x86_64"));
  assert.ok(recapture.includes("Google Play services functionality is not established by image choice or package presence."));
  assert.ok(recapture.includes("adb shell getprop ro.build.fingerprint > artifacts/native-qa/device-fingerprint.txt"));
  assert.ok(recapture.includes("adb shell pm list packages com.google.android.gms > artifacts/native-qa/google-play-services-packages.txt"));
});
