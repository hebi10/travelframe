import * as FileSystem from "expo-file-system/legacy";
import { Feather, MaterialIcons } from "@expo/vector-icons";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  Modal,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "@/components/app-text";
import { BodyFrameStatusNotice } from "@/components/body-frame-status-notice";
import { Image } from "@/components/private-media-image";
import {
  bodyFrameDesign,
  bodyFrameTypography,
  colors,
  getBodyFrameControlColors,
  getBodyFrameStatusColors,
  journalAccent
} from "@/constants/app-theme";
import { getComparisonDateLabel, getComparisonDayGap } from "@/lib/comparison-date-label";
import {
  getBodyFrameComparisonCandidates,
  getBodyFrameComparisonPhotos,
  hasReversedComparisonDates,
  selectBodyFrameComparisonPhotos,
  type ComparisonOrder
} from "@/lib/body-frame-photo-compare";
import { emptyComparisonFields, includedComparisonMetrics } from "@/lib/body-frame-comparison-export";
import { shouldStartComparisonPan } from "./comparison-pan-gesture";
import { createBodyFrameImageReadiness } from "@/lib/body-frame-video-export";
import { getBodyFrameVideoMeasurement } from "@/lib/body-frame-video";
import { getBodyMeasurements } from "@/lib/body-measurement-library";
import { resolvePrivateMediaUri } from "@/lib/private-storage";
import { saveImageToLibrary, shareImage } from "@/lib/trip-clip-export";
import { getUserFacingErrorMessage } from "@/lib/user-facing-error";
import { isRecordingViewAvailable, OptionalRecordingView, useOptionalViewRecorder } from "@/lib/view-recorder";
import type { BodyMeasurementEntry } from "@/types/body-measurement";
import { getBodyProjectById } from "@/lib/body-project-library";
import { getPhotos } from "@/lib/photo-library";
import { useAppAppearance } from "@/lib/app-appearance";
import type { BodyProject } from "@/types/body-project";
import type { PhotoItem } from "@/types/photo";

const COMPARISON_EXPORT_WIDTH = 360;
const COMPARISON_SHARE_MAX_AGE = 24 * 60 * 60 * 1000;

const removeExpiredComparisonShares = async () => {
  const directory = FileSystem.cacheDirectory;
  if (!directory) return;
  const expiresBefore = Date.now() - COMPARISON_SHARE_MAX_AGE;
  const names = await FileSystem.readDirectoryAsync(directory);
  await Promise.all(names.flatMap((name) => {
    const timestamp = /^body-frame-comparison-(\d+)\.jpg$/.exec(name)?.[1];
    return timestamp && Number(timestamp) < expiresBefore
      ? [FileSystem.deleteAsync(directory + name, { idempotent: true })] : [];
  }));
};
const formatMetric = (value: number | undefined, unit: string) =>
  value === undefined ? "—" : `${value.toFixed(1)}${unit}`;
const formatChange = (before: number | undefined, after: number | undefined, unit: string) => {
  if (before === undefined || after === undefined) return "—";
  const delta = (after - before).toFixed(1);
  return `${after - before >= 0.05 ? "+" : ""}${delta === "-0.0" ? "0.0" : delta}${unit}`;
};

const clamp = (value: number) => Math.min(0.9, Math.max(0.1, value));
type ComparisonMode = "slider" | "side-by-side" | "overlay";
const comparisonModes: { id: ComparisonMode; label: string }[] = [
  { id: "slider", label: "슬라이더" },
  { id: "side-by-side", label: "나란히" },
  { id: "overlay", label: "겹쳐보기" }
];

function getCapturedComparison(candidates: PhotoItem[], projectId: string, capturedId?: string) {
  if (!projectId || typeof capturedId !== "string" || !capturedId || !candidates[0]) return null;
  return selectBodyFrameComparisonPhotos(candidates, projectId, candidates[0].id, capturedId);
}

