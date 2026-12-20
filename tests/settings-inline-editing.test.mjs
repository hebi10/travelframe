import assert from "node:assert/strict";
import fs from "node:fs";

const primarySource = fs.readFileSync(
  "features/settings/BodyFrameSettingsScreen.tsx",
  "utf8"
);
const defaultsSource = fs.readFileSync(
  "features/settings/SettingsScreen.tsx",
  "utf8"
);
const shellSource = fs.readFileSync("components/screen-shell.tsx", "utf8");
const themeSource = fs.readFileSync("constants/app-theme.ts", "utf8");

for (const token of [
  "InlineSettingKey",
  "setActiveSetting(\"overlayOpacity\")",
  "setActiveSetting(\"cameraRatio\")",
  "setActiveSetting(\"storageMode\")",
  "setActiveSetting(\"themeMode\")",
  "setActiveSetting(\"fontStyle\")",
  "setActiveSetting(\"fontSize\")",
  "APP_FONT_OPTIONS",
  "saveAppSettings"
]) {
  assert.ok(
    primarySource.includes(token),
    `primary settings should edit inline via ${token}`
  );
}

for (const token of [
  "useSafeAreaInsets",
  "modalSafeStyle",
  "paddingTop: Math.max(insets.top + 14, 24)",
  "paddingBottom: Math.max(insets.bottom + 14, 24)",
  "style={[styles.modalBackdrop, modalSafeStyle]}"
]) {
  assert.ok(
    primarySource.includes(token),
    `primary settings modal should preserve safe area via ${token}`
  );
}

const advancedRouteCount = (
  primarySource.match(/pathname: "\/advanced-settings"/g) ?? []
).length;
assert.equal(
  advancedRouteCount,
  2,
  "only the two explicit detail rows should navigate to default settings"
);

for (const [label, destination, section] of [
  ["촬영 세부 설정", "/advanced-settings", 'initialSection: "camera"'],
  ["저장·백업 세부 설정", "/advanced-settings", 'initialSection: "backup"'],
  ["기본 사진 간격", "/video-create", 'initialOption: "interval"'],
  ["기본 화질", "/video-create", 'initialOption: "quality"'],
  ["플랜 및 Google Play 결제", "/account", 'initialSection: "billing"'],
  ["프로젝트 클라우드 백업", "/account", 'initialSection: "backup"']
]) {
  const row = primarySource.split('label="' + label + '"')[1]?.split("/>")[0];
  assert.ok(row?.includes(destination) && row.includes(section), label);
}
const videoSection = primarySource.split('title="영상 설정"')[1]?.split("</SettingsSectionBlock>")[0];
assert.ok(videoSection?.includes('label="기본 사진 간격"') && videoSection.includes('label="기본 화질"'));

for (const removedRow of [
  'label="화면 모드"',
  'label="폰트 스타일"',
  'label="폰트 크기"',
  'label="카메라 비율"',
  'label="저장 방식"'
]) {
  assert.equal(
    defaultsSource.includes(removedRow),
    false,
    `default settings should not duplicate primary row ${removedRow}`
  );
}

assert.ok(
  defaultsSource.includes('onBack={() => router.back()}') &&
    defaultsSource.includes('backLabel="설정"'),
  "default settings should expose a back action to the settings tab"
);

for (const token of [
  "onBack?: () => void",
  "backLabel?: string",
  'accessibilityRole="button"'
]) {
  assert.ok(
    shellSource.includes(token),
    `ScreenShell back control should contain ${token}`
  );
}

assert.ok(
  shellSource.includes("minHeight: bodyFrameDesign.minTouchSize") &&
    themeSource.includes("minTouchSize: 44"),
  "ScreenShell back control must use the shared 44dp minimum touch target"
);

console.log("ok - primary settings edit inline and default settings avoid duplicates");
