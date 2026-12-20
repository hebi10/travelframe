import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const read = path => fs.readFileSync(path, "utf8");
const load = file => {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(read(file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText, { exports });
  return exports;
};
const { PLAN_ENTITLEMENTS } = load("lib/plan-entitlements.ts");
const { getBodyFrameOutputQuality, DEFAULT_BODY_FRAME_VIDEO_OPTIONS,
  getBodyFrameVideoOutputSize } = load("lib/body-frame-video.ts");
for (const [tier, expected] of Object.entries({
  guest:720, free:720, ad_remove:720, pro:1080, plus:1080, expert:1080
})) {
  const canUse = PLAN_ENTITLEMENTS[tier].canUseAdvancedOutput;
  const setting = getBodyFrameOutputQuality(canUse);
  const creator = getBodyFrameOutputQuality(canUse, DEFAULT_BODY_FRAME_VIDEO_OPTIONS.quality);
  assert.equal(setting, expected, tier);
  assert.equal(creator, setting);
  assert.equal(getBodyFrameOutputQuality(canUse, 720), 720);
  assert.equal(getBodyFrameVideoOutputSize(DEFAULT_BODY_FRAME_VIDEO_OPTIONS.ratio, creator).width, setting);
}
const settings = read("features/settings/BodyFrameSettingsScreen.tsx");
assert.ok(settings.includes("getBodyFrameOutputQuality(planEntitlements.canUseAdvancedOutput)"));
assert.ok(settings.includes("DEFAULT_BODY_FRAME_VIDEO_OPTIONS.interval"));
assert.ok(!settings.includes('mark="1080p"'));
assert.ok(read("features/trip-clip/BodyFrameVideoScreen.tsx")
  .includes("getBodyFrameOutputQuality(planEntitlements.canUseAdvancedOutput, draftOptions.quality)"));
assert.ok(read("features/account/PlanScreen.tsx").includes("720p·1080p"));
console.log("ok - settings and new video output match all six tiers without overriding an explicit 720p choice");
