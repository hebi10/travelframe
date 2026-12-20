import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source = fs.readFileSync("features/settings/BodyFrameSettingsScreen.tsx", "utf8");
const row = source.slice(source.indexOf("function BodyFrameSettingRow("), source.indexOf("function SettingOptionRow("));
const styleSource = source.slice(source.indexOf("const styles = StyleSheet.create("));
const palette = { text: "primary", muted: "secondary" };
const context = {
  StyleSheet: { create: styles => styles },
  React: { createElement: (type, props, ...children) => ({ type, props, children }) },
  View: "View", Text: "Text", Feather: "Feather", Pressable: "Pressable",
  bodyFrameTypography: { body: 14, caption: 12, rowTitle: 14 },
  bodyFrameDesign: { horizontalPadding: 16, listMaxWidth: 640, contentMaxWidth: 750 },
  bodyFrameAccent: "", bodyFrameSheetDesign: {}, settingRowIcons: {},
  useAppAppearance: () => ({ palette, fontSizeScale: context.appScale }),
  useWindowDimensions: () => ({ width: context.width, fontScale: context.systemScale })
};
const { render, styles } = vm.runInNewContext(ts.transpileModule(
  row + styleSource + "\n({ render: BodyFrameSettingRow, styles });",
  { compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 } }
).outputText, context);
const flatten = items => Object.assign({}, ...items.flat().filter(Boolean));
function renderRow(width, systemScale, appScale, props = {}) {
  Object.assign(context, { width, systemScale, appScale });
  const node = render({ label: "저장 방식", mark: "앱 보관함에만 저장", ...props });
  const [, copy, value] = node.children;
  const mark = value.children[0];
  return {
    row: flatten(node.props.style({ pressed: false })),
    label: flatten(copy.children[0].props.style),
    value: flatten(value.props.style),
    mark: flatten(mark.props.style),
    lines: mark.props.numberOfLines
  };
}

test("020 E settings emphasize stored values and distinguish navigation actions", () => {
  const item = renderRow(412, 1, 1);
  assert.equal(item.label.color, palette.muted);
  assert.equal(item.mark.color, palette.text);
  assert.equal(item.mark.fontSize, 14);
  assert.equal(item.mark.fontWeight, "600");
  const action = renderRow(412, 1, 1, { action: true, mark: "관리", onPress() {} });
  assert.equal(action.mark.color, palette.muted);
  assert.equal(action.mark.fontWeight, "500");
  const rows = source.match(/<BodyFrameSettingRow\b[\s\S]*?\/>/g);
  const actionRows = rows.filter(item => /mark=(?:"열기"|"다시 보기"|\{isLoggedIn \? "관리" : "플랜 보기"\})/.test(item));
  assert.equal(actionRows.length, 6);
  for (const row of rows) assert.equal(/\saction\s/.test(row), actionRows.includes(row));
  assert.equal((source.match(/<SettingsSectionBlock title=/g) ?? []).length, 8);
});

test("020 E existing and enlarged text has room to flow without truncating settings", () => {
  assert.equal(styles.content.alignSelf, "center");
  assert.equal(styles.content.paddingHorizontal, 16);
  assert.equal(styles.content.maxWidth - 2 * styles.content.paddingHorizontal, 640);
  assert.equal(renderRow(412, 1, 1).value.maxWidth, "46%");
  for (const [width, system, app] of [[360, 1, 1], [412, 1.3, 1], [600, 1, 1.3], [750, 1.5, 1]]) {
    const item = renderRow(width, system, app);
    assert.equal(item.row.flexWrap, "wrap");
    assert.equal(item.value.width, "100%");
    assert.equal(item.value.maxWidth, "100%");
    assert.equal(item.lines, undefined);
  }
});
