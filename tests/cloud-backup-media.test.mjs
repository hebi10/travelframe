import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const user = { uid: "owner" };
const auth = { currentUser: user };
const remote = "https://firebasestorage.googleapis.com/v0/b/example/o/users%2Fowner%2Fbackups%2F";
const photo = (id, projectId) => ({ id, projectId, uri: remote + id, localFileStatus: "cloud_only" });
const photos = [
  photo("one", "a"), photo("two", "b"),
  { id: "exists", projectId: "a", uri: "file:///saved", localFileStatus: "available" },
  { id: "gone", projectId: "a", uri: "file:///missing", localFileStatus: "available" }
];
const videos = [{ ...photo("video", "a"), photoIds: ["one"] }];
const works = [{ id: "work", imageUris: [remote + "work"], photoIds: ["two"] }];
const online = {
  photoBackups: [...photos, photo("not-listed", "a")],
  videos, imageWorks: works
};
const downloaded = [];
let fail = true;
const restore = async item => {
  if (fail && item.id === "video") throw new Error("offline");
  downloaded.push(item.id);
  Object.assign(item, { localFileStatus: "available", uri: "file:///saved" });
  return item;
};
const deps = {
  "@/lib/firebase": { firebaseAuth: auth, firestore: {} },
  "@/lib/local-library-owner": { assertLocalLibraryOwner: async uid => assert.equal(uid, user.uid) },
  "@/lib/photo-library": { getPhotos: async () => photos, restorePhotoOriginalIfNeeded: restore },
  "@/lib/video-library": { getMadeVideos: async () => videos, restoreMadeVideoIfNeeded: restore },
  "@/lib/work-library": {
    getImageBundleWorks: async () => works, restoreImageBundleWorkIfNeeded: async item => {
      downloaded.push(item.id);
      item.imageUris = ["file:///saved"];
      return item;
    }
  },
  "expo-file-system/legacy": {
    getInfoAsync: async uri => ({ exists: uri === "file:///saved", isDirectory: false, size: 12 })
  },
  "firebase/firestore": {
    collection: (_db, ...path) => path.at(-1),
    getDocsFromServer: async name => ({
      docs: online[name].map(data => ({ id: data.id, data: () => data }))
    })
  }
};
const api = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync("lib/cloud-backup-media.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText, { exports: api, require: name => {
  if (!deps[name]) throw new Error("unexpected dependency " + name);
  return deps[name];
} });
const pending = await api.pendingBackupMedia(user, "a");
assert.equal(pending.photos.length, 1);
assert.equal(pending.videos.length, 1);
assert.equal(pending.works.length, 0);
assert.deepEqual({ ...await api.checkBackupDeletion(user, "a") }, {
  photoCount: 3, videoCount: 1, imageBundleCount: 0
}, "online-only records, missing device files and records absent from the local list must be counted");
const attempted = await api.downloadBackupMedia(user, pending, new AbortController().signal);
assert.equal(attempted.saved, 1);
assert.equal(attempted.failed, 1);
assert.deepEqual(downloaded, ["one"]);
fail = false;
const retry = await api.pendingBackupMedia(user, "a");
assert.equal(retry.photos.length, 0);
assert.equal((await api.downloadBackupMedia(user, retry, new AbortController().signal)).saved, 1);
assert.deepEqual(downloaded, ["one", "video"]);
const other = await api.pendingBackupMedia(user, "b");
assert.equal(other.works.length, 1, "legacy work follows the source photos' project");
const cancel = new AbortController();
cancel.abort();
assert.equal((await api.downloadBackupMedia(user, other, cancel.signal)).saved, 0);
auth.currentUser = { uid: "changed" };
await assert.rejects(api.downloadBackupMedia(user, other, new AbortController().signal), /계정/);
await assert.rejects(api.checkBackupDeletion(user), /계정/);
assert.deepEqual(downloaded, ["one", "video"]);
console.log("ok - cloud file download is opt-in, scoped, cancellable and retries only missing copies");
