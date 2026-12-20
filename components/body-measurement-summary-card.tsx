import { Feather } from "@expo/vector-icons";
import { AppText as Text } from "@/components/app-text";
import {
  useMemo,
  useState } from "react";
import { Pressable,
  StyleSheet,
  useWindowDimensions,
  View
} from "react-native";

import { bodyFrameDesign, bodyFrameTypography } from "@/constants/app-theme";
import {
  getBodyMeasurementSeriesSummary,
  normalizeBodyMeasurementSparklinePoints,
  type BodyMeasurementSeriesPoint
} from "@/lib/body-measurement-series";
import { useAppAppearance } from "@/lib/app-appearance";
import {
  bodyMeasurementMetricMeta,
  type BodyMeasurementMetric
} from "@/types/body-measurement";

const CHART_HEIGHT = 92;
const AXIS_LABEL_GAP = 4;
const POINT_SIZE = 6;
const LINE_HEIGHT = 2;

const formatRangeDate = (recordedAt: string) => {
  const date = new Date(recordedAt);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("ko-KR", {
        timeZone: "Asia/Seoul",
        month: "numeric",
        day: "numeric"
      }).format(date)
    : "";
};

function Sparkline({
  series,
  lineColor,
  mutedColor,
  axisLabelColor,
  metricLabel,
  unit,
  fontSizeScale
}: {
  series: BodyMeasurementSeriesPoint[];
  lineColor: string;
  mutedColor: string;
  axisLabelColor: string;
  metricLabel: string;
  unit: string;
  fontSizeScale: number;
}) {
  const [width, setWidth] = useState(0);
  const [axisLabelHeights, setAxisLabelHeights] = useState<number[]>([]);
  const [renderedChartHeight, setRenderedChartHeight] = useState(0);
  const { fontScale } = useWindowDimensions();
  const axisLabels = useMemo(() => {
    const values = series.map((point) => point.value);
    const minimum = Math.min(...values);
    const maximum = Math.max(...values);
    const formatter = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 2 });
    if (minimum === maximum) return [formatter.format(minimum)];
    return [maximum, (maximum + minimum) / 2, minimum].map((value) => formatter.format(value));
  }, [series]);
  // AppText rounds the in-app font size before Android applies the system scale.
  const estimatedLabelHeight = Math.ceil(
    Math.round(bodyFrameTypography.caption * fontSizeScale) * fontScale * 1.5
  );
  const axisSlotHeight = 2 * Math.ceil(Math.max(
    16,
    estimatedLabelHeight,
    ...axisLabels.map((_, index) => axisLabelHeights[index] ?? 0)
  ) / 2);
  const reservedChartHeight = Math.max(
    CHART_HEIGHT,
    axisSlotHeight * axisLabels.length +
      Math.max(0, axisLabels.length - 1) * AXIS_LABEL_GAP
  );
  const chartHeight = Math.max(reservedChartHeight, renderedChartHeight);
  const verticalPadding = axisSlotHeight / 2;
  const points = useMemo(
    () =>
      normalizeBodyMeasurementSparklinePoints({
        series,
        width,
        height: chartHeight,
        verticalPadding
      }),
    [series, width, chartHeight, verticalPadding]
  );

  return (
    <View
      style={[styles.chartRow, { minHeight: reservedChartHeight }]}
      accessible
      accessibilityRole="image"
      accessibilityLabel={`${metricLabel} 변화 그래프, 시작 ${series[0]?.value}${unit}, 최근 ${series[series.length - 1]?.value}${unit}, 총 ${series.length}회 기록`}
    >
      <View style={[styles.chartAxis, axisLabels.length === 1 && styles.constantAxis]} accessible={false}>
        {axisLabels.map((label, index) => (
          <View key={index} style={[styles.chartAxisSlot, { minHeight: axisSlotHeight }]}>
            <Text
              numberOfLines={1}
              onLayout={(event) => {
                const measuredHeight = event.nativeEvent.layout.height;
                if (!Number.isFinite(measuredHeight) || measuredHeight <= 0) return;
                setAxisLabelHeights((previous) => {
                  if (Math.abs((previous[index] ?? 0) - measuredHeight) < 0.5) return previous;
                  const next = previous.slice();
                  next[index] = measuredHeight;
                  return next;
                });
              }}
              style={[styles.chartAxisText, { color: axisLabelColor }]}
            >
              {label}
            </Text>
          </View>
        ))}
      </View>
      <View
        style={[styles.chart, { minHeight: reservedChartHeight }]}
        onLayout={(event) => {
          setWidth(event.nativeEvent.layout.width);
          setRenderedChartHeight(event.nativeEvent.layout.height);
        }}
      >
        <View style={[styles.chartGuide, { backgroundColor: mutedColor, top: chartHeight / 2 }]} />

      {points.slice(0, -1).map((point, index) => {
        const next = points[index + 1];
        const dx = next.x - point.x;
        const dy = next.y - point.y;
        const length = Math.sqrt(dx * dx + dy * dy);
        const angle = Math.atan2(dy, dx);

        return (
          <View
            key={`${point.id}-line`}
            style={[
              styles.chartLine,
              {
                left: (point.x + next.x) / 2 - length / 2,
                top: (point.y + next.y) / 2 - LINE_HEIGHT / 2,
                width: length,
                backgroundColor: lineColor,
                transform: [{ rotateZ: `${angle}rad` }]
              }
            ]}
          />
        );
      })}

      {points.map((point) => (
        <View
          key={point.id}
          style={[
            styles.chartPoint,
            {
              left: point.x - POINT_SIZE / 2,
              top: point.y - POINT_SIZE / 2,
              backgroundColor: lineColor
            }
          ]}
        />
      ))}
      </View>
    </View>
  );
}

