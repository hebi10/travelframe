import { openPlans } from "@/lib/plan-navigation";
import { AppText as Text, AppTextInput as TextInput } from "@/components/app-text";
import {
  Feather } from "@expo/vector-icons";
import * as ImagePicker from "expo-image-picker";
import { Image } from "@/components/private-media-image";
import { BodyMeasurementSummaryCard } from "@/components/body-measurement-summary-card";
import { BodyFrameSheetFooter, BodyFrameSheetHandle, BodyFrameSheetHeader } from "@/components/body-frame-sheet";
import { router,
  type Href,
  useFocusEffect,
  useLocalSearchParams } from "expo-router";
import { useCallback,
  useEffect,
  useMemo,
  useRef,
  useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { bodyFrameDesign, bodyFrameSheetDesign, bodyFrameTypography, getBodyFrameControlColors } from "@/constants/app-theme";
import {
  getBodyProjectPhotos,
  getBodyProjectProgressSummary,
  getNextBodyProjectSequence
} from "@/lib/body-frame-camera-project";
import {
  archiveBodyProject,
  getBodyProjectById,
  updateBodyProject
} from "@/lib/body-project-library";
import {
  getBodyCaptureContextState,
  updateBodyCaptureContextEnabled
} from "@/lib/body-frame-capture-context";
import {
  getBodyPoseAlignmentSettings,
  updateBodyPoseAlignmentSettings
} from "@/lib/body-pose-alignment";
import {
  getBodyMeasurements,
  getBodyMeasurementSettings,
  updateBodyMeasurementSettings
} from "@/lib/body-measurement-library";
import { getBodyMeasurementSeries } from "@/lib/body-measurement-series";
import { getBodyFrameComparisonPhotos } from "@/lib/body-frame-photo-compare";
import { setLastActiveProjectId } from "@/lib/body-project-preferences";
import {
  getBodyFrameUpgradeLabel,
  isBodyFrameProjectTargetAllowed
} from "@/lib/body-frame-plan-limits";
import { getExifPhotoCapturedAt } from "@/lib/photo-capture-date";
import { backupPhotoIfEnabled } from "@/lib/cloud-backup";
import { recordBackupFailure } from "@/lib/backup-failure-queue";
import {
  getPhotos,
  reorderBodyProjectPhotos,
  saveCapturedPhoto
} from "@/lib/photo-library";
import {
  isMediaLibraryAccessGranted,
  requestMediaLibraryAccess
} from "@/lib/request-media-library-access";
import { getUserFacingErrorMessage } from "@/lib/user-facing-error";
import { useAppAppearance } from "@/lib/app-appearance";
import { useAuth } from "@/lib/auth-context";
import { getPlanEntitlements } from "@/lib/plan-entitlements";
import { getSelectedCloudBackupProjectIds } from "@/lib/cloud-backup-project-slots";
import { enqueueProjectCloudSync } from "@/lib/project-cloud-sync-queue";
import { shouldOpenJournalImport } from "@/lib/quick-journal";
import { getPausedSaveDescription, PROJECT_SAVE_MODE_OPTIONS, isProjectCloudSaveMode } from "@/lib/project-save-policy";
import {
  DEFAULT_PROJECT_REMINDER_MESSAGE,
  PROJECT_REMINDER_WEEKDAY_OPTIONS,
  cancelProjectReminder,
  defaultProjectReminderSettings,
  formatProjectReminderSchedule,
  formatProjectReminderTime,
  getProjectReminderSettings,
  parseProjectReminderTime,
  syncProjectReminderProjectName,
  updateProjectReminderSettings,
  type ProjectReminderRepeatMode,
  type ProjectReminderSettings,
  type ProjectReminderWeekday
} from "@/lib/project-reminder";
import type { BodyProject, ProjectSaveMode, ReferencePhotoMode } from "@/types/body-project";
import {
  bodyMeasurementMetricMeta,
  defaultBodyMeasurementSettings,
  type BodyMeasurementEntry,
  type BodyMeasurementMetric,
  type BodyMeasurementSettings
} from "@/types/body-measurement";
import type { PhotoItem } from "@/types/photo";
import { getPhotoAccessibilityMoveIndex } from "@/features/records/photo-order-accessibility";
import { PhotoPositionSheet } from "@/features/records/PhotoPositionSheet";
import { PROJECT_PHOTO_BATCH, nextProjectPhotoCount } from "@/lib/project-photo-window";

const formatDuration = (seconds: number) =>
  seconds < 60
    ? `${seconds.toFixed(1)}초`
    : `${Math.floor(seconds / 60)}분 ${Math.round(seconds % 60)}초`;

const formatDate = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "-";
  }

  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join(".");
};

const sortProjectPhotos = (photos: PhotoItem[]) =>
  [...photos].sort((first, second) => {
    const sequenceDiff = (second.sequence ?? 0) - (first.sequence ?? 0);
    if (sequenceDiff !== 0) {
      return sequenceDiff;
    }

    return new Date(second.createdAt).getTime() - new Date(first.createdAt).getTime();
  });


const PROJECT_PHOTO_PHONE_COLUMNS = 2;
const PROJECT_PHOTO_TABLET_COLUMNS = 3;
const PROJECT_PHOTO_GRID_GAP = 8;
const PROJECT_PHOTO_LONG_PRESS_MS = 320;
const PROJECT_PHOTO_TAP_DISTANCE = 12;
const PROJECT_PHOTO_PRE_DRAG_DISTANCE = 24;

const moveProjectPhoto = <T,>(items: T[], fromIndex: number, toIndex: number) => {
  if (fromIndex === toIndex) return items;
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
};

