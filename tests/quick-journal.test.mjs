import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const read = path => fs.readFileSync(path, "utf8");
const api = {};
vm.runInNewContext(ts.transpileModule(read("lib/quick-journal.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText, { exports: api });

test("quick start is private and captures against the most recent photo", () => {
  assert.equal(api.quickJournalProject.name, "나의 눈바디");
  assert.equal(api.quickJournalProject.saveMode, "app_only");
  assert.equal(api.quickJournalProject.referenceMode, "latest");
  assert.ok(api.quickJournalProject.targetPhotoCount > 0);
  assert.deepEqual([0, 3, 10].map(api.nextJournalTimer), [3, 10, 0]);
});

test("a persisted photo opens the correct result even after reordering or importing", () => {
  const prior = { projectId: "p", id: "past", sequence: 5, uri: "file://prior" };
  const shot = { projectId: "p", id: "new", sequence: 1, uri: "file://saved" };
  const other = { ...prior, projectId: "q", id: "other" };
  const review = api.getJournalReview;
  assert.equal(review([other, shot], "p", "new"), "first");
  assert.equal(review([shot, other, prior], "p", "new"), "compare");
  assert.equal(review([other, prior], "p", "new"), null);
  assert.equal(review([other, shot], "q", "new"), null);
  assert.equal(review([shot, prior], null, "new"), null);
  assert.equal(review([shot, shot], "p", "new"), "first");
  assert.equal(review([shot, { ...prior, uri: "" }], "p", "new"), "first");
  assert.equal(review([shot, { ...prior, sequence: -1 }], "p", "new"), "first");
  assert.equal(review([prior, { ...shot, uri: "" }], "p", "new"), null);
  assert.equal(review([shot, prior], "p", null), null);
});

test("only an explicit, current project import request launches the picker", () => {
  const canImport = api.shouldOpenJournalImport;
  const current = { id: "p", archived: false };
  assert.equal(canImport("1", "p", current), true);
  assert.equal(canImport("", "p", current), false);
  assert.equal(canImport("1", "p", null), false);
  assert.equal(canImport("1", "q", current), false);
  assert.equal(canImport("1", "p", { ...current, archived: true }), false);
});

test("the optional person guide yields to a visible photo without disabling other guides", () => {
  const show = api.showJournalGuide;
  assert.equal(show(true, "person", false, false), true);
  assert.equal(show(true, "person", true, false), false);
  assert.equal(show(false, "person", false, false), false);
  assert.equal(show(true, "person", true, true), true);
  assert.equal(show(true, "grid", true, false), true);
  assert.equal(show(true, "square", true, false), true);
  assert.match(read("constants/camera-guides.ts"), /person: "사람 윤곽"/);
  assert.match(read("components/camera-guide-overlay.tsx"), /person-guide\.png/);
  assert.match(read("features/camera/BodyFrameCameraScreen.tsx"),
    /if \(!\(await hasStoredAppSettings\(\)\)\) \{\s+await updateAppSettings\(\{ defaultGuide: "person"/);
});

test("the thinnest person guide uses the fine mask at the original scale", () => {
  const overlay = read("components/camera-guide-overlay.tsx");
  assert.match(overlay, /safeStrokeWidth === 1\s*\?\s*require\("@\/assets\/images\/person-guide-fine\.png"\)\s*:\s*require\("@\/assets\/images\/person-guide\.png"\)/);
  const fine = fs.readFileSync("assets/images/person-guide-fine.png");
  const regular = fs.readFileSync("assets/images/person-guide.png");
  // Matching PNG canvas dimensions keep head and foot positions stable.
  assert.deepEqual(fine.subarray(16, 24), regular.subarray(16, 24));
  assert.equal(fine[25], 6, "the guide must have an alpha channel");
});

test("the camera keeps goal and duration above the separate next-shot hint between saves", () => {
  const wrapper = read("features/camera/BodyFrameCameraScreen.tsx");
  const footer = wrapper.slice(wrapper.indexOf("footerStatus={"), wrapper.indexOf("{firstRecord &&"));
  const switcher = read("features/camera/BodyFrameProjectSwitcher.tsx");
  const header = switcher.slice(switcher.indexOf("styles.headerMainRow"), switcher.indexOf("<Modal"));
  assert.doesNotMatch(header, /!compact\s*\|\|\s*!activeSummary/);
  assert.ok(header.includes('${activeSummary.photoCount} / ${activeSummary.targetPhotoCount} · ${formatDuration(activeSummary.durationSeconds)}초'));
  assert.ok(wrapper.includes('`프로젝트 ${nextProjectSequence}번째 사진`'));
  assert.match(footer, /saveMessage && selectionStatus === "ready" \? \([\s\S]+?\) : \(\s*<View style=\{styles\.captureStatusRow\}>\s*<Text[^>]+>\s*\{firstPhotoHint\}/);
});

test("save review respects session changes, recovery, prompts and in-flight work", () => {
  const wrapper = read("features/camera/BodyFrameCameraScreen.tsx");
  const camera = read("features/camera/CameraScreen.tsx");
  const gate = camera.slice(camera.indexOf("const reviewReady ="), camera.indexOf("const guideOverlay ="));
  for (const guard of ["isCameraScreenFocused", "!isPhotoSavePending", "!isCapturing",
    "!isCameraModalOpen", "!errorMessage", "!failedCapture", "!countdown"]) {
    assert.ok(gate.includes(guard), guard);
  }
  assert.ok(wrapper.includes("current.projectRevision === session.projectRevision"));
  assert.ok(wrapper.includes("latestSavedPhotoId.current !== reviewId"));
  assert.ok(wrapper.includes("activeCapturePrompt || projectSheetOpen || session.pendingSaveCount > 0"));
  assert.ok(wrapper.includes("capturedId: reviewId"));
  assert.ok(wrapper.includes("<FirstRecord photo={firstRecord}"));
});
