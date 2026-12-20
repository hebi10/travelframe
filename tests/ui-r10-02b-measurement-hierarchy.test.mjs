import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const history = readFileSync("features/records/BodyMeasurementHistoryScreen.tsx", "utf8");
const chart = readFileSync("components/body-measurement-summary-card.tsx", "utf8");

test("UI-R10-02B TSX parses and preserves measurement filters and persistence", () => {
  for (const [file, source] of [
    ["features/records/BodyMeasurementHistoryScreen.tsx", history],
    ["components/body-measurement-summary-card.tsx", chart]
  ]) {
    const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    assert.equal(parsed.parseDiagnostics.length, 0, file);
  }
  for (const token of [
    'useState<BodyMeasurementPeriod>("all")',
    'isBodyMeasurementInPeriod(entry.recordedAt, selectedPeriod)',
    "getBodyMeasurementSeries(filteredEntries, selectedMetric)",
    "getBodyMeasurementSeriesSummary(series)",
    "setSelectedPeriod(option.value)",
    "setSelectedMetric(metric)",
    "BodyMeasurementEditorSheet",
    "BodyHealthConnectImportCard",
    "onImported={() => void reload()}",
    "onDeleted"
  ]) assert.ok(history.includes(token), token);
});

test("UI-R10-02B puts current value and start delta before the chart and recent records", () => {
  const chartAt = history.indexOf("<BodyMeasurementSummaryCard");
  const top = history.indexOf("headerContent=", chartAt);
  const period = history.indexOf("styles.periodSelector", top);
  const latest = history.indexOf("styles.overviewValueProminent", period);
  const change = history.indexOf("시작 대비", latest);
  const start = history.indexOf("styles.overviewGrid", change);
  const listAt = history.indexOf("styles.historySection", start);
  assert.ok(chartAt >= 0 && top > chartAt && period > top && latest > period);
  assert.ok(change > latest && start > change && listAt > start);
  const labels = [...history.slice(start, listAt).matchAll(/label="(현재|변화|시작|기록)"/g)].map((m) => m[1]);
  assert.deepEqual(labels, ["시작", "현재", "변화", "기록"]);
  assert.ok(history.includes("chartOnly") && history.includes("seriesSummary.change"));
  assert.ok(history.includes('accessibilityRole="tab"') && history.includes("styles.metricMarker"));
  assert.ok(history.includes('accessibilityRole="radio"'));
  assert.ok(chart.includes("headerContent?: React.ReactNode"));
  assert.ok(chart.indexOf("{headerContent}") >= 0 && chart.indexOf("{headerContent}") < chart.indexOf("<Sparkline"));
  assert.ok(chart.includes("!chartOnly && summary.first") && chart.includes("!chartOnly && summary.latest"));
  assert.ok(chart.includes('name="bar-chart-2"'));
  assert.ok(!history.includes("empty-metrics.png"));
});

test("UI-R10-02B sparkline has numeric y-axis with unchanged data mapping and dates", () => {
  for (const token of [
    "CHART_HEIGHT = 92",
    "normalizeBodyMeasurementSparklinePoints",
    "getBodyMeasurementSeriesSummary(series)",
    "styles.chartRow",
    "styles.chartAxis",
    "axisLabelColor={palette.muted}",
    "axisLabels",
    "new Intl.NumberFormat",
    "styles.chartGuide",
    "chartOnly && styles.chartOnlyCard",
    "formatRangeDate(summary.first.recordedAt)",
    "formatRangeDate(summary.latest.recordedAt)",
    "시작 대비",
    'accessibilityRole="image"',
    "meta.unit"
  ]) assert.ok(chart.includes(token), token);
  assert.ok(chart.includes("series.length >= 2") && chart.includes("series.length === 1"));
  assert.doesNotMatch(chart, /react-native-svg|victory|react-native-chart/);
});

test("UI-R10-02B preserves color-neutral meaning and Android touch targets", () => {
  for (const src of [history, chart]) {
    assert.doesNotMatch(src, /border(?:Top|Right|Bottom|Left)Width\s*:/);
    assert.doesNotMatch(src, /shadowOpacity|shadowColor|elevation:\s*\d+|LinearGradient/);
  }
  assert.ok(history.includes('const wideStats = contentWidth / textScale >= 360'));
  assert.ok(history.includes('minHeight: bodyFrameDesign.primaryButtonHeight'));
});

test("020 D uses a single row at 412dp and reflows narrow, large type and long values", () => {
  const start = history.indexOf("const { unit } = metricMeta;");
  const end = history.indexOf("const statProps =", start);
  assert.ok(start >= 0 && end > start);
  const js = ts.transpileModule(history.slice(start, end) + "\n({wideStats, changeValue});", {
    compilerOptions: { target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const layout = (width, textScale, value = 70.5) => vm.runInNewContext(js, {
    contentWidth: width - 32, textScale,
    metricMeta: { unit: "kg" },
    seriesSummary: { first: { value: 71.5 }, latest: { value }, change: value - 71.5 }
  });
  assert.equal(layout(412, 1).wideStats, true);
  assert.equal(layout(412, 1).changeValue, "-1kg");
  assert.equal(layout(412, 1, 72.5).changeValue, "+1kg");
  assert.equal(layout(360, 1).wideStats, false);
  assert.equal(layout(412, 1.5).wideStats, false);
  assert.equal(layout(412, 1, 120.125).wideStats, false);
  assert.equal(layout(750, 1.5).wideStats, true);
});
