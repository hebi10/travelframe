import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const read = path => readFileSync(path, "utf8");
const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
const load = (path, imports = {}) => {
  const exports = {};
  vm.runInNewContext(compile(read(path)), { exports, require: id => imports[id] });
  return exports;
};
const { getRecordPhotoJournal } = load("lib/record-photo-journal.ts", {
  "@/lib/body-frame-camera-project": load("lib/body-frame-camera-project.ts"),
  "@/lib/body-frame-photo-compare": load("lib/body-frame-photo-compare.ts"),
  "@/lib/comparison-date-label": load("lib/comparison-date-label.ts")
});

const photo = (id, sequence, createdAt, projectId = "journal") =>
  ({ id, sequence, createdAt, projectId, uri: "file:///" + id });
const first = photo("first", 1, "2026-11-29T03:00:00Z");
const last = photo("last", 3, "2026-12-30T11:30:00Z");

test("empty and single journals do not invent a comparison or a day count", () => {
  assert.equal(getRecordPhotoJournal([first]).count, 0);
  assert.equal(getRecordPhotoJournal([first], "other").first, undefined);
  const single = getRecordPhotoJournal([first], "journal");
  assert.equal(single.title, "나의 첫 기록");
  assert.equal(single.first, first);
  assert.equal(single.latest, null);
  const old = photo("legacy", undefined, "invalid");
  const legacy = getRecordPhotoJournal([old], "journal");
  assert.equal(legacy.first, old);
  assert.equal(legacy.latest, null);
});

test("journal follows comparison sequence, isolates the active project and preserves source order", () => {
  const middle = photo("middle", 2, "2026-12-14T02:00:00Z");
  const input = [last, photo("foreign", 4, last.createdAt, "other"), first, middle];
  const journal = getRecordPhotoJournal(input, "journal");
  assert.equal(journal.count, 3);
  assert.equal(journal.title, "31일간의 기록");
  assert.equal(journal.first, first);
  assert.equal(journal.latest, last);
  assert.deepEqual(Array.from(journal.ordered, item => item.id), ["first", "middle", "last"]);
  assert.deepEqual(input.map(item => item.id), ["last", "foreign", "first", "middle"]);
  const title = date => getRecordPhotoJournal([first, { ...last, createdAt: date }], "journal").title;
  assert.equal(title("2026-11-28T16:30:00Z"), "같은 날의 기록");
  assert.equal(title("2026-11-27T16:30:00Z"), "1일간의 기록");
  assert.equal(title("invalid"), "나의 기록");
});

const source = read("features/records/BodyFrameRecordsScreen.tsx");
const ast = ts.createSourceFile("records.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const handlers = new Map();
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.initializer) {
    const init = node.initializer;
    const handler = ts.isCallExpression(init) ? init.arguments[0] : init;
    if (handler && ts.isArrowFunction(handler)) handlers.set(node.name.getText(ast), handler.getText(ast));
  }
  ts.forEachChild(node, visit);
}
visit(ast);

test("new project stays in the records header above the photo timeline", () => {
  const header = source.slice(source.indexOf("<View style={styles.header}>"), source.indexOf("<RecordPhotoJournal"));
  assert.match(header, /<BodyFrameProjectSwitcher\s+createOnly\b/);
  assert.ok(header.includes("<RecordProjectPicker"));
  assert.equal(source.match(/<BodyFrameProjectSwitcher\b/g)?.length, 1);
});

function fixture(activeProject = null) {
  const projects = activeProject ? [activeProject] : [];
  const routes = [], alerts = [], writes = [];
  const context = {
    activeProject,
    quickJournalProject: { name: "나의 눈바디", saveMode: "app_only", referenceMode: "latest", targetPhotoCount: 100 },
    projectActivationInFlight: { current: false }, navigationPending: { current: false },
    focusVersion: { current: 1 }, planEntitlements: { maxProjectCount: 1 },
    getBodyProjects: async () => projects,
    getBodyProjectById: async id => projects.find(project => project.id === id),
    createBodyProject: async input => {
      const project = { ...input, id: "created", archived: false };
      projects.push(project);
      return project;
    },
    getBodyFrameProjectCreationLimitState: load("lib/body-frame-plan-limits.ts").getBodyFrameProjectCreationLimitState,
    setLastActiveProjectId: async id => { writes.push(id); return id; },
    initializeNewBodyProjectMeasurements: async () => {},
    reload: async () => {}, setOpeningProjectId() {}, setCreatingFirstProject() {}, setActiveId() {},
    getUserFacingErrorMessage: error => error.message,
    Alert: { alert: (...args) => alerts.push(args) }, router: { push: route => routes.push(route) }
  };
  for (const name of ["startCapture", "openProject", "handleCreateProject", "onJournalAction"]) {
    assert.ok(handlers.has(name), name);
    context[name] = vm.runInNewContext(compile("(" + handlers.get(name) + ")"), context);
  }
  return { context, projects, routes, alerts, writes, act: context.onJournalAction };
}

test("quick start creates once and locks the target through the first navigation", async () => {
  for (const action of ["capture", "import"]) {
    const { act, routes, projects, writes } = fixture();
    await Promise.all([act(action), act(action === "capture" ? "import" : "capture")]);
    await act(action);
    assert.equal(projects.length, 1);
    assert.equal(projects[0].saveMode, "app_only");
    assert.deepEqual(writes, ["created"]);
    assert.equal(routes.length, 1);
    assert.equal(routes[0].pathname, action === "capture" ? "/camera" : "/project/[id]");
    if (action === "capture") assert.equal(routes[0].params.captureProjectId, "created");
    else {
      assert.equal(routes[0].params.id, "created");
      assert.equal(routes[0].params.importPhotos, "1");
    }
  }
});

test("stale selection, blur and an already-created project cannot launch an unintended action", async () => {
  const stale = fixture();
  stale.projects.push({ id: "other" });
  await stale.act("capture");
  assert.equal(stale.projects.length, 1);
  assert.equal(stale.routes.length, 0);
  assert.equal(stale.alerts.length, 1);
  const blurred = fixture();
  const pending = blurred.act("import");
  blurred.context.focusVersion.current++;
  await pending;
  assert.equal(blurred.projects.length, 0);
  assert.equal(blurred.routes.length, 0);
  const archived = fixture({ id: "project" });
  archived.projects[0] = { id: "project", archived: true };
  await archived.act("import");
  assert.equal(archived.routes.length, 0);
  assert.deepEqual(archived.writes, []);
});

test("comparison uses the chosen project, and the photo route uses the immutable photo ID", async () => {
  const comparison = fixture({ id: "chosen" });
  await comparison.act("compare");
  assert.equal(comparison.routes[0].pathname, "/project/[id]/compare");
  assert.equal(comparison.routes[0].params.id, "chosen");
  const detail = fixture({ id: "chosen" });
  await detail.act({ photoId: "image-44" });
  assert.equal(detail.routes[0].pathname, "/photo/[id]");
  assert.equal(detail.routes[0].params.id, "image-44");
});

test("switching projects updates the explicit selection without opening a new screen", async () => {
  const { context, projects, routes, writes } = fixture({ id: "previous" });
  const selected = { id: "selected" };
  projects.push(selected);
  let activeId = null;
  context.setActiveId = id => { activeId = id; };
  await context.openProject(selected, "select");
  assert.equal(activeId, selected.id);
  assert.equal(routes.length, 0);
  assert.equal(context.projectActivationInFlight.current, false);
  assert.deepEqual(writes, [selected.id]);
});