function SortableProjectPhotoTile({
  photo,
  index,
  count,
  dragCount,
  gridColumns,
  tileWidth,
  disabled,
  canReorder,
  dropTarget,
  dragSourceIndex,
  dragTargetIndex,
  onDragStart,
  onDragHover,
  onDrop,
  onDragFinish,
  onOpen,
  orderMode,
  onMoveToPosition
}: {
  photo: PhotoItem;
  index: number;
  count: number;
  dragCount: number;
  gridColumns: number;
  tileWidth: number;
  disabled: boolean;
  canReorder: boolean;
  dropTarget: boolean;
  dragSourceIndex: number | null;
  dragTargetIndex: number | null;
  onDragStart: (index: number) => void;
  onDragHover: (index: number) => void;
  onDrop: (fromIndex: number, toIndex: number) => void;
  onDragFinish: () => void;
  onOpen: () => void;
  orderMode: boolean;
  onMoveToPosition: () => void;
}) {
  const { palette } = useAppAppearance();
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const dragging = useSharedValue(false);
  const dragActivated = useSharedValue(false);
  const hoverIndex = useSharedValue(index);
  const pressStartedAt = useSharedValue(0);
  const pressStartX = useSharedValue(0);
  const pressStartY = useSharedValue(0);
  const lastTouchX = useSharedValue(0);
  const lastTouchY = useSharedValue(0);
  const tileHeight = tileWidth * (4 / 3);
  const cellWidth = tileWidth + PROJECT_PHOTO_GRID_GAP;
  const cellHeight = tileHeight + PROJECT_PHOTO_GRID_GAP;

  const updateDragPosition = useCallback(
    (translationX: number, translationY: number) => {
      "worklet";

      translateX.value = translationX;
      translateY.value = translationY;

      const startRow = Math.floor(index / gridColumns);
      const startColumn = index % gridColumns;
      const rowDelta = Math.round(translationY / cellHeight);
      const columnDelta = Math.round(translationX / cellWidth);
      const maxRow = Math.max(
        0,
        Math.ceil(dragCount / gridColumns) - 1
      );
      const targetRow = Math.max(0, Math.min(maxRow, startRow + rowDelta));
      const targetColumn = Math.max(
        0,
        Math.min(
          gridColumns - 1,
          startColumn + columnDelta
        )
      );
      const targetIndex = Math.max(
        0,
        Math.min(
          dragCount - 1,
          targetRow * gridColumns + targetColumn
        )
      );

      if (targetIndex !== hoverIndex.value) {
        hoverIndex.value = targetIndex;
        runOnJS(onDragHover)(targetIndex);
      }
    },
    [
      cellHeight,
      cellWidth,
      dragCount,
      gridColumns,
      hoverIndex,
      index,
      onDragHover,
      translateX,
      translateY
    ]
  );

  const gesture = useMemo(
    () =>
      Gesture.Manual()
        .enabled(!disabled)
        .shouldCancelWhenOutside(false)
        .onTouchesDown((event, manager) => {
          if (event.numberOfTouches !== 1 || event.changedTouches.length === 0) {
            manager.fail();
            return;
          }

          const touch = event.changedTouches[0];
          pressStartedAt.value = Date.now();
          pressStartX.value = touch.absoluteX;
          pressStartY.value = touch.absoluteY;
          lastTouchX.value = touch.absoluteX;
          lastTouchY.value = touch.absoluteY;
          hoverIndex.value = index;
          dragActivated.value = false;
        })
        .onTouchesMove((event, manager) => {
          if (event.changedTouches.length === 0) return;

          const touch = event.changedTouches[0];
          lastTouchX.value = touch.absoluteX;
          lastTouchY.value = touch.absoluteY;

          const translationX = touch.absoluteX - pressStartX.value;
          const translationY = touch.absoluteY - pressStartY.value;
          const distanceSquared =
            translationX * translationX + translationY * translationY;

          if (!dragActivated.value) {
            const elapsed = Date.now() - pressStartedAt.value;

            if (!canReorder || elapsed < PROJECT_PHOTO_LONG_PRESS_MS) {
              if (
                distanceSquared >
                PROJECT_PHOTO_PRE_DRAG_DISTANCE * PROJECT_PHOTO_PRE_DRAG_DISTANCE
              ) {
                manager.fail();
              }
              return;
            }

            dragActivated.value = true;
            dragging.value = true;
            hoverIndex.value = index;
            manager.activate();
            runOnJS(onDragStart)(index);
            runOnJS(onDragHover)(index);
          }

          updateDragPosition(translationX, translationY);
        })
        .onTouchesUp((event, manager) => {
          const touch = event.changedTouches[0];
          const touchX = touch?.absoluteX ?? lastTouchX.value;
          const touchY = touch?.absoluteY ?? lastTouchY.value;
          const translationX = touchX - pressStartX.value;
          const translationY = touchY - pressStartY.value;
          const distanceSquared =
            translationX * translationX + translationY * translationY;
          const elapsed = Date.now() - pressStartedAt.value;

          if (dragActivated.value) {
            manager.end();
            return;
          }

          manager.fail();

          if (
            elapsed < PROJECT_PHOTO_LONG_PRESS_MS &&
            distanceSquared <=
              PROJECT_PHOTO_TAP_DISTANCE * PROJECT_PHOTO_TAP_DISTANCE
          ) {
            runOnJS(onOpen)();
          }
        })
        .onTouchesCancelled((_event, manager) => {
          manager.fail();
        })
        .onEnd(() => {
          if (dragActivated.value) {
            runOnJS(onDrop)(index, hoverIndex.value);
          }
        })
        .onFinalize(() => {
          const wasDragging = dragActivated.value;
          dragActivated.value = false;
          dragging.value = false;
          translateX.value = withTiming(0, { duration: 120 });
          translateY.value = withTiming(0, { duration: 120 });

          if (wasDragging) {
            runOnJS(onDragFinish)();
          }
        }),
    [
      canReorder,
      disabled,
      dragActivated,
      dragging,
      hoverIndex,
      index,
      lastTouchX,
      lastTouchY,
      onDragFinish,
      onDragHover,
      onDragStart,
      onDrop,
      onOpen,
      pressStartedAt,
      pressStartX,
      pressStartY,
      translateX,
      translateY,
      updateDragPosition
    ]
  );

  const animatedStyle = useAnimatedStyle(() => {
    let shiftedIndex = index;

    if (
      !dragging.value &&
      dragSourceIndex !== null &&
      dragTargetIndex !== null
    ) {
      if (
        dragSourceIndex < dragTargetIndex &&
        index > dragSourceIndex &&
        index <= dragTargetIndex
      ) {
        shiftedIndex = index - 1;
      } else if (
        dragSourceIndex > dragTargetIndex &&
        index >= dragTargetIndex &&
        index < dragSourceIndex
      ) {
        shiftedIndex = index + 1;
      }
    }

    const sourceRow = Math.floor(index / gridColumns);
    const sourceColumn = index % gridColumns;
    const targetRow = Math.floor(shiftedIndex / gridColumns);
    const targetColumn = shiftedIndex % gridColumns;
    const siblingTranslateX =
      (targetColumn - sourceColumn) * cellWidth;
    const siblingTranslateY =
      (targetRow - sourceRow) * cellHeight;

    return {
      zIndex: dragging.value ? 50 : 1,
      opacity: dragging.value ? 0.94 : 1,
      transform: [
        {
          translateX: dragging.value
            ? translateX.value
            : withTiming(siblingTranslateX, { duration: 140 })
        },
        {
          translateY: dragging.value
            ? translateY.value
            : withTiming(siblingTranslateY, { duration: 140 })
        },
        {
          scale: withTiming(dragging.value ? 1.05 : 1, { duration: 100 })
        }
      ]
    };
  }, [
    cellHeight,
    cellWidth,
    gridColumns,
    dragSourceIndex,
    dragTargetIndex,
    index
  ]);

  return (
    <Animated.View style={[{ width: tileWidth }, animatedStyle]}>
    <GestureDetector gesture={gesture}>
      <Animated.View
        accessible
        accessibilityRole={canReorder ? "adjustable" : "button"}
        accessibilityLabel={`${photo.sequence ?? ""}번째 기록 ${formatDate(photo.createdAt)}`}
        accessibilityHint={canReorder ? "두 번 탭하여 사진을 엽니다. 위아래로 쓸어 순번을 바꾸거나 순번 이동 동작을 사용하세요." : "두 번 탭하여 사진을 엽니다."}
        accessibilityState={{ disabled, busy: disabled }}
        accessibilityValue={canReorder ? { min: 1, max: count, now: count - index } : undefined}
        accessibilityActions={canReorder ? [
          { name: "activate", label: "사진 열기" },
          { name: "increment", label: "다음 순번으로 이동" },
          { name: "decrement", label: "이전 순번으로 이동" },
          { name: "moveToPosition", label: "원하는 순번으로 이동" }
        ] : [{ name: "activate", label: "사진 열기" }]}
        onAccessibilityTap={onOpen}
        onAccessibilityAction={(event) => {
          if (disabled) return;
          const action = event.nativeEvent.actionName;
          if (action === "activate") onOpen();
          else if (!canReorder) return;
          else if (action === "moveToPosition") onMoveToPosition();
          else if (action === "increment" || action === "decrement") {
            onDrop(index, getPhotoAccessibilityMoveIndex(index, count, action));
          }
        }}
        style={[
          styles.photoTile,
          {
            width: tileWidth,
            height: tileHeight,
            borderColor: dropTarget ? palette.text : palette.line,
            borderWidth: dropTarget ? 2 : bodyFrameDesign.borderWidth,
            backgroundColor: palette.surfaceStrong
          }
        ]}
      >
        <Image
          source={{ uri: photo.previewUri ?? photo.uri }}
          style={styles.photoImage}
          contentFit="contain"
          cachePolicy="memory-disk"
        />
        <View pointerEvents="none" style={[styles.photoMetaOverlay, orderMode && styles.photoMetaAboveAction]}>
          <Text style={styles.photoMetaText}>
            {photo.sequence ? `#${photo.sequence}` : "기록"}
          </Text>
          <Text style={styles.photoMetaText}>{formatDate(photo.createdAt)}</Text>
        </View>
      </Animated.View>
    </GestureDetector>
    {orderMode ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${photo.sequence ?? count - index}번째 사진 순번 이동`}
        disabled={disabled}
        accessibilityState={{ disabled }}
        style={{ position: "absolute", bottom: 0, left: 0, right: 0, minHeight: bodyFrameDesign.primaryButtonHeight, justifyContent: "center", alignItems: "center", backgroundColor: palette.surface }}
        onPress={onMoveToPosition}
      >
        <Text style={{ color: palette.text, fontSize: bodyFrameTypography.caption }}>순번 이동</Text>
      </Pressable>
    ) : null}
    </Animated.View>
  );
}

export default function BodyFrameProjectDetailScreen() {
  const { id, importPhotos } = useLocalSearchParams<{ id?: string | string[]; importPhotos?: string }>();
  const openingPicker = useRef(false);
  const importVisit = useRef(0);
  const projectId = Array.isArray(id) ? id[0] : id;
  const insets = useSafeAreaInsets();
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const projectPhotoGridColumns = windowWidth >= 600
    ? PROJECT_PHOTO_TABLET_COLUMNS
    : PROJECT_PHOTO_PHONE_COLUMNS;
  const { palette, fontSizeScale } = useAppAppearance();
  const compactActions = windowWidth / (fontScale * fontSizeScale) < 300;
  const stackActions = fontScale * fontSizeScale >= 1.3 || windowWidth / (fontScale * fontSizeScale) < 320;
  const accent = palette.text;
  const { selected: modalSelectionColor, primaryText: modalSelectionText } =
    getBodyFrameControlColors(palette);
  const { primaryBackground: primaryColor, primaryText: primaryTextColor } =
    getBodyFrameControlColors(palette);
  const { isLoggedIn, subscription, user } = useAuth();
  const planEntitlements = useMemo(
    () => getPlanEntitlements({ isLoggedIn, subscription }),
    [isLoggedIn, subscription]
  );
  const upgradePlanLabel = getBodyFrameUpgradeLabel(planEntitlements.tier);
  const [project, setProject] = useState<BodyProject | null | undefined>(undefined);
  const projectActionRef = useRef<symbol | null>(null);
  const [openingProjectAction, setOpeningProjectAction] = useState(false);
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [nameDraft, setNameDraft] = useState("");
  const [targetDraft, setTargetDraft] = useState("");
  const [referenceModeDraft, setReferenceModeDraft] = useState<ReferencePhotoMode>("latest");
  // null means the user did not select a destination in this editing session.
  const [saveModeDraft, setSaveModeDraft] = useState<ProjectSaveMode | null>(null);
  const [saving, setSaving] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [detailTab, setDetailTab] = useState<"records" | "metrics" | "stats">("records");
  const [measurementSettings, setMeasurementSettings] =
    useState<BodyMeasurementSettings>(defaultBodyMeasurementSettings);
  const [measurementDraft, setMeasurementDraft] =
    useState<BodyMeasurementSettings>(defaultBodyMeasurementSettings);
  const [measurements, setMeasurements] = useState<BodyMeasurementEntry[]>([]);
  const [rememberCaptureContext, setRememberCaptureContext] = useState(true);
  const [rememberCaptureContextDraft, setRememberCaptureContextDraft] =
    useState(true);
  const [poseAlignmentEnabled, setPoseAlignmentEnabled] = useState(false);
  const [poseAlignmentDraft, setPoseAlignmentDraft] = useState(false);
  const [isImportingPhotos, setIsImportingPhotos] = useState(false);
  const [photoGridWidth, setPhotoGridWidth] = useState(0);
  const [visiblePhotoCount, setVisiblePhotoCount] = useState(PROJECT_PHOTO_BATCH);
  useEffect(() => { setVisiblePhotoCount(PROJECT_PHOTO_BATCH); }, [projectId]);
  const [photoOrderMode, setPhotoOrderMode] = useState(false);
  const [isPhotoDragging, setIsPhotoDragging] = useState(false);
  const [photoDragSourceIndex, setPhotoDragSourceIndex] = useState<number | null>(null);
  const [photoDropTargetIndex, setPhotoDropTargetIndex] = useState<number | null>(null);
  const [photoOrderSaving, setPhotoOrderSaving] = useState(false);
  const [photoPositionId, setPhotoPositionId] = useState<string | null>(null);
  const [reminderSettings, setReminderSettings] =
    useState<ProjectReminderSettings>(defaultProjectReminderSettings);
  const [reminderModalOpen, setReminderModalOpen] = useState(false);
  const [reminderEnabledDraft, setReminderEnabledDraft] = useState(false);
  const [reminderTimeDraft, setReminderTimeDraft] = useState("20:00");
  const [reminderMessageDraft, setReminderMessageDraft] = useState(
    DEFAULT_PROJECT_REMINDER_MESSAGE
  );
  const [reminderRepeatModeDraft, setReminderRepeatModeDraft] =
    useState<ProjectReminderRepeatMode>("daily");
  const [reminderWeekdaysDraft, setReminderWeekdaysDraft] =
    useState<ProjectReminderWeekday[]>([0, 1, 2, 3, 4, 5, 6]);
  const [reminderSaving, setReminderSaving] = useState(false);

  const reload = useCallback(async (isCurrent: () => boolean = () => true) => {
    if (!projectId) {
      setProject(null);
      return;
    }

    const [
      storedProject,
      storedPhotos,
      storedMeasurementSettings,
      storedMeasurements,
      storedCaptureContextState,
      storedPoseAlignmentSettings,
      storedReminderSettings
    ] = await Promise.all([
      getBodyProjectById(projectId),
      getPhotos(),
      getBodyMeasurementSettings(projectId),
      getBodyMeasurements(projectId),
      getBodyCaptureContextState(projectId),
      getBodyPoseAlignmentSettings(projectId),
      getProjectReminderSettings(projectId)
    ]);

    if (!isCurrent()) return;
    setProject(storedProject);
    setPhotos(storedPhotos);
    setMeasurementSettings(storedMeasurementSettings);
    setMeasurements(storedMeasurements);
    setRememberCaptureContext(storedCaptureContextState.enabled);
    setPoseAlignmentEnabled(storedPoseAlignmentSettings.enabled);
    setReminderSettings(storedReminderSettings);
    return storedProject;
  }, [projectId]);

  useFocusEffect(
    useCallback(() => {
      let focused = true;
      setOpeningProjectAction(false);
      void reload(() => focused).then(async (storedProject) => {
        if (focused && storedProject && !storedProject.archived) {
          await setLastActiveProjectId(storedProject.id);
        }
      }).catch(() => {
        if (!focused) return;
        setProject((current) => current ?? null);
        Alert.alert("프로젝트", "프로젝트를 불러오지 못했어요. 다시 시도해 주세요.");
      });
      return () => {
        focused = false;
        importVisit.current += 1;
        projectActionRef.current = null;
      };
    }, [reload])
  );

  const summary = useMemo(
    () => (project ? getBodyProjectProgressSummary(photos, project) : null),
    [photos, project]
  );

  const projectPhotos = useMemo(
    () =>
      project
        ? sortProjectPhotos(getBodyProjectPhotos(photos, project.id))
        : [],
    [photos, project]
  );

  const renderedPhotoCount = Math.min(visiblePhotoCount, projectPhotos.length);
  const loadMorePhotos = useCallback(() => {
    setVisiblePhotoCount((current) => current === visiblePhotoCount
      ? nextProjectPhotoCount(current, projectPhotos.length)
      : current);
  }, [projectPhotos.length, visiblePhotoCount]);

  const projectPhotoTileWidth = useMemo(
    () =>
      photoGridWidth > 0
        ? (photoGridWidth -
            PROJECT_PHOTO_GRID_GAP * (projectPhotoGridColumns - 1)) /
          projectPhotoGridColumns
        : 0,
    [photoGridWidth, projectPhotoGridColumns]
  );

  const measurementSeries = useMemo(
    () =>
      measurementSettings.enabled
        ? getBodyMeasurementSeries(
            measurements,
            measurementSettings.primaryMetric
          )
        : [],
    [
      measurementSettings.enabled,
      measurementSettings.primaryMetric,
      measurements
    ]
  );

  const resetProjectDraft = useCallback(() => {
    if (!project) return;
    setNameDraft(project.name);
    setTargetDraft(String(project.targetPhotoCount));
    setReferenceModeDraft(project.referenceMode);
    setSaveModeDraft(null);
    setMeasurementDraft(measurementSettings);
    setRememberCaptureContextDraft(rememberCaptureContext);
    setPoseAlignmentDraft(poseAlignmentEnabled);
  }, [project, measurementSettings, rememberCaptureContext, poseAlignmentEnabled]);

  const openProjectSettings = useCallback(() => {
    if (!project || project.archived || saving) return;
    resetProjectDraft();
    setSettingsOpen(true);
  }, [project, saving, resetProjectDraft]);

  const closeProjectSettings = useCallback(() => {
    if (saving) return;
    resetProjectDraft();
    setSettingsOpen(false);
  }, [resetProjectDraft, saving]);

  const saveBasicInfo = useCallback(async () => {
    if (!project || project.archived || saving) return;

    const target = /^\d+$/.test(targetDraft.trim()) ? Number(targetDraft) : NaN;
    if (!nameDraft.trim()) {
      Alert.alert("프로젝트 이름", "프로젝트 이름을 입력해 주세요.");
      return;
    }
    if (!Number.isSafeInteger(target) || target <= 0) {
      Alert.alert("목표 기록 수", "1 이상의 숫자를 입력해 주세요.");
      return;
    }

    if (
      measurementDraft.enabled &&
      !Object.values(measurementDraft.fields).some(Boolean)
    ) {
      Alert.alert("수치 기록", "기록할 수치를 하나 이상 선택해 주세요.");
      return;
    }

    if (
      target !== project.targetPhotoCount &&
      !isBodyFrameProjectTargetAllowed({
        targetPhotoCount: target,
        maxProgressPhotos: planEntitlements.maxProgressPhotos
      })
    ) {
      Alert.alert(
        "현재 플랜 한도",
        `${planEntitlements.label} 플랜에서는 프로젝트 목표를 최대 ${planEntitlements.maxProgressPhotos}장까지 설정할 수 있습니다.`
      );
      return;
    }

    const nextProjectName = nameDraft.trim();

    setSaving(true);
    try {
      if (saveModeDraft && saveModeDraft !== project.saveMode && isProjectCloudSaveMode(saveModeDraft)) {
        if (!user || !planEntitlements.canBackupToCloud) {
          Alert.alert("클라우드 구독 필요", "Pro 이상 구독으로 클라우드 프로젝트 백업을 사용할 수 있습니다.");
          return;
        }
        const eligibleProjects = await getSelectedCloudBackupProjectIds(
          user,
          planEntitlements.maxCloudBackupProjects
        );
        if (!eligibleProjects.has(project.id)) {
          Alert.alert(
            "백업 프로젝트 선택 필요",
            "먼저 계정 화면에서 이 프로젝트를 클라우드 백업 대상으로 선택해 주세요.",
            [
              { text: "취소", style: "cancel" },
              {
                text: "계정으로 이동",
                onPress: () => {
                  setSettingsOpen(false);
                  router.push({ pathname: "/account", params: { initialSection: "backup" } });
                }
              }
            ]
          );
          return;
        }
      }

      // Save the project only after its auxiliary settings have succeeded. A failed
      // preference write must not silently change where the next photo is saved.
      await Promise.all([
        measurementDraft !== measurementSettings && updateBodyMeasurementSettings(project.id, measurementDraft),
        rememberCaptureContextDraft !== rememberCaptureContext &&
          updateBodyCaptureContextEnabled(project.id, rememberCaptureContextDraft),
        poseAlignmentDraft !== poseAlignmentEnabled && updateBodyPoseAlignmentSettings(project.id, poseAlignmentDraft)
      ]);
      const updated = await updateBodyProject(project.id, {
        name: nextProjectName,
        targetPhotoCount: target,
        ...(referenceModeDraft !== project.referenceMode ? { referenceMode: referenceModeDraft } : {}),
        ...(saveModeDraft ? { saveMode: saveModeDraft } : {})
      });
      if (!updated) {
        Alert.alert("프로젝트 설정", "프로젝트를 찾을 수 없습니다. 기록 목록을 다시 열어 주세요.");
        return;
      }
      if (saveModeDraft && saveModeDraft !== project.saveMode &&
          isProjectCloudSaveMode(saveModeDraft)) {
        await enqueueProjectCloudSync({ projectId: project.id, kind: "initial" })
          .catch(() => undefined);
      }

      if (reminderSettings.enabled && nextProjectName !== project.name) {
        try {
          await syncProjectReminderProjectName({
            projectId: project.id,
            projectName: nextProjectName,
            settings: reminderSettings
          });
        } catch (error) {
          console.error("프로젝트 알림 이름 동기화에 실패했습니다.", error);
        }
      }

      await reload();
      setSettingsOpen(false);
    } catch (error) {
      Alert.alert("프로젝트 설정 저장 실패", getUserFacingErrorMessage(error, "프로젝트 설정을 저장하지 못했습니다."));
    } finally {
      setSaving(false);
    }
  }, [
    nameDraft,
    planEntitlements.label,
    planEntitlements.maxProgressPhotos,
    planEntitlements.maxCloudBackupProjects,
    planEntitlements.canBackupToCloud,
    saveModeDraft,
    referenceModeDraft,
    user,
    measurementDraft,
    measurementSettings,
    rememberCaptureContextDraft,
    rememberCaptureContext,
    poseAlignmentDraft,
    poseAlignmentEnabled,
    project,
    reload,
    reminderSettings,
    saving,
    targetDraft
  ]);

  const openReminderSettings = useCallback(() => {
    if (project?.archived) return;
    setReminderEnabledDraft(reminderSettings.enabled);
    setReminderTimeDraft(formatProjectReminderTime(reminderSettings));
    setReminderMessageDraft(reminderSettings.message);
    setReminderRepeatModeDraft(reminderSettings.repeatMode);
    setReminderWeekdaysDraft(reminderSettings.weekdays);
    setReminderModalOpen(true);
  }, [project?.archived, reminderSettings]);

  const toggleReminderWeekday = useCallback(
    (weekday: ProjectReminderWeekday) => {
      setReminderWeekdaysDraft((current) =>
        current.includes(weekday)
          ? current.filter((item) => item !== weekday)
          : [...current, weekday].sort((a, b) => a - b)
      );
    },
    []
  );

  const saveReminderSettings = useCallback(async () => {
    if (!project || project.archived || reminderSaving) return;

    const parsedTime = parseProjectReminderTime(reminderTimeDraft);
    if (!parsedTime) {
      Alert.alert("촬영 알림", "시간을 00:00~23:59 형식으로 입력해 주세요.");
      return;
    }

    if (
      reminderEnabledDraft &&
      reminderRepeatModeDraft === "selected" &&
      reminderWeekdaysDraft.length === 0
    ) {
      Alert.alert("촬영 알림", "알림을 받을 요일을 하나 이상 선택해 주세요.");
      return;
    }

    try {
      setReminderSaving(true);
      const nextSettings = await updateProjectReminderSettings({
        projectId: project.id,
        projectName: project.name,
        enabled: reminderEnabledDraft,
        message: reminderMessageDraft,
        repeatMode: reminderRepeatModeDraft,
        weekdays: reminderWeekdaysDraft,
        ...parsedTime
      });
      setReminderSettings(nextSettings);
      setReminderModalOpen(false);
    } catch (error) {
      Alert.alert(
        "촬영 알림 설정 실패",
        getUserFacingErrorMessage(
          error,
          "촬영 알림을 설정하지 못했습니다. 알림 권한을 확인해 주세요."
        )
      );
    } finally {
      setReminderSaving(false);
    }
  }, [
    project,
    reminderEnabledDraft,
    reminderMessageDraft,
    reminderRepeatModeDraft,
    reminderSaving,
    reminderTimeDraft,
    reminderWeekdaysDraft
  ]);

  const confirmArchive = useCallback(() => {
    if (!project || project.archived) return;

    Alert.alert(
      "프로젝트 보관",
      `"${project.name}" 프로젝트를 보관하시겠습니까? 사진 파일은 삭제되지 않습니다.`,
      [
        { text: "취소", style: "cancel" },
        {
          text: "보관",
          style: "destructive",
          onPress: () => {
            void (async () => {
              await Promise.all([
                archiveBodyProject(project.id, true),
                cancelProjectReminder(project.id)
              ]);
              setSettingsOpen(false);
              router.back();
            })();
          }
        }
      ]
    );
  }, [project]);

  const openProjectAction = useCallback(async (destination: "camera" | "video") => {
    if (!project || project.id !== projectId || project.archived || projectActionRef.current) return;
    const request = Symbol();
    projectActionRef.current = request;
    setOpeningProjectAction(true);
    try {
      const stored = await getBodyProjectById(project.id);
      if (projectActionRef.current !== request) return;
      if (!stored || stored.archived || stored.id !== project.id) throw new Error("Project unavailable");
      const selectedId = await setLastActiveProjectId(project.id);
      if (projectActionRef.current !== request) return;
      if (selectedId !== project.id) throw new Error("Project selection mismatch");
      if (destination === "camera") {
        router.push({ pathname: "/camera", params: { captureProjectId: project.id } });
      } else {
        router.push({ pathname: "/video-create", params: { projectId: project.id } });
      }
    } catch {
      if (projectActionRef.current !== request) return;
      projectActionRef.current = null;
      setOpeningProjectAction(false);
      Alert.alert("프로젝트 선택", "프로젝트를 선택하지 못했어요. 다시 시도해 주세요.");
    }
  }, [project, projectId]);
  const openCamera = () => openProjectAction("camera");
  const openVideo = () => openProjectAction("video");

  const importProjectPhotos = useCallback(async (fromJournal = false) => {
    if (!project || project.archived || isImportingPhotos) return;
    const visit = importVisit.current;
    const returnToJournal = () => {
      if (fromJournal && visit === importVisit.current) router.replace("/studio");
    };

    const remaining =
      planEntitlements.maxProgressPhotos === null
        ? 20
        : Math.max(
            0,
            planEntitlements.maxProgressPhotos - projectPhotos.length
          );

    if (remaining <= 0) {
      Alert.alert(
        "현재 플랜 한도",
        `${planEntitlements.label} 플랜의 프로젝트 사진 한도에 도달했습니다.`
      );
      return;
    }

    try {
      setIsImportingPhotos(true);
      const mediaAccessState = await requestMediaLibraryAccess({
        fallbackMessage: "프로젝트에 사진을 추가하려면 앨범 접근 권한이 필요합니다."
      });
      if (!isMediaLibraryAccessGranted(mediaAccessState)) {
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsMultipleSelection: true,
        selectionLimit: Math.min(20, remaining),
        exif: true,
        allowsEditing: false,
        quality: 1
      });

      if (result.canceled) {
        returnToJournal();
        return;
      }

      const assets = result.assets
        .filter((asset) => Boolean(asset.uri))
        .slice(0, remaining);
      if (assets.length === 0) {
        return;
      }

      let nextSequence = getNextBodyProjectSequence(photos, project.id);
      let importedCount = 0;
      let failedCount = 0;
      let backupFailureCount = 0;

      for (const asset of assets) {
        try {
          const savedPhoto = await saveCapturedPhoto({
            uri: asset.uri,
            width: asset.width,
            height: asset.height,
            createdAt: getExifPhotoCapturedAt(asset.exif),
            localImageLimit: planEntitlements.localImageLimit,
            projectId: project.id,
            sequence: nextSequence
          });
          importedCount += 1;
          nextSequence = (savedPhoto.sequence ?? nextSequence) + 1;

          try {
            await backupPhotoIfEnabled({
              user,
              subscription,
              photo: savedPhoto
            });
          } catch (backupError) {
            backupFailureCount += 1;
            await enqueueProjectCloudSync({ projectId: project.id, kind: "photo", itemId: savedPhoto.id });
            await recordBackupFailure({
              id: savedPhoto.id,
              kind: "photo",
              label: "프로젝트 가져온 사진",
              message: getUserFacingErrorMessage(
                backupError,
                "클라우드 백업은 완료하지 못했습니다."
              )
            });
          }
        } catch (error) {
          failedCount += 1;
          console.error("프로젝트 사진 가져오기에 실패했습니다.", error);
        }
      }

      if (fromJournal && importedCount > 0 && !failedCount && !backupFailureCount) {
        returnToJournal();
        return;
      }
      await reload();

      const details = [
        importedCount > 0 ? `${importedCount}장을 프로젝트에 추가했습니다.` : "",
        failedCount > 0 ? `${failedCount}장은 저장하지 못했습니다.` : "",
        backupFailureCount > 0
          ? "일부 사진의 클라우드 백업은 완료하지 못했습니다."
          : ""
      ]
        .filter(Boolean)
        .join(" ");

      Alert.alert(importedCount > 0 ? "사진 추가 완료" : "사진 추가 실패", details);
    } catch (error) {
      Alert.alert(
        "사진 추가 실패",
        getUserFacingErrorMessage(error, "프로젝트에 사진을 추가하지 못했습니다.")
      );
    } finally {
      setIsImportingPhotos(false);
    }
  }, [
    isImportingPhotos,
    photos,
    planEntitlements.label,
    planEntitlements.localImageLimit,
    planEntitlements.maxProgressPhotos,
    project,
    projectPhotos.length,
    reload,
    subscription,
    user
  ]);

  useFocusEffect(useCallback(() => {
    if (importPhotos !== "1") {
      openingPicker.current = false;
      return;
    }
    if (openingPicker.current || isImportingPhotos ||
        !shouldOpenJournalImport(importPhotos, projectId, project)) return;
    openingPicker.current = true;
    router.setParams({ importPhotos: "" });
    void importProjectPhotos(true);
  }, [importPhotos, importProjectPhotos, isImportingPhotos, project, projectId]));

  const handleProjectPhotoDrop = useCallback(
    async (fromIndex: number, toIndex: number) => {
      if (
        !project || project.archived ||
        photoOrderSaving ||
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= projectPhotos.length ||
        toIndex >= projectPhotos.length
      ) {
        return;
      }

      const nextDisplayedPhotos = moveProjectPhoto(
        projectPhotos,
        fromIndex,
        toIndex
      );
      const orderedPhotoIds = [...nextDisplayedPhotos]
        .reverse()
        .map((photo) => photo.id);
      const sequenceById = new Map(
        orderedPhotoIds.map((id, index) => [id, index + 1])
      );

      setPhotos((current) =>
        current.map((photo) => {
          if (photo.projectId !== project.id) return photo;
          const sequence = sequenceById.get(photo.id);
          return sequence ? { ...photo, sequence } : photo;
        })
      );
      setPhotoDropTargetIndex(null);
      setPhotoOrderSaving(true);

      try {
        await reorderBodyProjectPhotos({
          projectId: project.id,
          orderedPhotoIds
        });
        await reload();
      } catch (error) {
        await reload();
        Alert.alert(
          "순서 조정 실패",
          getUserFacingErrorMessage(
            error,
            "사진 순서를 저장하지 못했습니다. 다시 시도해 주세요."
          )
        );
      } finally {
        setPhotoOrderSaving(false);
      }
    },
    [photoOrderSaving, project, projectPhotos, reload]
  );

  if (project === undefined) {
    return (
      <View style={[styles.centered, { backgroundColor: palette.background }]}>
        <ActivityIndicator color={palette.text} />
      </View>
    );
  }

  if (!project || !summary) {
    return (
      <View style={[styles.centered, { backgroundColor: palette.background }]}>
        <Text style={[styles.emptyTitle, { color: palette.text }]}>
          프로젝트를 찾을 수 없습니다.
        </Text>
        <Pressable
          accessibilityRole="button"
          style={[styles.secondaryButton, { borderColor: palette.line }]}
          onPress={() => router.back()}
        >
          <Text style={[styles.secondaryButtonText, { color: palette.text }]}>
            돌아가기
          </Text>
        </Pressable>
      </View>
    );
  }

  const progress = Math.min(
    1,
    summary.photoCount / Math.max(1, summary.targetPhotoCount)
  );
  const progressPercent = Math.round(progress * 100);
  const actionsDisabled = project.archived || openingProjectAction || isImportingPhotos || photoOrderSaving;
  const storedSaveMode = project.cloudResumeMode ? null : project.saveMode ?? null;
  const selectedSaveMode = saveModeDraft ?? storedSaveMode;
  const comparisonPreview = getBodyFrameComparisonPhotos(projectPhotos, project.id);
  const firstPhoto = comparisonPreview?.before;
  const latestPhoto = comparisonPreview?.after;

  return (
    <View style={[styles.screen, { backgroundColor: palette.background }]}>
      <ScrollView
        style={{ marginTop: insets.top, marginBottom: insets.bottom }}
        scrollEnabled={!isPhotoDragging}
        scrollEventThrottle={64}
        onScroll={({ nativeEvent }) => {
          if (detailTab !== "records" || isPhotoDragging || photoOrderSaving || renderedPhotoCount >= projectPhotos.length) return;
          const remaining = nativeEvent.contentSize.height - nativeEvent.contentOffset.y - nativeEvent.layoutMeasurement.height;
          if (remaining < 600) loadMorePhotos();
        }}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: Math.max(16, 24 - insets.top),
            paddingBottom: 36
          }
        ]}
      >
        <View style={styles.topBar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="기록으로 돌아가기"
            style={[styles.iconButton, { borderColor: palette.controlBorder }]}
            onPress={() => router.back()}
          >
            <Feather name="chevron-left" size={bodyFrameDesign.iconSize} color={palette.text} />
          </Pressable>
          <Text numberOfLines={1} style={[styles.pageTitle, { color: palette.text }]}>{project.name}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="프로젝트 설정 열기"
            disabled={project.archived}
            style={[styles.settingsButton, { borderColor: palette.controlBorder }]}
            onPress={openProjectSettings}
          >
            <Text style={[styles.settingsButtonText, { color: palette.text }]}>설정</Text>
          </Pressable>
        </View>

        <View style={[styles.projectTabs, { backgroundColor: palette.background }]} accessibilityLabel="프로젝트 상세 메뉴">
          {([
            { id: "records", label: "기록" },
            { id: "metrics", label: "수치" },
            { id: "stats", label: "통계" }
          ] as const).map((tab) => {
            const selected = detailTab === tab.id;
            return (
              <Pressable
                key={tab.id}
                accessibilityRole="tab"
                accessibilityLabel={tab.label}
                accessibilityState={{ selected, disabled: isPhotoDragging || photoOrderSaving }}
                disabled={isPhotoDragging || photoOrderSaving}
                style={[styles.projectTab, selected && { backgroundColor: palette.surface }]}
                onPress={() => setDetailTab(tab.id)}
              >
                <Text style={[styles.projectTabLabel, { color: selected ? palette.text : palette.muted }]}>
                  {tab.label}
                </Text>
                {selected ? <View style={[styles.projectTabMarker, { backgroundColor: palette.text }]} /> : null}
              </Pressable>
            );
          })}
        </View>

        {detailTab === "records" ? (
          <>
        {projectPhotos.length < 2 ? (
          <View style={[
            styles.comparePreviewCard,
            styles.comparePreviewEmptyCard,
            { borderColor: palette.line, backgroundColor: palette.surface }
          ]}>
            <Text style={[styles.comparePreviewTitle, { color: palette.text }]}>전후 사진 비교</Text>
            <Text style={[styles.comparePreviewDetail, { color: palette.muted }]}>
              사진을 2장 이상 기록하면 비교할 수 있습니다.
            </Text>
          </View>
        ) : null}
        {projectPhotos.length > 1 && firstPhoto && latestPhoto ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="프로젝트 첫 사진과 마지막 사진 비교"
            accessibilityHint="전후 비교 화면에서 사진 두 장을 선택할 수 있습니다."
            onPress={() => router.push(`/project/${project.id}/compare` as Href)}
            style={[styles.comparePreviewCard, { borderColor: palette.line, backgroundColor: palette.surface }]}
          >
            <View style={styles.comparePreviewPair}>
              {[{ label: "첫 장", photo: firstPhoto }, { label: "끝 장", photo: latestPhoto }].map(({ label, photo }) => (
                <View key={photo.id} style={[styles.comparePreviewItem, compactActions && styles.compactPreviewItem, { backgroundColor: palette.surfaceStrong }]}>
                  <Image
                    source={{ uri: photo.previewUri ?? photo.uri }}
                    style={styles.comparePreviewImage}
                    contentFit="contain"
                    accessible={false}
                  />
                  {!compactActions ? (
                    <View style={styles.comparePreviewMeta}>
                      <Text style={styles.comparePreviewMetaText}>{label}</Text>
                    </View>
                  ) : null}
                </View>
              ))}
            </View>
            <View style={styles.comparePreviewCopy}>
              <Text style={[styles.comparePreviewTitle, { color: palette.text }]}>
                {compactActions ? "비교하기" : "전후 사진 비교하기"}
              </Text>
            </View>
            <Feather name="chevron-right" size={bodyFrameDesign.iconSize} color={palette.text} />
          </Pressable>
        ) : null}

        <View style={styles.projectHeader}>
          <View style={styles.progressHeading}>
            <Text style={[styles.progressCount, compactActions && styles.compactProgress, { color: palette.text }]}>
              기록 {summary.photoCount} / {summary.targetPhotoCount}장
            </Text>
            <Text style={[styles.progressPercent, { color: palette.muted }]}>
              {progressPercent}%
            </Text>
          </View>
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel="프로젝트 사진 기록 진행률"
            accessibilityValue={{ min: 0, max: 100, now: progressPercent }}
            style={[styles.progressTrack, { backgroundColor: palette.surfaceStrong }]}
          >
            <View
              style={[
                styles.progressFill,
                {
                  width: `${progressPercent}%`,
                  backgroundColor: accent
                }
              ]}
            />
          </View>
        </View>


        <View style={[styles.recordsFooterActions, stackActions && styles.recordsFooterActionsLargeFont]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="오늘 사진 찍기"
            disabled={actionsDisabled}
            accessibilityState={{ disabled: actionsDisabled, busy: openingProjectAction }}
            style={[
              styles.primaryAction,
              !stackActions && styles.sideBySideAction,
              { backgroundColor: primaryColor, opacity: actionsDisabled ? 0.5 : 1 }
            ]}
            onPress={() => void openCamera()}
          >
            <Feather name="camera" size={bodyFrameDesign.iconSize} color={primaryTextColor} />
            <Text style={[styles.primaryActionText, { color: primaryTextColor }]}>
              오늘 사진 찍기
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="변화 영상 만들기"
            accessibilityState={{ disabled: actionsDisabled, busy: openingProjectAction }}
            disabled={actionsDisabled}
            style={[
              styles.videoAction,
              !stackActions && styles.sideBySideAction,
              { borderColor: palette.controlBorder, opacity: actionsDisabled ? 0.5 : 1 }
            ]}
            onPress={() => void openVideo()}
          >
            <Feather name="film" size={bodyFrameDesign.iconSize} color={palette.text} />
            <Text style={[styles.videoActionText, { color: palette.text }]}>
              변화 영상 만들기
            </Text>
          </Pressable>
        </View>

        <View style={styles.recordsSection}>
          <View style={styles.sectionHeader}>
            <Text accessibilityRole="header" style={[styles.sectionTitle, { color: palette.text }]}>
              기록 {projectPhotos.length}장
            </Text>
            <View style={styles.sectionActions}>
              <Pressable
                disabled={actionsDisabled}
                accessibilityRole="button"
                accessibilityState={{ disabled: actionsDisabled, busy: isImportingPhotos }}
                style={[styles.sectionAction, { borderColor: palette.controlBorder, opacity: actionsDisabled ? 0.5 : 1 }]}
                onPress={() => void importProjectPhotos()}
              >
                <Feather name="plus" size={16} color={palette.text} />
                <Text style={[styles.sectionActionText, { color: palette.text }]}>
                  {isImportingPhotos ? "추가 중" : "사진 추가"}
                </Text>
              </Pressable>
              {!project.archived && projectPhotos.length > 1 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityHint="사진을 길게 누르거나 순번을 입력해 순서를 변경합니다."
                  accessibilityState={{ selected: photoOrderMode, disabled: actionsDisabled }}
                  style={[
                    styles.sectionAction,
                    {
                      borderColor: photoOrderMode ? palette.text : palette.controlBorder,
                      opacity: actionsDisabled ? 0.5 : 1
                    }
                  ]}
                  disabled={actionsDisabled}
                  onPress={() => {
                    setPhotoOrderMode((current) => !current);
                    setPhotoDragSourceIndex(null);
                    setPhotoDropTargetIndex(null);
                  }}
                >
                  <Feather
                    name={photoOrderMode ? "check" : "move"}
                    size={15}
                    color={palette.text}
                  />
                  <Text style={[styles.sectionActionText, { color: palette.text }]}>
                    {photoOrderMode ? "완료" : "순서 조정"}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>

          {!project.archived && (photoOrderMode || photoOrderSaving) ? (
            <Text accessibilityLiveRegion="polite" style={[styles.recordsHint, { color: palette.muted }]}>
              {photoOrderSaving
                ? "변경한 순서를 저장하는 중입니다."
                : "사진을 끌어 놓거나 순번 이동을 눌러 원하는 순번을 입력하세요."}
            </Text>
          ) : null}

          {projectPhotos.length > 0 ? (
            <View
              style={styles.photoGrid}
              onLayout={(event) => setPhotoGridWidth(event.nativeEvent.layout.width)}
            >
              {projectPhotoTileWidth > 0
                ? projectPhotos.slice(0, renderedPhotoCount).map((photo, index) => (
                    <SortableProjectPhotoTile
                      key={photo.id}
                      photo={photo}
                      index={index}
                      count={projectPhotos.length}
                      dragCount={renderedPhotoCount}
                      gridColumns={projectPhotoGridColumns}
                      tileWidth={projectPhotoTileWidth}
                      disabled={photoOrderSaving}
                      canReorder={!project.archived}
                      orderMode={!project.archived && photoOrderMode}
                      onMoveToPosition={() => setPhotoPositionId(photo.id)}
                      dropTarget={
                        isPhotoDragging && photoDropTargetIndex === index
                      }
                      dragSourceIndex={photoDragSourceIndex}
                      dragTargetIndex={photoDropTargetIndex}
                      onDragStart={(sourceIndex) => {
                        setPhotoOrderMode(true);
                        setPhotoDragSourceIndex(sourceIndex);
                        setPhotoDropTargetIndex(sourceIndex);
                        setIsPhotoDragging(true);
                      }}
                      onDragHover={setPhotoDropTargetIndex}
                      onDrop={(fromIndex, toIndex) => {
                        void handleProjectPhotoDrop(fromIndex, toIndex);
                      }}
                      onDragFinish={() => {
                        setIsPhotoDragging(false);
                        setPhotoDragSourceIndex(null);
                        setPhotoDropTargetIndex(null);
                      }}
                      onOpen={() => {
                        router.push(`/photo/${photo.id}` as Href);
                      }}
                    />
                  ))
                : null}
            </View>
          ) : (
            <View
              style={[
                styles.emptyRecords,
                { borderColor: palette.line, backgroundColor: palette.surface }
              ]}
            >
              <Feather name="image" size={32} color={palette.muted} accessible={false} />
              <Text style={[styles.emptyTitle, { color: palette.text }]}>
                아직 기록된 사진이 없습니다.
              </Text>
              <Text style={[styles.emptyDetail, { color: palette.muted }]}>
                첫 사진을 찍으면 이곳에서 확인할 수 있습니다.
              </Text>
            </View>
          )}
        </View>

        {renderedPhotoCount < projectPhotos.length ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: isPhotoDragging || photoOrderSaving }}
            disabled={isPhotoDragging || photoOrderSaving}
            style={[styles.photoAddAction, { borderColor: palette.controlBorder }]}
            onPress={loadMorePhotos}
          >
            <Text style={[styles.sectionActionText, { color: palette.text }]}>
              사진 더 보기 ({renderedPhotoCount}/{projectPhotos.length})
            </Text>
          </Pressable>
        ) : null}




          </>
        ) : null}

        {detailTab === "metrics" ? (
          <View style={styles.detailTabContent}>
            <Text style={[styles.sectionTitle, { color: palette.text }]}>수치 기록</Text>
        {measurementSettings.enabled ? (
          <BodyMeasurementSummaryCard
            metric={measurementSettings.primaryMetric}
            series={measurementSeries}
            onOpenHistory={() =>
              router.push({
                pathname: "/project/[id]/measurements",
                params: { id: project.id }
              })
            }
            onAddMeasurement={
              projectPhotos[0]
                ? () =>
                    router.push({
                      pathname: "/photo/[id]",
                      params: {
                        id: projectPhotos[0].id,
                        measurement: "1"
                      }
                    })
                : () =>
                    router.push({
                      pathname: "/project/[id]/measurements",
                      params: { id: project.id, add: "1" }
                    })
            }
          />
        ) : null}


            {!measurementSettings.enabled ? (
              <View style={[styles.emptyRecords, { borderColor: palette.line, backgroundColor: palette.surface }]}>
                <Text style={[styles.emptyTitle, { color: palette.text }]}>수치 기록을 사용하지 않는 프로젝트입니다.</Text>
                <Text style={[styles.emptyDetail, { color: palette.muted }]}>
                  프로젝트 설정에서 수치 기록을 켜면 변화 추이를 확인할 수 있습니다.
                </Text>
                <Pressable
                  accessibilityRole="button"
                  style={[styles.detailTabAction, { borderColor: palette.line }]}
                  disabled={project.archived}
                  onPress={openProjectSettings}
                >
                  <Text style={[styles.sectionActionText, { color: palette.text }]}>프로젝트 설정 열기</Text>
                </Pressable>
              </View>
            ) : (
              <Pressable
                accessibilityRole="button"
                style={[styles.detailTabAction, { borderColor: palette.line }]}
                onPress={() => router.push({ pathname: "/project/[id]/measurements", params: { id: project.id } })}
              >
                <Text style={[styles.sectionActionText, { color: palette.text }]}>전체 수치 기록 보기</Text>
                <Feather name="chevron-right" size={bodyFrameDesign.iconSize} color={palette.text} />
              </Pressable>
            )}
          </View>
        ) : null}

        {detailTab === "stats" ? (
          <View style={styles.detailTabContent}>
            <Text style={[styles.sectionTitle, { color: palette.text }]}>통계</Text>
            <View style={[styles.statSummaryCard, { borderColor: palette.line, backgroundColor: palette.surface }]}>
              <Text style={[styles.statLabel, { color: palette.muted }]}>기록 달성률</Text>
              <Text style={[styles.statValue, { color: palette.text }]}>
                {summary.photoCount} / {summary.targetPhotoCount}장 · {progressPercent}%
              </Text>
            </View>
        <View style={styles.statGrid}>
          <View
            style={[
              styles.statCard,
              { borderColor: palette.line, backgroundColor: palette.surface }
            ]}
          >
            <Text style={[styles.statLabel, { color: palette.muted }]}>시작일</Text>
            <Text style={[styles.statValue, { color: palette.text }]}>
              {formatDate(project.createdAt)}
            </Text>
          </View>
          <View
            style={[
              styles.statCard,
              { borderColor: palette.line, backgroundColor: palette.surface }
            ]}
          >
            <Text style={[styles.statLabel, { color: palette.muted }]}>변화 영상</Text>
            <Text style={[styles.statValue, { color: palette.text }]}>
              {formatDuration(summary.durationSeconds)}
            </Text>
          </View>
        </View>


        <Pressable
          accessibilityRole="button"
          accessibilityLabel="프로젝트 촬영 알림 설정"
          disabled={project.archived}
          style={[
            styles.reminderCard,
            {
              borderColor: palette.line,
              backgroundColor: palette.surface
            }
          ]}
          onPress={openReminderSettings}
        >
          <View
            style={[
              styles.reminderIcon,
              {
                borderColor: palette.line,
                backgroundColor: palette.background
              }
            ]}
          >
            <Feather
              name={reminderSettings.enabled ? "bell" : "bell-off"}
              size={18}
              color={palette.text}
            />
          </View>
          <View style={styles.reminderCopy}>
            <Text style={[styles.reminderTitle, { color: palette.text }]}>
              촬영 알림
            </Text>
            <Text style={[styles.reminderDetail, { color: palette.muted }]}>
              {reminderSettings.enabled
                ? `${formatProjectReminderSchedule(reminderSettings)} · 이 기기에서 알림`
                : "프로젝트별 시간과 요일을 정해 촬영 알림을 받을 수 있습니다."}
            </Text>
          </View>
          <Feather name="chevron-right" size={18} color={palette.muted} />
        </Pressable>


          </View>
        ) : null}

      </ScrollView>

      <PhotoPositionSheet
        currentPosition={!project.archived && photoPositionId !== null && projectPhotos.some((photo) => photo.id === photoPositionId)
          ? projectPhotos.length - projectPhotos.findIndex((photo) => photo.id === photoPositionId)
          : null}
        count={projectPhotos.length}
        onClose={() => setPhotoPositionId(null)}
        onMove={(toIndex) => {
          const fromIndex = projectPhotos.findIndex((photo) => photo.id === photoPositionId);
          setPhotoPositionId(null);
          void handleProjectPhotoDrop(fromIndex, toIndex);
        }}
      />

      <Modal
        transparent
        animationType="fade"
        visible={!project.archived && reminderModalOpen}
        onRequestClose={() => setReminderModalOpen(false)}
      >
        <KeyboardAvoidingView
          style={styles.keyboardAvoidingRoot}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
        >
          <View style={styles.modalBackdrop}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="촬영 알림 설정 닫기"
              style={StyleSheet.absoluteFill}
              onPress={() => setReminderModalOpen(false)}
            />
            <View
              style={[
                styles.reminderSheet,
                {
                  backgroundColor: palette.surface,
                  borderColor: palette.line,
                  paddingBottom: Math.max(insets.bottom + 18, 28)
                }
              ]}
              accessibilityViewIsModal
            >
              <BodyFrameSheetHandle />
              <BodyFrameSheetHeader
                title="촬영 알림"
                description={`“${project.name}” 프로젝트의 촬영 시간과 요일을 설정합니다.`}
                onClose={() => setReminderModalOpen(false)}
                closeLabel="촬영 알림 설정 닫기"
              />

              <ScrollView
                style={styles.reminderScroll}
                contentContainerStyle={styles.reminderScrollContent}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                showsVerticalScrollIndicator={false}
              >
                <View style={styles.choiceRow}>
                  {([
                    [false, "알림 끄기"],
                    [true, "알림 켜기"]
                  ] as const).map(([enabled, label]) => {
                    const active = reminderEnabledDraft === enabled;
                    return (
                      <Pressable
                        key={label}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        style={[
                          styles.choiceButton,
                          {
                            borderColor: active ? modalSelectionColor : palette.line,
                            backgroundColor: active
                              ? modalSelectionColor
                              : palette.background
                          }
                        ]}
                        onPress={() => setReminderEnabledDraft(enabled)}
                      >
                        <Text
                          style={[
                            styles.choiceText,
                            { color: active ? modalSelectionText : palette.text }
                          ]}
                        >
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                <View style={styles.reminderTimeRow}>
                  <View style={styles.reminderTimeCopy}>
                    <Text style={[styles.settingTitle, { color: palette.text }]}>
                      알림 시간
                    </Text>
                    <Text style={[styles.settingDetail, { color: palette.muted }]}>
                      24시간 형식으로 입력해 주세요.
                    </Text>
                  </View>
                  <TextInput
                    value={reminderTimeDraft}
                    onChangeText={setReminderTimeDraft}
                    editable={reminderEnabledDraft && !reminderSaving}
                    keyboardType="numbers-and-punctuation"
                    maxLength={5}
                    placeholder="20:00"
                    placeholderTextColor={palette.faint}
                    style={[
                      styles.reminderTimeInput,
                      {
                        color: palette.text,
                        borderColor: palette.line,
                        backgroundColor: palette.background,
                        opacity: reminderEnabledDraft ? 1 : 0.45
                      }
                    ]}
                  />
                </View>

                <View style={styles.reminderMessageBlock}>
                  <View style={styles.reminderRepeatHeader}>
                    <Text style={[styles.settingTitle, { color: palette.text }]}>
                      핸드폰 알림 문구
                    </Text>
                    <Text style={[styles.settingDetail, { color: palette.muted }]}>
                      알림이 도착했을 때 표시할 내용을 입력할 수 있습니다.
                    </Text>
                  </View>
                  <TextInput
                    value={reminderMessageDraft}
                    onChangeText={setReminderMessageDraft}
                    editable={reminderEnabledDraft && !reminderSaving}
                    multiline
                    maxLength={80}
                    placeholder="오늘 사진을 기록할 시간입니다."
                    placeholderTextColor={palette.faint}
                    textAlignVertical="top"
                    style={[
                      styles.reminderMessageInput,
                      {
                        color: palette.text,
                        borderColor: palette.line,
                        backgroundColor: palette.background,
                        opacity: reminderEnabledDraft ? 1 : 0.45
                      }
                    ]}
                  />
                  <Text style={[styles.reminderMessageCount, { color: palette.faint }]}>
                    {reminderMessageDraft.length}/80
                  </Text>
                </View>

                <View style={styles.reminderRepeatBlock}>
                  <View style={styles.reminderRepeatHeader}>
                    <Text style={[styles.settingTitle, { color: palette.text }]}>
                      반복
                    </Text>
                    <Text style={[styles.settingDetail, { color: palette.muted }]}>
                      매일 또는 원하는 요일만 선택할 수 있습니다.
                    </Text>
                  </View>

                  <View style={styles.choiceRow}>
                    {([
                      ["daily", "매일"],
                      ["selected", "요일 선택"]
                    ] as const).map(([mode, label]) => {
                      const active = reminderRepeatModeDraft === mode;
                      return (
                        <Pressable
                          key={mode}
                          disabled={!reminderEnabledDraft || reminderSaving}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          style={[
                            styles.choiceButton,
                            {
                              borderColor: active ? modalSelectionColor : palette.line,
                              backgroundColor: active
                                ? modalSelectionColor
                                : palette.background,
                              opacity: reminderEnabledDraft ? 1 : 0.45
                            }
                          ]}
                          onPress={() => setReminderRepeatModeDraft(mode)}
                        >
                          <Text
                            style={[
                              styles.choiceText,
                              { color: active ? modalSelectionText : palette.text }
                            ]}
                          >
                            {label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  {reminderRepeatModeDraft === "selected" ? (
                    <View style={styles.reminderWeekdayRow}>
                      {PROJECT_REMINDER_WEEKDAY_OPTIONS.map(({ label, value }) => {
                        const active = reminderWeekdaysDraft.includes(value);
                        return (
                          <Pressable
                            key={value}
                            disabled={!reminderEnabledDraft || reminderSaving}
                            accessibilityRole="button"
                            accessibilityLabel={`${label}요일 알림`}
                            accessibilityState={{ selected: active }}
                            style={[
                              styles.reminderWeekdayButton,
                              {
                                borderColor: active ? modalSelectionColor : palette.line,
                                backgroundColor: active
                                  ? palette.text
                                  : palette.background,
                                opacity: reminderEnabledDraft ? 1 : 0.45
                              }
                            ]}
                            onPress={() => toggleReminderWeekday(value)}
                          >
                            <Text
                              style={[
                                styles.reminderWeekdayText,
                                { color: active ? modalSelectionText : palette.text }
                              ]}
                            >
                              {label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  ) : null}
                </View>

                <Text style={[styles.settingHint, { color: palette.faint }]}>
                  Android 알림 권한이 꺼져 있으면 저장할 때 권한 요청이 표시됩니다. 기기 절전 정책에 따라 알림 시각이 약간 늦어질 수 있습니다.
                </Text>
              </ScrollView>

              <BodyFrameSheetFooter
                onCancel={() => setReminderModalOpen(false)}
                onConfirm={() => void saveReminderSettings()}
                confirmLabel={reminderSaving ? "저장 중" : "알림 설정 저장"}
                disabled={reminderSaving}
              />
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal
        transparent
        animationType="slide"
        visible={!project.archived && settingsOpen}
        onRequestClose={closeProjectSettings}
      >
        <KeyboardAvoidingView
          style={styles.keyboardAvoidingRoot}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
        >
        <View style={styles.modalBackdrop}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="프로젝트 설정 닫기"
            style={StyleSheet.absoluteFill}
            onPress={closeProjectSettings}
          />
          <View
            style={[
              styles.settingsSheet,
              {
                backgroundColor: palette.surface,
                borderColor: palette.line,
                paddingBottom: Math.max(insets.bottom, 16)
              }
            ]}
            accessibilityViewIsModal
          >
            <BodyFrameSheetHandle />
            <BodyFrameSheetHeader
              title="프로젝트 설정"
              onClose={closeProjectSettings}
              closeLabel="프로젝트 설정 닫기"
            />

            <ScrollView
              style={styles.settingsScroll}
              nestedScrollEnabled
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              showsVerticalScrollIndicator={false}
              contentContainerStyle={[
                styles.settingsContent,
                { paddingBottom: 16 }
              ]}
            >
              <Text style={[styles.label, { color: palette.muted }]}>이름</Text>
              <TextInput
                value={nameDraft}
                editable={!saving}
                onChangeText={setNameDraft}
                placeholder="프로젝트 이름"
                placeholderTextColor={palette.faint}
                style={[
                  styles.input,
                  {
                    color: palette.text,
                    borderColor: palette.line,
                    backgroundColor: palette.background
                  }
                ]}
              />

              <View style={styles.labelRow}>
                <Text style={[styles.label, { color: palette.muted }]}>목표 기록 수</Text>
                <Text style={[styles.limitLabel, { color: palette.faint }]}>
                  {planEntitlements.maxProgressPhotos === null
                    ? "제한 없음"
                    : `현재 플랜 최대 ${planEntitlements.maxProgressPhotos}장`}
                </Text>
              </View>
              <TextInput
                value={targetDraft}
                editable={!saving}
                onChangeText={setTargetDraft}
                keyboardType="number-pad"
                placeholder="100"
                placeholderTextColor={palette.faint}
                style={[
                  styles.input,
                  {
                    color: palette.text,
                    borderColor: palette.line,
                    backgroundColor: palette.background
                  }
                ]}
              />
              {planEntitlements.maxProgressPhotos !== null &&
              Number.parseInt(targetDraft, 10) !== project.targetPhotoCount &&
              Number.parseInt(targetDraft, 10) > planEntitlements.maxProgressPhotos &&
              upgradePlanLabel ? (
                <Pressable
                  accessibilityRole="button"
                  style={[styles.upgradeButton, { borderColor: palette.line }]}
                  onPress={() => openPlans("project", upgradePlanLabel)}
                >
                  <Text style={[styles.upgradeButtonText, { color: palette.text }]}>
                    플랜 보기 · {upgradePlanLabel}
                  </Text>
                </Pressable>
              ) : null}

              <View style={styles.settingDivider} />

              <Text style={[styles.settingTitle, { color: palette.text }]}>
                기준 사진
              </Text>
              <Text style={[styles.settingDetail, { color: palette.muted }]}>
                촬영 화면에서 몸을 맞출 반투명 기준 사진을 선택합니다.
              </Text>
              <View style={styles.choiceRow}>
                {([
                  ["latest", "최근 사진"],
                  ["first", "첫 사진"]
                ] as const).map(([mode, label]) => {
                  const active = referenceModeDraft === mode;
                  return (
                    <Pressable
                      key={mode}
                      disabled={saving}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: active, disabled: saving }}
                      onPress={() => setReferenceModeDraft(mode)}
                      style={[
                        styles.choiceButton,
                        {
                          borderColor: active ? modalSelectionColor : palette.line,
                          backgroundColor: active ? modalSelectionColor : palette.background
                        }
                      ]}
                    >
                      <Text
                        style={[
                          styles.choiceText,
                          { color: active ? modalSelectionText : palette.text }
                        ]}
                      >
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <View style={styles.settingDivider} />

              <Text style={[styles.settingTitle, { color: palette.text }]}>
                저장 및 백업
              </Text>
              <Text style={[styles.settingDetail, { color: palette.muted }]}>
                앱 보관함 · 필수 저장 (해제할 수 없음). 프로젝트에 추가할 저장 위치를 선택합니다.
              </Text>
              <View style={styles.metricChoiceGrid}>
                {PROJECT_SAVE_MODE_OPTIONS.map((option) => {
                  const active = selectedSaveMode === option.value;
                  return (
                    <Pressable
                      key={option.value}
                      disabled={saving}
                      accessibilityRole="radio"
                      accessibilityLabel={option.label}
                      accessibilityHint={option.detail}
                      accessibilityState={{ selected: active, disabled: saving }}
                      style={[
                        styles.metricChoice,
                        {
                          borderColor: active ? modalSelectionColor : palette.line,
                          backgroundColor: active ? modalSelectionColor : palette.background
                        }
                      ]}
                      onPress={() => setSaveModeDraft(option.value === storedSaveMode ? null : option.value)}
                    >
                      <Text style={[styles.choiceText, { color: active ? modalSelectionText : palette.text }]}>
                        {option.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <Text style={[styles.settingHint, { color: palette.muted }]}>
                {selectedSaveMode
                  ? PROJECT_SAVE_MODE_OPTIONS.find((item) => item.value === selectedSaveMode)?.detail
                  : project.cloudResumeMode ? getPausedSaveDescription(project.cloudResumeMode)
                  : "기존 프로젝트는 이전 공통 저장 설정을 유지합니다. 선택하면 이 프로젝트부터 새 방식이 적용됩니다."}
              </Text>
              <Text style={[styles.settingHint, { color: palette.muted }]}>
                클라우드를 포함한 방식은 Pro 이상 구독과 계정의 백업 프로젝트 선택이 필요합니다.
                이 프로젝트의 저장 방식이 공통 백업 대상 설정보다 우선합니다.
                저장 방식을 변경해도 이전 사진이나 기존 클라우드 백업이 자동 삭제되지 않습니다.
              </Text>
              <View style={styles.settingDivider} />

              <Text style={[styles.settingTitle, { color: palette.text }]}>
                촬영 설정 기억
              </Text>
              <Text style={[styles.settingDetail, { color: palette.muted }]}>
                이 프로젝트의 카메라 방향, 비율, 확대, 노출과 색감을 기억합니다. 라이트와 타이머는 자동으로 복원하지 않습니다.
              </Text>
              <View style={styles.choiceRow}>
                {([
                  [false, "사용 안 함"],
                  [true, "사용"]
                ] as const).map(([enabled, label]) => {
                  const active = rememberCaptureContextDraft === enabled;
                  return (
                    <Pressable
                      key={label}
                      accessibilityRole="button"
                      style={[
                        styles.choiceButton,
                        {
                          borderColor: active ? modalSelectionColor : palette.line,
                          backgroundColor: active
                            ? palette.text
                            : palette.background
                        }
                      ]}
                      onPress={() => setRememberCaptureContextDraft(enabled)}
                    >
                      <Text
                        style={[
                          styles.choiceText,
                          { color: active ? modalSelectionText : palette.text }
                        ]}
                      >
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <View style={styles.settingDivider} />

              <Text style={[styles.settingTitle, { color: palette.text }]}>
                자세 맞춤 도움
              </Text>
              <Text style={[styles.settingDetail, { color: palette.muted }]}>
                기준 사진과 현재 자세를 기기에서만 분석해 위치를 맞추는 안내를 표시합니다. 첫 기록 이후 사용할 수 있으며 분석 이미지는 서버로 전송하지 않습니다.
              </Text>
              <View style={styles.choiceRow}>
                {([
                  [false, "사용 안 함"],
                  [true, "사용"]
                ] as const).map(([enabled, label]) => {
                  const active = poseAlignmentDraft === enabled;
                  return (
                    <Pressable
                      key={label}
                      accessibilityRole="button"
                      style={[
                        styles.choiceButton,
                        {
                          borderColor: active ? modalSelectionColor : palette.line,
                          backgroundColor: active
                            ? palette.text
                            : palette.background
                        }
                      ]}
                      onPress={() => setPoseAlignmentDraft(enabled)}
                    >
                      <Text
                        style={[
                          styles.choiceText,
                          { color: active ? modalSelectionText : palette.text }
                        ]}
                      >
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={[styles.settingHint, { color: palette.faint }]}>
                실험 기능 · 기기 성능에 따라 분석이 자동으로 중단될 수 있습니다.
              </Text>

              <View style={styles.settingDivider} />

              <Text style={[styles.settingTitle, { color: palette.text }]}>
                수치 기록
              </Text>
              <Text style={[styles.settingDetail, { color: palette.muted }]}>
                원하는 경우 몸무게 같은 수치를 사진과 함께 기록할 수 있습니다. 직접 입력한 값은 프로젝트 백업 설정에 따라 클라우드에도 저장됩니다.
              </Text>
              <View style={styles.choiceRow}>
                {([
                  [false, "사용 안 함"],
                  [true, "사용"]
                ] as const).map(([enabled, label]) => {
                  const active = measurementDraft.enabled === enabled;
                  return (
                    <Pressable
                      key={label}
                      accessibilityRole="button"
                      style={[
                        styles.choiceButton,
                        {
                          borderColor: active ? modalSelectionColor : palette.line,
                          backgroundColor: active ? modalSelectionColor : palette.background
                        }
                      ]}
                      onPress={() =>
                        setMeasurementDraft((current) => ({ ...current, enabled }))
                      }
                    >
                      <Text
                        style={[
                          styles.choiceText,
                          { color: active ? modalSelectionText : palette.text }
                        ]}
                      >
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {measurementDraft.enabled ? (
                <>
                  <Text style={[styles.label, { color: palette.muted }]}>
                    기록 항목
                  </Text>
                  <View style={styles.metricChoiceGrid}>
                    {(Object.keys(bodyMeasurementMetricMeta) as BodyMeasurementMetric[]).map(
                      (metric) => {
                        const active = measurementDraft.fields[metric];
                        return (
                          <Pressable
                            key={metric}
                            accessibilityRole="button"
                            style={[
                              styles.metricChoice,
                              {
                                borderColor: active ? modalSelectionColor : palette.line,
                                backgroundColor: active
                                  ? palette.surfaceStrong
                                  : palette.background
                              }
                            ]}
                            onPress={() =>
                              setMeasurementDraft((current) => ({
                                ...current,
                                fields: {
                                  ...current.fields,
                                  [metric]: !current.fields[metric]
                                }
                              }))
                            }
                          >
                            <Text style={[styles.metricChoiceText, { color: palette.text }]}>
                              {bodyMeasurementMetricMeta[metric].label}
                            </Text>
                          </Pressable>
                        );
                      }
                    )}
                  </View>

                  <Text style={[styles.label, { color: palette.muted }]}>
                    대표 수치
                  </Text>
                  <View style={styles.metricChoiceGrid}>
                    {(Object.keys(bodyMeasurementMetricMeta) as BodyMeasurementMetric[])
                      .filter((metric) => measurementDraft.fields[metric])
                      .map((metric) => {
                        const active = measurementDraft.primaryMetric === metric;
                        return (
                          <Pressable
                            key={metric}
                            accessibilityRole="button"
                            style={[
                              styles.metricChoice,
                              {
                                borderColor: active ? modalSelectionColor : palette.line,
                                backgroundColor: active
                                  ? palette.text
                                  : palette.background
                              }
                            ]}
                            onPress={() =>
                              setMeasurementDraft((current) => ({
                                ...current,
                                primaryMetric: metric
                              }))
                            }
                          >
                            <Text
                              style={[
                                styles.metricChoiceText,
                                { color: active ? modalSelectionText : palette.text }
                              ]}
                            >
                              {bodyMeasurementMetricMeta[metric].label}
                            </Text>
                          </Pressable>
                        );
                      })}
                  </View>

                  <Text style={[styles.label, { color: palette.muted }]}>
                    촬영 후 기록 제안
                  </Text>
                  <View style={styles.choiceRow}>
                    {([
                      [false, "끔"],
                      [true, "켬"]
                    ] as const).map(([enabled, label]) => {
                      const active = measurementDraft.promptAfterCapture === enabled;
                      return (
                        <Pressable
                          key={label}
                          accessibilityRole="button"
                          style={[
                            styles.choiceButton,
                            {
                              borderColor: active ? modalSelectionColor : palette.line,
                              backgroundColor: active ? modalSelectionColor : palette.background
                            }
                          ]}
                          onPress={() =>
                            setMeasurementDraft((current) => ({
                              ...current,
                              promptAfterCapture: enabled
                            }))
                          }
                        >
                          <Text
                            style={[
                              styles.choiceText,
                              { color: active ? modalSelectionText : palette.text }
                            ]}
                          >
                            {label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </>
              ) : null}

              <View style={styles.settingDivider} />

              <Text style={[styles.settingTitle, { color: palette.text }]}>
                프로젝트 관리
              </Text>
              <Text style={[styles.settingDetail, { color: palette.muted }]}>
                보관하면 기록 탭과 촬영 프로젝트 선택 목록에서 숨겨집니다. 사진 파일은 유지됩니다.
              </Text>
              <Pressable
                disabled={saving}
                accessibilityRole="button"
                style={[styles.archiveButton, { borderColor: palette.line }]}
                onPress={confirmArchive}
              >
                <Text style={[styles.archiveText, { color: palette.text }]}>
                  프로젝트 보관
                </Text>
              </Pressable>
            </ScrollView>
            <View style={styles.projectSettingsFooter}>
              <BodyFrameSheetFooter
                onCancel={closeProjectSettings}
                onConfirm={() => void saveBasicInfo()}
                confirmLabel={saving ? "저장 중" : "변경 저장"}
                disabled={saving}
              />
            </View>
          </View>
        </View>
        </KeyboardAvoidingView>
      </Modal>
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
  projectTabs: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 8
  },
  projectTab: {
    flex: 1,
    minHeight: bodyFrameDesign.primaryButtonHeight,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: bodyFrameDesign.buttonRadius
  },
  projectTabLabel: {
    fontSize: bodyFrameTypography.body,
    fontWeight: "600"
  },
  projectTabMarker: {
    position: "absolute",
    bottom: 0,
    width: 40,
    height: 2
  },
  detailTabContent: {
    gap: 14,
    marginBottom: 20
  },
  detailTabAction: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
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
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 8,
    textAlign: "center",
    fontSize: bodyFrameTypography.sectionTitle,
    fontWeight: "600"
  },
  settingsButton: {
    minWidth: 54,
    minHeight: bodyFrameDesign.primaryButtonHeight,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 10,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  settingsButtonText: {
    fontSize: bodyFrameTypography.caption,
    fontWeight: "600"
  },
  projectHeader: {
    gap: 8,
    marginBottom: 8
  },
  comparePreviewCard: {
    width: "100%",
    maxWidth: 560,
    alignSelf: "center",
    minHeight: bodyFrameDesign.minTouchSize,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 10,
    marginBottom: 6,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius
  },
  comparePreviewEmptyCard: {
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 4
  },
  comparePreviewCopy: {
    flex: 1,
    minWidth: 0,
    gap: 4
  },
  comparePreviewDetail: {
    fontSize: bodyFrameTypography.caption,
    lineHeight: 18
  },
  compactPreviewItem: {
    width: 50,
    height: 70
  },
  comparePreviewTitle: {
    fontSize: bodyFrameTypography.sectionTitle,
    fontWeight: "600"
  },
  comparePreviewPair: {
    flexDirection: "row",
    gap: 4
  },
  comparePreviewItem: {
    width: 72,
    height: 110,
    overflow: "hidden"
  },
  comparePreviewImage: {
    width: "100%",
    height: "100%"
  },
  comparePreviewMeta: {
    position: "absolute",
    left: 6,
    bottom: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    backgroundColor: "rgba(0,0,0,0.72)"
  },
  comparePreviewMetaText: {
    color: "#F5F5F5",
    fontSize: bodyFrameTypography.caption,
    fontWeight: "600"
  },
  reminderCard: {
    minHeight: 72,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: 16,
    padding: 12,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius
  },
  reminderIcon: {
    width: bodyFrameDesign.minTouchSize,
    height: bodyFrameDesign.minTouchSize,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  reminderCopy: {
    flex: 1,
    minWidth: 0,
    gap: 4
  },
  reminderTitle: {
    fontSize: bodyFrameTypography.body,
    fontWeight: "600"
  },
  reminderDetail: {
    fontSize: bodyFrameTypography.caption,
    lineHeight: 18
  },
  projectName: {
    fontSize: bodyFrameTypography.projectTitle,
    lineHeight: 31,
    fontWeight: "600"
  },
  progressHeading: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 12
  },
  progressCount: {
    fontSize: bodyFrameTypography.metric,
    fontWeight: "600",
    fontVariant: ["tabular-nums"]
  },
  compactProgress: {
    fontSize: bodyFrameTypography.body
  },
  progressPercent: {
    fontSize: bodyFrameTypography.body,
    fontVariant: ["tabular-nums"]
  },
  progressTrack: {
    height: 5,
    overflow: "hidden",
    borderRadius: 3
  },
  progressFill: {
    height: "100%",
    borderRadius: 3
  },
  statSummaryCard: {
    minHeight: 76,
    justifyContent: "space-between",
    padding: 12,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius
  },
  statGrid: {
    flexDirection: "row",
    gap: 10,
    marginBottom: 16
  },
  statCard: {
    flex: 1,
    minHeight: 76,
    justifyContent: "space-between",
    padding: 12,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius
  },
  statLabel: {
    fontSize: bodyFrameTypography.caption
  },
  statValue: {
    fontSize: 16,
    fontWeight: "600"
  },
  sideBySideAction: { flex: 1 },
  primaryAction: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    flexDirection: "row",
    gap: 6,
    paddingVertical: 10,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: bodyFrameDesign.buttonRadius
  },
  recordsFooterActions: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 8
  },
  recordsFooterActionsLargeFont: {
    flexDirection: "column"
  },
  photoAddAction: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 10,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  primaryActionText: {
    flexShrink: 1,
    textAlign: "center",
    fontSize: bodyFrameTypography.button,
    fontWeight: "700"
  },
  secondaryInfoSection: {
    marginTop: 28,
    gap: 12
  },
  recordsSection: {
    gap: 8
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 10
  },
  sectionActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    maxWidth: "100%",
    gap: 8
  },
  sectionAction: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    paddingHorizontal: 10,
    borderRadius: bodyFrameDesign.buttonRadius,
    borderWidth: bodyFrameDesign.borderWidth
  },
  sectionActionText: {
    fontSize: bodyFrameTypography.caption,
    fontWeight: "600"
  },
  recordsHint: {
    fontSize: bodyFrameTypography.caption,
    lineHeight: 17
  },
  sectionTitle: {
    fontSize: bodyFrameTypography.sectionTitle,
    fontWeight: "600"
  },
  photoGrid: {
    width: "100%",
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-start",
    gap: PROJECT_PHOTO_GRID_GAP
  },
  photoTile: {
    overflow: "hidden",
    position: "relative",
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius
  },
  photoImage: {
    width: "100%",
    height: "100%"
  },
  photoMetaOverlay: {
    position: "absolute",
    left: 4,
    right: 4,
    bottom: 4,
    minHeight: 22,
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    columnGap: 6,
    paddingVertical: 3,
    paddingHorizontal: 5,
    backgroundColor: "rgba(0,0,0,0.62)"
  },
  photoMetaAboveAction: {
    bottom: bodyFrameDesign.primaryButtonHeight + 4
  },
  photoMetaText: {
    color: "#F5F5F5",
    fontSize: bodyFrameTypography.caption,
    fontWeight: "600",
    textAlign: "center",
    fontVariant: ["tabular-nums"]
  },
  emptyRecords: {
    gap: 6,
    padding: 16,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius
  },
  videoAction: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    flexDirection: "row",
    gap: 6,
    paddingVertical: 10,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius,
    alignItems: "center",
    justifyContent: "center"
  },
  videoActionText: {
    flexShrink: 1,
    textAlign: "center",
    fontSize: bodyFrameTypography.body,
    fontWeight: "600"
  },
  modalBackdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: bodyFrameSheetDesign.backdropColor
  },
  settingsSheet: {
    width: "100%",
    maxWidth: bodyFrameDesign.contentMaxWidth,
    alignSelf: "center",
    gap: 10,
    maxHeight: bodyFrameSheetDesign.maxHeight,
    paddingHorizontal: bodyFrameDesign.horizontalPadding,
    paddingTop: 10,
    borderWidth: bodyFrameDesign.borderWidth,
    borderTopLeftRadius: bodyFrameDesign.bottomSheetRadius,
    borderTopRightRadius: bodyFrameDesign.bottomSheetRadius
  },
  keyboardAvoidingRoot: {
    flex: 1
  },
  reminderSheet: {
    width: "100%",
    maxWidth: bodyFrameDesign.contentMaxWidth,
    alignSelf: "center",
    maxHeight: bodyFrameSheetDesign.maxHeight,
    gap: 16,
    paddingHorizontal: bodyFrameDesign.horizontalPadding,
    paddingTop: 10,
    borderWidth: bodyFrameDesign.borderWidth,
    borderTopLeftRadius: bodyFrameDesign.bottomSheetRadius,
    borderTopRightRadius: bodyFrameDesign.bottomSheetRadius
  },
  reminderScroll: {
    flexShrink: 1,
    minHeight: 0
  },
  reminderScrollContent: {
    gap: 16,
    paddingBottom: 4
  },
  reminderSheetTitleWrap: {
    flex: 1,
    minWidth: 0,
    gap: 5,
    paddingVertical: 2
  },
  reminderTimeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12
  },
  reminderTimeCopy: {
    flex: 1,
    minWidth: 0,
    gap: 4
  },
  reminderTimeInput: {
    width: 92,
    minHeight: bodyFrameDesign.minTouchSize,
    paddingHorizontal: 10,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius,
    fontSize: 18,
    fontWeight: "600",
    textAlign: "center",
    fontVariant: ["tabular-nums"]
  },
  reminderMessageBlock: {
    gap: 8
  },
  reminderMessageInput: {
    minHeight: 84,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius,
    fontSize: bodyFrameTypography.body,
    lineHeight: 20
  },
  reminderMessageCount: {
    alignSelf: "flex-end",
    fontSize: bodyFrameTypography.caption
  },
  reminderRepeatBlock: {
    gap: 10
  },
  reminderRepeatHeader: {
    gap: 4
  },
  reminderWeekdayRow: {
    flexDirection: "row",
    gap: 6
  },
  reminderWeekdayButton: {
    minWidth: bodyFrameDesign.minTouchSize,
    minHeight: bodyFrameDesign.minTouchSize,
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  reminderWeekdayText: {
    fontSize: bodyFrameTypography.caption,
    fontWeight: "700"
  },
  sheetHeader: {
    minHeight: bodyFrameDesign.minTouchSize,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    marginBottom: 10
  },
  sheetTitle: {
    flex: 1,
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "600",
    includeFontPadding: false
  },
  sheetActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8
  },
  sheetCloseButton: {
    minHeight: bodyFrameDesign.minTouchSize,
    justifyContent: "center",
    paddingHorizontal: 12,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  sheetCloseText: {
    fontSize: bodyFrameTypography.caption,
    fontWeight: "600"
  },
  projectSettingsFooter: { paddingTop: 8 },
  settingsScroll: {
    flexShrink: 1,
    minHeight: 0
  },
  settingsContent: {
    gap: 10
  },
  labelRow: {
    marginTop: 2,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10
  },
  label: {
    fontSize: bodyFrameTypography.caption
  },
  limitLabel: {
    fontSize: bodyFrameTypography.caption
  },
  input: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    paddingHorizontal: 12,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius,
    fontSize: 15
  },
  upgradeButton: {
    minHeight: bodyFrameDesign.minTouchSize,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  upgradeButtonText: {
    fontSize: 13,
    fontWeight: "600"
  },
  settingDivider: {
    height: 12
  },
  settingTitle: {
    fontSize: 16,
    fontWeight: "600"
  },
  settingDetail: {
    fontSize: 13,
    lineHeight: 19
  },
  settingHint: {
    fontSize: bodyFrameTypography.caption,
    lineHeight: 17
  },
  choiceRow: {
    flexDirection: "row",
    gap: 8
  },
  choiceButton: {
    minHeight: bodyFrameDesign.minTouchSize,
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  choiceText: {
    fontSize: 13,
    fontWeight: "600"
  },
  metricChoiceGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8
  },
  metricChoice: {
    minWidth: "47%",
    minHeight: bodyFrameDesign.minTouchSize,
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 10,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  metricChoiceText: {
    fontSize: bodyFrameTypography.caption,
    fontWeight: "600"
  },
  saveButton: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: bodyFrameDesign.buttonRadius,
    paddingHorizontal: 12
  },
  saveButtonText: {
    fontSize: bodyFrameTypography.button,
    fontWeight: "700"
  },
  archiveButton: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  archiveText: {
    fontSize: bodyFrameTypography.button,
    fontWeight: "600"
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: "600"
  },
  emptyDetail: {
    fontSize: bodyFrameTypography.body,
    lineHeight: 20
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
    fontSize: 13,
    fontWeight: "600"
  }
});
