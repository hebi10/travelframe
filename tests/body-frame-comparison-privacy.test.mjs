import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source = fs.readFileSync("features/records/BodyFrameCompareScreen.tsx", "utf8");
const compile = (code, fileName) => ts.transpileModule(code, { fileName,
  compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
const policy = {};
vm.runInNewContext(compile(fs.readFileSync("lib/body-frame-comparison-export.ts", "utf8"), "policy.ts"), {exports:policy});
const before = { id:"one", createdAt:"12-01" };
const after = { id:"two", createdAt:"12-02" };
let state = { fields: policy.emptyComparisonFields(), action:null, writes:0 };
const context = {
  ...policy, comparison:{ before,after }, exportInProgress:{current:false},
  comparisonMetrics:[{ field:"weight",label:"weight",before:72,after:70 },
    {field:"bodyFat",label:"fat",before:20,after:19}],
  formatMetric:String, formatChange:() => "delta", formatDate:photo => photo.createdAt,
  styles:{}, View:"View", Text:"Text", Image:"Image",
  React: { createElement: (_, props, ...children) => children.flat(Infinity).join("") },
  setPreviewAction:action => { state.action=action; }, setFields:fields => { state.fields=fields; },
  setPreviewError:() => {}, setExportMessage:() => {}, setReadyImages:() => {},
  saveImageToLibrary:()=>{state.writes++;}, shareImage:()=>{state.writes++;}
};
const block = source.slice(source.indexOf("  const closePreview"),source.indexOf("  const exportComparison"));
vm.runInNewContext(compile(block+"\nglobalThis.controls={openPreview,closePreview,renderCanvas};","test.tsx"),context);
const canvas = (recording) => {
  context.fields = state.fields;
  return context.controls.renderCanvas(["one","two"], recording);
};
for (const action of ["save","share"]) {
  context.controls.openPreview(action);
  assert.equal(state.action, action);
  assert.equal(canvas(false), "");
  for (let flags=0; flags<8; flags++) {
    state.fields={ date:!!(flags&1), weight:!!(flags&2), bodyFat:!!(flags&4) };
    const output = canvas(true);
    assert.equal(output,canvas(false));
    assert.equal(output.includes("12-01"),state.fields.date);
    assert.equal(output.includes("72"),state.fields.weight);
    assert.equal(output.includes("19"),state.fields.bodyFat);
  }
  context.controls.closePreview();
  assert.equal(state.action,null);
  assert.equal(state.writes,0);
  assert.equal(canvas(true),"");
}
assert.ok(source.indexOf("styles.comparison,") < source.indexOf("{comparisonMetrics.map"));
assert.match(source,/onRequestClose=\{closePreview\}/);
assert.match(source,/previewAction !== action \|\| readyImages !== 3/);
assert.match(source,/onPress=\{\(\) => openPreview\(action\)\}/);
console.log("ok - all eight comparison metadata combinations match preview and JPEG. Cancel and reopen reset choices");
