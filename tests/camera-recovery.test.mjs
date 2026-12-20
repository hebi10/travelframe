import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const code = ts.transpileModule(fs.readFileSync("features/camera/capture-recovery.ts", "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
}).outputText;
function open(files, { full = false, photos = [] } = {}) {
  const nativeFiles = {
    documentDirectory: "file:///private/",
    makeDirectoryAsync: async () => {},
    getInfoAsync: async path => ({ exists: files.has(path) || [...files.keys()].some(file => file.startsWith(path + "/")) ||
      path.endsWith("/") && [...files.keys()].some(file => file.startsWith(path)) }),
    readDirectoryAsync: async dir => [...files.keys()].filter(path => path.startsWith(dir)).map(path => path.slice(dir.length)),
    writeAsStringAsync: async (path, data) => {
      if (full) throw Error("disk full");
      files.set(path, data);
    },
    readAsStringAsync: async path => files.get(path),
    moveAsync: async ({ from, to }) => {
      assert.ok(files.has(from));
      files.set(to, files.get(from));
      files.delete(from);
    },
    deleteAsync: async path => { files.delete(path); }
  };
  const exports = {};
  const modules = {
    "expo-file-system/legacy": nativeFiles,
    "@/lib/photo-library": { getPhotos: async () => photos, getDeletedPhotoIds: async () => new Set() }
  };
  vm.runInNewContext(code, { exports, require: name => modules[name] });
  return exports;
}
const source = "file:///cache/captured.jpg";
const item = {
  captureInput: { uri: source, createdAt: "2026-12-15T01:02:03.000Z", ratioLabel: "9:16" },
  ownerId: "owner", projectId: "a", projectName: "기록", saveScope: "app_device"
};

test("restart retains the failed photo privately with its original project and destination", async () => {
  const files = new Map([[source, "pixels"]]);
  await open(files).retainFailedCapture(item);
  const app = open(files);
  await app.restoreFailedCaptures();
  const [record] = app.getFailedCaptures();
  assert.equal(files.get(record.captureInput.uri), "pixels");
  assert.equal(record.captureInput.createdAt, item.captureInput.createdAt);
  assert.equal(record.projectId, "a");
  assert.equal(record.saveScope, "app_device");
  assert.equal(app.lockCaptureRecovery(record.id, "wrong"), false);
  assert.equal(app.lockCaptureRecovery(record.id, "owner"), true);
  assert.equal(app.lockCaptureRecovery(record.id, "owner"), false, "double taps cannot save twice");
  app.unlockCaptureRecovery(record.id);
  assert.equal(app.lockCaptureRecovery(record.id, "owner"), true);
  const afterCommit = open(files, { photos: [{ id: record.id, projectId: "a" }] });
  await afterCommit.restoreFailedCaptures();
  assert.equal(afterCommit.getFailedCaptures().length, 0, "interruption after commit must not offer a duplicate");
});

test("low storage keeps the camera source available until explicit discard", async () => {
  const files = new Map([[source, "pixels"]]);
  const app = open(files, { full: true });
  await app.retainFailedCapture(item);
  const [record] = app.getFailedCaptures();
  assert.equal(record.durable, false);
  assert.equal(files.get(record.captureInput.uri), "pixels");
  assert.equal(app.lockCaptureRecovery(record.id, "owner"), true);
  await app.finishCaptureRecovery(record.id);
  assert.equal(app.getFailedCaptures().length, 0);
  assert.equal(files.has(source), false);
});

test("retry will never add album or cloud access and cannot drift to another project", () => {
  const app = open(new Map());
  const scope = { app: true, device: true, cloud: true };
  const selected = app.getRetryTargets("a", "a", { ...scope, cloud: false }, scope);
  assert.equal(selected.device, true);
  assert.equal(selected.cloud, false);
  assert.equal(app.getRetryTargets("a", "a", scope, { ...scope, device: false }).device, false);
  assert.throws(() => app.getRetryTargets("a", "b", scope, scope));
  assert.throws(() => app.getRetryTargets(null, "b", scope, scope));
});

test("an old session or an unavailable camera cannot display the reference photo", () => {
  const screen = fs.readFileSync("features/camera/CameraScreen.tsx", "utf8");
  const ast = ts.createSourceFile("CameraScreen.tsx", screen, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let ready;
  let visible;
  const visit = node => {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === "previewReady") ready = node.initializer.getText(ast);
    if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(ast) === "PhotoReferenceOverlay") {
      const prop = node.attributes.properties.find(entry => entry.name?.getText(ast) === "visible");
      visible = prop.initializer.expression.getText(ast);
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  const overlay = (active, key, enabled = true) => vm.runInNewContext(
    `const previewReady = ${ready}; ${visible}`,
    { cameraNativeControlsReady: active, cameraZoomReadySessionKeyRef: { current: key },
      cameraSessionKey: "active", referenceOverlayVisible: enabled }
  );
  assert.equal(overlay(true, "active"), true);
  assert.equal(overlay(false, "active"), false);
  assert.equal(overlay(true, "old"), false);
  assert.equal(overlay(true, "active", false), false);
});