export function BodyMeasurementSummaryCard({
  metric,
  series,
  onAddMeasurement,
  onOpenHistory,
  compact = false,
  chartOnly = false,
  headerContent
}: {
  metric: BodyMeasurementMetric;
  series: BodyMeasurementSeriesPoint[];
  onAddMeasurement?: () => void;
  onOpenHistory?: () => void;
  compact?: boolean;
  chartOnly?: boolean;
  headerContent?: React.ReactNode;
}) {
  const { palette, fontSizeScale } = useAppAppearance();
  const meta = bodyMeasurementMetricMeta[metric];
  const summary = getBodyMeasurementSeriesSummary(series);
  const currentValue = summary.latest?.value;
  const change = summary.change;
  const changeText =
    change === null
      ? null
      : `${change > 0 ? "+" : ""}${change}${meta.unit}`;
  const range = useMemo(() => {
    if (series.length < 2) return null;
    const values = series.map((point) => point.value);
    return { min: Math.min(...values), max: Math.max(...values) };
  }, [series]);

  return (
    <View
      style={[
        styles.card,
        compact && styles.compactCard,
        chartOnly && styles.chartOnlyCard,
        {
          borderColor: palette.line,
          backgroundColor: palette.surface
        }
      ]}
    >
      {headerContent}
      {!chartOnly ? (
      <View style={styles.header}>
        <View style={styles.headerCopy}>
          <Text style={[styles.label, { color: palette.muted }]}>
            {meta.label}
          </Text>
          <View style={styles.valueRow}>
            <Text style={[styles.value, { color: palette.text }]}>
              {currentValue === undefined
                ? "기록 없음"
                : `${currentValue}${meta.unit}`}
            </Text>
            {!compact && changeText ? (
              <Text style={[styles.change, { color: palette.muted }]}>
                시작 대비 {changeText}
              </Text>
            ) : null}
          </View>
          {compact && changeText ? (
            <Text style={[styles.compactChange, { color: palette.text }]}>
              시작 대비 {changeText}
            </Text>
          ) : null}
        </View>
        <View style={styles.headerActions}>
          <Text style={[styles.count, { color: palette.faint }]}>
            {summary.count}회
          </Text>
          {onOpenHistory ? (
            <Pressable
              accessibilityRole="button"
              style={[styles.historyButton, { borderColor: palette.line }]}
              onPress={onOpenHistory}
            >
              <Text style={[styles.historyButtonText, { color: palette.text }]}>
                전체 보기
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
      ) : null}

      {series.length >= 2 ? (
        <>
          {compact && !chartOnly && range ? (
            <View style={styles.chartContext}>
              <Text style={[styles.chartContextText, { color: palette.muted }]}>
                변화 추이 · {meta.unit}
              </Text>
              <Text style={[styles.chartContextText, { color: palette.muted }]}>
                최저 {range.min}{meta.unit} · 최고 {range.max}{meta.unit}
              </Text>
            </View>
          ) : null}
          <Sparkline
            series={series}
            lineColor={palette.text}
            mutedColor={palette.line}
            axisLabelColor={palette.muted}
            metricLabel={meta.label}
            unit={meta.unit}
            fontSizeScale={fontSizeScale}
          />
          <View style={styles.rangeRow}>
            <View style={styles.rangeEndpoint}>
              <Text style={[styles.rangeText, { color: palette.muted }]}>
                {summary.first
                  ? `시작 ${formatRangeDate(summary.first.recordedAt)}`
                  : "시작"}
              </Text>
              {compact && !chartOnly && summary.first ? (
                <Text style={[styles.rangeValue, { color: palette.text }]}>
                  {summary.first.value}{meta.unit}
                </Text>
              ) : null}
            </View>
            <View style={[styles.rangeEndpoint, styles.rangeEndpointEnd]}>
              <Text style={[styles.rangeText, { color: palette.muted }]}>
                {summary.latest
                  ? `최근 ${formatRangeDate(summary.latest.recordedAt)}`
                  : "최근"}
              </Text>
              {compact && !chartOnly && summary.latest ? (
                <Text style={[styles.rangeValue, { color: palette.text }]}>
                  {summary.latest.value}{meta.unit}
                </Text>
              ) : null}
            </View>
          </View>
        </>
      ) : series.length === 1 ? (
        <View style={styles.singleState}>
          <Text style={[styles.singleStateText, { color: palette.muted }]}>
            기록이 하나 더 쌓이면 변화 선이 표시됩니다.
          </Text>
        </View>
      ) : (
        <View style={styles.emptyState}>
          {chartOnly ? <Feather name="bar-chart-2" size={32} color={palette.muted} accessible={false} /> : null}
          <Text style={[styles.emptyText, { color: palette.muted }]}>
            아직 {meta.label} 기록이 없습니다.
          </Text>
          {onAddMeasurement ? (
            <Pressable
              accessibilityRole="button"
              style={[styles.addButton, { borderColor: palette.controlBorder }]}
              onPress={onAddMeasurement}
            >
              <Text style={[styles.addButtonText, { color: palette.text }]}>
                수치 기록 추가
              </Text>
            </Pressable>
          ) : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: 10,
    marginBottom: 16,
    padding: 14,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius
  },
  compactCard: {
    gap: 8,
    marginBottom: 8,
    padding: 12
  },
  chartOnlyCard: {
    gap: 6,
    paddingVertical: 10
  },
  header: {
    minHeight: bodyFrameDesign.minTouchSize,
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12
  },
  headerCopy: {
    flex: 1,
    gap: 4
  },
  label: {
    fontSize: bodyFrameTypography.caption,
    fontWeight: "600"
  },
  valueRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    gap: 8
  },
  value: {
    fontSize: bodyFrameTypography.metric,
    fontWeight: "600",
    fontVariant: ["tabular-nums"]
  },
  change: {
    fontSize: bodyFrameTypography.caption,
    fontVariant: ["tabular-nums"]
  },
  compactChange: {
    fontSize: bodyFrameTypography.body,
    fontWeight: "600",
    fontVariant: ["tabular-nums"]
  },
  chartContext: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 4
  },
  chartContextText: {
    fontSize: bodyFrameTypography.caption,
    fontVariant: ["tabular-nums"]
  },
  count: {
    fontSize: bodyFrameTypography.caption,
    fontVariant: ["tabular-nums"]
  },
  headerActions: {
    alignItems: "flex-end",
    gap: 6
  },
  historyButton: {
    minHeight: bodyFrameDesign.minTouchSize,
    justifyContent: "center",
    paddingHorizontal: 10,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  historyButtonText: {
    fontSize: bodyFrameTypography.caption,
    fontWeight: "600"
  },
  chartRow: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 8
  },
  constantAxis: { justifyContent: "center" },
  chartAxis: {
    minWidth: 40,
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: AXIS_LABEL_GAP
  },
  chartAxisSlot: {
    alignSelf: "stretch",
    alignItems: "flex-end",
    justifyContent: "center"
  },
  chartAxisText: {
    fontSize: bodyFrameTypography.caption,
    fontVariant: ["tabular-nums"]
  },
  chart: {
    position: "relative",
    flex: 1,
    minWidth: 0,
    overflow: "hidden"
  },
  chartGuide: {
    position: "absolute",
    left: 0,
    right: 0,
    height: 1,
    opacity: 0.65
  },
  chartLine: {
    position: "absolute",
    height: LINE_HEIGHT,
  },
  chartPoint: {
    position: "absolute",
    width: POINT_SIZE,
    height: POINT_SIZE,
    borderRadius: POINT_SIZE / 2
  },
  rangeRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 12
  },
  rangeEndpoint: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  rangeEndpointEnd: {
    alignItems: "flex-end"
  },
  rangeText: {
    fontSize: bodyFrameTypography.caption
  },
  rangeValue: {
    fontSize: bodyFrameTypography.body,
    fontWeight: "600",
    fontVariant: ["tabular-nums"]
  },
  singleState: {
    minHeight: 54,
    justifyContent: "center"
  },
  singleStateText: {
    fontSize: bodyFrameTypography.body,
    lineHeight: 20
  },
  emptyState: {
    gap: 10,
    paddingTop: 4
  },
  emptyText: {
    fontSize: bodyFrameTypography.body,
    lineHeight: 20
  },
  addButton: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  addButtonText: {
    fontSize: bodyFrameTypography.button,
    fontWeight: "600"
  }
});
