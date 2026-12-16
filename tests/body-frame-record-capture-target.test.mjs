import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const read = path => fs.readFileSync(path, "utf8");
const screen = read("features/records/BodyFrameRecordsScreen.tsx");
const wrapper = read("features/camera/BodyFrameCameraScreen.tsx");
const camera = read("features/camera/CameraScreen.tsx");
const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
const a = { id: "A", name: "기존" };
const b = { id: "B", name: "새 대상" };

function fixture(stored = b, persist = async id => id) {
  const ast = ts.createSourceFile("records.tsx", screen, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let handler;
  const visit = node => {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === "startCapture") {
      handler = node.initializer.getText(ast);
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.ok(handler, "record card capture callback");
  const routes = [], alerts = [], writes = [];
  const focusVersion = { current: 1 };
  const start = vm.runInNewContext(compile("(" + handler + ")"), {
    projectActivationInFlight: { current: false }, navigationPending: { current: false }, focusVersion,
    setOpeningProjectId() {},
    getBodyProjectById: async () => stored,
    setLastActiveProjectId: async id => { writes.push(id); return persist(id); },
    Alert: { alert: (...args) => alerts.push(args) },
    router: { push: route => routes.push(route) }
  });
  return { start, routes, alerts, writes, focusVersion };
}

test("one tap selects B from A and rejects a second project during activation", async () => {
  const { start, routes, writes } = fixture();
  await Promise.all([start(b), start(a)]);
  await start(b); // The navigation event has been scheduled, but blur has not fired yet.
  assert.deepEqual(writes, ["B"]);
  assert.equal(routes.length, 1);
  assert.equal(routes[0].pathname, "/camera");
  assert.equal(routes[0].params.captureProjectId, "B");
});

test("missing, archived, mismatched or failed selections never navigate", async () => {
  for (const state of [fixture(null), fixture({ ...b, archived: true }), fixture(a),
    fixture(b, async () => null), fixture(b, async () => "A"), fixture(b, async () => { throw Error(); })]) {
    await state.start(b);
    assert.equal(state.routes.length, 0);
    assert.equal(state.alerts.length, 1);
  }
  const stale = fixture();
  await stale.start({ ...b, archived: true });
  assert.equal(stale.writes.length, 0);
  assert.equal(stale.routes.length, 0);
  const left = fixture();
  const pending = left.start(b);
  left.focusVersion.current++;
  await pending;
  assert.equal(left.routes.length, 0);
});

test("explicit targets never fall back, ordinary camera visits retain last or first active", () => {
  const api = {};
  vm.runInNewContext(compile(read("lib/body-frame-camera-project.ts")), { exports: api });
  assert.equal(api.resolveCaptureProject([a, b], "B", "B"), b);
  assert.equal(api.resolveCaptureProject([a, b], "A", "B"), null);
  assert.equal(api.resolveCaptureProject([a, { ...b, archived: true }], "B", "B"), null);
  assert.equal(api.resolveCaptureProject([a], "B", "B"), null);
  assert.equal(api.resolveCaptureProject([a, b], "B"), b);
  assert.equal(api.resolveCaptureProject([a, b], "missing"), a);
  assert.match(wrapper, /resolveCaptureProject\(storedProjects, lastActiveProjectId, requestedId\)/);
  assert.ok(wrapper.includes("captureTargetReady="));
  assert.ok(camera.includes("!captureTargetReady ||"));
  assert.match(camera, /canCaptureWithCurrentSession = useCallback\([\s\S]*?captureTargetReady &&/);
});

test("card and capture are sibling buttons, with a centered single result on wide screens", () => {
  const card = screen.slice(screen.indexOf("visibleCards.map"), screen.indexOf("styles.archivedSection"));
  assert.match(card, /프로젝트 열기[\s\S]*?<\/Pressable>[\s\S]*?프로젝트 촬영/);
  assert.match(card, /onPress=\{\(\) => void startCapture\(project\)\}/);
  assert.match(screen, /visibleCards.length === 1 && styles.centeredGrid/);
  assert.ok(screen.includes("bodyFrameDesign.gridMaxWidth"));
  assert.ok(!screen.includes('accessibilityLabel="바로 촬영"'));
});

test("unfinished measurements stay with the project that owns the photo", () => {
  const api = {};
  vm.runInNewContext(compile(read("lib/capture-measurement-prompt.ts")), { exports: api });
  const first = { photo: { projectId: "A", id: "1" } };
  const next = { photo: { projectId: "B", id: "2" } };
  const queue = [first, next];
  assert.equal(api.getProjectCapturePrompt(queue, "B"), next);
  assert.equal(api.getProjectCapturePrompt(queue, null), null);
  assert.equal(api.getProjectCapturePrompt(queue, "A"), first);
  assert.equal(queue.length, 2);
  assert.ok(wrapper.includes("activeProject !== null &&"));
  assert.match(wrapper, /latestSavedPhotoId.current === photo.id/);
  assert.ok(wrapper.includes("getProjectCapturePrompt(capturePrompts, activeProjectId)"));
});
