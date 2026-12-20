import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const storage = new Map();
const modules = { "@/lib/local-storage": { localStorageAdapter: {
  getItem: async key => storage.get(key), setItem: async (key, value) => storage.set(key, value),
  removeItem: async key => storage.delete(key)
} } };
for (const name of ["photo-edit-draft", "photo-edit-session"]) {
  const code = ts.transpileModule(fs.readFileSync("lib/" + name + ".ts", "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require: key => modules[key] });
  modules["@/lib/" + name] = exports;
}
const { getEditDraft } = modules["@/lib/photo-edit-draft"];
const { saveSessionDraft, discardSessionDraft, hasPhotoEdits } = modules["@/lib/photo-edit-session"];
const source = { uri: "file:///a.jpg", sourcePhotoId: "a" };
const other = { uri: "file:///b.jpg", sourcePhotoId: "b" };
const initial = { ratioLabel: "Original", translateX: 0, translateY: 0, scale: 1, rotation: 0 };
const changed = { ...initial, ratioLabel: "4:5", scale: 2 };
assert.equal(hasPhotoEdits({ ...initial, frameHeight: 320 }), false, "layout changes do not create drafts");
assert.equal(hasPhotoEdits(changed), true);
await saveSessionDraft(source, changed, "ready");
await saveSessionDraft(source, { ...initial, scale: 1.25 }, "loading");
await saveSessionDraft(source, initial, "prompt");
await saveSessionDraft(source, { ...initial, scale: 1.25 }, "prompt");
assert.equal((await getEditDraft()).transform.scale, 2, "waiting at the resume prompt must retain the old transform");
assert.equal(await saveSessionDraft(other, changed, "ready"), "conflict");
await discardSessionDraft(other);
assert.equal((await getEditDraft()).sourcePhotoId, "a", "saving a different photo must not discard pending work");
await Promise.all([saveSessionDraft(source, { ...initial, scale: 3 }, "ready"), discardSessionDraft(source)]);
assert.equal(await getEditDraft(), null, "in-flight autosave cannot recreate a discarded draft");

const edit = fs.readFileSync("app/edit.tsx", "utf8");
const save = edit.slice(edit.indexOf("  const confirmSaveEdit ="), edit.indexOf("  return (\n    <View style={styles.screen}>"));
const js = ts.transpileModule(save, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
let choices = [];
let mode;
vm.runInNewContext(js + ";confirmSaveEdit();", {
  sourcePhoto: { id: "a", projectId: "p" }, canOverwriteSource: false,
  Alert: { alert: (_title, _body, actions) => { choices = actions; } },
  executeSaveEdit: value => { mode = value; }
});
assert.equal(mode, undefined, "project save requires explicit confirmation");
choices.find(action => action.style === "cancel").onPress?.();
assert.equal(mode, undefined);
choices.find(action => action.style === "destructive").onPress();
assert.equal(mode, "overwrite");
console.log("ok - photo drafts survive pending decisions and project overwrite requires confirmation");
