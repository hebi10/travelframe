import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const files = [
  "features/settings/BodyFrameSettingsScreen.tsx",
  "features/records/BodyMeasurementHistoryScreen.tsx",
  "components/body-measurement-summary-card.tsx",
  "features/trip-clip/BodyFrameVideoHomeScreen.tsx",
  "features/records/BodyFrameRecordsScreen.tsx"
];
const [settings, metrics, chart, videos, records] = files.map(read);

test("Stage A four screens and optional chart layout parse without changing app flows", () => {
  for (let i = 0; i < files.length; i += 1) {
    const source = ts.createSourceFile(files[i], read(files[i]), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    assert.equal(source.parseDiagnostics.length, 0, files[i] + " must parse");
    assert.doesNotMatch(read(files[i]), /border(?:Top|Bottom|Left|Right)Width\s*:|shadowOpacity|shadowColor|elevation\s*:|LinearGradient/);
  }
});

test("Stage A settings keep grouped navigation and accessible full details with denser rows", () => {
  for (const section of ["촬영 설정", "데이터 관리", "계정 및 이용", "고객 지원", "촬영·저장 세부 설정", "화면", "정보 및 개인정보"]) {
    assert.ok(settings.includes('SectionBlock title="' + section + '"'));
  }
  assert.match(settings, /settingRow:\s*\{[^}]*minHeight:\s*48/);
  assert.match(settings, /settingRow:\s*\{[^}]*paddingVertical:\s*6/);
  assert.ok(settings.includes("showDetail && detail"));
  assert.ok(settings.includes("accessibilityHint={onPress ? detail : undefined}"));
  assert.ok(settings.includes("showDetail={!planEntitlements.canBackupToCloud}"));
  for (const token of ["saveAppSettings(", "setActiveSetting(\"fontStyle\")", "getPlanEntitlements", "router.push(\"/account\")"]) {
    assert.ok(settings.includes(token), token);
  }
});

test("Stage A measurements show recorded chart dates and retain data/filter/edit coverage", () => {
  assert.ok(metrics.includes("<BodyMeasurementSummaryCard"));
  assert.ok(metrics.includes("          compact\n"));
  assert.ok(chart.includes("compact && styles.compactCard"));
  assert.ok(chart.includes("formatRangeDate(summary.first.recordedAt)"));
  assert.ok(chart.includes("formatRangeDate(summary.latest.recordedAt)"));
  assert.match(metrics, /overviewStat:\s*\{[^}]*minHeight:\s*60/);
  assert.ok(metrics.includes('accessibilityLabel="기록 지표 선택, 좌우로 이동"'));
  for (const token of [
    "setSelectedMetric(metric)", "setSelectedPeriod(option.value)",
    "seriesSummary.first", "seriesSummary.latest", "seriesSummary.change", "seriesSummary.count",
    "BodyMeasurementEditorSheet", "BodyHealthConnectImportCard", "getBodyMeasurements("
  ]) assert.ok(metrics.includes(token), token);
});

test("Stage A video home prioritizes existing saves without breaking empty projects and video policies", () => {
  assert.ok(videos.includes("const savedVideosSection = ("));
  assert.ok(videos.indexOf("{savedVideosSection}") <
    videos.indexOf('>프로젝트</Text>'));
  assert.equal(videos.split("{savedVideosSection}").length, 2);
  assert.ok(videos.includes("아직 저장한 영상이 없습니다."));
  assert.ok(videos.includes("projects.length !== 1"));
  assert.ok(videos.includes("guestUsage.remaining"));
  assert.ok(videos.includes('router.push("/video-library")'));
  assert.ok(videos.includes("startVideo(project)"));
  assert.ok(videos.includes("getGuestWeeklyVideoExportUsage"));
  assert.ok(videos.includes("비로그인 사용자는 주 1회 출력"));
  assert.match(videos, /heroIllustrationFrame:\s*\{[^}]*height:\s*80/);
  assert.equal((videos.match(/<Text style=\{\[styles.emptyTitle/g) ?? []).length >= 1, true);
});

test("Stage A project cards increase photo/record prominence with original ownership and touch contracts", () => {
  assert.ok(records.includes("const coverWidth = fontScale >= 1.3"));
  assert.ok(records.includes("Math.min(120, Math.max(100, Math.round(projectCardWidth * 0.32)))"));
  assert.ok(records.includes("Math.min(144, Math.max(116, Math.round(projectCardWidth * 0.40)))"));
  assert.ok(records.includes("기록 {summary.photoCount} / {summary.targetPhotoCount}장"));
  assert.match(records, /progressTrack:\s*\{[^}]*height:\s*6/);
  for (const token of [
    "cover.previewUri ?? cover.uri", "accessibilityRole=\"progressbar\"",
    "width: projectCardWidth", "getBodyFrameProjectCreationLimitState",
    "archiveBodyProject(project.id, false)", "createOnly",
    "onCreateProject={handleCreateProject}", 'router.push({ pathname: "/camera", params: { captureProjectId: project.id } })'
  ]) assert.ok(records.includes(token), token);
});
