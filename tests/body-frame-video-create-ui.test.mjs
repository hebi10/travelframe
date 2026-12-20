import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const read = path => readFileSync(path, "utf8");
const creator = read("features/trip-clip/BodyFrameVideoScreen.tsx");
const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
const helpers = {};
vm.runInNewContext(compile(read("lib/body-frame-camera-project.ts")), { exports: helpers });
const theme = {};
vm.runInNewContext(compile(read("constants/app-theme.ts")), { exports: theme });

test("020 E explicit project creation never falls back and saved video ownership wins", () => {
  const a = { id: "A" };
  const b = { id: "B" };
  const archived = { id: "C", archived: true };
  const start = creator.indexOf("const savedVideo = videoId");
  const end = creator.indexOf("setEditingVideo(", start);
  assert.ok(start >= 0 && end > start);
  const projectParam = creator.match(/const requestedProjectId = [^;]+;/)?.[0];
  assert.ok(projectParam);
  const selection = compile(projectParam + "\n" + creator.slice(start, end) + "\nselectedProject;");
  const select = (projectParam, videoId, lastActiveProjectId = "A") => vm.runInNewContext(selection, {
    ...helpers, projectParam, videoId, lastActiveProjectId,
    projects: [a, b, archived],
    storedVideos: [{ id: "edit", projectId: "B" }, { id: "hidden", projectId: "C" }]
  });
  assert.equal(select("B"), b);
  for (const key of ["C", "deleted", "", ["A", "B"]]) assert.equal(select(key), null);
  assert.equal(select("A", "edit"), b);
  assert.equal(select("A", "hidden"), null);
  assert.equal(select("A", "deleted"), null);
  assert.equal(select(undefined, undefined, "B"), b);
  assert.equal(select(undefined, undefined, "deleted"), a);
  assert.match(creator, /projectId: projectParam[\s\S]*?useLocalSearchParams/);
  assert.match(creator, /\}, \[isLoggedIn,[^\]]*requestedProjectId[^\]]*\]\)/);
});

test("020 E content and fixed export controls share 16dp insets and 640dp inner limit", () => {
  const start = creator.indexOf("const videoContentLayout =");
  const end = creator.indexOf("const styles = StyleSheet.create(", start);
  assert.ok(start >= 0 && end > start);
  const styles = vm.runInNewContext(compile(creator.slice(start) + "\nstyles;"), {
    ...theme, StyleSheet: { create: values => values }, RECORDING_VIEW_WIDTH: 360
  });
  for (const width of [360, 412, 600, 750]) {
    const inner = [styles.content, styles.exportFooter].map(style => {
      assert.equal(style.alignSelf, "center");
      assert.equal(style.width, "100%");
      assert.ok(style.paddingHorizontal >= 16);
      return Math.min(style.maxWidth, width) - 2 * (style.paddingHorizontal + (style.borderWidth ?? 0));
    });
    assert.deepEqual(inner, [Math.min(width - 32, 640), Math.min(width - 32, 640)]);
  }
});

test("020 E long option values and enlarged fonts remain readable alongside navigable actions", () => {
  const row = creator.slice(creator.indexOf("function SummaryRow("), creator.indexOf("const styles = StyleSheet.create("));
  assert.ok(row.includes("styles.summaryRowStacked"));
  assert.ok(row.includes("fontScale * fontSizeScale"));
  assert.ok(row.includes("value.length"));
  assert.ok(row.includes("styles.summaryLabel, { color: palette.muted }"));
  assert.ok(row.includes("styles.summaryValue, { color: palette.text }"));
  assert.doesNotMatch(row, /numberOfLines|adjustsFontSizeToFit/);
  assert.match(creator, /summaryValue:\s*\{[^}]*fontSize: bodyFrameTypography.body,[^}]*fontWeight: "600"/);
  assert.match(creator, /summaryRow:\s*\{[^}]*minHeight: bodyFrameDesign.primaryButtonHeight/);
  assert.ok(row.includes('name="chevron-right"') && row.includes("disabled={disabled || !onPress}"));
});

test("020 E a failed guest quota read keeps the preview, offers retry and cannot start an export", async () => {
  const file = ts.createSourceFile("video.tsx", creator, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const calls = {};
  const visit = node => {
    if (ts.isVariableDeclaration(node) && ["loadActiveProject", "createVideo"].includes(node.name.getText(file))) {
      calls[node.name.getText(file)] = compile("(" + node.initializer.arguments[0].getText(file) + ")");
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  const b = { id: "B" };
  const state = {
    request: { current: 0 }, selected: null, usage: null, error: null, loading: false
  };
  let remaining = null;
  let libraryAvailable = true;
  const load = vm.runInNewContext(calls.loadActiveProject, {
    loadRequest: state.request,
    isLoggedIn: false, videoId: undefined, requestedProjectId: b.id, user: null,
    planEntitlements: { weeklyVideoExportLimit: 1, musicTrackLimit: 0 },
    getBodyProjects: async () => { if (!libraryAvailable) throw Error("read"); return [b]; },
    getLastActiveProjectId: async () => b.id, getPhotos: async () => [], ensurePhotoPreviews: photos => photos,
    getBodyMeasurements: async () => [], getBodyFrameVideoPhotos: () => [],
    getGuestWeeklyVideoExportUsage: async () => {
      if (remaining === null) throw Error("quota");
      return { remaining };
    },
    loadedVideoContext: { current: JSON.stringify([b.id, null]) },
    setIsLoading: value => { state.loading = value; }, setActiveProject: value => { state.selected = value; },
    setGuestUsage: value => { state.usage = value; }, setProjectLoadError: value => { state.error = value; },
    setMeasurements() {}, setMusicTracks() {}, setEditingVideo() {}, setAvailablePhotos() {},
    setMessage() {}, getUserFacingErrorMessage: (_, fallback) => fallback
  });
  await load();
  assert.equal(state.selected, b);
  assert.equal(state.usage, null);
  assert.equal(state.error, null);
  const disabled = creator.match(/const exportDisabled = [^;]+;/)?.[0];
  assert.ok(disabled && creator.includes("disabled={exportDisabled}"));
  assert.match(creator, /onPress=\{\(\) => void loadActiveProject\(\)\}[^]*?출력 횟수 다시 확인/);
  for (const value of [null, 0, 1]) {
    remaining = value;
    await load();
    assert.equal(state.loading, false);
    const context = {
      isLoggedIn: false, guestUsage: state.usage, activeProject: b,
      projectPhotos: [{}], isExporting: false, editingVideo: null, exportController: { current: null },
      planEntitlements: { canExportVideo: true }, videoLimitState: { allowed: true }
    };
    assert.equal(vm.runInNewContext(disabled + "\nexportDisabled;", context), value !== 1);
    assert.equal(vm.runInNewContext(disabled + "\nexportDisabled;", { ...context, isLoggedIn: true }), false);
    if (value === 1) continue;
    let notice = "";
    await vm.runInNewContext(calls.createVideo, { ...context, setMessage: text => { notice = text; } })();
    assert.match(notice, value === null ? /확인/ : /다음 주/);
  }
  libraryAvailable = false;
  await load();
  assert.equal(state.selected, null);
  assert.match(state.error, /불러오지 못했/);
  libraryAvailable = true;
  await load();
  assert.equal(state.error, null);
  assert.equal(state.selected, b);
});
