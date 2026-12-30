import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const read = path => fs.readFileSync(path, "utf8");
const modules = {};
const evaluate = (source, context = {}) => {
  const exports = {};
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  vm.runInNewContext(code, { exports, require: name => modules[name] ?? {}, ...context });
  return exports;
};

const policy = evaluate(read("lib/project-save-policy.ts"));
const appOnly = { app: true, device: false, cloud: false };
assert.equal(policy.PROJECT_SAVE_MODE_OPTIONS.find(item => item.value === "app_only")?.label, "앱에만 저장");
assert.equal(policy.isProjectSaveMode("app_only"), true);
assert.equal(policy.isProjectCloudSaveMode("app_only"), false);
assert.equal(policy.projectWantsCloudBackup({ saveMode: "app_only" }, true), false);

modules["@/constants/video"] = { VIDEO_QUALITY_OPTIONS: [] };
modules["@/constants/image"] = { IMAGE_QUALITY_OPTIONS: [] };
const camera = evaluate(read("lib/app-settings.ts"));
for (const legacyScope of ["app", "device", "cloud", "app_device", "app_cloud", "device_cloud", "all"]) {
  for (const cloudAllowed of [false, true]) {
    const targets = policy.getProjectSaveTargets({ projectMode: "app_only", legacyScope, cloudAllowed });
    assert.deepEqual({ ...targets }, appOnly);
    const scope = camera.createCameraSaveScope(targets);
    assert.equal(scope, "app");
    assert.deepEqual({ ...camera.getCameraSaveScopeTargets(scope) }, appOnly);
    assert.equal(policy.getCloudModePreservingAlbum({ saveMode: "app_only" }, legacyScope), "cloud");
  }
}

const memory = new Map();
const queued = [];
const user = { uid: "owner" };
const getAppSettings = async () => ({ cameraSaveScope: "all", cloudBackupEnabled: true });
const enqueueProjectCloudSync = async task => { queued.push(task); };
Object.assign(modules, {
  "@/lib/project-save-policy": policy,
  "@/lib/body-frame-normalization": { normalizeReferencePhotoMode: mode => mode },
  "@/lib/body-frame-stage2-utils": { sanitizeProjectPathSegment: id => id },
  "@/lib/local-storage": { localStorageAdapter: {
    getItem: async key => memory.get(key) ?? null,
    setItem: async (key, value) => { memory.set(key, value); }
  } },
  "@/lib/project-cloud-sync-queue": { enqueueProjectCloudSync, getProjectCloudSyncTasks: async () => queued },
  "@/lib/app-settings": { getAppSettings, isCloudBackupTargetEnabled: () => true },
  "@/lib/local-library-owner": { assertLocalLibraryOwner: async uid => assert.equal(uid, user.uid) },
  "@/lib/firebase": { firebaseAuth: { currentUser: user }, firebaseFunctions: {}, firestore: {}, firebaseStorage: {} }
});
const library = evaluate(read("lib/body-project-library.ts"));
modules["@/lib/body-project-library"] = library;
const project = await library.createBodyProject({ name: "개인 기록", saveMode: "app_only" });
const projectId = project.id;
const current = () => library.getBodyProjectById(projectId);
await library.mergeBodyProjectsFromBackup([{ ...project, saveMode: "local_cloud" }], async () => {});
assert.equal((await current()).saveMode, "app_only", "a previous backup must not overwrite the local choice");
const regular = await library.createBodyProject({ name: "기본 설정" });
assert.equal(regular.saveMode, "local_only");
assert.equal(policy.getProjectSaveTargets({ projectMode: regular.saveMode }).device, true);

