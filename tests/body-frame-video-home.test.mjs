import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const tabRoute = fs.readFileSync("app/(tabs)/trip-clip.tsx", "utf8");
const home = fs.readFileSync(
  "features/trip-clip/BodyFrameVideoHomeScreen.tsx",
  "utf8"
);
const library = fs.readFileSync(
  "features/trip-clip/BodyFrameVideoLibraryScreen.tsx",
  "utf8"
);
const creator = fs.readFileSync(
  "features/trip-clip/BodyFrameVideoScreen.tsx",
  "utf8"
);
const rootLayout = fs.readFileSync("app/_layout.tsx", "utf8");

assert.ok(
  tabRoute.includes("BodyFrameVideoHomeScreen"),
  "video tab should open the video home instead of the creator"
);

for (const token of [
  "변화 영상 만들기",
  "영상 만들기",
  "프로젝트",
  "저장한 영상",
  'router.push({ pathname: "/video-create", params: { projectId: target.id } })',
  'router.push("/video-library")',
  "getBodyProjects",
  "getMadeVideos"
]) {
  assert.ok(home.includes(token), `video home should contain ${token}`);
}

for (const removed of [
  "ImagePicker",
  "PaginatedPhotoGrid",
  "앱에 이미지 저장",
  "이미지 선택",
  "/legacy-studio"
]) {
  assert.equal(
    home.includes(removed),
    false,
    `video home should not expose photo-library content: ${removed}`
  );
}

for (const token of [
  "useSafeAreaInsets",
  "paddingTop: Math.max(insets.top + 12, 20)",
  "marginBottom: insets.bottom",
  "paddingBottom: 36",
  'accessibilityLabel="영상 화면으로 돌아가기"',
  "onPress={() => router.back()}",
  "영상 관리",
  "getMadeVideos",
  "deleteMadeVideo"
]) {
  assert.ok(library.includes(token), `video library should contain ${token}`);
}

for (const token of [
  "getGuestWeeklyVideoExportUsage",
  "recordGuestWeeklyVideoExport",
  'router.push("/video-library")',
  "비로그인 영상 출력"
]) {
  assert.ok(creator.includes(token), `video creator should contain ${token}`);
}

assert.equal(
  creator.includes('router.push("/legacy-studio")'),
  false,
  "Body Frame video creator should no longer open the photo-heavy legacy studio"
);

for (const route of ["video-create", "video-library"]) {
  assert.ok(
    rootLayout.includes(`<Stack.Screen name="${route}" options={{ headerShown: false }} />`),
    `${route} should use the in-screen Body Frame header`
  );
}

console.log("ok - video tab is focused on projects and saved videos with dedicated management");

const hero = home.slice(home.indexOf("styles.heroCard"), home.indexOf("{savedVideosSection}"));
assert.ok(hero.includes('accessibilityRole="progressbar"'));
assert.ok(hero.includes("activeProjectSummary.targetPhotoCount"));
assert.ok(hero.includes("styles.primaryButton") && hero.includes("styles.quotaText"));
assert.ok(hero.includes('router.push("/studio")'), "a missing project should offer creation");
assert.ok(!/empty-videos\.png|empty-project\.png|feature-video\.png/.test(home + library));
assert.ok(home.includes("weeklyVideoExportLimit).catch(() => null)"), "quota failures must not hide videos");
assert.ok(library.includes('<Feather name="film"'));

const ast = ts.createSourceFile("home.tsx", home, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const helper = home.slice(home.indexOf("const getProjectCover ="), home.indexOf("export default function"));
const getCover = vm.runInNewContext(ts.transpileModule(helper + "\ngetProjectCover;", {
  compilerOptions: { target: ts.ScriptTarget.ES2022 }
}).outputText, {
  getBodyProjectPhotos: (photos, id) => photos.filter(photo => photo.projectId === id)
});
const covers = [
  { id: "first", projectId: "A", sequence: 1 },
  { id: "current", projectId: "A", sequence: 2 },
  { id: "other", projectId: "B", sequence: 3 }
];
assert.equal(getCover({ id: "A", coverPhotoId: "first" }, covers), covers[0]);
assert.equal(getCover({ id: "A", coverPhotoId: "other" }, covers), covers[1]);
assert.equal(getCover({ id: "C" }, covers), null);

const callbacks = {};
const visit = node => {
  if (ts.isVariableDeclaration(node) && ["startVideo", "load"].includes(node.name.getText(ast))) {
    callbacks[node.name.getText(ast)] = node.initializer.arguments[0].getText(ast);
  }
  ts.forEachChild(node, visit);
};
visit(ast);
const compile = name => ts.transpileModule("(" + callbacks[name] + ")", {
  compilerOptions: { target: ts.ScriptTarget.ES2022 }
}).outputText;
const js = compile("startVideo");
for (const outcome of ["B", "A", "error"]) {
  const calls = [];
  const start = vm.runInNewContext(js, {
    activeProject: { id: "A" }, videoRequest: { current: null }, setMessage() {}, setOpeningVideo() {},
    setLastActiveProjectId: async id => {
      assert.equal(id, "B");
      if (outcome === "error") throw Error("write");
      return outcome;
    },
    router: { push: route => calls.push(route.params.projectId) }
  });
  await Promise.all([start({ id: "B" }), start({ id: "A" })]);
  assert.deepEqual(calls, outcome === "B" ? ["B"] : []);
}

let finishOld;
const old = new Promise(resolve => { finishOld = resolve; });
const projects = [old, [{ id: "B" }]];
const opened = [];
const videos = [];
const loadHome = vm.runInNewContext(compile("load"), {
  loadRequest: { current: 0 }, isLoggedIn: false, planEntitlements: { weeklyVideoExportLimit: 1 },
  getBodyProjects: async () => projects.shift(), getLastActiveProjectId: async () => null,
  getPhotos: async () => [], getMadeVideos: async () => ["saved"],
  getGuestWeeklyVideoExportUsage: async () => { throw Error("quota"); },
  selectActiveBodyProject: items => items[0], setVideos: items => videos.push(...items),
  setGuestUsage: usage => assert.equal(usage, null), setActiveProjectId: id => opened.push(id),
  setLoading() {}, setPhotos() {}, setProjects() {}, setMessage() {},
  setLoadFailed: value => assert.equal(value, false)
});
const oldLoad = loadHome();
await loadHome();
finishOld([{ id: "A" }]);
await oldLoad;
assert.deepEqual(opened, ["B"], "a late project read must not override a newer selection");
assert.deepEqual(videos, ["saved"], "saved videos remain available when a quota read fails");
