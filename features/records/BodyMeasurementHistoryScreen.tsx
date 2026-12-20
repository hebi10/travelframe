import { AppText as Text } from "@/components/app-text";
import {
  Feather } from "@expo/vector-icons";
import { router,
  type Href,
  useFocusEffect,
  useLocalSearchParams } from "expo-router";
import { useCallback,
  useMemo,
  useRef,
  useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BodyHealthConnectImportCard } from "@/components/body-health-connect-import-card";
import { BodyMeasurementSummaryCard } from "@/components/body-measurement-summary-card";
import { bodyFrameDesign, bodyFrameTypography, getBodyFrameControlColors } from "@/constants/app-theme";
import { type BodyMeasurementPeriod, isBodyMeasurementInPeriod } from "@/features/records/body-measurement-period";
import { BodyMeasurementEditorSheet } from "@/features/records/BodyMeasurementEditorSheet";
import {
  getBodyMeasurements,
  getBodyMeasurementSettings
} from "@/lib/body-measurement-library";
import {
  getBodyMeasurementMetricValue,
  getBodyMeasurementSeries,
  getBodyMeasurementSeriesSummary
} from "@/lib/body-measurement-series";
import { getBodyProjectById } from "@/lib/body-project-library";
import { useAppAppearance } from "@/lib/app-appearance";
import {
  bodyMeasurementMetricMeta,
  defaultBodyMeasurementSettings,
  type BodyMeasurementEntry,
  type BodyMeasurementMetric,
  type BodyMeasurementSettings
} from "@/types/body-measurement";
import type { BodyProject } from "@/types/body-project";

const formatDate = (value: string) =>
  new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "short",
    day: "numeric"
  }).format(new Date(value));

const PERIOD_OPTIONS: { value: BodyMeasurementPeriod; label: string }[] = [
  { value: "1m", label: "1개월" },
  { value: "3m", label: "3개월" },
  { value: "6m", label: "6개월" },
  { value: "all", label: "전체" }
];

const getEnabledMetrics = (settings: BodyMeasurementSettings) =>
  (Object.keys(bodyMeasurementMetricMeta) as BodyMeasurementMetric[]).filter(
    (metric) => settings.fields[metric]
  );