export default function BodyFrameCompareScreen() {
  const { id, capturedId: capturedParam } = useLocalSearchParams<{ id: string; capturedId?: string }>();
  const projectId = typeof id === "string" ? id : "";
  const capturedId = typeof capturedParam === "string" ? capturedParam : undefined;
  const insets = useSafeAreaInsets();
  const { palette, effectiveThemeMode, fontSizeScale } = useAppAppearance();
  const controls = getBodyFrameControlColors(palette);
  const dark = effectiveThemeMode === "dark";
  const controlColor = dark ? journalAccent : controls.selected;
  const controlTextColor = dark ? colors.text : controls.primaryText;
  const savedColor = dark ? journalAccent : getBodyFrameStatusColors(palette).success;
  const [project, setProject] = useState<BodyProject | null>(null);
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [measurements, setMeasurements] = useState<BodyMeasurementEntry[]>([]);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const { width: windowWidth, height: windowHeight, fontScale } = useWindowDimensions();
  const photoWidth = Math.min(520, windowWidth - insets.left - insets.right - 2 * bodyFrameDesign.horizontalPadding);
  const viewportHeight = windowHeight - insets.top - insets.bottom;
  const compact = photoWidth / (fontScale * fontSizeScale) < 280;
  const [previewAction, setPreviewAction] = useState<"save" | "share" | null>(null);
  const [fields, setFields] = useState(emptyComparisonFields);
  const [readyImages, setReadyImages] = useState(0);
  const [previewError, setPreviewError] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportImages, setExportImages] = useState<string[] | null>(null);
  const exportInProgress = useRef(false);
  const readiness = useRef(createBodyFrameImageReadiness());
  const recorder = useOptionalViewRecorder();
  const recorderAvailable = isRecordingViewAvailable();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const [divider, setDivider] = useState(0.5);
  const dividerX = width * divider;
  const dividerRef = useRef(0.5);
  const gestureStartRef = useRef(0.5);
  const widthRef = useRef(0);
  const [comparisonMode, setComparisonMode] = useState<ComparisonMode>("slider");
  const [overlayOpacity, setOverlayOpacity] = useState(0.5);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSide, setPickerSide] = useState<"before" | "after">("before");
  const [draftBeforeId, setDraftBeforeId] = useState<string | null>(null);
  const [draftAfterId, setDraftAfterId] = useState<string | null>(null);
  const [chosenBeforeId, setChosenBeforeId] = useState<string | null>(null);
  const [chosenAfterId, setChosenAfterId] = useState<string | null>(null);
  const [order, setOrder] = useState<ComparisonOrder>("sequence");
  const candidates = useMemo(
    () => getBodyFrameComparisonCandidates(photos, projectId, order),
    [photos, projectId, order]
  );
  const canSortByDate = useMemo(
    () => candidates.filter(photo => Number.isFinite(Date.parse(photo.createdAt))).length >= 2,
    [candidates]
  );
  const capturedComparison = useMemo(
    () => project?.id === projectId && order === "sequence"
      ? getCapturedComparison(candidates, projectId, capturedId)
      : null,
    [project, projectId, order, candidates, capturedId]
  );
  const comparison = useMemo(
    () => chosenBeforeId && chosenAfterId
      ? selectBodyFrameComparisonPhotos(candidates, projectId, chosenBeforeId, chosenAfterId, order)
      : capturedComparison ?? getBodyFrameComparisonPhotos(candidates, projectId, order),
    [candidates, projectId, chosenBeforeId, chosenAfterId, order, capturedComparison]
  );
  const showSaved = !!capturedComparison && comparison?.after.id === capturedComparison.after.id;
  const dayGap = comparison ? getComparisonDayGap(comparison.before.createdAt, comparison.after.createdAt) : null;
  const datesReversed = hasReversedComparisonDates(comparison);
  const toggleOrder = () => {
    const nextOrder = order === "date" ? "sequence" : "date";
    // Retain an explicitly selected pair. Only its before/after direction changes.
    if (comparison && (capturedComparison || (chosenBeforeId && chosenAfterId))) {
      const pair = getBodyFrameComparisonPhotos([comparison.before, comparison.after], projectId, nextOrder);
      setChosenBeforeId(pair?.before.id ?? null);
      setChosenAfterId(pair?.after.id ?? null);
    }
    setExportMessage(null);
    setOrder(nextOrder);
  };
  const beforeMeasurement = getBodyFrameVideoMeasurement(comparison?.before, measurements);
  const afterMeasurement = getBodyFrameVideoMeasurement(comparison?.after, measurements);
  const comparisonMetrics = [
    { field: "weight" as const, label: "몸무게", before: beforeMeasurement?.weightKg, after: afterMeasurement?.weightKg, unit: "kg", deltaUnit: "kg" },
    { field: "bodyFat" as const, label: "체지방률", before: beforeMeasurement?.bodyFatPercent, after: afterMeasurement?.bodyFatPercent, unit: "%", deltaUnit: "%p" }
  ].filter((metric) => metric.before !== undefined || metric.after !== undefined);
  const validDraft = useMemo(
    () => Boolean(selectBodyFrameComparisonPhotos(candidates, projectId, draftBeforeId ?? "", draftAfterId ?? "", order)),
    [candidates, projectId, draftBeforeId, draftAfterId, order]
  );

  const openPicker = useCallback(() => {
    setDraftBeforeId(comparison?.before.id ?? null);
    setDraftAfterId(comparison?.after.id ?? null);
    setPickerSide("before");
    setPickerOpen(true);
  }, [comparison]);
  const applySelection = useCallback(() => {
    if (!validDraft) return;
    setChosenBeforeId(draftBeforeId);
    setChosenAfterId(draftAfterId);
    setExportMessage(null);
    setPickerOpen(false);
  }, [validDraft, draftBeforeId, draftAfterId]);
  const changeDivider = useCallback((value: number) => {
    dividerRef.current = clamp(value);
    setDivider(dividerRef.current);
  }, []);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_event, gesture) =>
          shouldStartComparisonPan(gesture.dx, gesture.dy),
        onPanResponderGrant: () => {
          gestureStartRef.current = dividerRef.current;
        },
        onPanResponderMove: (_event, gesture) => {
          if (widthRef.current > 0) {
            changeDivider(gestureStartRef.current + gesture.dx / widthRef.current);
          }
        }
      }),
    [changeDivider]
  );

  useEffect(() => {
    setChosenBeforeId(null);
    setChosenAfterId(null);
    setOrder("sequence");
    setOptionsOpen(false);
    setComparisonMode("slider");
    setOverlayOpacity(0.5);
    changeDivider(0.5);
  }, [projectId, capturedId, changeDivider]);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      setLoading(true);
      setError(null);
      setPreviewAction(null);
      setFields(emptyComparisonFields());
      setPickerOpen(false);

      setExportMessage(null);
      void Promise.all([getBodyProjectById(projectId), getPhotos(), getBodyMeasurements(projectId)])
        .then(([storedProject, storedPhotos, storedMeasurements]) => {
          if (!active) return;
          setProject(storedProject);
          setPhotos(storedPhotos);
          setMeasurements(storedMeasurements);
        })
        .catch(() => {
          if (active) setError("비교할 사진을 불러오지 못했습니다.");
        })
        .finally(() => {
          if (active) setLoading(false);
        });

      return () => {
        active = false;
      };
    }, [projectId])
  );

  const formatDate = (photo: PhotoItem) => {
    const date = new Date(photo.createdAt);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" });
  };

  const exportHeight = useRef(0);
  useEffect(() => {
    void removeExpiredComparisonShares().catch(() => undefined);
  }, []);

  const canvasWidth = Math.max(1, Math.min(COMPARISON_EXPORT_WIDTH, windowWidth - 40));
  const closePreview = () => {
    if (exportInProgress.current) return;
    setPreviewAction(null);
    setFields(emptyComparisonFields());
    setPreviewError(false);
  };
  const openPreview = (action: "save" | "share") => {
    if (!comparison || exportInProgress.current) return;
    setExportMessage(null);
    setFields(emptyComparisonFields());
    setPreviewError(false);
    setReadyImages(0);
    setPreviewAction(action);
  };
  const renderCanvas = (sources: string[], recording: boolean) => comparison ? (
    <>
      <View style={styles.exportPhotos}>
        {[comparison.before, comparison.after].map((photo, index) => (
          <View key={photo.id} style={styles.exportPhoto}>
            {fields.date ? <Text style={styles.exportCaption}>{formatDate(photo)}</Text> : null}
            <Image
              source={{ uri: sources[index] }}
              style={styles.exportImage}
              contentFit="contain"
              onDisplay={() => recording
                ? readiness.current.displayed(String(index))
                : setReadyImages(bits => bits | (1 << index))}
              onError={() => recording ? readiness.current.failed(String(index)) : setPreviewError(true)}
            />
          </View>
        ))}
      </View>
      {includedComparisonMetrics(comparisonMetrics, fields).map((metric) => (
        <Text key={metric.label} style={styles.exportCaption}>
          {metric.label}  {formatMetric(metric.before, metric.unit)} → {formatMetric(metric.after, metric.unit)}  ·  {formatChange(metric.before, metric.after, metric.deltaUnit)}
        </Text>
      ))}
    </>
  ) : null;

  const exportComparison = async (action: "save" | "share") => {
    if (!comparison || previewAction !== action || readyImages !== 3 || previewError || exportInProgress.current) return;
    const cacheDirectory = FileSystem.cacheDirectory;
    if (!cacheDirectory || !recorderAvailable) {
      closePreview();
      setExportMessage("이 기기에서는 비교 이미지 내보내기를 사용할 수 없습니다.");
      return;
    }

    exportInProgress.current = true;
    setExporting(true);
    setExportMessage(null);
    const uri = `${cacheDirectory}body-frame-comparison-${Date.now()}.jpg`;
    let shared = false;
    try {
      const images = await Promise.all([
        resolvePrivateMediaUri(comparison.before.uri),
        resolvePrivateMediaUri(comparison.after.uri)
      ]);
      readiness.current = createBodyFrameImageReadiness();
      exportHeight.current = 0;
      setExportImages(images);
      await Promise.all(["0", "1", "layout"].map((key) => readiness.current.wait(key)));
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      await recorder.snapshot({
        output: uri.replace(/^file:\/\//, ""),
        width: COMPARISON_EXPORT_WIDTH * 3,
        height: Math.ceil(exportHeight.current * COMPARISON_EXPORT_WIDTH * 3 / canvasWidth),
        format: "jpg",
        quality: 0.95
      });
      const info = await FileSystem.getInfoAsync(uri);
      if (!info.exists || info.isDirectory || info.size <= 0) throw new Error("비교 이미지가 생성되지 않았습니다.");
      if (action === "save") {
        await saveImageToLibrary(uri);
        setExportMessage("비교 이미지를 기기 앨범에 저장했습니다.");
      } else {
        await shareImage(uri);
        shared = true;
      }
    } catch (error) {
      setExportMessage(getUserFacingErrorMessage(error, "비교 이미지를 내보내지 못했습니다."));
    } finally {
      if (!shared) await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
      exportInProgress.current = false;
      setExportImages(null);
      setExporting(false);
      closePreview();
    }
  };

  // Keep the photo and divider above the fold even when text and Android navigation take more space.
  const photoSpace = viewportHeight - (compact ? 320 : 290);
  const mediaHeight = Math.max(180, Math.min(
    photoWidth * (comparisonMode === "side-by-side" ? 1.02 : 1.25),
    photoSpace
  ));
  const actionSpacing = optionsOpen || comparisonMetrics.length || datesReversed
    ? 0 : Math.max(0, Math.min(24, (photoSpace - mediaHeight) / 3));
  const canShare = !loading && !error && !!comparison && !exporting;

  return (
    <View style={[styles.screen, { backgroundColor: palette.background }]}>
      <ScrollView
        style={{ marginTop: insets.top, marginBottom: insets.bottom, marginLeft: insets.left, marginRight: insets.right }}
        contentContainerStyle={styles.content}
      >
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="프로젝트로 돌아가기"
            style={styles.backButton}
            onPress={() => router.canGoBack() ? router.back() : router.replace("/studio")}
          >
            <Feather name="arrow-left" size={24} color={palette.text} />
          </Pressable>
          <Text
            accessibilityRole="header"
            accessibilityLabel="전후 사진 비교"
            style={[styles.heading, styles.headerCopy, { color: palette.text }]}
          >
            전후 비교
          </Text>
          {canShare ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="비교 이미지 공유"
              accessibilityHint="날짜와 수치 포함 여부를 선택할 수 있는 미리보기를 엽니다."
              style={styles.shareButton}
              onPress={() => openPreview("share")}
            >
              <Feather name="share-2" size={22} color={palette.text} />
            </Pressable>
          ) : null}
        </View>
        {loading ? (
          <BodyFrameStatusNotice
            variant="loading"
            title="비교 사진을 불러오는 중입니다."
          />
        ) : error || !comparison ? (
          <BodyFrameStatusNotice
            variant={error ? "error" : "empty"}
            title={error ? "비교 사진을 불러오지 못했습니다." : "비교할 사진이 없습니다."}
            detail={error ?? (chosenBeforeId && chosenAfterId
              ? "선택한 사진을 찾을 수 없습니다. 다른 사진을 선택하세요."
              : "비교할 사진이 2장 이상 필요합니다.")}
          />
        ) : (
          <>
            <View style={styles.labels}>
              {showSaved ? (
                <View style={styles.saved} accessibilityLiveRegion="polite">
                  <MaterialIcons name="check-circle" allowFontScaling={false} size={20} color={savedColor} />
                  <Text style={[styles.statusText, { color: savedColor }]}>저장 완료</Text>
                </View>
              ) : (
                <Text numberOfLines={1} accessibilityLabel={project?.name} style={[styles.statusText, { color: palette.text }]}>
                  {project?.name}
                </Text>
              )}
              {dayGap !== null ? (
                <Text style={[styles.gapText, styles.labelRight, { color: palette.text }]}>
                  {dayGap === 0 ? "같은 날" : `${dayGap}일 간격`}
                </Text>
              ) : null}
            </View>
            <View style={[styles.mediaFrame, { height: mediaHeight }]}>
              {comparisonMode === "slider" ? (
                <View
                  style={[styles.comparison, { borderColor: palette.line, backgroundColor: palette.surface }]}
                  accessible
                  accessibilityRole="adjustable"
                  accessibilityLabel="첫 사진 표시 비율"
                  accessibilityHint="가로로 밀거나 접근성 늘리기·줄이기 동작으로 10에서 90퍼센트 사이를 조정합니다."
                  accessibilityValue={{ min: 10, max: 90, now: Math.round(divider * 100), text: `${Math.round(divider * 100)}%` }}
                  accessibilityActions={[
                    { name: "increment", label: "첫 사진 표시 비율 늘리기" },
                    { name: "decrement", label: "첫 사진 표시 비율 줄이기" }
                  ]}
                  onAccessibilityAction={({ nativeEvent }) => {
                    if (nativeEvent.actionName === "increment") changeDivider(divider + 0.1);
                    if (nativeEvent.actionName === "decrement") changeDivider(divider - 0.1);
                  }}
                  onLayout={(event) => {
                    const nextWidth = Math.max(0, event.nativeEvent.layout.width - 2 * bodyFrameDesign.borderWidth);
                    widthRef.current = nextWidth;
                    setWidth(nextWidth);
                  }}
                  {...panResponder.panHandlers}
                >
                  <Image
                    source={{ uri: comparison.after.uri }}
                    style={StyleSheet.absoluteFill}
                    contentFit="contain"
                    accessibilityLabel="마지막 사진"
                  />
                  <View style={[styles.clippedBefore, { width: dividerX }, { backgroundColor: palette.surface }]}>
                    <Image
                      source={{ uri: comparison.before.uri }}
                      style={{ width, height: "100%" }}
                      contentFit="contain"
                      accessibilityLabel="첫 사진"
                    />
                  </View>
                  <View
                    pointerEvents="none"
                    style={[styles.divider, { left: dividerX - 2 }]}
                  >
                    <View style={styles.dividerCore} />
                  </View>
                  <View
                    pointerEvents="none"
                    style={[styles.dividerHandle, { left: Math.max(0, Math.min(width - 48, dividerX - 24)) }]}
                  >
                    <Feather name="chevron-left" allowFontScaling={false} size={16} color="#111111" />
                    <Feather name="chevron-right" allowFontScaling={false} size={16} color="#111111" />
                  </View>
                </View>
              ) : comparisonMode === "side-by-side" ? (
                <View style={[styles.sideBySide, { borderColor: palette.line, backgroundColor: palette.background }]}>
                  {[{ photo: comparison.before, label: "이전" }, { photo: comparison.after, label: "현재" }].map(item => (
                    <View key={item.photo.id} style={[styles.sidePhoto, { backgroundColor: palette.surface }]}>
                      <Image
                        source={{ uri: item.photo.uri }}
                        style={styles.sideImage}
                        contentFit="contain"
                        accessibilityLabel={item.label + " 사진"}
                      />
                    </View>
                  ))}
                </View>
              ) : (
                <View style={[styles.comparison, { borderColor: palette.line, backgroundColor: palette.surface }]}>
                  <Image
                    source={{ uri: comparison.after.uri }}
                    style={StyleSheet.absoluteFill}
                    contentFit="contain"
                    accessibilityLabel="현재 사진"
                  />
                  <Image
                    source={{ uri: comparison.before.uri }}
                    style={[StyleSheet.absoluteFill, { opacity: overlayOpacity }]}
                    contentFit="contain"
                    accessibilityLabel="겹쳐진 이전 사진"
                  />
                </View>
              )}
              <View style={styles.dateLabels} pointerEvents="box-none">
                {[comparison.before, comparison.after].map((photo, index) => (
                  <View
                    key={photo.id}
                    pointerEvents="box-none"
                    style={[styles.dateSlot, index === 1 && comparisonMode !== "side-by-side" && styles.endSlot]}
                  >
                    <Text
                      accessible
                      accessibilityLabel={`${index === 0 ? "이전" : "현재"} · #${photo.sequence}, ${formatDate(photo) || "날짜 없음"}`}
                      style={styles.dateBadge}
                    >
                      {getComparisonDateLabel(photo.createdAt) || `#${photo.sequence}`}
                    </Text>
                  </View>
                ))}
              </View>
            </View>
            <View
              style={[styles.modeTabs, styles.segmented, {
                borderColor: palette.line, backgroundColor: palette.surfaceStrong, marginVertical: actionSpacing
              }]}
              accessibilityLabel="사진 비교 방식"
            >
              {comparisonModes.filter(option => option.id !== "overlay" || optionsOpen || comparisonMode === "overlay").map(option => (
                <Pressable
                  key={option.id}
                  accessibilityRole="tab"
                  accessibilityLabel={option.label}
                  accessibilityHint={
                    option.id === "slider"
                      ? chosenBeforeId || capturedComparison || datesReversed
                        ? "구분선을 좌우로 이동해 선택한 두 사진을 비교합니다."
                        : "구분선을 좌우로 이동해 첫 사진과 최근 사진을 비교합니다."
                      : option.id === "side-by-side"
                        ? "두 사진을 나란히 표시합니다."
                        : "이전 사진의 불투명도를 조절해 겹쳐 봅니다."
                  }
                  accessibilityState={{ selected: comparisonMode === option.id }}
                  onPress={() => setComparisonMode(option.id)}
                  style={[
                    styles.modeTab,
                    styles.segment,
                    { borderColor: comparisonMode === option.id ? controlColor : palette.controlBorder,
                      backgroundColor: comparisonMode === option.id ? controlColor : palette.surfaceStrong }
                  ]}
                >
                  <Text style={[styles.segmentLabel, { color: comparisonMode === option.id ? controlTextColor : palette.text }]}>
                    {option.label}
                  </Text>
                </Pressable>
              ))}
            </View>
            {comparisonMode === "overlay" ? (
              <>
                <Text style={[styles.hint, { color: palette.muted }]}>이전 사진 불투명도</Text>
                <View style={styles.positions}>
                  {[0.25, 0.5, 0.75].map(value => (
                    <Pressable
                      key={value}
                      accessibilityRole="button"
                      accessibilityLabel={`이전 사진 불투명도 ${Math.round(value * 100)}%`}
                      accessibilityState={{ selected: overlayOpacity === value }}
                      onPress={() => setOverlayOpacity(value)}
                      style={[styles.positionButton, {
                        borderColor: overlayOpacity === value ? controlColor : palette.controlBorder,
                        backgroundColor: overlayOpacity === value ? controlColor : palette.surface
                      }]}
                    >
                      <Text style={{ color: overlayOpacity === value ? controlTextColor : palette.text }}>
                        {Math.round(value * 100)}%
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </>
            ) : null}
            {datesReversed ? (
              <Text accessibilityLiveRegion="polite" style={[styles.hint, { color: palette.text }]}>
                현재 사진의 촬영일이 더 이릅니다. 시간에 따른 변화를 보려면 비교 옵션에서 촬영일순을 선택하세요.
              </Text>
            ) : null}
            {comparisonMetrics.map((metric) => (
              <View key={metric.label} style={styles.labels}>
                <Text style={[styles.date, { color: palette.text }]}>
                  {metric.label} · {formatMetric(metric.before, metric.unit)} → {formatMetric(metric.after, metric.unit)}
                </Text>
                <Text style={[styles.date, styles.dateRight, { color: palette.text }]}>
                  변화 {formatChange(metric.before, metric.after, metric.deltaUnit)}
                </Text>
              </View>
            ))}
            {exportMessage || exporting ? (
              <Text accessibilityLiveRegion="polite" style={[styles.hint, { color: palette.text }]}>
                {exporting ? "비교 이미지를 만드는 중입니다." : exportMessage}
              </Text>
            ) : null}
            <View style={styles.measurementRow}>
              {project?.id === projectId && !project.archived ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityHint={`현재 사진 #${comparison.after.sequence}의 수치 입력 화면을 엽니다.`}
                  style={styles.measurementAction}
                  onPress={() => router.push({
                    pathname: "/photo/[id]",
                    params: { id: comparison.after.id, measurement: "1" }
                  })}
                >
                  <Feather name={afterMeasurement ? "edit-2" : "plus"} size={20} color={palette.text} />
                  <Text style={[styles.measurementLabel, { color: palette.text }]}>
                    {afterMeasurement ? "수치 수정" : "수치 추가"}
                  </Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="비교 옵션 더보기"
                accessibilityHint="사진 선택, 촬영일순, 겹쳐보기와 내보내기를 설정합니다."
                accessibilityState={{ expanded: optionsOpen }}
                style={styles.optionsButton}
                onPress={() => setOptionsOpen(open => !open)}
              >
                <Feather name={optionsOpen ? "chevron-up" : "more-horizontal"} size={22} color={palette.text} />
              </Pressable>
            </View>
            {optionsOpen ? (
              <>
                <Text style={[styles.hint, { color: palette.muted }]}>
                  {comparisonMode === "slider"
                    ? "구분선을 좌우로 움직여 전후 사진을 비교하세요."
                    : comparisonMode === "side-by-side"
                      ? "두 사진을 나란히 확인하세요."
                      : "이전 사진의 불투명도를 바꾸어 비교하세요."}
                </Text>
                {comparisonMode === "slider" ? (
                  <View style={styles.positions}>
                    {[0.25, 0.5, 0.75].map((value) => {
                      const selected = Math.abs(divider - value) < 0.01;
                      return (
                        <Pressable
                          key={value}
                          accessibilityRole="button"
                          accessibilityLabel={`첫 사진 표시 비율 ${Math.round(value * 100)}%`}
                          accessibilityState={{ selected }}
                          onPress={() => changeDivider(value)}
                          style={[
                            styles.positionButton,
                            {
                              borderColor: selected ? controlColor : palette.controlBorder,
                              backgroundColor: selected ? controlColor : palette.surface
                            }
                          ]}
                        >
                          <Text
                            style={[
                              styles.positionText,
                              { color: selected ? controlTextColor : palette.text }
                            ]}
                          >
                            {Math.round(value * 100)}%
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : null}
                <View style={styles.labels}>
                  <Text style={[styles.date, { color: palette.text }]}>
                    이전 · #{comparison.before.sequence}{"\n"}{formatDate(comparison.before)}
                  </Text>
                  <Text style={[styles.date, styles.dateRight, { color: palette.text }]}>
                    현재 · #{comparison.after.sequence}{"\n"}{formatDate(comparison.after)}
                  </Text>
                </View>
              </>
            ) : null}
          </>
        )}
        {!loading && !error && candidates.length >= 2 && (optionsOpen || !comparison) ? (
          <View style={[styles.selectionActions, compact && styles.stackActions]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="비교할 사진 두 장 선택"
              onPress={openPicker}
              style={[styles.pickPhotosButton, { borderColor: palette.controlBorder, backgroundColor: palette.surface }]}
            >
              <Feather name="image" size={bodyFrameDesign.iconSize} color={palette.text} />
              <Text style={[styles.controlText, { color: palette.text }]}>비교 사진 선택</Text>
            </Pressable>
            {canSortByDate ? (
              <Pressable
                accessibilityRole="checkbox"
                accessibilityLabel="촬영일순으로 비교"
                accessibilityState={{ checked: order === "date" }}
                accessibilityHint="해제하면 프로젝트의 사진 순서로 비교합니다."
                onPress={toggleOrder}
                style={[styles.pickPhotosButton, { borderColor: palette.controlBorder, backgroundColor: palette.surface }]}
              >
                <Feather name={order === "date" ? "check-square" : "square"} size={bodyFrameDesign.iconSize} color={palette.text} />
                <Text style={[styles.controlText, { color: palette.text }]}>촬영일순</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {optionsOpen && !loading && !error && comparison ? (
          <View style={styles.modeTabs}>
            {(["save", "share"] as const).map((action) => (
              <Pressable
                key={action}
                accessibilityRole="button"
                disabled={exporting}
                style={[styles.modeTab, { borderColor: palette.controlBorder, backgroundColor: palette.surface }]}
                accessibilityHint="날짜와 수치 포함 여부를 선택할 수 있는 미리보기를 엽니다."
                onPress={() => openPreview(action)}
              >
                <Text style={[styles.controlText, { color: palette.text }]}>{action === "save" ? "비교 이미지 저장" : "비교 이미지 공유"}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        {!loading && !error && comparison ? (
          <Pressable
            accessibilityRole="button"
            style={[styles.recordsButton, { marginTop: actionSpacing }]}
            onPress={() => router.replace("/studio")}
          >
            <Text style={styles.recordsLabel}>기록 보기</Text>
          </Pressable>
        ) : null}
      </ScrollView>
      {previewAction && comparison ? (
        <Modal visible animationType="fade" onRequestClose={closePreview}>
          <View style={[styles.previewRoot, { backgroundColor: palette.background,
            paddingTop: Math.max(insets.top, 12), paddingBottom: Math.max(insets.bottom, 12) }]}>
            <ScrollView contentContainerStyle={styles.previewContent}>
              <Text accessibilityRole="header" style={[styles.heading, { color: palette.text }]}>
                {previewAction === "save" ? "저장할 이미지" : "공유할 이미지"}
              </Text>
              <Text style={[styles.hint, { color: palette.muted }]}>
                {datesReversed
                  ? "왼쪽 사진의 촬영일이 더 늦습니다. 순서를 바꾸려면 취소 후 촬영일순을 선택하세요."
                  : "이전 사진은 왼쪽, 현재 사진은 오른쪽에 나란히 표시됩니다."}
              </Text>
              <View style={[styles.exportCanvas, { width: canvasWidth, alignSelf: "center" }]}>
                {renderCanvas([comparison.before.uri, comparison.after.uri], false)}
              </View>
              {!previewError && readyImages !== 3 ? (
                <Text accessibilityLiveRegion="polite" style={{ color: palette.muted }}>사진을 불러오는 중입니다.</Text>
              ) : null}
              {previewError ? (
                <Text accessibilityRole="alert" style={{ color: palette.text }}>
                  미리보기를 불러오지 못했습니다. 닫고 다시 시도해 주세요.
                </Text>
              ) : null}
              <Text style={[styles.label, { color: palette.text, flex: 0 }]}>이미지에 포함할 정보</Text>
              {[{ field: "date" as const, label: "촬영 날짜" }, ...comparisonMetrics].map(({ field, label }) => (
                <Pressable
                  key={field}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: fields[field], disabled: exporting }}
                  disabled={exporting}
                  onPress={() => setFields(previous => ({ ...previous, [field]: !previous[field] }))}
                  style={styles.exportOption}
                >
                  <Feather name={fields[field] ? "check-square" : "square"} size={22} color={palette.text} />
                  <Text style={{ color: palette.text }}>{label}</Text>
                </Pressable>
              ))}
            </ScrollView>
            <View style={styles.modeTabs}>
              <Pressable accessibilityRole="button" onPress={closePreview} disabled={exporting}
                style={[styles.modeTab, styles.previewAction, { borderColor: palette.controlBorder }]}>
                <Text style={{ color: palette.text }}>취소</Text>
              </Pressable>
              <Pressable accessibilityRole="button" disabled={exporting || previewError || readyImages !== 3}
                style={[styles.modeTab, styles.previewAction, { backgroundColor: controlColor,
                  borderColor: controlColor, opacity: exporting || previewError || readyImages !== 3 ? 0.5 : 1 }]}
                onPress={() => void exportComparison(previewAction)}>
                <Text accessibilityLiveRegion="polite" style={{ color: controlTextColor }}>
                  {exporting ? "준비 중" : previewAction === "save" ? "앨범에 저장" : "공유하기"}
                </Text>
              </Pressable>
            </View>
          </View>
        </Modal>
      ) : null}
      {exportImages && comparison ? (
        <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={styles.exportHost}>
          <OptionalRecordingView
            available={recorderAvailable}
            sessionId={recorder.sessionId}
            style={[styles.exportCanvas, { width: canvasWidth }]}
            onLayout={({ nativeEvent: { layout } }) => {
              if (layout.height <= 0) return;
              exportHeight.current = layout.height;
              readiness.current.displayed("layout");
            }}
          >
            {renderCanvas(exportImages, true)}
          </OptionalRecordingView>
        </View>
      ) : null}
      <Modal
        visible={pickerOpen}
        animationType="slide"
        transparent
        onRequestClose={() => setPickerOpen(false)}
      >
        <View style={styles.pickerBackdrop}>
          <View style={[styles.pickerSheet, { backgroundColor: palette.surfaceElevated, borderColor: palette.line, paddingBottom: Math.max(insets.bottom, 16) }]}>
            <View style={styles.pickerTitleRow}>
              <Text style={[styles.pickerTitle, { color: palette.text }]}>비교할 사진 선택</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="사진 선택 취소"
                onPress={() => setPickerOpen(false)} style={styles.pickerClose}>
                <Feather name="x" size={20} color={palette.text} />
              </Pressable>
            </View>
            <View style={styles.modeTabs}>
              {(["before", "after"] as const).map(side => (
                <Pressable
                  key={side}
                  accessibilityRole="button"
                  accessibilityLabel={side === "before" ? "이전 사진 선택" : "현재 사진 선택"}
                  accessibilityState={{ selected: pickerSide === side }}
                  onPress={() => setPickerSide(side)}
                  style={[styles.modeTab, {
                    borderColor: pickerSide === side ? controlColor : palette.controlBorder,
                    backgroundColor: pickerSide === side ? controlColor : palette.surface
                  }]}
                >
                  <Text style={{ color: pickerSide === side ? controlTextColor : palette.text }}>
                    {side === "before" ? "이전" : "현재"} · #{side === "before"
                      ? candidates.find(photo => photo.id === draftBeforeId)?.sequence ?? "?"
                      : candidates.find(photo => photo.id === draftAfterId)?.sequence ?? "?"}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Text style={{ color: palette.muted, fontSize: bodyFrameTypography.caption }}>
              {order === "date" ? "촬영일순으로 정렬했습니다. 날짜가 없는 사진은 제외됩니다." : "프로젝트의 사진 순서로 정렬했습니다."}
            </Text>
            <FlatList
              style={styles.pickerListViewport}
              data={candidates}
              keyExtractor={item => item.id}
              numColumns={2}
              contentContainerStyle={styles.pickerList}
              columnWrapperStyle={styles.pickerRow}
              renderItem={({ item }) => {
                const selected = pickerSide === "before" ? draftBeforeId === item.id : draftAfterId === item.id;
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${item.sequence}번째 사진, ${formatDate(item)}`}
                    accessibilityState={{ selected }}
                    onPress={() => {
                      if (pickerSide === "before") {
                        setDraftBeforeId(item.id);
                        setPickerSide("after");
                      } else setDraftAfterId(item.id);
                    }}
                    style={[styles.pickerItem, {
                      borderColor: selected ? controlColor : palette.controlBorder
                    }]}
                  >
                    <Image source={{ uri: item.previewUri ?? item.uri }}
                      contentFit="contain" style={styles.pickerImage} accessible={false} />
                    <Text style={[styles.pickerMeta, { color: palette.text }]}>
                      #{item.sequence} · {formatDate(item)}
                    </Text>
                  </Pressable>
                );
              }}
            />
            {!validDraft ? (
              <Text accessibilityLiveRegion="polite" style={{ color: palette.text }}>
                {order === "date" ? "현재 사진은 이전 사진보다 나중에 찍은 사진을 선택하세요." : "현재 사진의 순번을 이전 사진보다 뒤로 선택해 주세요."}
              </Text>
            ) : null}
            <View style={styles.pickerActions}>
              <Pressable accessibilityRole="button" onPress={() => setPickerOpen(false)}
                style={[styles.pickerAction, { borderColor: palette.controlBorder }]}>
                <Text style={{ color: palette.text }}>취소</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="선택한 사진으로 비교"
                accessibilityState={{ disabled: !validDraft }}
                disabled={!validDraft}
                onPress={applySelection}
                style={[styles.pickerAction, {
                  opacity: validDraft ? 1 : 0.45,
                  backgroundColor: controlColor,
                  borderColor: controlColor
                }]}>
                <Text style={{ color: controlTextColor }}>적용</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  previewRoot: { flex: 1, paddingHorizontal: 16, gap: 12 },
  previewContent: { width: "100%", maxWidth: 520, alignSelf: "center", gap: 8, paddingVertical: 12 },
  exportOption: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48 },
  previewAction: { minHeight: 48 },
  exportHost: { position: "absolute", top: 0, left: -10000, width: COMPARISON_EXPORT_WIDTH },
  exportCanvas: { width: COMPARISON_EXPORT_WIDTH, backgroundColor: "#111111", padding: 8, gap: 4 },
  exportPhotos: { flexDirection: "row", gap: 8 },
  exportPhoto: { flex: 1, gap: 4 },
  exportImage: { width: "100%", height: 228, backgroundColor: "#171717" },
  exportCaption: { fontSize: 12, color: "#FFFFFF" },
  screen: { flex: 1 },
  content: {
    width: "100%",
    maxWidth: bodyFrameDesign.contentMaxWidth,
    alignSelf: "center",
    paddingHorizontal: bodyFrameDesign.horizontalPadding,
    paddingTop: 4,
    paddingBottom: 16,
    gap: 8
  },
  header: {
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
    minHeight: bodyFrameDesign.primaryButtonHeight,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center"
  },
  backButton: {
    position: "absolute", left: 0, width: 48, minHeight: 48,
    alignItems: "center", justifyContent: "center"
  },
  shareButton: {
    position: "absolute", right: 0, width: 48, minHeight: 48,
    alignItems: "center", justifyContent: "center"
  },
  headerCopy: { flex: 1, marginHorizontal: 48 },
  heading: { fontSize: 20, fontWeight: "700", textAlign: "center" },
  saved: { flexShrink: 1, flexDirection: "row", alignItems: "center", gap: 6 },
  statusText: { flexShrink: 1, fontSize: 16, fontWeight: "600" },
  gapText: { maxWidth: "54%", fontSize: 16, fontWeight: "500", fontVariant: ["tabular-nums"] },
  labels: {
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 8,
    minHeight: 28,
    gap: 8
  },
  label: {
    flex: 1,
    minWidth: 0,
    fontSize: bodyFrameTypography.body,
    fontWeight: "600"
  },
  labelRight: { textAlign: "right" },
  mediaFrame: { width: "100%", maxWidth: 520, alignSelf: "center" },
  comparison: {
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
    flex: 1,
    overflow: "hidden",
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius
  },
  clippedBefore: { position: "absolute", top: 0, left: 0, height: "100%", overflow: "hidden" },
  divider: {
    position: "absolute", top: 0, width: 4, height: "100%",
    alignItems: "center", backgroundColor: "#171717"
  },
  dividerCore: { width: 2, height: "100%", backgroundColor: "#FFFFFF" },
  dividerHandle: {
    position: "absolute",
    top: "50%",
    width: 48,
    height: 48,
    marginTop: -24,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#171717",
    borderRadius: 24,
    backgroundColor: "#FFFFFF"
  },
  dateLabels: {
    position: "absolute", top: 10, width: "100%", maxWidth: 520,
    alignSelf: "center", flexDirection: "row"
  },
  dateSlot: { flex: 1, alignItems: "flex-start", paddingHorizontal: 10 },
  endSlot: { alignItems: "flex-end" },
  dateBadge: {
    maxWidth: "100%", paddingHorizontal: 8, paddingVertical: 3,
    borderRadius: 4, backgroundColor: "rgba(17,17,20,0.80)", color: "#FFFFFF",
    fontSize: 15, fontWeight: "600", fontVariant: ["tabular-nums"]
  },
  date: {
    flex: 1,
    minWidth: 0,
    fontSize: bodyFrameTypography.caption,
    fontVariant: ["tabular-nums"]
  },
  dateRight: { textAlign: "right" },
  hint: {
    textAlign: "center",
    fontSize: bodyFrameTypography.caption,
    lineHeight: 19,
    paddingHorizontal: 8
  },
  measurementRow: {
    width: "100%", maxWidth: 520, minHeight: 48, alignSelf: "center",
    justifyContent: "center", alignItems: "center", paddingHorizontal: 48
  },
  measurementAction: {
    minHeight: 48, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8
  },
  measurementLabel: { fontSize: 16, fontWeight: "500", flexShrink: 1, textAlign: "center" },
  optionsButton: {
    position: "absolute", right: 0, width: 48, minHeight: 48,
    alignItems: "center", justifyContent: "center"
  },
  recordsButton: {
    width: "100%", maxWidth: 520, minHeight: 56, padding: 10,
    alignSelf: "center", alignItems: "center", justifyContent: "center",
    backgroundColor: journalAccent, borderRadius: bodyFrameDesign.buttonRadius
  },
  recordsLabel: { fontSize: 21, fontWeight: "700", color: colors.text, textAlign: "center" },
  stackActions: { flexDirection: "column" },
  segmented: {
    borderRadius: 10, borderWidth: 1, padding: 2, gap: 0
  },
  segment: { minHeight: 44, borderRadius: 8 },
  segmentLabel: { fontSize: 16, fontWeight: "600", textAlign: "center", flexShrink: 1 },
  positions: {
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
    flexDirection: "row",
    gap: 8
  },
  positionButton: {
    flex: 1,
    minHeight: bodyFrameDesign.primaryButtonHeight,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  positionText: { fontSize: bodyFrameTypography.body, fontWeight: "600" },
  selectionActions: { flexDirection: "row", width: "100%", maxWidth: 520, alignSelf: "center", gap: 8 },
  controlText: { flexShrink: 1, textAlign: "center", fontSize: bodyFrameTypography.body, fontWeight: "600" },
  pickPhotosButton: { flex: 1, minHeight: 48, paddingHorizontal: 6, paddingVertical: 4,
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
    borderWidth: 1, borderRadius: 8 },
  modeTabs: { flexDirection: "row", gap: 8, width: "100%", maxWidth: 520, alignSelf: "center" },
  modeTab: { flex: 1, minHeight: 48, borderWidth: 1, borderRadius: 8,
    alignItems: "center", justifyContent: "center", paddingHorizontal: 4, paddingVertical: 4 },
  sideBySide: {
    flex: 1, flexDirection: "row", gap: 1, borderWidth: 1,
    borderRadius: bodyFrameDesign.cardRadius, overflow: "hidden"
  },
  sidePhoto: { flex: 1, minWidth: 0 },
  sideImage: { width: "100%", height: "100%" },
  pickerBackdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.62)" },
  pickerSheet: { maxHeight: "86%", minHeight: 380, borderWidth: 1,
    borderRadius: 12, paddingTop: 18, paddingHorizontal: 16, gap: 12 },
  pickerTitleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  pickerTitle: { flexShrink: 1, fontSize: 18, fontWeight: "600" },
  pickerClose: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  pickerList: { paddingBottom: 12, gap: 8 },
  pickerListViewport: { flexGrow: 0, flexShrink: 1 },
  pickerRow: { gap: 8 },
  pickerItem: { flex: 1, borderWidth: 1, borderRadius: 8, padding: 6, minWidth: 0 },
  pickerImage: { width: "100%", aspectRatio: 3 / 4 },
  pickerMeta: { fontSize: 12, paddingTop: 6 },
  pickerActions: { flexDirection: "row", gap: 8 },
  pickerAction: { flex: 1, minHeight: 48, borderWidth: 1, borderRadius: 8,
    alignItems: "center", justifyContent: "center" }
});
