import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const script = ts.transpileModule(readFileSync("lib/trip-clip-export.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;

function exporter(sdk, { granted = true, save } = {}) {
  const writes = [];
  const media = {
    getPermissionsAsync: async () => ({ granted, canAskAgain: false }),
    getAlbumAsync: async () => ({ id: "album" }),
    createAssetAsync: async (uri) => writes.push(["expo", uri])
  };
  const dependencies = {
    "react-native": { Platform: { OS: "android", Version: sdk } },
    "expo-modules-core": { requireOptionalNativeModule: name => {
      assert.equal(name, "BodyFrameAlbum");
      return { saveAsync: async (uri, kind) => {
        writes.push([kind, uri]);
        return save ? save() : "content://media/external_primary/video/media/17";
      } };
    } },
    "expo-media-library": media,
    "expo-image-manipulator": {
      SaveFormat: { PNG: "png", JPEG: "jpeg" },
      manipulateAsync: async () => ({ uri: "file:///cache/converted.png" })
    },
    "@/lib/private-storage": { resolvePrivateMediaUri: async uri => uri },
    "@/lib/trip-clip-image-export": { getTripClipImageExportActions: () => [] },
    "@/lib/media-library-permissions": {
      getMediaLibraryAccessState: () => granted ? "full" : "denied",
      getMediaLibraryPermissionMessage: () => "앨범 권한이 필요합니다."
    },
    "./media-library-availability": { assertCanSaveToMediaLibrary: () => {} },
    "expo-file-system/legacy": {}, "expo-sharing": {}, "@/lib/image-backup-utils": {}
  };
  const exports = {};
  vm.runInNewContext(script, { exports, Error, require: name => {
    assert.ok(name in dependencies, name);
    return dependencies[name];
  } });
  return { ...exports, writes };
}

const video = "file:///files/made-videos/example.mp4";
test("Android 10 publishes one copy and keeps the private URI, including a rendered photo", async () => {
  const api = exporter(29);
  assert.equal(await api.saveVideoToLibrary(video), video);
  assert.equal(await api.saveImageToLibrary("file:///files/original.jpg", "png"), "file:///cache/converted.png");
  assert.deepEqual(api.writes, [["video", video], ["photo", "file:///cache/converted.png"]]);
});

test("a denied permission prevents both Android 10 album writes", async () => {
  const api = exporter(29, { granted: false });
  await assert.rejects(api.saveVideoToLibrary(video), /권한/);
  await assert.rejects(api.saveImageToLibrary("file:///files/test.jpg"), /권한/);
  assert.deepEqual(api.writes, []);
});

test("native errors and invalid save receipts never report success or duplicate an export", async () => {
  for (const save of [() => { throw Error("Could not create album directory"); }, () => video]) {
    const api = exporter(29, { save });
    await assert.rejects(api.saveVideoToLibrary(video), /기기 앨범에 저장하지 못했습니다/);
    assert.deepEqual(api.writes, [["video", video]]);
  }
});

test("Android versions on either side of 10 keep their existing Expo album path", async () => {
  for (const sdk of [28, 30, 35]) {
    const api = exporter(sdk);
    assert.equal(await api.saveVideoToLibrary(video), video);
    assert.deepEqual(api.writes, [["expo", video]]);
  }
});