const photo = { id: "photo", projectId };
const options = { user, subscription: {}, enabled: true };
Object.assign(modules, {
  "@/lib/photo-library": { getPhotos: async () => [photo] },
  "@/lib/cloud-backup-project-slots": {
    getSelectedCloudBackupProjectIds: async () => new Set([projectId]),
    getCloudBackupProjectSlots: async () => [{ projectId, slotNumber: 1, status: "active" }]
  },
  "@/lib/subscription": { isCreatorSubscriptionActive: () => true },
  "@/lib/storage-mode": { shouldUseCloudBackupForStorageMode: () => true },
  "@/lib/plan-entitlements": { getPlanEntitlements: () => ({ maxCloudBackupProjects: 1 }) },
  "firebase/firestore": {
    collection: (_db, ...path) => path.at(-1),
    doc: (_db, ...path) => path.join("/"),
    getDocs: async name => ({ docs: name === "photoBackups" ? [{ data: () => ({ projectId }) }] : [] }),
    getDoc: () => assert.fail("an app-only photo must not be sent for a metadata lookup"),
    setDoc: () => assert.fail("an app-only project must not be written to Firestore")
  }
});
const backup = evaluate(read("lib/cloud-backup.ts"));
assert.equal(await backup.backupPhoto({ ...options, photo }), null);
assert.equal(await backup.backupPhotoIfEnabled({ ...options, photo }), null);
assert.equal(await backup.backupProjectSupplementIfEnabled({ ...options, projectId }), false);
assert.equal(await backup.backupImageBundleWork({ ...options, work: { photoIds: [photo.id] } }), null);
assert.equal(await backup.backupMadeVideo({ ...options, video: { projectId } }), null);
await backup.backupPausedProjectMetadata(user, projectId);
await backup.backupProjectPhotoMetadata(user, photo);

const statuses = evaluate(read("lib/project-cloud-backup-status.ts"));
const status = (await statuses.getProjectCloudBackupStatuses({ user })).find(item => item.projectId === projectId);
assert.equal(status.slotStatus, "paused");
assert.equal(status.cloudPhotos, 1, "existing backup files remain visible");

modules["firebase/functions"] = { httpsCallable: (_functions, name) => async request => {
  assert.equal(name, "selectCloudBackupProject");
  assert.equal(request.projectId, projectId);
  return { data: { slot: { projectId } } };
} };
const slots = evaluate(read("lib/cloud-backup-project-slots.ts"));
await slots.selectCloudBackupProject({ user, projectId });
assert.equal((await current()).saveMode, "cloud");
assert.equal(queued.at(-1).kind, "initial");

const ui = read("features/account/CloudBackupProjectSlotsSection.tsx");
const callbacks = ui.slice(ui.indexOf("const stopProjectCloudBackup ="), ui.indexOf("const confirmUpload ="));
const account = evaluate(callbacks + "\nexport { stopProjectCloudBackup, resumeProjectCloudBackup };", {
  busyProjectId: null, setBusyProjectId: () => {}, onBackupChanged: null, reload: async () => {},
  setMessage: () => {}, getAppSettings, enqueueProjectCloudSync,
  getCloudModePreservingAlbum: policy.getCloudModePreservingAlbum,
  updateBodyProject: library.updateBodyProject
});
for (const [mode, resume] of [["app_only", "cloud"], ["local_only", "local_cloud"]]) {
  await library.updateBodyProject(projectId, { saveMode: mode });
  assert.equal((await current()).cloudResumeMode, undefined);
  await account.resumeProjectCloudBackup(await current());
  assert.equal((await current()).saveMode, resume);
  assert.equal(queued.at(-1).kind, "initial");
  await account.stopProjectCloudBackup(await current());
  const paused = await current();
  assert.equal(paused.saveMode, "local_only");
  assert.equal(paused.cloudResumeMode, resume);
  assert.equal(queued.at(-1).kind, "project-state");
  assert.deepEqual({ ...policy.getProjectSaveTargets({
    projectMode: paused.saveMode, cloudResumeMode: paused.cloudResumeMode
  }) }, { app: true, device: mode === "local_only", cloud: false });
  await account.resumeProjectCloudBackup(paused);
  assert.equal((await current()).saveMode, resume);
  assert.equal((await current()).cloudResumeMode, undefined);
}
await account.stopProjectCloudBackup(await current());
await library.updateBodyProject(projectId, { saveMode: "app_only" });
assert.equal((await current()).cloudResumeMode, undefined);
assert.equal((await current()).saveMode, "app_only");
console.log("ok - app-only captures stay private and explicit cloud changes preserve the album choice");
