import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const deps = {};
const load = (file) => {
  const source = fs.readFileSync("lib/" + file + ".ts", "utf8");
  const exports = {};
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText, { exports, require: (id) => {
    if (!(id in deps)) throw Error(id);
    return deps[id];
  } });
  return exports;
};
const user = { uid: "owner" };
const auth = { currentUser: user };
const saved = new Map();
const project = { id: "a", saveMode: "cloud" };
const selected = new Set(["a"]);
const deleted = new Set();
const remote = new Map();
const sent = [];
let reads = 0;
let afterRead;
const make = (id, attrs = {}) => ({
  id, projectId: "a", uri: "file:///" + id, sequence: 1, createdAt: "2026-12-01T00:00:00Z", ...attrs
});
const photos = [make("first")];
function record(photo) {
  return { localId: photo.id, projectId: photo.projectId, sequence: photo.sequence,
    storagePath: "path", backupStatus: "backed_up", sourceUpdatedAt: photo.updatedAt ?? photo.createdAt };
}
deps["@/lib/local-storage"] = { localStorageAdapter: {
  getItem: async key => saved.get(key), setItem: async (key, value) => saved.set(key, value)
} };
const queue = load("project-cloud-sync-queue");
Object.assign(deps, {
  "@/lib/project-cloud-sync-queue": queue,
  "@/lib/project-save-policy": load("project-save-policy"),
  "@/lib/body-project-backup": load("body-project-backup"),
  "@/lib/firebase": { firebaseAuth: auth, firestore: {} },
  "firebase/firestore": {
    collection: (_, ...path) => path, documentId: () => "id",
    where: (_, op, ids) => { assert.equal(op, "in"); assert.ok(ids.length <= 20); return ids; },
    query: (path, ids) => { assert.deepEqual(path, ["users", user.uid, "photoBackups"]); return ids; },
    getDocsFromServer: async ids => {
      reads++;
      afterRead?.();
      return { docs: ids.filter(id => remote.has(id)).map(id => ({ id, data: () => remote.get(id) })) };
    }
  },
  "@/lib/local-library-owner": { assertLocalLibraryOwner: async uid => assert.equal(uid, user.uid) },
  "@/lib/body-project-library": { getBodyProjects: async () => [project], getBodyProjectById: async () => project },
  "@/lib/plan-entitlements": { getPlanEntitlements: () => ({ maxCloudBackupProjects: 1 }) },
  "@/lib/backup-failure-queue": { getBackupFailures: async () => [], clearBackupFailure: async () => {} },
  "@/lib/subscription": { isCreatorSubscriptionActive: sub => sub.active },
  "@/lib/app-settings": { getAppSettings: async () => ({}), isCloudBackupTargetEnabled: () => true },
  "@/lib/cloud-backup-project-slots": { getSelectedCloudBackupProjectIds: async () => selected },
  "@/lib/photo-library": {
    getPhotos: async () => photos, getDeletedPhotoIds: async () => deleted,
    markPhotoVersionsBackedUp: async list => list.forEach(photo => { photo.backupStatus = "backed_up"; })
  },
  "@/lib/work-library": { getImageBundleWorks: async () => [] },
  "@/lib/video-library": { getMadeVideos: async () => [] },
  "@/lib/cloud-backup": {
    backupProjectSupplementIfEnabled: async () => true,
    backupPhotoIfEnabled: async ({ photo }) => {
      sent.push(photo.id);
      remote.set(photo.id, record(photo));
      photo.backupStatus = "backed_up";
      return true;
    }
  }
});
const sync = load("project-cloud-sync");
const args = { user, subscription: { active: true } };
const prepare = () => sync.prepareProjectCloudSync(args);
const flush = () => sync.flushProjectCloudSync(args);
await prepare();
await flush();
assert.deepEqual(sent, ["first"]);
delete photos[0].backupStatus;
photos.push(make("missing"), make("edit", { backupStatus: "pending", updatedAt: "2026-12-03T00:00:00Z" }),
  make("newer"), make("foreign"), make("deleted"), make("deleting"), make("cloud", {localFileStatus:"cloud_only"}),
  make("other", {projectId:"b"}), make("restored", {backupStatus:"restored"}));
remote.set("edit", record(make("edit")));
remote.set("newer", record(make("newer", { updatedAt: "2026-12-04T00:00:00Z" })));
remote.set("foreign", record(make("foreign", { projectId: "b" })));
deleted.add("deleted");
await queue.enqueueProjectCloudSync({projectId:"a", kind:"delete-photo", itemId:"deleting"});
await sync.prepareProjectCloudSync({ user, subscription: {active:false} });
project.saveMode = "local_only";
await prepare();
project.saveMode = "cloud";
selected.clear();
await prepare();
selected.add("a");
assert.equal(reads, 0, "expired, paused and unselected projects must not query photos");
afterRead = () => { auth.currentUser = { uid: "changed" }; };
await prepare();
assert.equal((await queue.getProjectCloudSyncTasks()).length, 1, "account changed mid-read");
auth.currentUser = user;
afterRead = () => { throw Error("offline"); };
await assert.rejects(prepare(), /offline/);
afterRead = null;
await prepare();
const tasks = () => queue.getProjectCloudSyncTasks().then(list => Array.from(list, t => t.itemId));
assert.deepEqual(await tasks(), ["deleting", "missing", "edit"]);
await prepare();
assert.deepEqual(await tasks(), ["deleting", "missing", "edit"]);
assert.equal(photos[0].backupStatus, "backed_up");
deps["@/lib/cloud-backup"].deleteProjectBackupItem = async () => deleted.add("deleting");
await flush();
await prepare();
await flush();
assert.deepEqual(sent, ["first", "missing", "edit"]);
assert.deepEqual(await tasks(), []);
console.log("ok - renewal reconciles missing and edited photos while preserving owner, selection and deletion boundaries");
