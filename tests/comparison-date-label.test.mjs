import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const read = path => readFileSync(path, "utf8");
const compile = (source, context) => {
  const result = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    reportDiagnostics: true
  });
  assert.deepEqual(result.diagnostics, []);
  vm.runInNewContext(result.outputText, context);
  return context.exports;
};
const { getComparisonDateLabel, getComparisonDayGap } = compile(
  read("lib/comparison-date-label.ts"), { exports: {} }
);

test("comparison badges and day gaps use Korean calendar dates", () => {
  assert.equal(getComparisonDateLabel("2026-12-31T14:59:59Z"), "12.31");
  assert.equal(getComparisonDateLabel("2026-12-31T15:00:00Z"), "01.01");
  assert.equal(getComparisonDayGap("2026-11-29", "2026-12-30"), 31);
  assert.equal(getComparisonDayGap("2026-12-30", "2026-11-29"), 31);
  assert.equal(getComparisonDayGap("2026-12-31T14:59:59Z", "2026-12-31T15:00:00Z"), 1);
  assert.equal(getComparisonDayGap("2024-02-28", "2024-03-01"), 2);
  assert.equal(getComparisonDayGap("2026-11-29T23:58:00+09:00", "2026-11-29T00:01:00+09:00"), 0);
  assert.equal(getComparisonDateLabel("invalid"), "");
  assert.equal(getComparisonDayGap("invalid", "2026-11-29"), null);
  assert.equal(getComparisonDayGap("2026-11-29", ""), null);
});

const screen = read("features/records/BodyFrameCompareScreen.tsx");
test("capture confirmation requires a valid, distinct photo in the current project", () => {
  const model = compile(read("lib/body-frame-photo-compare.ts"), { exports: {} });
  const ast = ts.createSourceFile("compare.tsx", screen, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  assert.deepEqual(ast.parseDiagnostics, []);
  const declaration = ast.statements.find(node => ts.isFunctionDeclaration(node) &&
    node.name?.text === "getCapturedComparison");
  assert.ok(declaration);
  const { getCapturedComparison } = compile("export " + declaration.getText(ast), { exports: {}, ...model });
  const photo = (id, sequence, projectId = "p") =>
    ({ id, sequence, projectId, uri: "file:///" + id, createdAt: "2026-12-30" });
  const candidates = model.getBodyFrameComparisonCandidates([
    photo("last", 3), photo("new", 2), photo("first", 1), photo("other", 4, "q"),
    { ...photo("missing", 5), uri: "" }
  ], "p");
  const result = getCapturedComparison(candidates, "p", "new");
  assert.equal(result.before.id, "first");
  assert.equal(result.after.id, "new");
  for (const id of [undefined, "", "first", "other", "missing", ["new"]]) {
    assert.equal(getCapturedComparison(candidates, "p", id), null);
  }
  assert.equal(getCapturedComparison([], "p", "new"), null);
  assert.equal(getCapturedComparison(candidates, "", "new"), null);
  assert.equal(model.getBodyFrameComparisonPhotos(candidates, "p").after.id, "last");
});
