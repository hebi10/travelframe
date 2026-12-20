import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const componentSource = readFileSync("features/settings/settings-screen.components.tsx", "utf8");
const settingsSource = [
  readFileSync("features/settings/SettingsScreen.tsx", "utf8"),
  componentSource
].join("\n");

assert.ok(
  settingsSource.includes("getResolvedFontStyle"),
  "settings screen should reuse the shared font selection helper"
);
assert.ok(
  settingsSource.includes("fontFamilyPreview?: FontStyle"),
  "option buttons should accept a font family preview value"
);
assert.ok(
  settingsSource.includes("fontFamilyPreview ?? settings.fontStyle"),
  "option buttons should derive preview font family from the option value"
);
assert.ok(
  settingsSource.includes("const previewFontStyle = fontStylePreview ?? fontFamilyPreview;"),
  "option buttons should derive preview font weight from the preview font value"
);
assert.ok(
  settingsSource.includes("previewFontStyle ? getFontWeightForStyle(previewFontStyle) : emphasisWeight"),
  "font style modal should not reuse the currently selected font weight for every option"
);
assert.ok(
  settingsSource.includes("fontFamilyPreview={font.value}"),
  "font style modal should pass each option font family into its option button"
);
assert.ok(
  (settingsSource.match(/\.\.\.previewFont/g) ?? []).length === 2,
  "font style modal button label and detail text should render with the preview font family"
);

const fonts = {};
vm.runInNewContext(ts.transpileModule(readFileSync("lib/app-fonts.tsx", "utf8"), {
  compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX,
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022
  }
}).outputText, {
  exports: fonts,
  require(name) {
    if (name === "expo-font") return { useFonts: () => [true, null] };
    if (name === "react") return { createContext: () => ({}), useContext: () => true };
    if (name === "react/jsx-runtime") return { jsx: () => null, jsxs: () => null };
    if (name.startsWith("../assets/fonts/")) return name;
    throw new Error(`Unexpected font dependency: ${name}`);
  }
});

const appearanceSource = readFileSync("lib/app-appearance.ts", "utf8");
const appearanceAst = ts.createSourceFile("app-appearance.ts", appearanceSource, ts.ScriptTarget.Latest, true);
let weightSelector;
const visit = node => {
  if (ts.isVariableDeclaration(node) && node.name.getText(appearanceAst) === "getFontWeightForStyle") {
    weightSelector = node.initializer.getText(appearanceAst);
  }
  ts.forEachChild(node, visit);
};
visit(appearanceAst);
assert.ok(weightSelector);
const getFontWeightForStyle = vm.runInNewContext(ts.transpileModule(
  "(" + weightSelector + ")",
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } }
).outputText);

const state = { selected: "nanum_gothic", ready: true, appScale: 1.22 };
const flatten = value => Array.isArray(value)
  ? Object.assign({}, ...value.flat(Infinity).filter(Boolean))
  : value ?? {};
const context = {
  React: { createElement: (type, props, ...children) => ({ type, props, children }) },
  Pressable: "Pressable", Text: "Text", View: "View",
  useMemo: callback => callback(),
  useAppFontsReady: () => state.ready,
  useAppAppearance: () => ({
    settings: { fontStyle: state.selected },
    palette: {},
    fontSizeScale: state.appScale,
    layoutScale: 1,
    fontFamily: fonts.getFontFamilyForStyle(state.selected, state.ready),
    emphasisWeight: getFontWeightForStyle(state.selected)
  }),
  getFontSizeScale: size => size === "large" ? 1.22 : size === "small" ? 0.9 : 1,
  getFontWeightForStyle,
  getResolvedFontStyle: fonts.getResolvedFontStyle,
  createThemedStyles: (_palette, family) => ({
    border: {}, text: { fontFamily: family }, mutedText: { fontFamily: family },
    activeBorder: {}, optionMark: {}, optionMarkActiveOutline: {}, optionMarkActive: {}
  }),
  styles: { option: {}, optionActive: {}, disabledButton: {}, optionCopy: {},
    optionLabel: {}, optionDetail: {}, optionMark: {} },
  typography: { body: 14, small: 12 }
};
const component = componentSource.slice(componentSource.indexOf("export function OptionButton"))
  .replace(/^export /gm, "");
const renderOption = vm.runInNewContext(ts.transpileModule(
  component + "\nOptionButton;",
  { compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 } }
).outputText, context);
for (const option of fonts.APP_FONT_OPTIONS) {
  const result = renderOption({ label: option.label, detail: option.detail, active: false,
    fontFamilyPreview: option.value, fontSizePreview: "large", onPress() {} });
  const copy = result.children[0];
  const requestedWeight = getFontWeightForStyle(option.value);
  const expected = fonts.getResolvedFontStyle(option.value, true, requestedWeight);
  for (const node of copy.children) {
    const style = flatten(node.props.style);
    assert.equal(node.type, "Text", "preview must not apply the global font a second time");
    assert.equal(style.fontFamily, expected.fontFamily, option.value);
    assert.equal(style.fontWeight, expected.fontWeight, option.value);
  }
  assert.equal(flatten(copy.children[0].props.style).fontSize, Math.round(14 * 1.22));
  assert.equal(flatten(copy.children[1].props.style).fontSize, Math.round(12 * 1.22));
}
state.ready = false;
for (const option of fonts.APP_FONT_OPTIONS) {
  const loading = renderOption({ label: "preview", detail: "", active: false,
    fontFamilyPreview: option.value, onPress() {} });
  const loadingStyle = flatten(loading.children[0].children[0].props.style);
  assert.equal(loadingStyle.fontFamily, undefined);
  assert.equal(loadingStyle.fontWeight, option.value === "noto_sans_kr" ? "700" : "400");
}

console.log("ok - settings font style modal previews each option font family");
