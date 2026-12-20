import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
const exports = {};
const read = path => fs.readFileSync(path, "utf8");
vm.runInNewContext(ts.transpileModule(read("lib/body-frame-record-list.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText, { exports });
const cards = [12, 2, 10].map((count, index) => ({
  project: {name: "촬영 " + count, updatedAt: "2026-11-0" + (index+1)},
  summary: {photoCount: count, targetPhotoCount: 10}
}));
const order = (filter, sort) => exports.visibleProjectCards(cards, filter, sort).map(card => card.summary.photoCount);
assert.deepEqual(order("all", "recent"), [10, 2, 12]);
assert.deepEqual(order("all", "name"), [2, 10, 12]);
assert.deepEqual(order("goal", "recent"), [10, 12]);
assert.deepEqual(order("progress", "name"), [2]);
assert.deepEqual(exports.visibleProjectCards([cards[0]], "progress", "name"), [cards[0]]);
assert.deepEqual(cards.map(card => card.summary.photoCount), [12,2,10]);
const picker = read("features/camera/BodyFrameProjectSwitcher.tsx");
assert.match(picker, /styles\.createFooter[^]*앱 보관함과 기기 앨범[^]*confirmLabel/);
assert.ok(read("features/camera/BodyFrameCameraScreen.tsx").includes('프로젝트 ${nextProjectSequence}번째 사진'));
const records = read("features/records/BodyFrameRecordsScreen.tsx");
assert.match(records, /contentWidth < 400 \|\| fontScale >= 1.3/);
assert.match(records, /cards.length > 1[^]*recordFilters.map/);
console.log("ok - project storage notice, cumulative count, goal filters, stable order and single-card fallback");
