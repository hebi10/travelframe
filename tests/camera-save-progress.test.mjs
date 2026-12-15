import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs.readFileSync("features/camera/CameraScreen.tsx", "utf8");
const start = source.indexOf("  const queueCapturedPhotoSave = useCallback(");
const end = source.indexOf("  const capturePhoto = async", start);
const code = ts.transpileModule(source.slice(start, end), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 }
}).outputText;
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function harness({ localFailure = false, deviceOnly = false, albumFailure = false } = {}) {
  const album = deferred();
  const backup = deferred();
  const events = [];
  let pending = 0;
  let stage = null;
  let recent = null;
  const retained = [];
  let commitCount = 0;
  const tail = { current: Promise.resolve() };
  const deps = {
    __DEV__: false,
    ownerRef: { current: "owner" },
    useCallback: (fn) => fn,
    setPendingPhotoSaveCount: (fn) => { pending = fn(pending); },
    setPhotoSaveStage: (value) => { stage = value; },
    getCameraSaveScopeTargets: () => ({ app: true, device: true, cloud: !deviceOnly }),
    requestPhotoSavePermission: async () => {},
    saveCapturedPhoto: async () => {
      if (localFailure) throw new Error("local failure");
      commitCount++;
      return { id: "photo", uri: "file://stored.jpg" };
    },
    retainFailedCapture: async (record) => { retained.push(record); },
    finishCaptureRecovery: async (id) => events.push("recovered:" + id),
    unlockCaptureRecovery: (id) => events.push("unlock:" + id),
    saveCapturedPhotoToDevice: async () => {
      await album.promise;
      if (albumFailure) throw new Error("album failure");
    },
    setRecentPhoto: (photo) => { recent = photo; },
    onPhotoSaved: () => {},
    getBodyCaptureContextState: async () => ({ enabled: false }),
    saveBodyCaptureContext: async () => {},
    backupPhotoIfEnabled: async () => { await backup.promise; },
    recordBackupFailure: async () => {},
    getUserFacingErrorMessage: (error) => error.message,
    isDeviceAlbumPermissionError: () => false,
    showDeviceAlbumPermissionPrompt: () => events.push("permission-error"),
    setErrorMessage: (message) => events.push(message),
    finishBodyFrameCameraCapture: () => events.push("release"),
    deleteLocalFile: async () => events.push("cleanup"),
    captureSaveQueueTailRef: tail
  };
  const queue = new Function(...Object.keys(deps), `${code}; return queueCapturedPhotoSave;`)(...Object.values(deps));
  const enqueue = (recoveryPhotoId) => queue({
    captureInput: { uri: "file://raw.jpg", createdAt: "2026-12-01T04:00:00.000Z", recoveryPhotoId },
    captureReservation: { reservationId: "r", projectId: "test-project", sequence: 2 },
    saveScope: "app_device", backupUser: { uid: "owner", private: "do not persist" }, projectName: "기록"
  });
  return { album, backup, events, tail, enqueue, retained,
    enableSave: () => { localFailure = false; },
    commits: () => commitCount, state: () => ({ pending, stage, recent }) };
}

const normal = harness();
normal.enqueue();
await flush();
assert.equal(normal.state().recent?.id, "photo", "local photo must be visible before a slow album save completes");
assert.equal(normal.state().stage, "device");
assert.equal(normal.state().pending, 1, "do not claim all targets completed while album is pending");
normal.album.resolve();
await flush();
assert.equal(normal.state().stage, "cloud");
normal.backup.resolve();
await normal.tail.current;
assert.equal(normal.state().pending, 0);
assert.equal(normal.state().stage, null);

const failed = harness({ localFailure: true });
failed.enqueue();
await failed.tail.current;
await flush();
assert.equal(failed.state().pending, 0);
assert.equal(failed.state().stage, null);
assert.ok(failed.events.includes("local failure"));
assert.ok(!failed.events.includes("cleanup"), "the screen must retain the raw capture after app processing fails");
assert.equal(failed.retained.length, 1);
assert.equal(failed.retained[0].projectId, "test-project");
assert.equal(failed.retained[0].ownerId, "owner");
assert.equal(failed.retained[0].saveScope, "app_device");
assert.equal(failed.retained[0].captureInput.createdAt, "2026-12-01T04:00:00.000Z");
assert.ok(!JSON.stringify(failed.retained[0]).includes("do not persist"));
failed.enqueue("retry-1");
await failed.tail.current;
assert.equal(failed.retained.length, 1, "another failed retry must reuse the pending capture");
assert.ok(failed.events.includes("unlock:retry-1"));
failed.enableSave();
failed.album.resolve();
failed.backup.resolve();
failed.enqueue("retry-1");
await failed.tail.current;
assert.equal(failed.commits(), 1);
assert.ok(failed.events.includes("recovered:retry-1"));

const onlyDevice = harness({ deviceOnly: true, albumFailure: true });
onlyDevice.enqueue();
await flush();
assert.equal(onlyDevice.state().stage, "device");
assert.equal(onlyDevice.state().recent?.id, "photo", "album-only legacy preference still saves to the required app library");
onlyDevice.album.resolve();
await onlyDevice.tail.current;
await flush();
assert.equal(onlyDevice.state().pending, 0);
assert.ok(onlyDevice.events.includes("album failure"));
assert.equal(onlyDevice.retained.length, 0, "album failure after app commit must never prompt a duplicate photo");
assert.ok(onlyDevice.events.includes("cleanup"));

const partial = harness({ albumFailure: true });
partial.enqueue();
partial.enqueue();
await flush();
assert.equal(partial.state().pending, 2, "queued captures must remain counted");
partial.album.resolve();
partial.backup.resolve();
await partial.tail.current;
await flush();
assert.equal(partial.state().pending, 0);
assert.equal(partial.state().recent?.id, "photo", "album failure must preserve the saved app photo");
assert.equal(partial.events.filter((event) => event === "album failure").length, 2);
console.log("ok - camera save progress reflects durable local, device and cloud completion");
