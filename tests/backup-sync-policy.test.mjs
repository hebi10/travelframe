import { readTripClipSource } from "./trip-clip-test-source.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";

import { readCameraSource } from "./camera-test-source.mjs";
import { readSettingsSource } from "./settings-test-source.mjs";
import { readStudioSource } from "./studio-test-source.mjs";

const authSource = fs.readFileSync("lib/auth-context.tsx", "utf8");
const backupSource = fs.readFileSync("lib/cloud-backup.ts", "utf8");
const settingsSource = readSettingsSource();
const cameraSource = readCameraSource();
const capturePreviewSource = fs.readFileSync("app/capture-preview.tsx", "utf8");
const editSource = fs.readFileSync("app/edit.tsx", "utf8");
const studioSource = readStudioSource();
const tripClipSource = readTripClipSource();
const userMusicSource = fs.readFileSync("lib/user-music.ts", "utf8");

for (const snippet of [
  "await ensureUserDocument(nextUser);",
  "getUserSubscriptionState(nextUser)",
  "setVerifiedSubscription(nextSubscriptionState.verifiedSubscription);",
  "setCachedSubscription(nextSubscriptionState.cachedSubscription);",
  "setSubscriptionStatus(nextSubscriptionState.subscriptionStatus);"
]) {
  assert.ok(authSource.includes(snippet), `login flow missing expected account-only step: ${snippet}`);
}

for (const forbidden of [
  "restoreCloudBackupToLocal(",
  "backupCurrentWorkspace("
]) {
  assert.ok(
    !authSource.includes(forbidden),
    `login flow must not automatically restore or back up workspace data: ${forbidden}`
  );
}

for (const snippet of [
  "getCloudBackupOverview",
  "restoreCloudBackupToLocal",
  "backupPhotoIfEnabled",
  "backupStatus",
  "sourceDeviceId",
  "lastBackedUpAt",
  "backupEnabledAt"
]) {
  assert.ok(backupSource.includes(snippet), `cloud backup policy missing: ${snippet}`);
}

for (const snippet of [
  "이 계정에 기존 백업 데이터가 있습니다. 현재 기기의 데이터를 백업하거나 기존 백업 데이터를 불러올 수 있습니다.",
  "현재 기기 데이터 백업",
  "클라우드 데이터 불러오기",
  "나중에 선택",
  "현재 기기의 데이터로 백업을 시작합니다. 기존 클라우드 백업과 중복될 수 있습니다. 계속하시겠습니까?",
  "기기 목록 ${localSummary.totalCount}건은 유지합니다.",
  "파일은 목록 복원 후 따로 내려받을 수 있습니다.",
  "백업 데이터 불러오기",
  "실패한 백업 다시 시도",
  "getCloudBackupOverview",
  "restoreCloudBackupToLocal"
]) {
  assert.ok(settingsSource.includes(snippet), `settings backup choice UI missing: ${snippet}`);
}

for (const [name, source] of [
  ["camera capture", cameraSource],
  ["capture preview", capturePreviewSource],
  ["edit", editSource],
  ["studio import", studioSource]
]) {
  assert.ok(source.includes("backupPhotoIfEnabled"), `${name} should auto-backup saved photos`);
  assert.ok(source.includes("recordBackupFailure"), `${name} should record failed auto-backups for retry`);
}

const tripClipImportStart = tripClipSource.indexOf("const pickPhotosFromPreview = async () => {");
const tripClipImportEnd = tripClipSource.indexOf("const handleAddUserMusic", tripClipImportStart);
assert.ok(tripClipImportStart >= 0 && tripClipImportEnd > tripClipImportStart, "trip clip image import flow should exist");
const tripClipImportSource = tripClipSource.slice(tripClipImportStart, tripClipImportEnd);

for (const snippet of [
  "backupPhotoIfEnabled",
  "recordBackupFailure",
  'kind: "photo"'
]) {
  assert.ok(
    tripClipImportSource.includes(snippet),
    `trip clip image import should auto-backup saved photos and queue failures: ${snippet}`
  );
}

// Restore merge and deletion safety execute against real storage modules in
// body-frame-storage-safety.test.mjs.

assert.ok(
  userMusicSource.includes("syncUserMusicTracks"),
  "music track sync should remain separate from photo/video backup policy"
);

console.log("ok - backup sync policy protects local data and gates cloud restore");
