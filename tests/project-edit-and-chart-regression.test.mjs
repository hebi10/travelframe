import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const read = (path) => fs.readFileSync(path, "utf8");
const transpile = (source) => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;

test("editing a name after cancel does not change album consent, reference or paused backups", async () => {
  const detail = read("features/records/BodyFrameProjectDetailScreen.tsx");
  const handlers = detail.slice(detail.indexOf("const resetProjectDraft ="), detail.indexOf("const openReminderSettings ="));
  const project = { id: "p", name: "A", targetPhotoCount: 100, referenceMode: "latest", saveMode: "cloud" };
  const saved = [];
  const settingsWrites = [];
  const state = {
    project, saving: false, measurementSettings: { enabled: false }, rememberCaptureContext: true,
    poseAlignmentEnabled: false, reminderSettings: { enabled: false }, planEntitlements: {}, user: null,
    useCallback: (fn) => fn, setSaving: () => {}, isProjectCloudSaveMode: () => true,
    updateBodyProject: async (id, patch) => { saved.push({ id, ...patch }); return { ...project, ...patch }; },
    updateBodyMeasurementSettings: async () => settingsWrites.push("measurement"),
    updateBodyCaptureContextEnabled: async () => settingsWrites.push("context"),
    updateBodyPoseAlignmentSettings: async () => settingsWrites.push("pose"), reload: async () => {}
  };
  for (const key of ["settingsOpen", "nameDraft", "targetDraft", "referenceModeDraft", "saveModeDraft",
    "measurementDraft", "rememberCaptureContextDraft", "poseAlignmentDraft"]) {
    state[key] = null;
    state["set" + key[0].toUpperCase() + key.slice(1)] = (value) => { state[key] = value; };
  }
  const { openProjectSettings, closeProjectSettings, saveBasicInfo } =
    vm.runInNewContext(transpile(handlers + "\n({openProjectSettings, closeProjectSettings, saveBasicInfo});"), state);
  for (const paused of [false, true]) {
    project.saveMode = paused ? "local_only" : "cloud";
    project.cloudResumeMode = paused ? "cloud" : undefined;
    openProjectSettings();
    state.setSaveModeDraft("local_cloud");
    state.setReferenceModeDraft("first");
    state.setTargetDraft("250");
    closeProjectSettings();
    assert.equal(saved.length, 0);
    openProjectSettings();
    assert.equal(state.referenceModeDraft, "latest");
    assert.equal(state.targetDraft, "100");
    assert.equal(state.saveModeDraft, null);
    state.setNameDraft("B");
    await saveBasicInfo();
    assert.equal(saved.length, 1);
    const renamed = saved.pop();
    assert.equal(renamed.name, "B");
    assert.ok(!Object.hasOwn(renamed, "saveMode"));
    assert.ok(!Object.hasOwn(renamed, "referenceMode"));
    assert.deepEqual(settingsWrites, [], "renaming must not re-save or sync unrelated preferences");
  }
  openProjectSettings();
  state.setReferenceModeDraft("first");
  state.setSaveModeDraft("local_only");
  state.setNameDraft("C");
  state.setPoseAlignmentDraft(true);
  assert.equal(saved.length, 0);
  await saveBasicInfo();
  assert.deepEqual(saved, [{ id: "p", name: "C", targetPhotoCount: 100, referenceMode: "first", saveMode: "local_only" }]);
  assert.deepEqual(settingsWrites, ["pose"]);
});

test("sparkline uses elapsed dates and keeps zero-span or invalid series finite", () => {
  const out = {};
  vm.runInNewContext(transpile(read("lib/body-measurement-series.ts")), { exports: out });
  const positions = (dates) => Array.from(out.normalizeBodyMeasurementSparklinePoints({
    series: dates.map((recordedAt, i) => ({ id: String(i), recordedAt, value: 70 })),
    width: 312, height: 92
  }), point => point.x);
  assert.deepEqual(positions(["2026-11-01", "2026-11-02", "2026-12-01"]), [6, 16, 306]);
  assert.deepEqual(positions(["2026-11-01", "2026-11-01"]), [6, 306]);
  assert.deepEqual(positions(["2026-11-01", "invalid", "2026-12-01"]), [6, 156, 306]);
  assert.deepEqual(positions(["2026-11-01"]), [156]);
});
