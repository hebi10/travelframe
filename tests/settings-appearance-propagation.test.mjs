import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";

const appAppearance = readFileSync("lib/app-appearance.ts", "utf8");
const appTheme = readFileSync("constants/app-theme.ts", "utf8");
const settingsScreen = readFileSync("features/settings/SettingsScreen.tsx", "utf8");
const accountScreen = [
  readFileSync("features/account/AccountScreen.tsx", "utf8"),
  readFileSync("features/account/account-screen.styles.ts", "utf8")
].join("\n");
const tabsLayout = readFileSync("app/(tabs)/_layout.tsx", "utf8");
const screenShell = readFileSync("components/screen-shell.tsx", "utf8");
const actionRow = readFileSync("components/action-row.tsx", "utf8");
const sectionBlock = readFileSync("components/section-block.tsx", "utf8");

assert.ok(
  appAppearance.includes("subscribeAppSettings"),
  "appearance hook should subscribe to saved setting changes"
);
assert.ok(
  appAppearance.includes("let cachedAppSettings: AppSettings = defaultAppSettings") &&
    appAppearance.includes("useState<AppSettings>(cachedAppSettings)") &&
    appAppearance.includes("cachedAppSettings = storedSettings") &&
    appAppearance.includes("cachedAppSettings = nextSettings"),
  "appearance hook should reuse the last loaded settings when new screens mount"
);
assert.ok(
  appAppearance.includes("emphasisWeight"),
  "appearance hook should expose font style weight"
);
for (const darkColor of [
  'background: "#0E0E10"',
  'chrome: "#0E0E10"',
  'surface: "#1A1A1E"',
  'surfaceStrong: "#292D31"',
  'text: "#F5F5F7"',
  'muted: "#B0B0BA"',
  'faint: "#9494A0"',
  'line: "#2C2C34"',
  'inverse: "#111114"',
  'ink: "#F5F5F7"'
]) {
  assert.ok(appTheme.includes(darkColor), `Body Frame dark palette should include ${darkColor}`);
}
assert.ok(
  appAppearance.includes("bodyFrameDarkColors"),
  "appearance hook should consume shared Body Frame dark tokens"
);
assert.ok(
  tabsLayout.includes("backgroundColor: palette.chrome"),
  "bottom tabs should use the chrome background color"
);
assert.ok(
  settingsScreen.includes("subscribeAppSettings") &&
    settingsScreen.includes("setSettings(nextSettings)"),
  "settings screen should react to global setting changes"
);
assert.ok(
  settingsScreen.includes("activeMarkFill=\"transparent\""),
  "theme mode modal should not draw a filled mode selection background"
);
assert.ok(
  accountScreen.includes("backgroundColor: isDark ? palette.surfaceStrong : palette.text") &&
    accountScreen.includes("backgroundColor: palette.surfaceStrong") &&
    accountScreen.includes("color: isDark ? palette.text : palette.inverse"),
  "account active controls should keep visible dark-mode contrast without white fills"
);
assert.ok(
  tabsLayout.includes("fontSizeScale") &&
    tabsLayout.includes("layoutScale") &&
    tabsLayout.includes("getResolvedFontStyle(settings.fontStyle, fontsReady, emphasisWeight)") &&
    tabsLayout.includes("...tabFontStyle"),
  "bottom tabs should apply font size, selected font family, and layout settings"
);
assert.ok(
  screenShell.includes("getTitleStyle(settings.fontStyle, fontSizeScale, fontFamily)"),
  "screen shell should apply selected font family and font size to page titles"
);
assert.ok(
  actionRow.includes('from "@/components/app-text"') &&
    actionRow.includes("bodyFrameTypography") &&
    actionRow.includes("layoutScale") &&
    !actionRow.includes("fontSizeScale"),
  "action rows should use AppText for one font-scale pass while retaining layout settings"
);
assert.ok(
  sectionBlock.includes('from "@/components/app-text"') &&
    sectionBlock.includes("bodyFrameTypography.sectionTitle") &&
    sectionBlock.includes("layoutScale") &&
    !sectionBlock.includes("fontSizeScale"),
  "section headers should use AppText for one font-scale pass while retaining layout settings"
);

