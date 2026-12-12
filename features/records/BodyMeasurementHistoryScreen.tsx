import { AppText as Text } from "@/components/app-text";
import { Image } from "@/components/private-media-image";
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

const formatSummaryDate = (value: string) =>
  new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    month: "numeric",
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
  const { width: windowWidth } = useWindowDimensions();
  const contentWidth = Math.min(windowWidth, bodyFrameDesign.contentMaxWidth) - bodyFrameDesign.horizontalPadding * 2;
  const wideStats = contentWidth >= 560;
  const { palette } = useAppAppearance();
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
          style={[styles.secondaryButton, { borderColor: palette.line }]}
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
            style={[styles.secondaryButton, { borderColor: palette.line }]}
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

  return (
    <View style={[styles.screen, { backgroundColor: palette.background }]}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: Math.max(insets.top + 12, 20),
            paddingBottom: insets.bottom + 36
          }
        ]}
      >
        <View style={styles.topBar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="프로젝트로 돌아가기"
            style={[styles.iconButton, { borderColor: palette.line }]}
            onPress={() => router.back()}
          >
            <Feather name="chevron-left" size={bodyFrameDesign.iconSize} color={palette.text} />
          </Pressable>
          <Text style={[styles.pageTitle, { color: palette.text }]}>
            수치 기록
          </Text>
          <Pressable
            accessibilityRole="button"
            style={[styles.addButton, { borderColor: palette.line }]}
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

        <Text style={[styles.filterLabel, { color: palette.muted }]}>기록 지표</Text>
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
                accessibilityRole="radio"
                accessibilityLabel={`${bodyMeasurementMetricMeta[metric].label} 기록 표시`}
                accessibilityState={{ selected: active }}
                style={[
                  styles.metricButton,
                  {
                    borderColor: active ? accent : palette.line,
                    backgroundColor: active ? accent : palette.surface
                  }
                ]}
                onPress={() => setSelectedMetric(metric)}
              >
                <Text
                  style={[
                    styles.metricButtonText,
                    { color: active ? accentText : palette.text }
                  ]}
                >
                  {bodyMeasurementMetricMeta[metric].label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        <Text style={[styles.filterLabel, { color: palette.muted }]}>조회 기간</Text>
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
                  {
                    borderColor: selected ? accent : palette.line,
                    backgroundColor: selected ? accent : palette.surface
                  }
                ]}
              >
                <Text numberOfLines={1} style={[styles.periodButtonText, { color: selected ? accentText : palette.text }]}>
                  {option.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.overviewGrid} accessibilityLabel="선택한 지표의 기간별 요약">
          <OverviewStat
            label="현재"
            value={
              seriesSummary.latest
                ? String(seriesSummary.latest.value) + metricMeta.unit
                : "-"
            }
            dateLabel={seriesSummary.latest ? formatSummaryDate(seriesSummary.latest.recordedAt) : undefined}
            prominent
            wide={wideStats}
            textColor={palette.text}
            mutedColor={palette.muted}
            borderColor={palette.line}
            backgroundColor={palette.surface}
          />
          <OverviewStat
            label="변화"
            value={
              seriesSummary.change === null
                ? "-"
                : (seriesSummary.change > 0 ? "+" : "") +
                  seriesSummary.change +
                  metricMeta.unit
            }
            dateLabel="시작 대비"
            prominent
            wide={wideStats}
            textColor={palette.text}
            mutedColor={palette.muted}
            borderColor={palette.line}
            backgroundColor={palette.surface}
          />
          <OverviewStat
            label="시작"
            value={
              seriesSummary.first
                ? String(seriesSummary.first.value) + metricMeta.unit
                : "-"
            }
            dateLabel={seriesSummary.first ? formatSummaryDate(seriesSummary.first.recordedAt) : undefined}
            wide={wideStats}
            textColor={palette.text}
            mutedColor={palette.muted}
            borderColor={palette.line}
            backgroundColor={palette.surface}
          />
          <OverviewStat
            label="기록"
            value={String(seriesSummary.count) + "회"}
            wide={wideStats}
            textColor={palette.text}
            mutedColor={palette.muted}
            borderColor={palette.line}
            backgroundColor={palette.surface}
          />
        </View>

        <BodyMeasurementSummaryCard
          metric={selectedMetric}
          series={series}
          compact
          chartOnly
          onAddMeasurement={openNewEntry}
        />

        <View style={styles.historySection}>
          <View style={styles.sectionHeader}>
            <Text style={[styles.sectionTitle, { color: palette.text }]}>
              기록 목록
            </Text>
            <Text style={[styles.sectionCount, { color: palette.muted }]}>
              {visibleEntries.length}회
            </Text>
          </View>

          {visibleEntries.length > 0 ? (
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
                      style={styles.historyMain}
                      onPress={() => openEntry(entry)}
                    >
                      <View style={styles.historyCopy}>
                        <Text style={[styles.historyDate, { color: palette.text }]}>
                          {formatDate(entry.recordedAt)}
                        </Text>
                        <Text
                          numberOfLines={2}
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
                      <View style={styles.historyReading}>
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
          ) : (
            <View
              style={[
                styles.emptyCard,
                { borderColor: palette.line, backgroundColor: palette.surface }
              ]}
            >
              <Image
                source={require("../../assets/ui/illustrations/empty-metrics.png")}
                style={styles.emptyIllustration}
                contentFit="contain"
                accessibilityLabel="수치 기록이 없는 상태"
              />
              <Text style={[styles.emptyDetail, { color: palette.muted }]}>
                아직 {metricMeta.label} 기록이 없습니다.
              </Text>
              <Pressable
                accessibilityRole="button"
                style={[styles.secondaryButton, { borderColor: palette.line }]}
                disabled={project.archived}
                onPress={openNewEntry}
              >
                <Text
                  style={[styles.secondaryButtonText, { color: palette.text }]}
                >
                  수치 기록 추가
                </Text>
              </Pressable>
            </View>
          )}
        </View>
        {!project.archived ? <View style={styles.healthConnectSection}>
          <Text style={[styles.sectionTitle, { color: palette.text }]}>외부 데이터 가져오기</Text>
        <BodyHealthConnectImportCard
          projectId={project.id}
          settings={settings}
          onImported={() => void reload()}
        />
        </View> : null}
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
  dateLabel,
  wide,
  prominent = false,
  textColor,
  mutedColor,
  borderColor,
  backgroundColor
}: {
  label: string;
  value: string;
  dateLabel?: string;
  wide: boolean;
  prominent?: boolean;
  textColor: string;
  mutedColor: string;
  borderColor: string;
  backgroundColor: string;
}) {
  if (!wide && !prominent) {
    return (
      <View accessible accessibilityLabel={[label, value, dateLabel].filter(Boolean).join(", ")}
        style={styles.secondaryStat}>
        <Text style={[styles.overviewLabel, { color: mutedColor }]}>
          {label} <Text style={{ color: textColor, fontWeight: "600" }}>{value}</Text>
          {dateLabel ? " · " + dateLabel : ""}
        </Text>
      </View>
    );
  }
  return (
    <View
      style={[
        styles.overviewStat,
        wide && styles.overviewStatWide,
        prominent && styles.overviewStatProminent,
        { borderColor, backgroundColor }
      ]}
    >
      <Text style={[styles.overviewLabel, { color: mutedColor }]}>{label}</Text>
      <Text style={[styles.overviewValue, prominent && styles.overviewValueProminent, { color: textColor }]}>{value}</Text>
      {dateLabel ? (
        <Text style={[styles.overviewDate, { color: mutedColor }]}>{dateLabel}</Text>
      ) : null}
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
    width: bodyFrameDesign.minTouchSize,
    height: bodyFrameDesign.minTouchSize,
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
    minWidth: bodyFrameDesign.minTouchSize,
    minHeight: bodyFrameDesign.minTouchSize,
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
  filterLabel: {
    fontSize: bodyFrameTypography.caption,
    fontWeight: "600",
    marginBottom: 4
  },
  metricSelector: {
    gap: 6,
    paddingBottom: 8
  },
  metricButton: {
    minHeight: bodyFrameDesign.minTouchSize,
    justifyContent: "center",
    paddingHorizontal: 14,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  metricButtonText: {
    fontSize: bodyFrameTypography.button,
    fontWeight: "600"
  },
  periodSelector: {
    flexDirection: "row",
    gap: 6,
    marginBottom: 8
  },
  periodButton: {
    flex: 1,
    minWidth: 0,
    minHeight: bodyFrameDesign.minTouchSize,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  periodButtonText: {
    fontSize: bodyFrameTypography.body,
    fontWeight: "600",
    textAlign: "center"
  },
  overviewGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    gap: 6,
    marginBottom: 8
  },
  secondaryStat: { flexGrow: 1, flexShrink: 1, minWidth: 0, paddingVertical: 4 },
  overviewStat: {
    width: "48%",
    minWidth: 0,
    minHeight: 60,
    justifyContent: "space-between",
    gap: 4,
    padding: 8,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius
  },
  overviewStatWide: {
    width: "24%"
  },
  overviewStatProminent: {
    minHeight: 74
  },
  overviewLabel: {
    fontSize: bodyFrameTypography.caption
  },
  overviewValue: {
    fontSize: bodyFrameTypography.sectionTitle,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
    flexShrink: 1
  },
  overviewValueProminent: {
    fontSize: bodyFrameTypography.projectTitle,
    lineHeight: 30,
    fontWeight: "700"
  },
  overviewDate: {
    fontSize: bodyFrameTypography.caption,
    fontVariant: ["tabular-nums"]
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
  historyCopy: {
    flex: 1,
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
    minHeight: bodyFrameDesign.minTouchSize,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 10
  },
  photoButtonText: {
    fontSize: bodyFrameTypography.caption,
    fontWeight: "600"
  },
  emptyIllustration: { width: 96, height: 96, alignSelf: "center" },
  emptyCard: {
    gap: 12,
    padding: 16,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius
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
    minHeight: bodyFrameDesign.minTouchSize,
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