export default function BodyMeasurementHistoryScreen() {
  const { id, add } = useLocalSearchParams<{
    id?: string | string[];
    add?: string | string[];
  }>();
  const projectId = Array.isArray(id) ? id[0] : id;
  const addRequested = Array.isArray(add) ? add[0] : add;
  const insets = useSafeAreaInsets();
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const contentWidth = Math.min(windowWidth, bodyFrameDesign.contentMaxWidth) - bodyFrameDesign.horizontalPadding * 2;
  const { palette, fontSizeScale } = useAppAppearance();
  const textScale = fontScale * fontSizeScale;
  const stackReadings = contentWidth / textScale < 310;
  const { selected: accent, primaryText: accentText } = getBodyFrameControlColors(palette);
  const [project, setProject] = useState<BodyProject | null | undefined>(undefined);
  const [settings, setSettings] = useState<BodyMeasurementSettings>(
    defaultBodyMeasurementSettings
  );
  const [entries, setEntries] = useState<BodyMeasurementEntry[]>([]);
  const [selectedMetric, setSelectedMetric] =
    useState<BodyMeasurementMetric>("weight");
  const [selectedPeriod, setSelectedPeriod] = useState<BodyMeasurementPeriod>("all");
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<BodyMeasurementEntry | null>(
    null
  );
  const [newRecordedAt, setNewRecordedAt] = useState(() =>
    new Date().toISOString()
  );
  const handledAddRequestRef = useRef(false);

  const reload = useCallback(async () => {
    if (!projectId) {
      setProject(null);
      setEntries([]);
      return;
    }

    const [storedProject, storedSettings, storedEntries] = await Promise.all([
      getBodyProjectById(projectId),
      getBodyMeasurementSettings(projectId),
      getBodyMeasurements(projectId)
    ]);

    setProject(storedProject);
    setSettings(storedSettings);
    setEntries(storedEntries);

    const enabledMetrics = getEnabledMetrics(storedSettings);
    setSelectedMetric((current) =>
      enabledMetrics.includes(current)
        ? current
        : enabledMetrics.includes(storedSettings.primaryMetric)
          ? storedSettings.primaryMetric
          : enabledMetrics[0] ?? "weight"
    );

    if (
      addRequested === "1" &&
      storedSettings.enabled &&
      !storedProject?.archived &&
      !handledAddRequestRef.current
    ) {
      handledAddRequestRef.current = true;
      setEditingEntry(null);
      setNewRecordedAt(new Date().toISOString());
      setEditorOpen(true);
    }
  }, [addRequested, projectId]);

  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload])
  );

  const enabledMetrics = useMemo(() => getEnabledMetrics(settings), [settings]);
  const filteredEntries = useMemo(
    () => entries.filter((entry) => isBodyMeasurementInPeriod(entry.recordedAt, selectedPeriod)),
    [entries, selectedPeriod]
  );
  const series = useMemo(
    () => getBodyMeasurementSeries(filteredEntries, selectedMetric),
    [filteredEntries, selectedMetric]
  );
  const seriesSummary = useMemo(
    () => getBodyMeasurementSeriesSummary(series),
    [series]
  );
  const visibleEntries = useMemo(
    () =>
      [...filteredEntries]
        .filter(
          (entry) =>
            getBodyMeasurementMetricValue(entry, selectedMetric) !== undefined
        )
        .sort(
          (a, b) =>
            new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime()
        ),
    [filteredEntries, selectedMetric]
  );

  const openNewEntry = () => {
    if (project?.archived) return;
    setEditingEntry(null);
    setNewRecordedAt(new Date().toISOString());
    setEditorOpen(true);
  };

  const openEntry = (entry: BodyMeasurementEntry) => {
    if (project?.archived) return;
    setEditingEntry(entry);
    setNewRecordedAt(entry.recordedAt);
    setEditorOpen(true);
  };

  if (project === undefined) {
    return (
      <View style={[styles.centered, { backgroundColor: palette.background }]}>
        <ActivityIndicator color={palette.text} />
      </View>
    );
  }

  if (!project) {
    return (
      <View style={[styles.centered, { backgroundColor: palette.background }]}>
        <Text style={[styles.emptyTitle, { color: palette.text }]}>
          프로젝트를 찾을 수 없습니다.
        </Text>
        <Pressable
          accessibilityRole="button"
          style={[styles.secondaryButton, { borderColor: palette.controlBorder }]}
          onPress={() => router.replace("/studio")}
        >
          <Text style={[styles.secondaryButtonText, { color: palette.text }]}>
            기록으로 돌아가기
          </Text>
        </Pressable>
      </View>
    );
  }

  if (!settings.enabled || enabledMetrics.length === 0) {
    return (
      <View style={[styles.screen, { backgroundColor: palette.background }]}>
        <View
          style={[
            styles.centered,
            {
              paddingTop: Math.max(insets.top + 24, 32),
              paddingBottom: insets.bottom + 24
            }
          ]}
        >
          <Text style={[styles.emptyTitle, { color: palette.text }]}>
            수치 기록을 사용하지 않는 프로젝트입니다.
          </Text>
          <Text style={[styles.emptyDetail, { color: palette.muted }]}>
            프로젝트 설정에서 수치 기록을 켜면 몸무게 등 원하는 값을 기록할 수 있습니다.
          </Text>
          <Pressable
            accessibilityRole="button"
            style={[styles.secondaryButton, { borderColor: palette.controlBorder }]}
            onPress={() =>
              router.replace({
                pathname: "/project/[id]",
                params: { id: project.id }
              })
            }
          >
            <Text style={[styles.secondaryButtonText, { color: palette.text }]}>
              프로젝트로 돌아가기
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  const metricMeta = bodyMeasurementMetricMeta[selectedMetric];
  const { unit } = metricMeta;
  const firstValue = seriesSummary.first ? `${seriesSummary.first.value}${unit}` : "–";
  const currentValue = seriesSummary.latest ? `${seriesSummary.latest.value}${unit}` : "–";
  const delta = seriesSummary.change;
  const changeValue = delta === null ? "–" : `${delta > 0 ? "+" : ""}${delta}${unit}`;
  const wideStats = contentWidth / textScale >= 360 &&
    [firstValue, currentValue, changeValue].every((value) => value.length <= 7);
  const statProps = { wide: wideStats, textColor: palette.text, mutedColor: palette.muted };

  return (
    <View style={[styles.screen, { backgroundColor: palette.background }]}>
      <ScrollView
        style={{ marginTop: insets.top, marginBottom: insets.bottom }}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: Math.max(12, 20 - insets.top),
            paddingBottom: 36
          }
        ]}
      >
        <View style={styles.topBar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="프로젝트로 돌아가기"
            style={[styles.iconButton, { borderColor: palette.controlBorder }]}
            onPress={() => router.back()}
          >
            <Feather name="chevron-left" size={bodyFrameDesign.iconSize} color={palette.text} />
          </Pressable>
          <Text style={[styles.pageTitle, { color: palette.text }]}>
            수치 기록
          </Text>
          <Pressable
            accessibilityRole="button"
            style={[styles.addButton, { borderColor: palette.controlBorder }]}
            disabled={project.archived}
            onPress={openNewEntry}
          >
            <Text style={[styles.addButtonText, { color: palette.text }]}>추가</Text>
          </Pressable>
        </View>

        <View style={styles.projectHeader}>
          <Text style={[styles.projectName, { color: palette.text }]}>
            {project.name}
          </Text>
          <Text style={[styles.projectDetail, { color: palette.muted }]}>
            직접 입력한 수치는 프로젝트 백업 설정에 따라 클라우드에도 저장됩니다. Health Connect에서 가져온 수치는 이 기기에 저장됩니다.
          </Text>
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator
          accessibilityLabel="기록 지표 선택, 좌우로 이동"
          contentContainerStyle={styles.metricSelector}
        >
          {enabledMetrics.map((metric) => {
            const active = selectedMetric === metric;
            return (
              <Pressable
                key={metric}
                accessibilityRole="tab"
                accessibilityLabel={`${bodyMeasurementMetricMeta[metric].label} 기록 표시`}
                accessibilityState={{ selected: active }}
                style={styles.metricButton}
                onPress={() => setSelectedMetric(metric)}
              >
                <Text
                  style={[
                    styles.metricButtonText,
                    { color: active ? accent : palette.muted, fontWeight: active ? "700" : "500" }
                  ]}
                >
                  {bodyMeasurementMetricMeta[metric].label}
                </Text>
                {active ? <View style={[styles.metricMarker, { backgroundColor: accent }]} /> : null}
              </Pressable>
            );
          })}
        </ScrollView>

        <BodyMeasurementSummaryCard
          metric={selectedMetric}
          series={series}
          compact
          chartOnly
          onAddMeasurement={project.archived ? undefined : openNewEntry}
          headerContent={
            <>
              <View style={styles.periodSelector} accessibilityLabel="기록 기간">
                {PERIOD_OPTIONS.map((option) => {
                  const selected = selectedPeriod === option.value;
                  return (
                    <Pressable
                      key={option.value}
                      accessibilityRole="radio"
                      accessibilityLabel={`${option.label} 기간 기록 보기`}
                      accessibilityState={{ selected }}
                      onPress={() => setSelectedPeriod(option.value)}
                      style={[
                        styles.periodButton,
                        stackReadings && styles.periodButtonStacked,
                        {
                          borderColor: selected ? accent : palette.controlBorder,
                          backgroundColor: selected ? accent : palette.surface
                        }
                      ]}
                    >
                      <Text style={[styles.periodButtonText, { color: selected ? accentText : palette.text }]}>
                        {option.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {seriesSummary.latest ? (
                <View style={styles.chartReading}>
                  <Text
                    accessibilityLabel={`현재 ${metricMeta.label} ${currentValue}`}
                    style={[styles.overviewValueProminent, { color: palette.text }]}
                  >
                    {currentValue}
                  </Text>
                  {seriesSummary.count > 1 ? (
                    <Text style={[styles.changeText, { color: palette.muted }]}>
                      시작 대비 {changeValue}
                    </Text>
                  ) : null}
                </View>
              ) : null}
            </>
          }
        />

        {seriesSummary.count > 1 ? (
          <View
            style={[styles.overviewGrid, { borderColor: palette.line, backgroundColor: palette.surface }]}
            accessibilityLabel="선택한 지표의 기간별 요약"
          >
            <OverviewStat label="시작" value={firstValue} {...statProps} />
            <OverviewStat label="현재" value={currentValue} {...statProps} />
            <OverviewStat label="변화" value={changeValue} {...statProps} />
            <OverviewStat label="기록" value={`${seriesSummary.count}회`} {...statProps} />
          </View>
        ) : null}

        {visibleEntries.length > 0 ? (
          <View style={styles.historySection}>
            <View style={styles.sectionHeader}>
              <Text style={[styles.sectionTitle, { color: palette.text }]}>
                기록 목록
              </Text>
              <Text style={[styles.sectionCount, { color: palette.muted }]}>
                {visibleEntries.length}회
              </Text>
            </View>

            <View style={styles.historyList}>
              {visibleEntries.map((entry) => {
                const value = getBodyMeasurementMetricValue(
                  entry,
                  selectedMetric
                );
                return (
                  <View
                    key={entry.id}
                    style={[
                      styles.historyRow,
                      {
                        borderColor: palette.line,
                        backgroundColor: palette.surface
                      }
                    ]}
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${formatDate(entry.recordedAt)}, ${metricMeta.label} ${value}${metricMeta.unit}${project.archived ? "" : " 기록 수정"}`}
                      disabled={project.archived}
                      style={[styles.historyMain, stackReadings && styles.historyMainStacked]}
                      onPress={() => openEntry(entry)}
                    >
                      <View style={styles.historyCopy}>
                        <Text style={[styles.historyDate, { color: palette.text }]}>
                          {formatDate(entry.recordedAt)}
                        </Text>
                        <Text
                          style={[styles.historyMeta, { color: palette.muted }]}
                        >
                          {entry.sequence
                            ? "#" + entry.sequence + " 기록"
                            : "사진과 연결되지 않은 기록"}
                          {entry.note ? " · 메모 있음" : ""}
                          {entry.source === "health_connect"
                            ? " · Health Connect"
                            : ""}
                        </Text>
                      </View>
                      <View style={[styles.historyReading, stackReadings && styles.historyReadingStacked]}>
                        <Text style={[styles.historyValue, { color: palette.text }]}>
                          {value}
                        </Text>
                        <Text style={[styles.historyUnit, { color: palette.muted }]}>
                          {metricMeta.unit}
                        </Text>
                      </View>
                    </Pressable>

                    {entry.photoId ? (
                      <Pressable
                        accessibilityRole="button"
                        style={styles.photoButton}
                        onPress={() =>
                          router.push(("/photo/" + entry.photoId) as Href)
                        }
                      >
                        <Text
                          style={[
                            styles.photoButtonText,
                            { color: palette.muted }
                          ]}
                        >
                          사진
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                );
              })}
            </View>
          </View>
        ) : null}
        {!project.archived ? (
          <View style={styles.healthConnectSection}>
            <Text style={[styles.sectionTitle, { color: palette.text }]}>외부 데이터 가져오기</Text>
            <BodyHealthConnectImportCard
              projectId={project.id}
              settings={settings}
              onImported={() => void reload()}
            />
          </View>
        ) : null}
      </ScrollView>

      <BodyMeasurementEditorSheet
        visible={editorOpen && !project.archived}
        projectId={project.id}
        photoId={editingEntry?.photoId}
        sequence={editingEntry?.sequence}
        recordedAt={editingEntry?.recordedAt ?? newRecordedAt}
        settings={settings}
        entry={editingEntry}
        onClose={() => setEditorOpen(false)}
        onSaved={() => {
          setEditorOpen(false);
          void reload();
        }}
        onDeleted={() => {
          setEditorOpen(false);
          void reload();
        }}
      />
    </View>
  );
}

function OverviewStat({
  label,
  value,
  wide,
  textColor,
  mutedColor
}: {
  label: string;
  value: string;
  wide: boolean;
  textColor: string;
  mutedColor: string;
}) {
  return (
    <View accessible accessibilityLabel={`${label} ${value}`}
      style={[styles.overviewStat, wide && styles.overviewStatWide]}>
      <Text style={[styles.overviewLabel, { color: mutedColor }]}>{label}</Text>
      <Text style={[styles.overviewValue, { color: textColor }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1
  },
  content: {
    width: "100%",
    maxWidth: bodyFrameDesign.contentMaxWidth,
    alignSelf: "center",
    paddingHorizontal: bodyFrameDesign.horizontalPadding
  },
  centered: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    paddingHorizontal: 24
  },
  topBar: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8
  },
  iconButton: {
    width: bodyFrameDesign.primaryButtonHeight,
    height: bodyFrameDesign.primaryButtonHeight,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  pageTitle: {
    fontSize: bodyFrameTypography.sectionTitle,
    fontWeight: "600"
  },
  addButton: {
    minWidth: bodyFrameDesign.primaryButtonHeight,
    minHeight: bodyFrameDesign.primaryButtonHeight,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 10,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  addButtonText: {
    fontSize: bodyFrameTypography.button,
    fontWeight: "600"
  },
  projectHeader: {
    gap: 3,
    marginBottom: 6
  },
  projectName: {
    fontSize: bodyFrameTypography.projectTitle,
    fontWeight: "600"
  },
  projectDetail: {
    fontSize: bodyFrameTypography.caption,
    lineHeight: 17
  },
  metricSelector: {
    flexGrow: 1,
    paddingBottom: 8
  },
  metricButton: {
    flexGrow: 1,
    minHeight: bodyFrameDesign.primaryButtonHeight,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 10
  },
  metricMarker: {
    position: "absolute", bottom: 0, left: 0, right: 0, height: 2
  },
  metricButtonText: {
    fontSize: bodyFrameTypography.button
  },
  periodSelector: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginBottom: 8
  },
  periodButton: {
    flex: 1,
    minWidth: 0,
    minHeight: bodyFrameDesign.primaryButtonHeight,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  periodButtonStacked: { flexBasis: "45%" },
  periodButtonText: {
    fontSize: bodyFrameTypography.body,
    fontWeight: "600",
    textAlign: "center"
  },
  chartReading: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    gap: 8
  },
  overviewValueProminent: {
    fontSize: bodyFrameTypography.projectTitle,
    fontWeight: "700",
    fontVariant: ["tabular-nums"]
  },
  changeText: {
    fontSize: bodyFrameTypography.body,
    fontVariant: ["tabular-nums"]
  },
  overviewGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius,
    paddingHorizontal: 4,
    marginBottom: 16
  },
  overviewStat: {
    width: "48%",
    minWidth: 0,
    minHeight: 60,
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    paddingVertical: 6
  },
  overviewStatWide: {
    width: "24%"
  },
  overviewLabel: { fontSize: bodyFrameTypography.caption },
  overviewValue: {
    fontSize: bodyFrameTypography.body,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
    textAlign: "center"
  },
  historySection: {
    gap: 8
  },
  healthConnectSection: {
    gap: 12,
    marginTop: 20
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  sectionTitle: {
    fontSize: bodyFrameTypography.sectionTitle,
    fontWeight: "600"
  },
  sectionCount: {
    fontSize: bodyFrameTypography.caption
  },
  historyList: {
    gap: 8
  },
  historyRow: {
    minHeight: 68,
    flexDirection: "row",
    alignItems: "stretch",
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius,
    overflow: "hidden"
  },
  historyMain: {
    minHeight: 68,
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 10
  },
  historyMainStacked: { flexDirection: "column", alignItems: "stretch", gap: 6 },
  historyCopy: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    gap: 4
  },
  historyReading: {
    maxWidth: "48%",
    minWidth: 0,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "flex-end",
    gap: 3
  },
  historyReadingStacked: { maxWidth: "100%", justifyContent: "flex-start" },
  historyUnit: {
    fontSize: bodyFrameTypography.caption,
    fontWeight: "600"
  },
  historyDate: {
    fontSize: bodyFrameTypography.body,
    fontWeight: "600"
  },
  historyMeta: {
    fontSize: bodyFrameTypography.caption,
    lineHeight: 18
  },
  historyValue: {
    fontSize: bodyFrameTypography.sectionTitle,
    fontWeight: "600",
    fontVariant: ["tabular-nums"]
  },
  photoButton: {
    minWidth: 52,
    minHeight: bodyFrameDesign.primaryButtonHeight,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 10
  },
  photoButtonText: {
    fontSize: bodyFrameTypography.caption,
    fontWeight: "600"
  },
  emptyTitle: {
    fontSize: bodyFrameTypography.sectionTitle,
    fontWeight: "600",
    textAlign: "center"
  },
  emptyDetail: {
    fontSize: bodyFrameTypography.body,
    lineHeight: 20,
    textAlign: "center"
  },
  secondaryButton: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  secondaryButtonText: {
    fontSize: bodyFrameTypography.button,
    fontWeight: "600"
  }
});