// Run the real settings persistence and the active settings screen's save callback.
// Only the native storage adapter is replaced with an in-memory implementation.
const stored = new Map();
const modules = new Map();
let rejectWrite = false;
const storage = {
  async getItem(key) { return stored.get(key) ?? null; },
  async setItem(key, value) {
    if (rejectWrite) throw new Error("storage unavailable");
    stored.set(key, value);
  }
};
function loadModule(relativePath) {
  if (modules.has(relativePath)) return modules.get(relativePath);
  const exports = {};
  modules.set(relativePath, exports);
  const js = ts.transpileModule(readFileSync(relativePath, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  vm.runInNewContext(js, {
    exports,
    require(name) {
      if (name === "@/lib/local-storage") return { localStorageAdapter: storage };
      if (name.startsWith("@/")) return loadModule(path.posix.normalize(`${name.slice(2)}.ts`));
      throw new Error(`Unexpected settings dependency: ${name}`);
    }
  }, { filename: relativePath });
  return exports;
}

const bodySettings = readFileSync("features/settings/BodyFrameSettingsScreen.tsx", "utf8");
const settingsRoute = readFileSync("app/(tabs)/settings.tsx", "utf8");
assert.ok(settingsRoute.includes("BodyFrameSettingsScreen"));
assert.ok(bodySettings.includes('activeSetting === "fontStyle"'));
assert.ok(bodySettings.includes("APP_FONT_OPTIONS.map((font)"));
assert.ok(bodySettings.includes("onPress={() => void updateSetting({ fontStyle: font.value })}"));

const parsed = ts.createSourceFile("BodyFrameSettingsScreen.tsx", bodySettings, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let callback;
const visit = node => {
  if (ts.isVariableDeclaration(node) && node.name.getText(parsed) === "updateSetting") {
    callback = node.initializer.getText(parsed);
  }
  ts.forEachChild(node, visit);
};
visit(parsed);
assert.ok(callback);
const settingsModel = loadModule("lib/app-settings.ts");
const notifications = [];
const unsubscribe = settingsModel.subscribeAppSettings(next => notifications.push(next.fontStyle));
const transitions = [];
const alerts = [];
const context = {
  settings: { ...settingsModel.defaultAppSettings, cameraFacing: "front" },
  saving: false,
  saveAppSettings: settingsModel.saveAppSettings,
  setSaving(value) { context.saving = value; transitions.push(value); },
  setActiveSetting(value) { context.closed = value === null; },
  Alert: { alert(...args) { alerts.push(args); } }
};
const updateSetting = vm.runInNewContext(ts.transpileModule(
  "(" + callback + ")",
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } }
).outputText, context);
for (const fontStyle of ["noto_sans_kr", "nanum_gothic", "gowun_dodum", "gugi", "black_han_sans"]) {
  context.closed = false;
  await updateSetting({ fontStyle });
  assert.equal(JSON.parse(stored.get("travel-frame.settings.v1")).fontStyle, fontStyle);
  const restored = await settingsModel.getAppSettings();
  assert.equal(restored.fontStyle, fontStyle);
  assert.equal(restored.cameraFacing, "front");
  assert.equal(notifications.at(-1), fontStyle);
  assert.equal(context.closed, true);
  assert.equal(context.saving, false);
  context.settings = restored;
}
assert.equal(notifications.length, 5);
assert.equal(transitions.length, 10);
const previous = stored.get("travel-frame.settings.v1");
rejectWrite = true;
context.closed = false;
await updateSetting({ fontStyle: "noto_sans_kr" });
assert.equal(stored.get("travel-frame.settings.v1"), previous);
assert.equal(notifications.length, 5);
assert.equal(context.closed, false);
assert.equal(context.saving, false);
assert.equal(alerts.length, 1);
unsubscribe();

console.log("ok - app appearance settings propagate to shared UI");
