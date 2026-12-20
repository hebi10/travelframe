import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source = readFileSync("features/records/BodyFrameProjectDetailScreen.tsx", "utf8");
const records = source.slice(source.indexOf('detailTab === "records" ? ('), source.indexOf('detailTab === "metrics" ? ('));

test("020 C shows capture and video together above the records controls and grid", () => {
  const primary = records.slice(records.indexOf("styles.recordsFooterActions"), records.indexOf("styles.recordsSection"));
  const tools = records.slice(records.indexOf("styles.sectionHeader"), records.indexOf("styles.photoGrid"));
  assert.ok(primary.includes("openCamera()") && primary.includes("openVideo()"));
  assert.ok(primary.includes("stackActions && styles.recordsFooterActionsLargeFont"));
  assert.ok(tools.includes("기록 {projectPhotos.length}장"));
  assert.ok(tools.includes("importProjectPhotos()") && tools.includes("setPhotoOrderMode("));
  assert.ok(records.includes('<Feather name="image"') && !records.includes("empty-photos.png"));
});

test("020 C photo sequence and date stay visible above the reorder action", () => {
  const meta = source.slice(source.indexOf("styles.photoMetaOverlay"), source.indexOf("</GestureDetector>"));
  assert.ok(meta.includes("photo.sequence") && meta.includes("formatDate(photo.createdAt)"));
  assert.ok(meta.includes("orderMode && styles.photoMetaAboveAction"));
  assert.ok(source.includes("const tileHeight = tileWidth * (4 / 3)"));
});

const projectActions = (save, project = { id: "B", archived: false }, stored = project) => {
  const calls = [];
  const request = { current: null };
  const file = ts.createSourceFile("detail.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let callback;
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(file) === "openProjectAction") {
      callback = node.initializer.arguments[0].getText(file);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  assert.ok(callback, "shared action handler must exist");
  const script = ts.transpileModule(`(${callback})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const open = vm.runInNewContext(script, {
    project, projectId: "B", projectActionRef: request,
    getBodyProjectById: async () => stored,
    setOpeningProjectAction: () => {},
    setLastActiveProjectId: async (id) => { calls.push(id); return save(id); },
    Alert: { alert: (_title, message) => calls.push(message) },
    router: { push: (route) => calls.push(typeof route === "string" ? route : route.pathname + "/" + (route.params.captureProjectId ?? route.params.projectId)) }
  });
  return { open, calls, request };
};

test("020 C opens the requested project once, including simultaneous taps on video", async () => {
  const { open, calls } = projectActions((id) => id);
  await Promise.all([open("camera"), open("camera"), open("video")]);
  assert.deepEqual(calls, ["B", "/camera/B"]);
  const video = projectActions((id) => id);
  await video.open("video");
  assert.deepEqual(video.calls, ["B", "/video-create/B"]);
});

test("020 C prevents stale, archived, failed, mismatched and cancelled project opens", async () => {
  for (const invalid of [{ id: "A" }, { id: "B", archived: true }]) {
    const { open, calls } = projectActions((id) => id, invalid);
    await open("camera");
    assert.deepEqual(calls, []);
  }
  for (const lost of [null, { id: "A" }, { id: "B", archived: true }]) {
    const { open, calls } = projectActions((id) => id, undefined, lost);
    await open("camera");
    assert.deepEqual(calls, ["프로젝트를 선택하지 못했어요. 다시 시도해 주세요."]);
  }
  for (const save of [() => null, () => "A", () => { throw new Error("storage"); }]) {
    const { open, calls, request } = projectActions(save);
    await open("camera");
    assert.deepEqual(calls, ["B", "프로젝트를 선택하지 못했어요. 다시 시도해 주세요."]);
    assert.equal(request.current, null, "can retry");
  }
  const pending = projectActions((id) => id);
  const run = pending.open("camera");
  pending.request.current = null;
  await run;
  assert.deepEqual(pending.calls, []);
});

test("a background refresh after imports cannot overwrite another project's selection", () => {
  const load = source.slice(source.indexOf("const reload ="), source.indexOf("const summary ="));
  const focus = load.indexOf("useFocusEffect(");
  assert.ok(focus > 0);
  assert.ok(!load.slice(0, focus).includes("setLastActiveProjectId("));
  assert.match(load.slice(focus), /focused && storedProject && !storedProject.archived[\s\S]*?setLastActiveProjectId\(storedProject.id\)/);
});
