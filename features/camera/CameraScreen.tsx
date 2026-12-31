import { AppText as Text, AppTextInput as TextInput } from "@/components/app-text";
import { PlayUpdateDialog } from "@/components/play-update-dialog";
import { isCameraUpdateReady } from "@/lib/play-updates/session";
import { createAppOnlySaveFallback } from "@/features/camera/camera-save-fallback";
import {
  finishCaptureRecovery, getFailedCaptures, getRetryTargets,
  lockCaptureRecovery, restoreFailedCaptures, retainFailedCapture,
  subscribeFailedCaptures, unlockCaptureRecovery
} from "@/features/camera/capture-recovery";
import {
  Feather } from "@expo/vector-icons";
import { PrivateNativeImage as NativeImage } from "@/components/private-media-image";
import { CAMERA_CAPTURE_TIMEOUT_MESSAGE,
  CameraCaptureTimeoutError,
  waitForCameraCapture } from "@/lib/camera-capture-timeout";
import * as Haptics from "expo-haptics";
import * as ImagePicker from "expo-image-picker";
import { router,
  useFocusEffect,
  usePathname } from "expo-router";
import { useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  type AppStateStatus,
  KeyboardAvoidingView,
  Linking,
  type LayoutChangeEvent,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View
} from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, {
  FadeIn,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Camera,
  useCameraDevices,
  useCameraPermission,
  usePhotoOutput,
  type CameraRef,
  type FlashMode
} from "react-native-vision-camera";

import { nextJournalTimer, showJournalGuide } from "@/lib/quick-journal";
import type { JournalStart } from "@/features/camera/JournalWelcome";
import { AppGuideOverlay } from "@/components/app-guide-overlay";
import { CameraGuideOverlay } from "@/components/camera-guide-overlay";
import { PhotoReferenceOverlay, type PhotoReferenceOverlayHandle } from "@/components/photo-reference-overlay";
import { bodyFrameDarkColors, colors, journalAccent } from "@/constants/app-theme";
import { GUIDE_LABELS, GUIDE_TYPES, type GuideType } from "@/constants/camera-guides";
import {
  CameraSettingToggleRow,
  CameraShutterSoundChoice,
  ExposureBiasControl,
  GuideSizeSlider,
  SmoothValueSlider
} from "@/features/camera/camera-screen.components";
import {
  CAMERA_FOCUS_CONTROLS_DISMISS_MS,
  CAMERA_FOCUS_CONTROLS_FADE_MS,
  CAMERA_FOCUS_INDICATOR_RADIUS,
  CAMERA_FOCUS_LOCK_BUTTON_SIZE,
  EXPOSURE_CONTROL_HEIGHT,
  EXPOSURE_CONTROL_MARGIN,
  EXPOSURE_CONTROL_OFFSET_Y,
  EXPOSURE_CONTROL_WIDTH
} from "@/features/camera/camera-screen.constants";
import {
  clampGridGuideLinePositions,
  getDefaultGridGuideLinePositions,
  getNearestGridGuideLine,
  getNearestGuideShapePoint,
  isShapeGuide,
  updateGridGuideLineFromPoint,
  updateGuideShapePointFromPoint
} from "@/features/camera/camera-screen.helpers";
import {
  CAMERA_COLOR_ADJUST_MAX,
  CAMERA_COLOR_ADJUST_MIN,
  CAMERA_COLOR_TEMPERATURE_COOL,
  CAMERA_COLOR_TEMPERATURE_WARM,
  CAMERA_COLOR_TINT_GREEN,
  CAMERA_COLOR_TINT_MAGENTA,
  CAMERA_EXPOSURE_BIAS_MAX,
  CAMERA_EXPOSURE_BIAS_MIN,
  CAMERA_FACING_OPTIONS,
  CAMERA_FLASH_OPTIONS,
  CAMERA_FLIP_HORIZONTAL_TOLERANCE,
  CAMERA_FLIP_SWIPE_THRESHOLD,
  CAMERA_PREVIEW_BOTTOM_RESERVED,
  CAMERA_PREVIEW_CONTROL_GAP,
  CAMERA_PREVIEW_OVERLAY_SETUP_BOTTOM_RESERVED,
  CAMERA_PREVIEW_TOP_RESERVED,
  CAMERA_QUALITY_OPTIONS,
  CAMERA_RATIO_OPTIONS,
  CAMERA_SAVE_SCOPE_OPTIONS,
  CAMERA_SESSION_RECOVERY_DELAY_MS,
  CAMERA_TIMER_OPTIONS,
  CAMERA_ZOOM_MAX,
  CAMERA_ZOOM_MIN,
  GUIDE_COLOR_OPTIONS,
  GUIDE_SIZE_OPTIONS,
  GUIDE_STROKE_WIDTH_OPTIONS,
  OVERLAY_OPACITY_MAX,
  OVERLAY_OPACITY_MIN,
  cameraRatioAspect,
  clampCameraColorAdjustment,
  formatCameraExposureValue,
  formatCameraSignedValue,
  getCameraColorOverlayColor,
  getCameraDeviceLensTypes,
  getCameraFocusMeteringModes,
  getCameraNeutralOverlayColor,
  getCameraSaturationOverlayColor,
  getCameraZoomFactorFromPercent,
  getCameraZoomPercentFromFactor,
  getCameraZoomPresetFactor,
  getCameraZoomPresets,
  getPreferredCameraDevice,
  sleep,
  type CameraControlPanel,
  type CameraQualityValue,
  type CameraSettingsPatch,
  type CameraTimerValue,
  type CameraZoomPreset
} from "@/features/camera/camera-screen.model";
import { styles } from "@/features/camera/camera-screen.styles";
import { useAppAppearance } from "@/lib/app-appearance";
import { useAuth } from "@/lib/auth-context";
import { getBodyProjectById } from "@/lib/body-project-library";
import { getPausedSaveDescription, getProjectSaveTargets, PROJECT_SAVE_MODE_OPTIONS, isProjectCloudSaveMode } from "@/lib/project-save-policy";
import type { ProjectSaveMode } from "@/types/body-project";
import { clearBackupFailure, recordBackupFailure } from "@/lib/backup-failure-queue";
import { enqueueProjectCloudSync } from "@/lib/project-cloud-sync-queue";
import { requestPhotoSavePermission } from "@/lib/trip-clip-export";
import { calculateGuidePositionDragOffset, clampGuidePositionOffset } from "@/lib/camera-guide-position";
import { getNormalizedCameraFocusPoint, getTapExposureControlPosition } from "@/lib/camera-focus-controls";
import { createCameraZoomSession } from "@/lib/camera-zoom-session";
import { createCameraExposureSession } from "@/lib/camera-exposure-session";
import { backupPhotoIfEnabled } from "@/lib/cloud-backup";
import {
  GUIDE_STROKE_WIDTH_MAX,
  GUIDE_STROKE_WIDTH_MIN,
  defaultAppSettings,
  defaultGridGuideLinePositions,
  defaultGuideShapePoints,
  createCameraSaveScope,
  getAppSettings,
  getCameraSaveScopeTargets,
  getGuideSizeBounds,
  normalizeCameraZoomPercent,
  updateAppSettings,
  type CameraColorSlot,
  type CameraColorValues,
  type CameraFacing,
  type CameraSaveTarget,
  type CameraShutterSoundMode,
  type CameraSaveScope,
  type GridGuideLineKey,
  type GridGuideLinePositions,
  type GuideShapePoints
} from "@/lib/app-settings";
import {
  getBodyFrameCameraSessionSnapshot,
  reserveBodyFrameCameraCapture,
  finishBodyFrameCameraCapture,
  type ReservedBodyFrameCapture,
  isBodyFrameCameraCaptureBlocked,
  subscribeBodyFrameCameraSession
} from "@/lib/body-frame-camera-session";
import {
  getBodyCaptureContextState,
  saveBodyCaptureContext
} from "@/lib/body-frame-capture-context";
import { analyzeAndroidPose } from "@/lib/android-pose-alignment";
import {
  BODY_POSE_ANALYSIS_INTERVAL_MS,
  getBodyPoseGuidance
} from "@/lib/body-pose-alignment";
import { getPlanEntitlements } from "@/lib/plan-entitlements";
import { isMediaLibraryAccessGranted, requestMediaLibraryAccess } from "@/lib/request-media-library-access";
import { deleteLocalFile, getRecentPhoto, saveCapturedPhoto, saveCapturedPhotoToDevice } from "@/lib/photo-library";
import { getUserFacingErrorMessage } from "@/lib/user-facing-error";
import type { BodyCaptureContext } from "@/types/body-capture-context";
import type {
  BodyPoseGuidance,
  BodyPoseMetrics
} from "@/types/body-pose-alignment";
import type { PhotoItem, PhotoRatioLabel, SaveCapturedPhotoInput } from "@/types/photo";
type CameraScreenProps = {
  captureTargetReady?: boolean;
  projectReferenceMode?: "first" | "latest";
  onProjectReferenceModeChange?: (projectId: string, mode: "first" | "latest") => Promise<void>;
  projectSaveMode?: ProjectSaveMode | null;
  projectCloudResumeMode?: "cloud" | "local_cloud";
  onProjectSaveModeChange?: (projectId: string, mode: ProjectSaveMode) => Promise<void>;
  onPhotoSaved?: (photo: PhotoItem) => void;
  onReviewReady?: () => void;
  reviewingFirst?: boolean;
  prepareJournal?: JournalStart["prepare"];
  checkingJournal?: boolean;
  externalModalOpen?: boolean;
  headerCenter?: ReactNode;
  footerStatus?: ReactNode;
  onHeaderBottomChange?: (bottom: number) => void;
};

const CAMERA_PERMISSION_RECOVERY_TIMEOUT_MS = 3_000;
const CAMERA_PERMISSION_RECOVERY_POLL_MS = 50;

export default function CameraScreen({
  captureTargetReady = true,
  projectReferenceMode = "latest",
  onProjectReferenceModeChange,
  projectSaveMode = null,
  projectCloudResumeMode,
  onProjectSaveModeChange,
  onPhotoSaved,
  onReviewReady,
  reviewingFirst = false,
  prepareJournal,
  checkingJournal = false,
  externalModalOpen = false,
  headerCenter,
  footerStatus,
  onHeaderBottomChange
}: CameraScreenProps = {}) {
  const [isReferenceModeChanging, setIsReferenceModeChanging] = useState(false);
  const referenceModeChangeInProgressRef = useRef(false);
  const { user, subscription, isAuthLoading } = useAuth();
  const captureOwnerId = user?.uid ?? null;
  const ownerRef = useRef(captureOwnerId);
  ownerRef.current = captureOwnerId;
  const failedCaptures = useSyncExternalStore(subscribeFailedCaptures, getFailedCaptures, getFailedCaptures);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const updatePath = usePathname();
  const { palette, fontSizeScale } = useAppAppearance();
  const { width, fontScale } = useWindowDimensions();
  const wrapReferenceActions = width < 380 || fontScale * fontSizeScale > 1.2;
  const planEntitlements = useMemo(
    () => getPlanEntitlements({ isLoggedIn: Boolean(user), subscription }),
    [subscription, user]
  );
  const canSelectCloudSaveTarget = planEntitlements.canBackupToCloud;
  const bodyFrameCameraSession = useSyncExternalStore(
    subscribeBodyFrameCameraSession,
    getBodyFrameCameraSessionSnapshot,
    getBodyFrameCameraSessionSnapshot
  );
  const ownerCaptures = isAuthLoading ? [] : failedCaptures.filter(item => item.ownerId === captureOwnerId);
  const failedCapture = ownerCaptures.find(item => item.projectId === bodyFrameCameraSession.projectId) ?? ownerCaptures[0];
  const bodyFrameCaptureBlocked =
    !captureTargetReady ||
    Boolean(bodyFrameCameraSession.captureBlockedReason) ||
    isBodyFrameCameraCaptureBlocked();
  const bodyFrameCaptureAllowed = !bodyFrameCaptureBlocked;
  const cameraRef = useRef<CameraRef>(null);
  const referenceOverlayRef = useRef<PhotoReferenceOverlayHandle>(null);
  const pendingSettingsPatchRef = useRef<CameraSettingsPatch | null>(null);
  const settingsSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const {
    hasPermission: hasCameraPermission,
    canRequestPermission: canRequestCameraPermission,
    requestPermission: requestCameraPermission
  } = useCameraPermission();
  const [guideVisible, setGuideVisible] = useState(true);
  const [guide, setGuide] = useState<GuideType>("circle");
  const [guideSize, setGuideSize] = useState(44);
  const [guideSizeInput, setGuideSizeInput] = useState("44");
  const [guideStrokeWidth, setGuideStrokeWidth] = useState(1);
  const [guideColor, setGuideColor] = useState<string>(GUIDE_COLOR_OPTIONS[0].value);
  const [guideLineOpacity, setGuideLineOpacity] = useState(defaultAppSettings.guideLineOpacity);
  const [guideOffsetX, setGuideOffsetX] = useState(0);
  const [guideOffsetY, setGuideOffsetY] = useState(0);
  const [guideOffsetFrameWidth, setGuideOffsetFrameWidth] = useState(0);
  const [guideOffsetFrameHeight, setGuideOffsetFrameHeight] = useState(0);
  const [gridGuideLinePositions, setGridGuideLinePositions] =
    useState<GridGuideLinePositions>(defaultGridGuideLinePositions);
  const [guideShapePoints, setGuideShapePoints] =
    useState<GuideShapePoints>(defaultGuideShapePoints);
  const [isGuidePositionAdjusting, setIsGuidePositionAdjusting] = useState(false);
  const [isGuideShapePointAdjusting, setIsGuideShapePointAdjusting] = useState(false);
  const [isGridLineControlAdjusting, setIsGridLineControlAdjusting] = useState(false);
  const [selectedGridGuideLine, setSelectedGridGuideLine] =
    useState<GridGuideLineKey | null>(null);
  const [selectedGuideShapePointIndex, setSelectedGuideShapePointIndex] =
    useState<number | null>(null);
  const [guideSettingsOpen, setGuideSettingsOpen] = useState(false);
  const [cameraSettingsOpen, setCameraSettingsOpen] = useState(false);
  const [appGuideBlocking, setAppGuideBlocking] = useState(true);
  const [activeCameraControlPanel, setActiveCameraControlPanel] =
    useState<CameraControlPanel | null>(null);
  const [shutterTimer, setShutterTimer] = useState<CameraTimerValue>(0);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [hapticEnabled, setHapticEnabled] = useState(true);
  const [photoQuality, setPhotoQuality] = useState<CameraQualityValue>("high");
  const [cameraRatio, setCameraRatio] = useState<PhotoRatioLabel>(defaultAppSettings.cameraRatio);
  const [cameraSaveScope, setCameraSaveScope] = useState<CameraSaveScope>(defaultAppSettings.cameraSaveScope);
  const [cameraShutterSoundMode, setCameraShutterSoundMode] =
    useState<CameraShutterSoundMode>("silent");
  const [cameraFacing, setCameraFacing] = useState<CameraFacing>("back");
  const [flashMode, setFlashMode] = useState<FlashMode>("off");
  const [torchEnabled, setTorchEnabled] = useState(false);
  const [zoomPercent, setZoomPercent] = useState(0);
  const [cameraFocusTap, setCameraFocusTap] = useState<{ x: number; y: number } | null>(null);
  const [focusIndicatorVisible, setFocusIndicatorVisible] = useState(false);
  const [cameraFocusLocked, setCameraFocusLocked] = useState(false);
  const [cameraExposureBias, setCameraExposureBias] = useState(defaultAppSettings.cameraExposureBias);
  const [exposureUnavailable, setExposureUnavailable] = useState(false);
  const [cameraColorTemperature, setCameraColorTemperature] = useState(defaultAppSettings.cameraColorTemperature);
  const [cameraColorTint, setCameraColorTint] = useState(defaultAppSettings.cameraColorTint);
  const [cameraBrightness, setCameraBrightness] = useState(defaultAppSettings.cameraBrightness);
  const [cameraContrast, setCameraContrast] = useState(defaultAppSettings.cameraContrast);
  const [cameraSaturation, setCameraSaturation] = useState(defaultAppSettings.cameraSaturation);
  const [cameraColorSlots, setCameraColorSlots] = useState(defaultAppSettings.cameraColorSlots);
  const [selectedCameraColorSlot, setSelectedCameraColorSlot] =
    useState(defaultAppSettings.selectedCameraColorSlot);
  const [isCameraReady, setIsCameraReady] = useState(false);
  const [cameraStartedRevision, setCameraStartedRevision] = useState(0);
  const [isCameraScreenFocused, setIsCameraScreenFocused] = useState(false);
  const [appState, setAppState] = useState<AppStateStatus>(AppState.currentState);
  const [cameraRecoveryPending, setCameraRecoveryPending] = useState(false);
  const [cameraStartupSlow, setCameraStartupSlow] = useState(false);
  const connectionAttempts = useRef(0);
  const [cameraSessionRestartKey, setCameraSessionRestartKey] = useState(0);
  const [isCapturing, setIsCapturing] = useState(false);
  const [pendingPhotoSaveCount, setPendingPhotoSaveCount] = useState(0);
  const [photoSaveStage, setPhotoSaveStage] = useState<"app" | "device" | "cloud" | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  useEffect(() => {
    if (!isCameraScreenFocused) return;
    void restoreFailedCaptures().catch(() => setErrorMessage("저장하지 못한 촬영본을 불러오지 못했습니다. 저장 공간을 확인해 주세요."));
  }, [isCameraScreenFocused]);
  const [poseGuidance, setPoseGuidance] = useState<BodyPoseGuidance | null>(null);
  const [referenceUri, setReferenceUri] = useState<string | null>(null);
  const [referencePhotoVisible, setReferencePhotoVisible] = useState(
    defaultAppSettings.referencePhotoVisible
  );
  const [overlayOpacity, setOverlayOpacity] = useState(0.42);
  const defaultOverlayOpacity = useRef(0.4);
  const [overlaySetupActive, setOverlaySetupActive] = useState(false);
  const [overlayLocked, setOverlayLocked] = useState(false);
  const [overlayResetKey, setOverlayResetKey] = useState(0);
  const [recentPhoto, setRecentPhoto] = useState<PhotoItem | null>(null);
  const [cameraFrame, setCameraFrame] = useState({ width: 0, height: 0 });
  const [cameraPreviewViewport, setCameraPreviewViewport] = useState({ width: 0, height: 0 });
  const [cameraTopBarHeight, setCameraTopBarHeight] = useState(0);
  const [cameraControlsHeight, setCameraControlsHeight] = useState(0);
  const [referencePanelHeight, setReferencePanelHeight] = useState(0);
  const guideOffsetXValue = useSharedValue(0);
  const guideOffsetYValue = useSharedValue(0);
  const guideDragStartX = useSharedValue(0);
  const guideDragStartY = useSharedValue(0);
  const guidePinchStartSize = useSharedValue(44);
  const cameraPinchStartZoomPercent = useSharedValue(0);
  const focusControlsOpacity = useSharedValue(0);
  const focusIndicatorScale = useSharedValue(1);
  const guideSizeRef = useRef(44);
  const guideOffsetRef = useRef({ x: 0, y: 0 });
  const gridGuideLinePositionsRef = useRef<GridGuideLinePositions>(
    defaultGridGuideLinePositions
  );
  const guideShapePointsRef = useRef<GuideShapePoints>(defaultGuideShapePoints);
  const selectedGridGuideLineRef = useRef<GridGuideLineKey | null>(null);
  const selectedGuideShapePointIndexRef = useRef<number | null>(null);
  const cameraFocusLockedRef = useRef(false);
  const cameraFocusActionTokenRef = useRef(0);
  const cameraExposureBiasRef = useRef(defaultAppSettings.cameraExposureBias);
  const cameraTorchAppliedRef = useRef(false);
  const focusIndicatorTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cameraRecoveryTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timedCaptureTokenRef = useRef(0);
  const isTimedCapturePendingRef = useRef(false);
  const isCameraReadyRef = useRef(false);
  const isCameraSessionActiveRef = useRef(false);
  const cameraZoomReadySessionKeyRef = useRef<string | null>(null);
  const cameraZoomSession = useMemo(() => createCameraZoomSession((error) => {
    if (__DEV__) {
      console.warn("[camera] zoom update failed", error);
    }
    setErrorMessage("카메라 확대를 적용하지 못했습니다. 다시 시도해 주세요.");
  }), []);
  const cameraExposureSession = useMemo(() => createCameraExposureSession((error, failedBias) => {
    if (__DEV__) {
      console.warn("[camera] exposure update failed", error);
    }
    if (failedBias === undefined || failedBias !== cameraExposureBiasRef.current) return;
    // Exposure is optional. Keep reference photo controls and capture recovery accessible.
    setExposureUnavailable(true);
    if (failedBias !== defaultAppSettings.cameraExposureBias) {
      cameraExposureBiasRef.current = defaultAppSettings.cameraExposureBias;
      setCameraExposureBias(defaultAppSettings.cameraExposureBias);
    }
  }, () => setExposureUnavailable(false)), []);
  const stopCameraZoomSession = useCallback(() => {
    // Both native control promises belong to the current started camera session.
    cameraZoomReadySessionKeyRef.current = null;
    cameraZoomSession.stop();
    cameraExposureSession.stop();
  }, [cameraExposureSession, cameraZoomSession]);
  const cameraNativeCaptureInProgressRef = useRef(false);
  const captureSaveQueueTailRef = useRef<Promise<void>>(Promise.resolve());
  const poseAnalysisBusyRef = useRef(false);
  const poseSnapshotPromiseRef = useRef<Promise<void> | null>(null);
  const poseAlignmentWasAlignedRef = useRef(false);
  const insets = useSafeAreaInsets();
  const bottomSafePadding = Math.max(insets.bottom + 10, 24);
  const bottomModalPadding = Math.max(insets.bottom + 18, 28);
  const modalSafeStyle = useMemo(
    () => ({
      paddingTop: Math.max(insets.top + 14, 14),
      paddingBottom: Math.max(insets.bottom + 14, 14)
    }),
    [insets.bottom, insets.top]
  );
  const isCameraModalOpen = guideSettingsOpen || cameraSettingsOpen || externalModalOpen;
  const controlsStyle = overlaySetupActive
    ? [styles.controls, { paddingBottom: bottomSafePadding }]
    : styles.controls;
  const isLineGuideActive = guideVisible;
  const referenceOverlayVisible = referencePhotoVisible;
  const activeReferenceUri = referenceUri ?? bodyFrameCameraSession.automaticReferenceUri;
  const hasReferenceSource = Boolean(activeReferenceUri);
  const hasReferenceOverlay = referenceOverlayVisible && hasReferenceSource;
  const isPhotoGuideActive = hasReferenceOverlay;
  const isPhotoSavePending = pendingPhotoSaveCount > 0;
  const readyForPlayUpdate = isCameraUpdateReady({
    path: updatePath,
    permission: hasCameraPermission,
    focused: isCameraScreenFocused,
    ready: isCameraReady && !cameraRecoveryPending,
    authLoading: isAuthLoading,
    modalOpen: isCameraModalOpen || Boolean(onReviewReady),
    guideBlocking: appGuideBlocking,
    capturing: isCapturing,
    saving: isPhotoSavePending || Boolean(failedCapture),
    countdown,
    adjusting: overlaySetupActive || activeCameraControlPanel !== null,
  });
  useEffect(() => {
    // A manually picked guide belongs to the project where it was selected.
    setReferenceUri(null);
    setOverlaySetupActive(false);
  }, [bodyFrameCameraSession.projectRevision]);
  const guideSizeBounds = useMemo(() => getGuideSizeBounds(guide), [guide]);
  const applyGridGuideLinePositionsState = useCallback(
    (nextPositions: GridGuideLinePositions) => {
      const clampedPositions = clampGridGuideLinePositions(nextPositions);
      gridGuideLinePositionsRef.current = clampedPositions;
      setGridGuideLinePositions(clampedPositions);
      return clampedPositions;
    },
    []
  );
  const applyGuideShapePointsState = useCallback((nextShapePoints: GuideShapePoints) => {
    guideShapePointsRef.current = nextShapePoints;
    setGuideShapePoints(nextShapePoints);
    return nextShapePoints;
  }, []);
  const flushQueuedAppSettingsUpdates = useCallback(async () => {
    const nextPatch = pendingSettingsPatchRef.current;
    if (!nextPatch) {
      return;
    }

    pendingSettingsPatchRef.current = null;
    try {
      await updateAppSettings(nextPatch);
    } catch (error) {
      const pendingPatch = pendingSettingsPatchRef.current ?? {};
      pendingSettingsPatchRef.current = {
        ...nextPatch,
        ...pendingPatch
      };
      throw error;
    }
  }, []);
  const queueAppSettingsUpdate = useCallback(
    (updates: CameraSettingsPatch) => {
      pendingSettingsPatchRef.current = {
        ...pendingSettingsPatchRef.current,
        ...updates
      };
      settingsSaveChainRef.current = settingsSaveChainRef.current.then(
        flushQueuedAppSettingsUpdates,
        flushQueuedAppSettingsUpdates
      );
      void settingsSaveChainRef.current;
    },
    [flushQueuedAppSettingsUpdates]
  );
  const cameraDevices = useCameraDevices();
  const cameraDevice = useMemo(
    () => getPreferredCameraDevice(cameraDevices, cameraFacing),
    [cameraDevices, cameraFacing]
  );
  const cameraSessionKey = `${cameraDevice?.id ?? "none"}-${cameraSessionRestartKey}`;
  const currentCameraSessionKeyRef = useRef(cameraSessionKey);
  currentCameraSessionKeyRef.current = cameraSessionKey;
  const availableCameraLenses = useMemo(
    () => getCameraDeviceLensTypes(cameraDevice),
    [cameraDevice]
  );
  const cameraZoomPresets = useMemo(
    () => getCameraZoomPresets(cameraFacing, availableCameraLenses, cameraDevice),
    [availableCameraLenses, cameraDevice, cameraFacing]
  );
  const cameraZoomFactor = useMemo(
    () => getCameraZoomFactorFromPercent(zoomPercent, cameraDevice),
    [cameraDevice, zoomPercent]
  );
  const activeCameraZoomPresetIndex = cameraZoomPresets.findIndex(
    (preset) => getCameraZoomPercentFromFactor(preset.factor, cameraDevice) === zoomPercent
  );
  const photoOutputQuality =
    CAMERA_QUALITY_OPTIONS.find((option) => option.value === photoQuality)?.quality ?? 0.92;
  const photoOutput = usePhotoOutput({
    quality: photoOutputQuality
  });
  const cameraOutputs = useMemo(() => [photoOutput], [photoOutput]);
  const cameraSupportsExposureBias = cameraDevice ? cameraDevice.supportsExposureBias : false;
  const cameraExposureMin =
    cameraDevice && cameraDevice.supportsExposureBias
      ? cameraDevice.minExposureBias
      : CAMERA_EXPOSURE_BIAS_MIN;
  const cameraExposureMax =
    cameraDevice && cameraDevice.supportsExposureBias
      ? cameraDevice.maxExposureBias
      : CAMERA_EXPOSURE_BIAS_MAX;
  const isCameraSessionActive =
    hasCameraPermission &&
    !reviewingFirst && !appGuideBlocking &&
    Boolean(cameraDevice) &&
    isCameraScreenFocused &&
    appState === "active" &&
    !cameraRecoveryPending;
  const cameraNativeControlsReady = isCameraSessionActive && isCameraReady;
  const previewReady = cameraNativeControlsReady && cameraZoomReadySessionKeyRef.current === cameraSessionKey;
  useEffect(() => {
    setCameraStartupSlow(false);
    if (!hasCameraPermission || !isCameraScreenFocused || appState !== "active" || previewReady ||
        reviewingFirst || appGuideBlocking) return;
    const timeout = setTimeout(() => setCameraStartupSlow(true), 5_000);
    return () => clearTimeout(timeout);
  }, [appGuideBlocking, appState, cameraSessionKey, hasCameraPermission, isCameraScreenFocused, previewReady, reviewingFirst]);
  const cameraLightAvailable = cameraFacing === "back" && Boolean(cameraDevice);
  const visibleTorchEnabled = cameraLightAvailable && torchEnabled;
  const cameraColorOverlayStyle = useMemo(
    () => [
      styles.cameraColorOverlay,
      {
        backgroundColor: getCameraColorOverlayColor(
          cameraColorTemperature,
          CAMERA_COLOR_TEMPERATURE_COOL,
          CAMERA_COLOR_TEMPERATURE_WARM
        )
      }
    ],
    [cameraColorTemperature]
  );
  const cameraTintOverlayStyle = useMemo(
    () => [
      styles.cameraColorOverlay,
      {
        backgroundColor: getCameraColorOverlayColor(
          cameraColorTint,
          CAMERA_COLOR_TINT_GREEN,
          CAMERA_COLOR_TINT_MAGENTA
        )
      }
    ],
    [cameraColorTint]
  );
  const cameraBrightnessOverlayStyle = useMemo(
    () => [
      styles.cameraColorOverlay,
      {
        backgroundColor: getCameraNeutralOverlayColor(cameraBrightness)
      }
    ],
    [cameraBrightness]
  );
  const cameraContrastOverlayStyle = useMemo(
    () => [
      styles.cameraColorOverlay,
      {
        backgroundColor: getCameraNeutralOverlayColor(cameraContrast)
      }
    ],
    [cameraContrast]
  );
  const cameraSaturationOverlayStyle = useMemo(
    () => [
      styles.cameraColorOverlay,
      {
        backgroundColor: getCameraSaturationOverlayColor(cameraSaturation)
      }
    ],
    [cameraSaturation]
  );
  const cancelPendingTimedCapture = useCallback(() => {
    if (!isTimedCapturePendingRef.current) {
      return;
    }

    timedCaptureTokenRef.current += 1;
    isTimedCapturePendingRef.current = false;
    setCountdown(null);
    setIsCapturing(false);
  }, []);
  const canCaptureWithCurrentSession = useCallback(
    () =>
      captureTargetReady &&
      bodyFrameCameraSession.projectId === getBodyFrameCameraSessionSnapshot().projectId &&
      isCameraReadyRef.current &&
      isCameraSessionActiveRef.current &&
      !isBodyFrameCameraCaptureBlocked(),
    [bodyFrameCameraSession.projectId, captureTargetReady]
  );
  const waitForCameraSessionReadyForCapture = useCallback(async () => {
    const startedAt = Date.now();

    while (Date.now() - startedAt < CAMERA_PERMISSION_RECOVERY_TIMEOUT_MS) {
      if (isBodyFrameCameraCaptureBlocked()) {
        const reason =
          getBodyFrameCameraSessionSnapshot().captureBlockedReason ??
          "현재 플랜의 프로젝트 사진 한도에 도달했습니다.";
        throw new Error(reason);
      }

      if (isCameraReadyRef.current && isCameraSessionActiveRef.current) {
        return;
      }

      await sleep(CAMERA_PERMISSION_RECOVERY_POLL_MS);
    }

    if (!isCameraReadyRef.current || !isCameraSessionActiveRef.current) {
      throw new Error(
        "앨범 권한 확인 후 카메라가 다시 준비되지 않았습니다. 잠시 후 다시 촬영해 주세요."
      );
    }
  }, []);
  const selectedCameraRatioAspect = cameraRatioAspect[cameraRatio] ?? undefined;
  const cameraPreviewTopOffset =
    cameraTopBarHeight > 0
      ? cameraTopBarHeight + CAMERA_PREVIEW_CONTROL_GAP
      : Math.max(insets.top + 56, CAMERA_PREVIEW_TOP_RESERVED);
  const cameraPreviewBottomReserved = overlaySetupActive
    ? CAMERA_PREVIEW_OVERLAY_SETUP_BOTTOM_RESERVED
    : CAMERA_PREVIEW_BOTTOM_RESERVED;
  const cameraPreviewBottomOffset = overlaySetupActive
    ? referencePanelHeight > 0
      ? referencePanelHeight + bottomSafePadding + CAMERA_PREVIEW_CONTROL_GAP
      : bottomSafePadding + cameraPreviewBottomReserved
    : cameraControlsHeight > 0
      ? cameraControlsHeight + CAMERA_PREVIEW_CONTROL_GAP
      : bottomSafePadding + cameraPreviewBottomReserved;
  const cameraPreviewViewportStyle = useMemo(
    () => ({
      top: 0,
      bottom: 0
    }),
    []
  );
  const cameraPreviewFrameStyle = useMemo(() => {
    const { width, height } = cameraPreviewViewport;

    if (!selectedCameraRatioAspect || width <= 0 || height <= 0) {
      return styles.cameraPreviewFrameFill;
    }

    const frameHeight = Math.round(width / selectedCameraRatioAspect);
    if (!Number.isFinite(frameHeight) || frameHeight <= 0) {
      return styles.cameraPreviewFrameFill;
    }

    const boundedFrameHeight = Math.min(frameHeight, height);
    const availablePreviewHeight = Math.max(0, height - cameraPreviewTopOffset - cameraPreviewBottomOffset);
    const frameFitsAboveControls = boundedFrameHeight <= availablePreviewHeight;
    const preferredFrameTop = frameFitsAboveControls
      ? cameraPreviewTopOffset + Math.round((availablePreviewHeight - boundedFrameHeight) / 2)
      : Math.round((height - boundedFrameHeight) / 2);
    const latestFrameTop = height - boundedFrameHeight;
    const frameTop = Math.max(
      0,
      Math.min(latestFrameTop, preferredFrameTop)
    );

    return {
      width: "100%" as const,
      height: boundedFrameHeight,
      top: frameTop
    };
  }, [
    cameraPreviewBottomOffset,
    cameraPreviewTopOffset,
    cameraPreviewViewport,
    selectedCameraRatioAspect
  ]);

  const focusIndicatorAnimatedStyle = useAnimatedStyle(() => ({
    opacity: focusControlsOpacity.value,
    transform: [{ scale: focusIndicatorScale.value }]
  }));
  const focusControlsAnimatedStyle = useAnimatedStyle(() => ({
    opacity: focusControlsOpacity.value
  }));

  useFocusEffect(
    useCallback(() => {
      isCameraSessionActiveRef.current = true;
      setIsCameraScreenFocused(true);

      return () => {
        stopCameraZoomSession();
        cameraFocusActionTokenRef.current += 1;
        isCameraSessionActiveRef.current = false;
        isCameraReadyRef.current = false;
        cancelPendingTimedCapture();
        setIsCameraScreenFocused(false);
        setIsCameraReady(false);
      };
    }, [cancelPendingTimedCapture, stopCameraZoomSession])
  );

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let referenceResolved = false;
    let referencePose: BodyPoseMetrics | null = null;
    let analysisStopped = false;
    poseAlignmentWasAlignedRef.current = false;

    const enabled = bodyFrameCameraSession.poseAlignmentEnabled;
    const referenceUri = activeReferenceUri;

    if (!enabled || isCameraModalOpen || overlaySetupActive) {
      setPoseGuidance(null);
      return () => {
        cancelled = true;
      };
    }

    if (!referenceUri) {
      setPoseGuidance({
        status: "reference_unavailable",
        message: "첫 사진을 저장하면 자세 맞춤을 시작합니다.",
        aligned: false
      });
      return () => {
        cancelled = true;
      };
    }

    setPoseGuidance({
      status: "analyzing",
      message: "기준 사진을 분석하는 중입니다.",
      aligned: false
    });

    const schedule = (delay = BODY_POSE_ANALYSIS_INTERVAL_MS) => {
      if (cancelled || analysisStopped) return;
      timer = setTimeout(() => {
        void runAnalysis();
      }, delay);
    };

    const runAnalysis = async () => {
      if (cancelled) return;

      if (
        poseAnalysisBusyRef.current ||
        !isCameraScreenFocused ||
        !isCameraReady ||
        !isCameraSessionActiveRef.current ||
        isCameraModalOpen ||
        isCapturing
      ) {
        schedule();
        return;
      }

      poseAnalysisBusyRef.current = true;
      let snapshotPath: string | null = null;

      try {
        if (!referenceResolved) {
          referenceResolved = true;
          referencePose = await analyzeAndroidPose(referenceUri);
        }
        if (cancelled) return;

        if (!referencePose?.detected) {
          setPoseGuidance({
            status: "reference_unavailable",
            message: "기준 사진에서 자세를 확인할 수 없습니다.",
            aligned: false
          });
          analysisStopped = true;
          return;
        }

        if (cameraNativeCaptureInProgressRef.current) {
          schedule();
          return;
        }

        const snapshotRequest = cameraRef.current?.takeSnapshot();
        if (!snapshotRequest) {
          return;
        }

        const snapshotCompletion = snapshotRequest.then(
          () => undefined,
          () => undefined
        );
        poseSnapshotPromiseRef.current = snapshotCompletion;

        const previewSnapshot = await snapshotRequest.finally(() => {
          if (poseSnapshotPromiseRef.current === snapshotCompletion) {
            poseSnapshotPromiseRef.current = null;
          }
        });

        try {
          snapshotPath = await previewSnapshot.saveToTemporaryFileAsync("jpg", 70);
        } finally {
          previewSnapshot.dispose();
        }

        const currentPose = await analyzeAndroidPose(snapshotPath);
        if (cancelled) return;

        const guidance = getBodyPoseGuidance({
          reference: referencePose,
          current: currentPose,
          mirrorHorizontal: cameraFacing === "front"
        });
        setPoseGuidance(guidance);

        if (guidance.aligned && !poseAlignmentWasAlignedRef.current) {
          void Haptics.notificationAsync(
            Haptics.NotificationFeedbackType.Success
          ).catch(() => undefined);
        }
        poseAlignmentWasAlignedRef.current = guidance.aligned;
      } catch {
        if (!cancelled) {
          setPoseGuidance({
            status: "no_pose",
            message: "자세 분석을 잠시 사용할 수 없습니다.",
            aligned: false
          });
          analysisStopped = true;
        }
      } finally {
        if (snapshotPath) {
          const uri = snapshotPath.startsWith("file://")
            ? snapshotPath
            : `file://${snapshotPath}`;
          await deleteLocalFile(uri).catch(() => undefined);
        }
        poseAnalysisBusyRef.current = false;
        schedule();
      }
    };

    schedule(350);

    return () => {
      cancelled = true;
      if (timer) {
        clearTimeout(timer);
      }
    };
  }, [
    activeReferenceUri,
    bodyFrameCameraSession.poseAlignmentEnabled,
    overlaySetupActive,
    cameraFacing,
    isCameraModalOpen,
    isCameraReady,
    isCameraScreenFocused,
    isCapturing
  ]);

  useFocusEffect(
    useCallback(() => {
      let isActive = true;

      const loadSettings = async () => {
        const projectId = bodyFrameCameraSession.projectId;
        const [settings, latestPhoto, captureContextState] = await Promise.all([
          getAppSettings(),
          getRecentPhoto(),
          projectId
            ? getBodyCaptureContextState(projectId)
            : Promise.resolve(null)
        ]);
        if (!isActive) {
          return;
        }

        const projectCaptureContext =
          captureContextState?.enabled && captureContextState.context
            ? captureContextState.context
            : null;
        const effectiveFacing =
          projectCaptureContext?.cameraFacing ?? settings.cameraFacing;
        const effectiveRatio =
          projectCaptureContext?.cameraRatio ?? settings.cameraRatio;
        const effectiveZoom =
          projectCaptureContext?.cameraZoomPercent ?? settings.cameraZoomPercent;
        const effectiveExposure =
          projectCaptureContext?.cameraExposureBias ?? settings.cameraExposureBias;
        const effectiveTemperature =
          projectCaptureContext?.cameraColorTemperature ??
          settings.cameraColorTemperature;
        const effectiveTint =
          projectCaptureContext?.cameraColorTint ?? settings.cameraColorTint;
        const effectiveBrightness =
          projectCaptureContext?.cameraBrightness ?? settings.cameraBrightness;
        const effectiveContrast =
          projectCaptureContext?.cameraContrast ?? settings.cameraContrast;
        const effectiveSaturation =
          projectCaptureContext?.cameraSaturation ?? settings.cameraSaturation;

        defaultOverlayOpacity.current = settings.overlayOpacity;
        setGuide(settings.defaultGuide);
        setGuideVisible(settings.guideVisible);
        setGuideSize(settings.guideSize);
        guideSizeRef.current = settings.guideSize;
        setGuideSizeInput(String(settings.guideSize));
        setGuideStrokeWidth(settings.guideStrokeWidth);
        setGuideColor(settings.guideColor);
        setGuideLineOpacity(settings.guideLineOpacity);
        setGuideOffsetX(settings.guideOffsetX);
        setGuideOffsetY(settings.guideOffsetY);
        setGuideOffsetFrameWidth(settings.guideOffsetFrameWidth);
        setGuideOffsetFrameHeight(settings.guideOffsetFrameHeight);
        guideOffsetRef.current = { x: settings.guideOffsetX, y: settings.guideOffsetY };
        setGridGuideLinePositions(settings.gridGuideLinePositions);
        gridGuideLinePositionsRef.current = settings.gridGuideLinePositions;
        setGuideShapePoints(settings.guideShapePoints);
        guideShapePointsRef.current = settings.guideShapePoints;
        guideOffsetXValue.value = settings.guideOffsetX;
        guideOffsetYValue.value = settings.guideOffsetY;
        setOverlayOpacity(settings.overlayOpacity);
        setReferencePhotoVisible(settings.referencePhotoVisible);
        setZoomPercent(effectiveZoom);
        const projectCaptureMemoryEnabled =
          Boolean(projectId) && captureContextState?.enabled === true;
        const restoredTorchEnabled =
          !projectCaptureMemoryEnabled &&
          settings.cameraTorchEnabled &&
          effectiveFacing === "back";
        setTorchEnabled(restoredTorchEnabled);
        setCameraFacing(effectiveFacing);
        setCameraRatio(effectiveRatio);
        setCameraSaveScope(settings.cameraSaveScope);
        setCameraShutterSoundMode(settings.cameraShutterSoundMode);
        cameraExposureBiasRef.current = effectiveExposure;
        setCameraExposureBias(effectiveExposure);
        setCameraColorTemperature(effectiveTemperature);
        setCameraColorTint(effectiveTint);
        setCameraBrightness(effectiveBrightness);
        setCameraContrast(effectiveContrast);
        setCameraSaturation(effectiveSaturation);
        setCameraColorSlots(settings.cameraColorSlots);
        setSelectedCameraColorSlot(settings.selectedCameraColorSlot);
        setRecentPhoto(latestPhoto);
      };

      void loadSettings();

      return () => {
        isActive = false;
      };
    }, [
      bodyFrameCameraSession.projectId,
      guideOffsetXValue,
      guideOffsetYValue
    ])
  );

  useEffect(
    () => () => {
      if (focusIndicatorTimeout.current) {
        clearTimeout(focusIndicatorTimeout.current);
      }
      if (cameraRecoveryTimeout.current) {
        clearTimeout(cameraRecoveryTimeout.current);
      }
    },
    []
  );

  useEffect(() => {
    isCameraReadyRef.current = isCameraReady;
    if (!isCameraReady) {
      cancelPendingTimedCapture();
    }
  }, [cancelPendingTimedCapture, isCameraReady]);

  useEffect(() => {
    isCameraSessionActiveRef.current = isCameraSessionActive;
    if (!isCameraSessionActive) {
      stopCameraZoomSession();
      cancelPendingTimedCapture();
    }
  }, [cancelPendingTimedCapture, isCameraSessionActive, stopCameraZoomSession]);

  useEffect(() => {
    cameraZoomSession.setZoom(cameraZoomFactor);
  }, [cameraZoomFactor, cameraZoomSession]);

  useEffect(() => {
    cameraExposureSession.setExposureBias(cameraExposureBias);
  }, [cameraExposureBias, cameraExposureSession]);

  useEffect(() => {
    // A configured controller can exist before CameraX has started its camera.
    if (!cameraNativeControlsReady || cameraZoomReadySessionKeyRef.current !== cameraSessionKey) {
      return;
    }
    const controller = cameraRef.current?.controller;
    if (controller) {
      cameraZoomSession.start(controller);
      if (cameraSupportsExposureBias) {
        cameraExposureSession.start(controller);
      }
    }
    return () => {
      cameraZoomSession.stop();
      cameraExposureSession.stop();
    };
  }, [cameraExposureSession, cameraNativeControlsReady, cameraSessionKey, cameraStartedRevision, cameraSupportsExposureBias, cameraZoomSession]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      setAppState(nextState);
      if (nextState !== "active") {
        stopCameraZoomSession();
        isCameraSessionActiveRef.current = false;
        isCameraReadyRef.current = false;
        cancelPendingTimedCapture();
        setIsCameraReady(false);
      }
    });

    return () => subscription.remove();
  }, [cancelPendingTimedCapture, stopCameraZoomSession]);

  const triggerFeedback = useCallback(async () => {
    if (!hapticEnabled) {
      return;
    }

    try {
      await Haptics.selectionAsync();
    } catch {
      // 일부 Android 환경에서는 햅틱이 지원되지 않을 수 있습니다.
    }
  }, [hapticEnabled]);

  const applyGuideSize = useCallback(
    (value: number) => {
      const nextSize = Math.round(Math.max(guideSizeBounds.min, Math.min(guideSizeBounds.max, value)));
      const nextGridGuideLinePositions =
        guide === "grid" ? getDefaultGridGuideLinePositions(nextSize) : gridGuideLinePositionsRef.current;
      guideSizeRef.current = nextSize;
      setGuideSize(nextSize); setGuideSizeInput(String(nextSize));
      setGuideVisible(true);
      if (guide === "grid") {
        applyGridGuideLinePositionsState(nextGridGuideLinePositions);
      }
      queueAppSettingsUpdate({
        guideSize: nextSize,
        guideVisible: true,
        ...(guide === "grid" ? { gridGuideLinePositions: nextGridGuideLinePositions } : {})
      });
    },
    [applyGridGuideLinePositionsState, guide, guideSizeBounds.max, guideSizeBounds.min, queueAppSettingsUpdate]
  );

  const previewGuideSize = useCallback(
    (value: number) => {
      const nextSize = Math.round(Math.max(guideSizeBounds.min, Math.min(guideSizeBounds.max, value)));
      guideSizeRef.current = nextSize;
      setGuideSize(nextSize); setGuideSizeInput(String(nextSize));
      setGuideVisible(true);
      if (guide === "grid") {
        applyGridGuideLinePositionsState(getDefaultGridGuideLinePositions(nextSize));
      }
    },
    [applyGridGuideLinePositionsState, guide, guideSizeBounds.max, guideSizeBounds.min]
  );

  const updateGuideType = (nextGuide: GuideType) => {
    const nextGuideSizeBounds = getGuideSizeBounds(nextGuide);
    const nextGuideSize = Math.round(
      Math.max(nextGuideSizeBounds.min, Math.min(nextGuideSizeBounds.max, guideSizeRef.current))
    );
    setGuide(nextGuide);
    if (nextGuideSize !== guideSizeRef.current) {
      guideSizeRef.current = nextGuideSize;
      setGuideSize(nextGuideSize); setGuideSizeInput(String(nextGuideSize));
    }
    setGuideVisible(true);
    if (!isShapeGuide(nextGuide)) {
      setIsGuideShapePointAdjusting(false);
      setSelectedGuideShapePointIndex(null); selectedGuideShapePointIndexRef.current = null;
    }
    queueAppSettingsUpdate({ defaultGuide: nextGuide, guideSize: nextGuideSize, guideVisible: true });
  };

  const updateGuideVisibility = (nextVisible: boolean) => {
    setGuideVisible(nextVisible);
    queueAppSettingsUpdate({ guideVisible: nextVisible });
  };

  const updateGuideStrokeWidth = (nextStrokeWidth: number) => {
    const clampedStrokeWidth = Math.round(
      Math.max(GUIDE_STROKE_WIDTH_MIN, Math.min(GUIDE_STROKE_WIDTH_MAX, nextStrokeWidth))
    );
    setGuideStrokeWidth(clampedStrokeWidth);
    setGuideVisible(true);
    queueAppSettingsUpdate({ guideStrokeWidth: clampedStrokeWidth, guideVisible: true });
  };

  const updateGuideColor = (nextColor: string) => {
    setGuideColor(nextColor);
    setGuideVisible(true);
    queueAppSettingsUpdate({ guideColor: nextColor, guideVisible: true });
  };

  const commitGuideSizeInput = () => {
    const parsedSize = Number(guideSizeInput);
    if (!Number.isFinite(parsedSize)) {
      setGuideSizeInput(String(guideSize));
      return;
    }

    applyGuideSize(parsedSize);
  };

  const applyOverlayOpacityPercent = useCallback((value: number) => {
    const nextOpacity = Math.round(
      Math.max(OVERLAY_OPACITY_MIN, Math.min(OVERLAY_OPACITY_MAX, value))
    );
    setOverlayOpacity(Number((nextOpacity / 100).toFixed(2)));
  }, []);

  const commitOverlayOpacityPercent = useCallback(
    (value: number) => {
      const nextOpacity = Number(
        (
          Math.round(
            Math.max(OVERLAY_OPACITY_MIN, Math.min(OVERLAY_OPACITY_MAX, value))
          ) / 100
        ).toFixed(2)
      );
      setOverlayOpacity(nextOpacity);
      defaultOverlayOpacity.current = nextOpacity;
      queueAppSettingsUpdate({ overlayOpacity: nextOpacity });
    },
    [queueAppSettingsUpdate]
  );

  const applyZoomPercent = useCallback((value: number) => {
    const nextZoom = normalizeCameraZoomPercent(value);
    setZoomPercent(nextZoom);
  }, []);

  const setZoomPreset = useCallback(
    (preset: CameraZoomPreset) => {
      const nextFactor = getCameraZoomPresetFactor(preset, cameraDevice);
      const nextZoom = getCameraZoomPercentFromFactor(nextFactor, cameraDevice);
      setZoomPercent(nextZoom);
      queueAppSettingsUpdate({ cameraZoomPercent: nextZoom });
      void triggerFeedback();
    },
    [cameraDevice, queueAppSettingsUpdate, triggerFeedback]
  );

  const setLightEnabled = useCallback(
    (enabled: boolean) => {
      const nextEnabled = cameraLightAvailable && enabled;
      setTorchEnabled(nextEnabled);
      queueAppSettingsUpdate({ cameraTorchEnabled: nextEnabled });
      void triggerFeedback();
    },
    [cameraLightAvailable, queueAppSettingsUpdate, triggerFeedback]
  );

  const handleCameraTorchError = useCallback((error: unknown) => {
    if (__DEV__) console.warn("[camera] torch update failed", error);
    cameraTorchAppliedRef.current = false;
    setTorchEnabled(false);
    queueAppSettingsUpdate({ cameraTorchEnabled: false });
    setErrorMessage(getUserFacingErrorMessage(error, "라이트를 켜지 못했습니다."));
  }, [queueAppSettingsUpdate]);

  const applyCameraTorchMode = useCallback(
    (enabled: boolean) => {
      if (!enabled && !cameraTorchAppliedRef.current) {
        return;
      }

      try {
        const result = cameraRef.current?.controller?.setTorchMode(enabled ? "on" : "off");
        cameraTorchAppliedRef.current = true;
        if (result) {
          void result.catch(handleCameraTorchError);
        }
      } catch (error) {
        handleCameraTorchError(error);
      }
    },
    [handleCameraTorchError]
  );

  useEffect(() => {
    if (!cameraNativeControlsReady || cameraFacing !== "back") {
      return;
    }

    applyCameraTorchMode(torchEnabled);
  }, [applyCameraTorchMode, cameraDevice?.id, cameraFacing, cameraNativeControlsReady, torchEnabled]);

  const applyCameraExposureBias = useCallback(
    (value: number) => {
      const nextBias = Math.max(cameraExposureMin, Math.min(cameraExposureMax, value));
      const nextRoundedBias = Number(nextBias.toFixed(2));
      if (cameraExposureBiasRef.current === nextRoundedBias) {
        if (exposureUnavailable) cameraExposureSession.setExposureBias(nextRoundedBias);
        return;
      }

      cameraExposureBiasRef.current = nextRoundedBias;
      setCameraExposureBias(nextRoundedBias);
    },
    [cameraExposureMax, cameraExposureMin, cameraExposureSession, exposureUnavailable]
  );

  const applyCameraColorTemperature = useCallback((value: number) => {
    setCameraColorTemperature(clampCameraColorAdjustment(value));
  }, []);

  const applyCameraColorTint = useCallback((value: number) => {
    setCameraColorTint(clampCameraColorAdjustment(value));
  }, []);

  const applyCameraBrightness = useCallback((value: number) => {
    setCameraBrightness(clampCameraColorAdjustment(value));
  }, []);

  const applyCameraContrast = useCallback((value: number) => {
    setCameraContrast(clampCameraColorAdjustment(value));
  }, []);

  const applyCameraSaturation = useCallback((value: number) => {
    setCameraSaturation(clampCameraColorAdjustment(value));
  }, []);

  const applyCameraColorValues = useCallback((values: CameraColorValues) => {
    const nextExposureBias = Number(
      Math.max(cameraExposureMin, Math.min(cameraExposureMax, values.exposureBias)).toFixed(2)
    );
    const nextValues: CameraColorValues = {
      exposureBias: nextExposureBias,
      temperature: clampCameraColorAdjustment(values.temperature),
      tint: clampCameraColorAdjustment(values.tint),
      brightness: clampCameraColorAdjustment(values.brightness),
      contrast: clampCameraColorAdjustment(values.contrast),
      saturation: clampCameraColorAdjustment(values.saturation)
    };

    cameraExposureBiasRef.current = nextValues.exposureBias;
    setCameraExposureBias(nextValues.exposureBias);
    setCameraColorTemperature(nextValues.temperature);
    setCameraColorTint(nextValues.tint);
    setCameraBrightness(nextValues.brightness);
    setCameraContrast(nextValues.contrast);
    setCameraSaturation(nextValues.saturation);

    return nextValues;
  }, [cameraExposureMax, cameraExposureMin]);

  const getCameraColorAdjustmentInput = useCallback(() => ({
    brightness: cameraBrightness,
    contrast: cameraContrast,
    saturation: cameraSaturation,
    temperature: cameraColorTemperature,
    tint: cameraColorTint
  }), [
    cameraBrightness,
    cameraColorTemperature,
    cameraColorTint,
    cameraContrast,
    cameraSaturation
  ]);

  const getCurrentCameraColorValues = useCallback((): CameraColorValues => ({
    exposureBias: cameraExposureBias,
    temperature: cameraColorTemperature,
    tint: cameraColorTint,
    brightness: cameraBrightness,
    contrast: cameraContrast,
    saturation: cameraSaturation
  }), [
    cameraBrightness,
    cameraColorTemperature,
    cameraColorTint,
    cameraContrast,
    cameraExposureBias,
    cameraSaturation
  ]);

  const getCurrentBodyCaptureContext = useCallback(
    (): BodyCaptureContext => ({
      cameraFacing,
      cameraRatio,
      cameraZoomPercent: zoomPercent,
      cameraExposureBias,
      cameraColorTemperature,
      cameraColorTint,
      cameraBrightness,
      cameraContrast,
      cameraSaturation
    }),
    [
      cameraBrightness,
      cameraColorTemperature,
      cameraColorTint,
      cameraContrast,
      cameraExposureBias,
      cameraFacing,
      cameraRatio,
      cameraSaturation,
      zoomPercent
    ]
  );

  const persistCameraColorValues = useCallback((
    values: CameraColorValues,
    slotIndex: number,
    nextSlots?: CameraColorSlot[]
  ) => {
    queueAppSettingsUpdate({
      cameraExposureBias: values.exposureBias,
      cameraColorTemperature: values.temperature,
      cameraColorTint: values.tint,
      cameraBrightness: values.brightness,
      cameraContrast: values.contrast,
      cameraSaturation: values.saturation,
      selectedCameraColorSlot: slotIndex,
      ...(nextSlots ? { cameraColorSlots: nextSlots } : {})
    });
  }, [queueAppSettingsUpdate]);

  const applyCameraColorSlot = useCallback((slot: CameraColorSlot, slotIndex: number) => {
    setSelectedCameraColorSlot(slotIndex);

    if (!slot) {
      const nextValues = applyCameraColorValues({
        exposureBias: defaultAppSettings.cameraExposureBias,
        temperature: defaultAppSettings.cameraColorTemperature,
        tint: defaultAppSettings.cameraColorTint,
        brightness: defaultAppSettings.cameraBrightness,
        contrast: defaultAppSettings.cameraContrast,
        saturation: defaultAppSettings.cameraSaturation
      });
      persistCameraColorValues(nextValues, slotIndex);
      void triggerFeedback();
      return;
    }

    const nextValues = applyCameraColorValues(slot);
    persistCameraColorValues(nextValues, slotIndex);
    void triggerFeedback();
  }, [
    applyCameraColorValues,
    persistCameraColorValues,
    triggerFeedback
  ]);

  const saveCameraColorSlot = useCallback(() => {
    const nextValues = getCurrentCameraColorValues();
    const isDefaultCameraColorValues =
      nextValues.exposureBias === defaultAppSettings.cameraExposureBias &&
      nextValues.temperature === defaultAppSettings.cameraColorTemperature &&
      nextValues.tint === defaultAppSettings.cameraColorTint &&
      nextValues.brightness === defaultAppSettings.cameraBrightness &&
      nextValues.contrast === defaultAppSettings.cameraContrast &&
      nextValues.saturation === defaultAppSettings.cameraSaturation;
    const nextSlot = isDefaultCameraColorValues ? null : nextValues;
    const nextSlots = cameraColorSlots.map((slot, index) =>
      index === selectedCameraColorSlot ? nextSlot : slot
    );

    setCameraColorSlots(nextSlots);
    persistCameraColorValues(nextValues, selectedCameraColorSlot, nextSlots);
    void triggerFeedback();
  }, [
    cameraColorSlots,
    getCurrentCameraColorValues,
    persistCameraColorValues,
    selectedCameraColorSlot,
    triggerFeedback
  ]);

  const saveCameraColorSettings = saveCameraColorSlot;

  const resetCameraColorSettings = useCallback(() => {
    const nextValues = applyCameraColorValues({
      exposureBias: defaultAppSettings.cameraExposureBias,
      temperature: defaultAppSettings.cameraColorTemperature,
      tint: defaultAppSettings.cameraColorTint,
      brightness: defaultAppSettings.cameraBrightness,
      contrast: defaultAppSettings.cameraContrast,
      saturation: defaultAppSettings.cameraSaturation
    });
    persistCameraColorValues(nextValues, selectedCameraColorSlot);
    void triggerFeedback();
  }, [
    applyCameraColorValues,
    persistCameraColorValues,
    selectedCameraColorSlot,
    triggerFeedback
  ]);

  const showFocusControls = useCallback(() => {
    setFocusIndicatorVisible(true);
    focusControlsOpacity.value = 0;
    focusIndicatorScale.value = 1.5;
    focusControlsOpacity.value = withTiming(1, { duration: CAMERA_FOCUS_CONTROLS_FADE_MS });
    focusIndicatorScale.value = withTiming(1, { duration: CAMERA_FOCUS_CONTROLS_FADE_MS });
  }, [focusControlsOpacity, focusIndicatorScale]);

  const cancelFocusControlsDismiss = useCallback(() => {
    if (focusIndicatorTimeout.current) {
      clearTimeout(focusIndicatorTimeout.current);
      focusIndicatorTimeout.current = null;
    }
    setFocusIndicatorVisible(true);
    focusControlsOpacity.value = withTiming(1, { duration: CAMERA_FOCUS_CONTROLS_FADE_MS });
    focusIndicatorScale.value = withTiming(1, { duration: CAMERA_FOCUS_CONTROLS_FADE_MS });
  }, [focusControlsOpacity, focusIndicatorScale]);

  const scheduleFocusControlsDismiss = useCallback(() => {
    if (cameraFocusLockedRef.current) {
      return;
    }

    if (focusIndicatorTimeout.current) {
      clearTimeout(focusIndicatorTimeout.current);
    }

    focusIndicatorTimeout.current = setTimeout(() => {
      focusIndicatorTimeout.current = null;
      focusControlsOpacity.value = withTiming(
        0,
        { duration: CAMERA_FOCUS_CONTROLS_FADE_MS },
        (finished) => {
          if (finished) {
            runOnJS(setFocusIndicatorVisible)(false);
          }
        }
      );
    }, CAMERA_FOCUS_CONTROLS_DISMISS_MS);
  }, [focusControlsOpacity]);

  const handleCameraFocusError = useCallback((error: unknown) => {
    if (__DEV__) console.warn("[camera] focus update failed", error);
    setErrorMessage(getUserFacingErrorMessage(error, "카메라 초점을 맞추지 못했습니다."));
  }, []);
  const runCameraFocusAction = useCallback(
    (
      action: () => Promise<void> | void,
      options?: { onError?: () => void }
    ) => {
      const actionToken = ++cameraFocusActionTokenRef.current;
      const handleError = (error: unknown) => {
        if (actionToken !== cameraFocusActionTokenRef.current) {
          return;
        }

        options?.onError?.();
        handleCameraFocusError(error);
      };

      try {
        const result = action();
        if (result) {
          void result.catch(handleError);
        }
      } catch (error) {
        handleError(error);
      }
    },
    [handleCameraFocusError]
  );
  const handleCameraTap = useCallback(
    (x: number, y: number) => {
      if (
        !cameraDevice ||
        !cameraRef.current ||
        !cameraNativeControlsReady ||
        cameraFocusLockedRef.current
      ) {
        return;
      }

      const tap = { x, y };
      const nextFocusPoint = getNormalizedCameraFocusPoint(tap, cameraFrame);
      if (!nextFocusPoint) {
        return;
      }

      cameraFocusLockedRef.current = false;
      setCameraFocusLocked(false);
      setCameraFocusTap(tap);
      showFocusControls();
      runCameraFocusAction(() => cameraRef.current?.focusTo(tap, {
        responsiveness: "snappy",
        adaptiveness: "continuous",
        autoResetAfter: 5,
        modes: getCameraFocusMeteringModes(cameraDevice)
      }));
      void triggerFeedback();
      scheduleFocusControlsDismiss();
    },
    [cameraDevice, cameraFrame, cameraNativeControlsReady, runCameraFocusAction, scheduleFocusControlsDismiss, showFocusControls, triggerFeedback]
  );
  const toggleCameraFocusLock = useCallback(() => {
    if (
      !cameraDevice ||
      !cameraRef.current ||
      !cameraFocusTap ||
      !cameraNativeControlsReady
    ) {
      return;
    }

    const nextLocked = !cameraFocusLockedRef.current;
    cameraFocusLockedRef.current = nextLocked;
    setCameraFocusLocked(nextLocked);
    setFocusIndicatorVisible(true);

    if (nextLocked) {
      cancelFocusControlsDismiss();
      runCameraFocusAction(
        () => cameraRef.current?.focusTo(cameraFocusTap, {
          responsiveness: "snappy",
          adaptiveness: "locked",
          autoResetAfter: null,
          modes: getCameraFocusMeteringModes(cameraDevice)
        }),
        {
          onError: () => {
            cameraFocusLockedRef.current = false;
            setCameraFocusLocked(false);
            scheduleFocusControlsDismiss();
          }
        }
      );
    } else {
      runCameraFocusAction(() => cameraRef.current?.resetFocus());
      scheduleFocusControlsDismiss();
    }

    void triggerFeedback();
  }, [cameraDevice, cameraFocusTap, cameraNativeControlsReady, cancelFocusControlsDismiss, runCameraFocusAction, scheduleFocusControlsDismiss, triggerFeedback]);
  const changeCameraFacing = useCallback((value: CameraFacing) => {
    if (value === cameraFacing) {
      return;
    }
    stopCameraZoomSession();
    cameraFocusActionTokenRef.current += 1;
    setCameraFacing(value);
    setIsCameraReady(false);
    setCameraFocusTap(null);
    cameraFocusLockedRef.current = false;
    setCameraFocusLocked(false);
    if (value === "front") {
      setTorchEnabled(false);
      queueAppSettingsUpdate({ cameraFacing: value, cameraTorchEnabled: false });
      return;
    }

    queueAppSettingsUpdate({ cameraFacing: value });
  }, [cameraFacing, queueAppSettingsUpdate, stopCameraZoomSession]);
  const updateCameraRatio = (nextRatio: PhotoRatioLabel) => {
    setCameraRatio(nextRatio);
    queueAppSettingsUpdate({ cameraRatio: nextRatio });
    void triggerFeedback();
  };

  const updateCameraSaveScope = (nextScope: CameraSaveScope) => {
    setCameraSaveScope(nextScope);
    queueAppSettingsUpdate({ cameraSaveScope: nextScope });
    void triggerFeedback();
  };

  const toggleCameraSaveTarget = (target: CameraSaveTarget) => {
    if (target === "app") return;
    if (target === "cloud" && !canSelectCloudSaveTarget) {
      return;
    }

    const targets = getCameraSaveScopeTargets(cameraSaveScope);
    const nextTargets = {
      ...targets,
      [target]: !targets[target]
    };
    if (!nextTargets.app && !nextTargets.device && !nextTargets.cloud) {
      return;
    }

    const nextScope = createCameraSaveScope(nextTargets);
    if (target !== "cloud" || !nextTargets.cloud) {
      updateCameraSaveScope(nextScope);
      return;
    }
    setCameraSaveScope(nextScope);
    queueAppSettingsUpdate({
      cameraSaveScope: nextScope,
      storageMode: "local_backup",
      cloudBackupEnabled: true
    });
    void triggerFeedback();
  };

  const updateCameraShutterSoundMode = (nextMode: CameraShutterSoundMode) => {
    setCameraShutterSoundMode(nextMode);
    queueAppSettingsUpdate({ cameraShutterSoundMode: nextMode });
    void triggerFeedback();
  };

  const toggleCameraFacingBySwipe = useCallback(() => {
    changeCameraFacing(cameraFacing === "back" ? "front" : "back");
    void triggerFeedback();
  }, [cameraFacing, changeCameraFacing, triggerFeedback]);

  const handleCameraSessionError = useCallback((error: Error) => {
    stopCameraZoomSession();
    cameraFocusActionTokenRef.current += 1;
    if (__DEV__) {
      console.warn("[camera] VisionCamera session error", error);
    }

    isCameraReadyRef.current = false;
    setIsCameraReady(false);
    setErrorMessage("카메라 연결이 불안정해 다시 시작합니다.");

    if (cameraRecoveryTimeout.current) {
      clearTimeout(cameraRecoveryTimeout.current);
    }

    setCameraRecoveryPending(true);
    if (++connectionAttempts.current > 2) {
      setCameraStartupSlow(true);
      setErrorMessage(null);
      return;
    }
    cameraRecoveryTimeout.current = setTimeout(() => {
      cameraRecoveryTimeout.current = null;
      setCameraSessionRestartKey((value) => value + 1);
      setCameraRecoveryPending(false);
    }, CAMERA_SESSION_RECOVERY_DELAY_MS);
  }, [stopCameraZoomSession]);

  const pickReferencePhoto = useCallback(async () => {
    try {
      const projectId = getBodyFrameCameraSessionSnapshot().projectId;
      setErrorMessage(null);
      await triggerFeedback();
      const mediaAccessState = await requestMediaLibraryAccess({ fallbackMessage: "사진 가이드를 사용하려면 앨범 접근 권한이 필요합니다.", onMessage: setErrorMessage });
      if (!isMediaLibraryAccessGranted(mediaAccessState)) {
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsEditing: false,
        quality: 1
      });

      if (!result.canceled && result.assets[0]?.uri) {
        if (getBodyFrameCameraSessionSnapshot().projectId !== projectId) {
          setErrorMessage("프로젝트가 변경되었습니다. 기준 사진을 다시 선택해 주세요.");
          return;
        }
        setReferencePhotoVisible(true);
        queueAppSettingsUpdate({ referencePhotoVisible: true });
        setReferenceUri(result.assets[0].uri);
        setOverlayOpacity(defaultOverlayOpacity.current);
        setOverlaySetupActive(true);
        setOverlayLocked(false);
        setOverlayResetKey((value) => value + 1);
      }
    } catch (error) {
      setErrorMessage(getUserFacingErrorMessage(error, "사진을 불러오지 못했습니다."));
    }
  }, [queueAppSettingsUpdate, triggerFeedback]);

  const resetOverlay = () => {
    setOverlayOpacity(defaultOverlayOpacity.current);
    referenceOverlayRef.current?.reset();
    setOverlayLocked(false);
    setOverlaySetupActive(true);
    setOverlayResetKey((value) => value + 1);
  };

  const confirmOverlaySetup = () => {
    setOverlayLocked(true);
    setOverlaySetupActive(false);
  };

  const removeReferenceOverlay = () => {
    const showAutomatic = Boolean(referenceUri && bodyFrameCameraSession.automaticReferenceUri);
    setReferenceUri(null);
    setReferencePhotoVisible(showAutomatic);
    queueAppSettingsUpdate({ referencePhotoVisible: showAutomatic });
    setOverlayLocked(false);
    setOverlaySetupActive(false);
    setOverlayOpacity(defaultOverlayOpacity.current);
    referenceOverlayRef.current?.reset();
  };

  const toggleProjectReference = async () => {
    const projectId = bodyFrameCameraSession.projectId;
    if (!projectId || !onProjectReferenceModeChange ||
        bodyFrameCameraSession.projectPhotoCount === 0 || referenceModeChangeInProgressRef.current) return;
    referenceModeChangeInProgressRef.current = true;
    setIsReferenceModeChanging(true);
    setErrorMessage(null);
    try {
      await onProjectReferenceModeChange(projectId, projectReferenceMode === "first" ? "latest" : "first");
      if (getBodyFrameCameraSessionSnapshot().projectId !== projectId) return;
      setReferenceUri(null);
      referenceOverlayRef.current?.reset();
      setOverlayLocked(false);
    } catch (error) {
      setErrorMessage(getUserFacingErrorMessage(error, "기준 사진을 변경하지 못했습니다."));
    } finally {
      referenceModeChangeInProgressRef.current = false;
      setIsReferenceModeChanging(false);
    }
  };

  const reopenOverlaySetup = () => {
    if (!referenceOverlayVisible && hasReferenceSource) {
      setReferencePhotoVisible(true);
      queueAppSettingsUpdate({ referencePhotoVisible: true });
      setOverlayLocked(false);
      setOverlaySetupActive(true);
      return;
    }
    if (!hasReferenceOverlay) {
      void pickReferencePhoto();
      return;
    }

    setOverlayLocked(false);
    setOverlaySetupActive(true);
  };

  const openCameraSettingsMenu = () => {
    setCameraSettingsOpen(true);
  };

  const openCameraToolFromSettings = (action: () => void) => {
    setCameraSettingsOpen(false);
    requestAnimationFrame(action);
  };

  const openLineGuideSettings = () => {
    setGuideSettingsOpen(true);
  };

  const openPhotoGuideSettings = () => {
    reopenOverlaySetup();
  };

  const getClampedGuideOffset = useCallback(
    (nextX: number, nextY: number) =>
      clampGuidePositionOffset({ x: nextX, y: nextY }, cameraFrame),
    [cameraFrame]
  );

  const syncGuideOffsetFromGesture = useCallback(
    (nextX: number, nextY: number) => {
      const clampedOffset = getClampedGuideOffset(nextX, nextY);
      guideOffsetRef.current = clampedOffset;
      setGuideOffsetX(clampedOffset.x);
      setGuideOffsetY(clampedOffset.y);
    },
    [getClampedGuideOffset]
  );

  const startGuidePositionAdjustment = () => {
    setGuideSettingsOpen(false);
    setGuideVisible(true);
    setIsGuideShapePointAdjusting(false);
    setSelectedGuideShapePointIndex(null);
    selectedGuideShapePointIndexRef.current = null;
    guideOffsetXValue.value = guideOffsetX;
    guideOffsetYValue.value = guideOffsetY;
    guidePinchStartSize.value = guideSizeRef.current;
    setIsGuidePositionAdjusting(true);
  };

  const finishGuidePositionAdjustment = () => {
    const clampedOffset = getClampedGuideOffset(guideOffsetXValue.value, guideOffsetYValue.value);
    guideOffsetXValue.value = clampedOffset.x;
    guideOffsetYValue.value = clampedOffset.y;
    guideOffsetRef.current = clampedOffset;
    setGuideOffsetX(clampedOffset.x);
    setGuideOffsetY(clampedOffset.y);
    setGuideOffsetFrameWidth(cameraFrame.width);
    setGuideOffsetFrameHeight(cameraFrame.height);
    setIsGuidePositionAdjusting(false);
    setIsGuideShapePointAdjusting(false);
    setSelectedGuideShapePointIndex(null);
    selectedGuideShapePointIndexRef.current = null;
    setGuideSettingsOpen(true);
    queueAppSettingsUpdate({
      guideOffsetX: clampedOffset.x,
      guideOffsetY: clampedOffset.y,
      guideOffsetFrameWidth: cameraFrame.width,
      guideOffsetFrameHeight: cameraFrame.height,
      guideSize: guideSizeRef.current,
      guideShapePoints: guideShapePointsRef.current,
      guideVisible: true
    });
  };

  const resetGuidePositionToCenter = () => {
    guideOffsetXValue.value = 0;
    guideOffsetYValue.value = 0;
    guideOffsetRef.current = { x: 0, y: 0 };
    setGuideOffsetX(0);
    setGuideOffsetY(0);
    setGuideOffsetFrameWidth(cameraFrame.width);
    setGuideOffsetFrameHeight(cameraFrame.height);
  };

  const resetGuideSizeToDefault = () => {
    const defaultGuideSize = Math.round(
      Math.max(guideSizeBounds.min, Math.min(guideSizeBounds.max, defaultAppSettings.guideSize))
    );
    guideSizeRef.current = defaultGuideSize;
    guidePinchStartSize.value = defaultGuideSize;
    setGuideSize(defaultGuideSize); setGuideSizeInput(String(defaultGuideSize));
    return defaultGuideSize;
  };

  const startGridLineControl = () => {
    setGuideSettingsOpen(false);
    setGuide("grid");
    setGuideVisible(true);
    selectedGridGuideLineRef.current = null;
    setSelectedGridGuideLine(null);
    setIsGridLineControlAdjusting(true);
  };

  const finishGridLineControl = () => {
    setIsGridLineControlAdjusting(false);
    selectedGridGuideLineRef.current = null;
    setSelectedGridGuideLine(null);
    setGuideSettingsOpen(true);
    queueAppSettingsUpdate({
      defaultGuide: "grid",
      guideVisible: true,
      guideSize: guideSizeRef.current,
      gridGuideLinePositions: gridGuideLinePositionsRef.current
    });
  };

  const resetGridLineControlToDefault = (nextGuideSize = guideSize) => {
    applyGridGuideLinePositionsState(getDefaultGridGuideLinePositions(nextGuideSize));
    selectedGridGuideLineRef.current = null;
    setSelectedGridGuideLine(null);
  };

  const resetCurrentGuideAdjustment = () => {
    const defaultGuideSize = resetGuideSizeToDefault();
    resetGuidePositionToCenter();
    if (guide === "grid") {
      resetGridLineControlToDefault(defaultGuideSize);
    }
    if (isShapeGuide(guide)) {
      applyGuideShapePointsState({ ...guideShapePointsRef.current, [guide]: defaultGuideShapePoints[guide].map((point) => ({ ...point })) });
      selectedGuideShapePointIndexRef.current = null; setSelectedGuideShapePointIndex(null);
    }
  };

  const startGuideShapePointControl = () => {
    if (!isShapeGuide(guide)) {
      return;
    }

    setIsGuideShapePointAdjusting(true);
    selectedGuideShapePointIndexRef.current = null;
    setSelectedGuideShapePointIndex(null);
  };

  const finishGuideShapePointControl = () => {
    setIsGuideShapePointAdjusting(false);
    selectedGuideShapePointIndexRef.current = null;
    setSelectedGuideShapePointIndex(null);
    queueAppSettingsUpdate({
      guideShapePoints: guideShapePointsRef.current,
      guideVisible: true
    });
  };

  const handleGuideShapePointStart = useCallback(
    (x: number, y: number) => {
      const selectedIndex = getNearestGuideShapePoint({
        guide,
        x,
        y,
        frame: cameraFrame,
        guideSize: guideSizeRef.current,
        offset: guideOffsetRef.current,
        shapePoints: guideShapePointsRef.current
      });
      const nextShapePoints = updateGuideShapePointFromPoint({
        guide,
        pointIndex: selectedIndex,
        x,
        y,
        frame: cameraFrame,
        guideSize: guideSizeRef.current,
        offset: guideOffsetRef.current,
        shapePoints: guideShapePointsRef.current
      });

      selectedGuideShapePointIndexRef.current = selectedIndex;
      setSelectedGuideShapePointIndex(selectedIndex);
      applyGuideShapePointsState(nextShapePoints);
    },
    [applyGuideShapePointsState, cameraFrame, guide]
  );

  const handleGuideShapePointMove = useCallback(
    (x: number, y: number) => {
      const selectedIndex = selectedGuideShapePointIndexRef.current;
      const nextShapePoints = updateGuideShapePointFromPoint({
        guide,
        pointIndex: selectedIndex,
        x,
        y,
        frame: cameraFrame,
        guideSize: guideSizeRef.current,
        offset: guideOffsetRef.current,
        shapePoints: guideShapePointsRef.current
      });

      applyGuideShapePointsState(nextShapePoints);
    },
    [applyGuideShapePointsState, cameraFrame, guide]
  );

  const handleGridLineControlStart = useCallback(
    (x: number, y: number) => {
      const selectedLine = getNearestGridGuideLine({
        x,
        y,
        frame: cameraFrame,
        positions: gridGuideLinePositionsRef.current
      });
      const nextPositions = updateGridGuideLineFromPoint({
        line: selectedLine,
        x,
        y,
        frame: cameraFrame,
        positions: gridGuideLinePositionsRef.current
      });

      selectedGridGuideLineRef.current = selectedLine;
      setSelectedGridGuideLine(selectedLine);
      applyGridGuideLinePositionsState(nextPositions);
    },
    [applyGridGuideLinePositionsState, cameraFrame]
  );

  const handleGridLineControlMove = useCallback(
    (x: number, y: number) => {
      const selectedLine =
        selectedGridGuideLineRef.current ??
        getNearestGridGuideLine({
          x,
          y,
          frame: cameraFrame,
          positions: gridGuideLinePositionsRef.current
        });
      const nextPositions = updateGridGuideLineFromPoint({
        line: selectedLine,
        x,
        y,
        frame: cameraFrame,
        positions: gridGuideLinePositionsRef.current
      });

      selectedGridGuideLineRef.current = selectedLine;
      setSelectedGridGuideLine(selectedLine);
      applyGridGuideLinePositionsState(nextPositions);
    },
    [applyGridGuideLinePositionsState, cameraFrame]
  );

  const openPersonalGallery = () => {
    router.push("/studio");
  };

  const openColorControls = () => {
    setActiveCameraControlPanel((current) => (current === "color" ? null : "color"));
    void triggerFeedback();
  };

  const openZoomControls = () => {
    setActiveCameraControlPanel((current) => (current === "zoom" ? null : "zoom"));
    void triggerFeedback();
  };

  const openLightControls = () => {
    setActiveCameraControlPanel((current) => (current === "light" ? null : "light"));
    void triggerFeedback();
  };

  const handleCameraTopBarLayout = useCallback((event: LayoutChangeEvent) => {
    const nextHeight = Math.ceil(event.nativeEvent.layout.height);
    setCameraTopBarHeight((currentHeight) =>
      currentHeight === nextHeight ? currentHeight : nextHeight
    );
    onHeaderBottomChange?.(Math.ceil(event.nativeEvent.layout.y + event.nativeEvent.layout.height));
  }, [onHeaderBottomChange]);

  const handleCameraBottomTrayLayout = useCallback((event: LayoutChangeEvent) => {
    const nextHeight = Math.ceil(event.nativeEvent.layout.height);
    setCameraControlsHeight((currentHeight) =>
      currentHeight === nextHeight ? currentHeight : nextHeight
    );
  }, []);

  const cameraSwipeGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(
          !isCameraModalOpen &&
            !overlaySetupActive &&
            !isGuidePositionAdjusting &&
            !isGridLineControlAdjusting &&
            !isCapturing
        )
        .activeOffsetY([-CAMERA_FLIP_SWIPE_THRESHOLD, CAMERA_FLIP_SWIPE_THRESHOLD])
        .failOffsetX([-CAMERA_FLIP_SWIPE_THRESHOLD, CAMERA_FLIP_SWIPE_THRESHOLD])
        .onEnd((event) => {
          const verticalDistance = Math.abs(event.translationY);
          const horizontalDistance = Math.abs(event.translationX);
          if (
            verticalDistance > CAMERA_FLIP_SWIPE_THRESHOLD &&
            verticalDistance > horizontalDistance * CAMERA_FLIP_HORIZONTAL_TOLERANCE
          ) {
            runOnJS(toggleCameraFacingBySwipe)();
          }
        }),
    [
      isCameraModalOpen,
      isCapturing,
      isGridLineControlAdjusting,
      isGuidePositionAdjusting,
      overlaySetupActive,
      toggleCameraFacingBySwipe
    ]
  );

  const cameraPinchZoomGesture = useMemo(
    () =>
      Gesture.Pinch()
        .enabled(
            !isCameraModalOpen &&
            !overlaySetupActive &&
            !isGuidePositionAdjusting &&
            !isGridLineControlAdjusting &&
            !isCapturing
        )
        .onBegin(() => {
          cameraPinchStartZoomPercent.value = zoomPercent;
        })
        .onUpdate((event) => {
          const nextZoomPercent = Math.max(
            CAMERA_ZOOM_MIN,
            Math.min(CAMERA_ZOOM_MAX, cameraPinchStartZoomPercent.value + (event.scale - 1) * 45)
          );
          runOnJS(applyZoomPercent)(nextZoomPercent);
        }),
    [
      applyZoomPercent,
      cameraPinchStartZoomPercent,
      isCameraModalOpen,
      isCapturing,
      isGridLineControlAdjusting,
      isGuidePositionAdjusting,
      overlaySetupActive,
      zoomPercent
    ]
  );

  const cameraTapFocusGesture = useMemo(
    () =>
      Gesture.Tap()
        .enabled(
          !isCameraModalOpen &&
            !overlaySetupActive &&
            !isGuidePositionAdjusting &&
            !isGridLineControlAdjusting &&
            !isCapturing
        )
        .maxDuration(250)
        .onEnd((event) => {
          runOnJS(handleCameraTap)(event.x, event.y);
        }),
    [
      handleCameraTap,
      isCameraModalOpen,
      isCapturing,
      isGridLineControlAdjusting,
      isGuidePositionAdjusting,
      overlaySetupActive
    ]
  );

  const cameraPreviewGesture = useMemo(
    () => Gesture.Simultaneous(cameraSwipeGesture, cameraPinchZoomGesture, cameraTapFocusGesture),
    [cameraPinchZoomGesture, cameraSwipeGesture, cameraTapFocusGesture]
  );

  const guidePositionGesture = useMemo(
    () =>
      Gesture.Pan()
        .maxPointers(1)
        .enabled(isGuidePositionAdjusting)
        .onBegin(() => {
          guideDragStartX.value = guideOffsetXValue.value;
          guideDragStartY.value = guideOffsetYValue.value;
        })
        .onUpdate((event) => {
          const nextOffset = calculateGuidePositionDragOffset({
            startX: guideDragStartX.value,
            startY: guideDragStartY.value,
            translationX: event.translationX,
            translationY: event.translationY,
            frame: cameraFrame
          });
          guideOffsetXValue.value = nextOffset.x;
          guideOffsetYValue.value = nextOffset.y;
          runOnJS(syncGuideOffsetFromGesture)(guideOffsetXValue.value, guideOffsetYValue.value);
        }),
    [
      cameraFrame,
      guideDragStartX,
      guideDragStartY,
      guideOffsetXValue,
      guideOffsetYValue,
      isGuidePositionAdjusting,
      syncGuideOffsetFromGesture
    ]
  );

  const guidePositionPinchGesture = useMemo(
    () =>
      Gesture.Pinch()
        .enabled(isGuidePositionAdjusting)
        .onBegin(() => {
          guidePinchStartSize.value = guideSize;
        })
        .onUpdate((event) => {
          runOnJS(previewGuideSize)(guidePinchStartSize.value * event.scale);
        }),
    [guidePinchStartSize, guideSize, isGuidePositionAdjusting, previewGuideSize]
  );

  const guidePositionAdjustmentGesture = useMemo(
    () => Gesture.Simultaneous(guidePositionGesture, guidePositionPinchGesture),
    [guidePositionGesture, guidePositionPinchGesture]
  );

  const guideShapePointGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(isGuideShapePointAdjusting)
        .onBegin((event) => {
          runOnJS(handleGuideShapePointStart)(event.x, event.y);
        })
        .onUpdate((event) => {
          runOnJS(handleGuideShapePointMove)(event.x, event.y);
        }),
    [handleGuideShapePointMove, handleGuideShapePointStart, isGuideShapePointAdjusting]
  );

  const gridLineControlGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(isGridLineControlAdjusting)
        .onBegin((event) => {
          runOnJS(handleGridLineControlStart)(event.x, event.y);
        })
        .onUpdate((event) => {
          runOnJS(handleGridLineControlMove)(event.x, event.y);
        }),
    [handleGridLineControlMove, handleGridLineControlStart, isGridLineControlAdjusting]
  );

  const exposureControlPosition = useMemo(
    () =>
      cameraFocusTap
        ? getTapExposureControlPosition({
            tap: cameraFocusTap,
            frame: cameraFrame,
            controlWidth: EXPOSURE_CONTROL_WIDTH,
            controlHeight: EXPOSURE_CONTROL_HEIGHT,
            offsetY: EXPOSURE_CONTROL_OFFSET_Y,
            margin: EXPOSURE_CONTROL_MARGIN
          })
        : null,
    [cameraFocusTap, cameraFrame]
  );

  const isDeviceAlbumPermissionError = useCallback((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error ?? "");
    return (
      message.includes("앨범 저장 권한") ||
      message.includes("사진 접근 권한") ||
      message.includes("선택한 사진만")
    );
  }, []);

  const showDeviceAlbumPermissionPrompt = useCallback(
    (message: string, projectId = getBodyFrameCameraSessionSnapshot().projectId) => {
      setErrorMessage(message);
      if (projectId) {
        Alert.alert(
          "기기 앨범에 저장하지 못했습니다",
          "사진은 앱 보관함에 저장했습니다. 기기 앨범에도 복사하려면 권한을 허용한 뒤 사진 상세에서 ‘핸드폰 앨범에 저장’을 눌러 주세요.",
          [
            { text: "이번만 건너뛰기", style: "cancel" },
            { text: "설정 열기", onPress: () => void Linking.openSettings() }
          ]
        );
        return;
      }
      Alert.alert(
        "핸드폰 앨범 저장 권한이 필요합니다.",
        `${message}\n\n설정에서 사진 및 동영상 권한을 허용하거나 앱에만 저장하도록 바꿀 수 있습니다.`,
        [
          { text: "나중에", style: "cancel" },
          {
            text: "앱에만 저장",
            onPress: () => {
              const fallback = createAppOnlySaveFallback();
              setCameraSaveScope(fallback.cameraSaveScope);
              queueAppSettingsUpdate(fallback);
            }
          },
          { text: "설정 열기", onPress: () => void Linking.openSettings() }
        ]
      );
    },
    [queueAppSettingsUpdate]
  );

  const queueCapturedPhotoSave = useCallback(
    ({
      captureInput,
      saveScope,
      backupUser,
      backupSubscription,
      projectName,
      captureContext,
      captureReservation
    }: {
      captureInput: SaveCapturedPhotoInput;
      saveScope: CameraSaveScope;
      backupUser: typeof user;
      backupSubscription: typeof subscription;
      projectName?: string;
      captureContext?: BodyCaptureContext;
      captureReservation: ReservedBodyFrameCapture | null;
    }) => {
      setPendingPhotoSaveCount((count) => count + 1);
      const runSaveJob = async () => {
        const saveStartedAt = Date.now();
        setPhotoSaveStage("app");
        let savedPhoto: PhotoItem | null = null;
        let deviceSaveError: unknown = null;
        const targets = getCameraSaveScopeTargets(saveScope);

        try {
          if (captureInput.recoveryPhotoId && ownerRef.current !== (backupUser?.uid ?? null)) {
            throw new Error("촬영한 계정에서 다시 저장해 주세요.");
          }
          if (targets.app || targets.cloud) {
            savedPhoto = await saveCapturedPhoto(captureInput, captureReservation);
            if (__DEV__) console.info("[camera:save] app-complete", Date.now() - saveStartedAt);
            setRecentPhoto(savedPhoto);
            try {
              onPhotoSaved?.(savedPhoto);
            } catch {
              // The already-saved photo must survive measurement prompt failures.
            }
          }
          if (targets.device) {
            setPhotoSaveStage("device");
            try {
              await requestPhotoSavePermission();
              await saveCapturedPhotoToDevice(captureInput, savedPhoto?.uri);
              if (__DEV__) console.info("[camera:save] album-complete", Date.now() - saveStartedAt);
            } catch (deviceError) {
              if (!savedPhoto) throw deviceError;
              deviceSaveError = deviceError;
            }
          }
          if (savedPhoto) {
            if (savedPhoto.projectId && captureContext) {
              try {
                const captureState = await getBodyCaptureContextState(savedPhoto.projectId);
                if (captureState.enabled) await saveBodyCaptureContext(savedPhoto.projectId, captureContext);
              } catch {
                setErrorMessage("사진은 앱에 저장했지만 다음 촬영에 사용할 카메라 설정을 저장하지 못했습니다.");
              }
            }
            if (targets.cloud) {
              setPhotoSaveStage("cloud");
              try {
                const result = await backupPhotoIfEnabled({
                  user: backupUser,
                  subscription: backupSubscription,
                  photo: savedPhoto
                });
                if (result) {
                  await clearBackupFailure(savedPhoto.id).catch(() => undefined);
                } else if (savedPhoto.projectId) {
                  await enqueueProjectCloudSync({
                    projectId: savedPhoto.projectId,
                    kind: "photo",
                    itemId: savedPhoto.id
                  }).catch(() => undefined);
                }
              } catch (backupError) {
                await recordBackupFailure({
                  id: savedPhoto.id,
                  kind: "photo",
                  label: "촬영 사진",
                  message: getUserFacingErrorMessage(
                    backupError,
                    "클라우드 백업을 완료하지 못했습니다."
                  )
                }).catch(() => undefined);
                if (savedPhoto.projectId) {
                  await enqueueProjectCloudSync({
                    projectId: savedPhoto.projectId,
                    kind: "photo",
                    itemId: savedPhoto.id
                  }).catch(() => undefined);
                }
              }
            }
          }
          if (deviceSaveError) {
            const message = getUserFacingErrorMessage(
              deviceSaveError,
              "기기 앨범 저장에 실패했습니다. 사진은 앱 보관함에 저장되었습니다."
            );
            if (isDeviceAlbumPermissionError(deviceSaveError)) {
              showDeviceAlbumPermissionPrompt(message, savedPhoto?.projectId ?? null);
            } else {
              setErrorMessage(message);
            }
          }
        } finally {
          if (captureReservation) {
            finishBodyFrameCameraCapture({ ...captureReservation, success: false });
          }
          const retryId = captureInput.recoveryPhotoId;
          if (savedPhoto) {
            if (retryId) await finishCaptureRecovery(retryId, true);
            else await deleteLocalFile(captureInput.uri).catch(() => undefined);
          } else if (retryId) {
            unlockCaptureRecovery(retryId);
          } else {
            await retainFailedCapture({
              captureInput, saveScope, projectName,
              projectId: captureReservation?.projectId ?? null,
              ownerId: backupUser?.uid ?? null
            });
          }
          setPendingPhotoSaveCount((count) => Math.max(0, count - 1));
          setPhotoSaveStage(null);
        }
      };

      const queuedSave = captureSaveQueueTailRef.current.then(runSaveJob, runSaveJob);
      captureSaveQueueTailRef.current = queuedSave.catch(() => undefined);
      void queuedSave.catch((error) => {
        const message = getUserFacingErrorMessage(error, "사진 저장에 실패했습니다.");
        if (isDeviceAlbumPermissionError(error)) {
          showDeviceAlbumPermissionPrompt(message);
        } else {
          setErrorMessage(message);
        }
      });
      return captureSaveQueueTailRef.current;
    },
    [isDeviceAlbumPermissionError, onPhotoSaved, showDeviceAlbumPermissionPrompt]
  );

  const capturePhoto = async () => {
    if (
      !cameraDevice ||
      !canCaptureWithCurrentSession() ||
      isCapturing ||
      cameraNativeCaptureInProgressRef.current
    ) {
      return;
    }

    let photoUri: string | null = null;
    let captureReservation: ReservedBodyFrameCapture | null = null;

    try {
      cameraNativeCaptureInProgressRef.current = true;
      setIsCapturing(true);
      setErrorMessage(null);
      const captureProjectId = getBodyFrameCameraSessionSnapshot().projectId;
      const captureProject = captureProjectId
        ? await getBodyProjectById(captureProjectId)
        : null;
      if (captureProjectId &&
          (!captureProject || captureProject.archived || getBodyFrameCameraSessionSnapshot().projectId !== captureProjectId)) {
        throw new Error("촬영 프로젝트가 변경되었습니다. 다시 촬영해 주세요.");
      }
      const captureSaveScope = createCameraSaveScope(getProjectSaveTargets({
        projectMode: captureProject?.saveMode,
        cloudResumeMode: captureProject?.cloudResumeMode,
        legacyScope: cameraSaveScope,
        cloudAllowed: canSelectCloudSaveTarget
      }));
      const captureStartedAt = Date.now();
      const logCaptureStage = (stage: string) => {
        if (__DEV__) console.info("[camera:capture]", stage, Date.now() - captureStartedAt);
      };
      logCaptureStage("requested");

      const pendingPoseSnapshot = poseSnapshotPromiseRef.current;
      if (pendingPoseSnapshot) {
        logCaptureStage("waiting-pose-snapshot");
        await pendingPoseSnapshot;
        await waitForCameraSessionReadyForCapture();
        logCaptureStage("pose-snapshot-idle");
      }

      if (getBodyFrameCameraSessionSnapshot().projectId !== captureProjectId) {
        throw new Error("촬영 프로젝트가 변경되었습니다. 다시 촬영해 주세요.");
      }
      captureReservation = reserveBodyFrameCameraCapture();
      const photo = await waitForCameraCapture(photoOutput.capturePhotoToFile({
        flashMode: cameraDevice.hasFlash ? flashMode : "off",
        enableShutterSound: cameraShutterSoundMode === "sound"
      }, {
        onWillBeginCapture: () => logCaptureStage("started"),
        onWillCapturePhoto: () => logCaptureStage("exposing"),
        onDidCapturePhoto: () => logCaptureStage("captured")
      }), (latePhoto) => deleteLocalFile(`file://${latePhoto.filePath}`));
      logCaptureStage("file-ready");
      photoUri = `file://${photo.filePath}`;
      const captureInput = {
        uri: photoUri,
        createdAt: new Date(captureStartedAt).toISOString(),
        ratioLabel: cameraRatio,
        colorAdjustment: getCameraColorAdjustmentInput(),
        localImageLimit: planEntitlements.localImageLimit
      };
      setIsCapturing(false);
      cameraNativeCaptureInProgressRef.current = false;
      queueCapturedPhotoSave({
        captureInput,
        saveScope: captureSaveScope,
        projectName: captureProject?.name,
        backupUser: user,
        backupSubscription: subscription,
        captureContext: getCurrentBodyCaptureContext(),
        captureReservation
      });
      captureReservation = null;
      photoUri = null;
    } catch (error) {
      if (__DEV__) {
        console.error("[camera:capture] failed", error);
      }
      if (error instanceof CameraCaptureTimeoutError) {
        handleCameraSessionError(error);
      }
      const message = getUserFacingErrorMessage(error, "사진을 촬영하지 못했습니다.");
      if (isDeviceAlbumPermissionError(error)) {
        showDeviceAlbumPermissionPrompt(message);
      } else {
        setErrorMessage(message);
      }
    } finally {
      if (captureReservation) {
        finishBodyFrameCameraCapture({ ...captureReservation, success: false });
      }
      cameraNativeCaptureInProgressRef.current = false;
      if (photoUri) {
        try {
          await deleteLocalFile(photoUri);
        } catch {
          // 저장 결과와 무관한 임시 파일 정리 실패는 촬영 실패로 표시하지 않습니다.
        }
      }
      setIsCapturing(false);
    }
  };

  const takePhoto = async () => {
    if (!cameraDevice || !canCaptureWithCurrentSession() || isCapturing) {
      return;
    }

    if (shutterTimer <= 0) {
      await capturePhoto();
      return;
    }

    const captureToken = timedCaptureTokenRef.current + 1;
    timedCaptureTokenRef.current = captureToken;
    isTimedCapturePendingRef.current = true;

    try {
      setIsCapturing(true);
      setErrorMessage(null);
      for (let remaining = shutterTimer; remaining > 0; remaining -= 1) {
        if (timedCaptureTokenRef.current !== captureToken || !canCaptureWithCurrentSession()) {
          return;
        }
        setCountdown(remaining);
        await triggerFeedback();
        await sleep(1000);
        if (timedCaptureTokenRef.current !== captureToken || !canCaptureWithCurrentSession()) {
          return;
        }
      }
    } finally {
      if (timedCaptureTokenRef.current === captureToken) {
        isTimedCapturePendingRef.current = false;
      }
      setCountdown(null);
      setIsCapturing(false);
    }

    if (timedCaptureTokenRef.current !== captureToken || !canCaptureWithCurrentSession()) {
      return;
    }

    await capturePhoto();
  };

  const returnFromPermissionScreen = useCallback(() => {
    router.replace("/studio");
  }, []);

  const retryFailedCapture = async () => {
    if (!failedCapture || recoveryBusy || !lockCaptureRecovery(failedCapture.id, captureOwnerId)) return;
    setRecoveryBusy(true);
    setErrorMessage(null);
    try {
      const { projectId, id, captureInput } = failedCapture;
      const project = projectId ? await getBodyProjectById(projectId) : null;
      if (projectId && (!project || project.archived)) {
        throw new Error("원래 프로젝트를 찾을 수 없습니다. 보관한 프로젝트라면 복원해 주세요.");
      }
      if (ownerRef.current !== captureOwnerId) return;
      const targets = getRetryTargets(
        projectId, getBodyFrameCameraSessionSnapshot().projectId,
        getCameraSaveScopeTargets(failedCapture.saveScope),
        getProjectSaveTargets({
          projectMode: project?.saveMode, cloudResumeMode: project?.cloudResumeMode,
          legacyScope: cameraSaveScope, cloudAllowed: canSelectCloudSaveTarget
        })
      );
      const reservation = projectId ? reserveBodyFrameCameraCapture({ projectId }) : null;
      await queueCapturedPhotoSave({
        captureInput: { ...captureInput, recoveryPhotoId: id, localImageLimit: planEntitlements.localImageLimit },
        captureReservation: reservation, projectName: project?.name, saveScope: createCameraSaveScope(targets),
        backupUser: user, backupSubscription: subscription
      });
    } catch (error) {
      setErrorMessage(getUserFacingErrorMessage(error, "저장 공간과 원래 프로젝트를 확인해 주세요."));
    } finally {
      unlockCaptureRecovery(failedCapture.id);
      setRecoveryBusy(false);
    }
  };

  const confirmDiscardCapture = () => {
    if (!failedCapture || recoveryBusy) return;
    Alert.alert("촬영본을 폐기할까요?", "아직 저장되지 않은 이 사진은 복구할 수 없습니다.", [
      { text: "취소", style: "cancel" },
      { text: "폐기", style: "destructive", onPress: () => {
        if (ownerRef.current !== captureOwnerId || !lockCaptureRecovery(failedCapture.id, captureOwnerId)) return;
        setRecoveryBusy(true);
        void finishCaptureRecovery(failedCapture.id)
          .then(() => setErrorMessage(null))
          .catch(() => setErrorMessage("촬영본을 폐기하지 못했습니다. 다시 시도해 주세요."))
          .finally(() => setRecoveryBusy(false));
      } }
    ]);
  };

  const openPermissionSettings = useCallback(() => {
    void Linking.openSettings();
  }, []);

  const retryCameraConnection = useCallback(() => {
    stopCameraZoomSession();
    connectionAttempts.current = 0;
    setCameraStartupSlow(false);
    if (cameraRecoveryTimeout.current) {
      clearTimeout(cameraRecoveryTimeout.current);
      cameraRecoveryTimeout.current = null;
    }
    isCameraReadyRef.current = false;
    setIsCameraReady(false);
    setCameraRecoveryPending(false);
    setErrorMessage(null);
    setCameraSessionRestartKey((value) => value + 1);
  }, [stopCameraZoomSession]);
  const cameraConnectionError =
    errorMessage === "카메라 연결이 불안정해 다시 시작합니다." ||
    errorMessage === CAMERA_CAPTURE_TIMEOUT_MESSAGE;
  const albumPermissionError = errorMessage ? isDeviceAlbumPermissionError(errorMessage) : false;
  const destinations = getProjectSaveTargets({
    projectMode: projectSaveMode, cloudResumeMode: projectCloudResumeMode,
    legacyScope: cameraSaveScope, cloudAllowed: canSelectCloudSaveTarget
  });
  const destinationText = [
    "앱 보관함", destinations.device && "기기 앨범", destinations.cloud && "클라우드 백업"
  ].filter(Boolean).join(" · ");
  const matchingProject = failedCapture?.projectId === bodyFrameCameraSession.projectId;
  const recoveryNotice = failedCapture ? (
    <View style={styles.cameraErrorNotice} accessibilityLiveRegion="polite">
      <Text style={styles.cameraErrorHeadingText} numberOfLines={2}>
        {ownerCaptures.length}장 저장 대기 · {failedCapture.projectName ?? "앱 보관함"}
        {failedCapture.captureInput.createdAt
          ? " · " + new Date(failedCapture.captureInput.createdAt).toLocaleString("ko-KR",
              { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })
          : ""}
      </Text>
      <Text style={styles.errorText} numberOfLines={4}>
        {matchingProject
          ? errorMessage && !cameraConnectionError && !albumPermissionError
            ? errorMessage
            : "저장 공간을 확인한 뒤 다시 저장해 주세요."
          : "촬영했던 프로젝트를 선택한 뒤 다시 저장해 주세요."}
      </Text>
      {!failedCapture.durable ? <Text style={styles.errorText}>앱을 종료하면 이 촬영본을 잃을 수 있습니다.</Text> : null}
      <View style={styles.cameraErrorActions}>
        <Pressable accessibilityRole="button" style={styles.cameraErrorDismiss}
          disabled={recoveryBusy} onPress={confirmDiscardCapture}>
          <Text style={styles.cameraErrorActionText}>폐기</Text>
        </Pressable>
        {matchingProject ? (
          <Pressable accessibilityRole="button" style={styles.cameraErrorAction}
            disabled={recoveryBusy} onPress={retryFailedCapture}>
            <Text style={styles.cameraErrorActionText}>{recoveryBusy ? "처리 중" : "다시 저장"}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  ) : null;

  // Device/backup work continues after the app copy. Never cover a retry notice
  // or navigate while the user is capturing, adjusting a guide, or in another tab.
  const reviewReady = isCameraScreenFocused && appState === "active" && !appGuideBlocking &&
    !isCameraModalOpen && !isPhotoSavePending && !isCapturing && !countdown &&
    !errorMessage && !failedCapture && !overlaySetupActive && !activeCameraControlPanel &&
    !isGuidePositionAdjusting && !isGridLineControlAdjusting;
  useEffect(() => {
    if (reviewReady) onReviewReady?.();
  }, [onReviewReady, reviewReady]);

  const guideOverlay = (
    <AppGuideOverlay tabKey="camera" transparentBackdrop onBlockingChange={setAppGuideBlocking}
      journalStart={prepareJournal ? {
        loading: checkingJournal || isAuthLoading,
        prepare: prepareJournal,
        open: (projectId, importPhotos) => {
          if (importPhotos) {
            router.push({ pathname: "/project/[id]", params: { id: projectId, importPhotos: "1" } });
          } else if (!hasCameraPermission && canRequestCameraPermission) {
            void requestCameraPermission();
          }
        }
      } : undefined}
    />
  );

  if (!hasCameraPermission) {
    return (
      <View style={[styles.permissionScreen, { backgroundColor: palette.background }]}>
        <ScrollView
          style={styles.permissionScroll}
          contentContainerStyle={[
            styles.permissionContent,
            {
              paddingTop: Math.max(insets.top + 20, 32),
              paddingBottom: Math.max(insets.bottom + 20, 32)
            }
          ]}
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.permissionPanel}>
            <View style={[styles.permissionIconFrame, { borderColor: palette.line, backgroundColor: palette.surface }]}>
              <Feather name="camera" size={24} color={palette.text} />
            </View>
            <Text selectable style={[styles.permissionTitle, { color: palette.text }]}>
              카메라 접근 권한이 필요합니다.
            </Text>
            <Text selectable style={[styles.permissionText, { color: palette.muted }]}>
              지난 사진과 같은 구도로 촬영할 때 카메라를 사용합니다. 허용하지 않아도 기록 탭에서 사진을 볼 수 있습니다.
            </Text>
            <View style={[styles.permissionDetail, { borderColor: palette.line, backgroundColor: palette.surface }]}>
              <Text style={[styles.permissionDetailTitle, { color: palette.text }]}>현재 저장 위치</Text>
              <Text style={[styles.permissionDetailText, { color: palette.muted }]}>
                {destinationText}
              </Text>
              <Text style={[styles.permissionDetailText, { color: palette.muted }]}>
                {destinations.device
                  ? "앨범 권한은 촬영 후 별도로 요청합니다. 거절해도 사진은 앱에 저장됩니다."
                  : "기기 앨범에는 자동으로 복사하지 않습니다."}
              </Text>
            </View>
            {recoveryNotice}
            {!canRequestCameraPermission ? (
              <Text style={[styles.permissionHelp, { color: palette.muted }]}>
                권한 요청이 차단되어 있습니다. 앱 설정에서 카메라 권한을 허용한 다음 돌아와 주세요.
              </Text>
            ) : null}
          </View>
        </ScrollView>
        <View style={[
          styles.permissionActions,
          {
            backgroundColor: palette.background,
            paddingBottom: Math.max(insets.bottom + 12, 16)
          }
        ]}>
          <Pressable
            accessibilityRole="button"
            style={[styles.permissionButton, { backgroundColor: palette.text }]}
            onPress={canRequestCameraPermission ? requestCameraPermission : openPermissionSettings}
          >
            <Text selectable={false} style={[styles.permissionButtonText, { color: palette.inverse }]}>
              {canRequestCameraPermission ? "카메라 권한 허용" : "앱 설정에서 권한 허용"}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            style={[styles.permissionButton, styles.permissionSecondaryButton, { borderColor: palette.line, backgroundColor: palette.surface }]}
            onPress={returnFromPermissionScreen}
          >
            <Text selectable={false} style={[styles.permissionSecondaryButtonText, { color: palette.text }]}>
              기록으로 이동
            </Text>
          </Pressable>
        </View>
        {guideOverlay}
      </View>
    );
  }

  const showFraming = previewReady && captureTargetReady && !isCameraModalOpen &&
    !isGuidePositionAdjusting && !isGridLineControlAdjusting && !overlaySetupActive &&
    !activeCameraControlPanel && !countdown && !errorMessage && !failedCapture;
  const frameTop = cameraPreviewFrameStyle.top ?? 0;
  const frameInsetTop = Math.max(10, cameraPreviewTopOffset - frameTop);
  const frameInsetBottom = Math.max(12,
    frameTop + cameraFrame.height - cameraPreviewViewport.height + cameraPreviewBottomOffset + 52);
  const roomForGuidance = cameraFrame.height - frameInsetTop - frameInsetBottom > 164;
  const liveGuidance = bodyFrameCameraSession.poseAlignmentEnabled ? poseGuidance : null;
  const usePersonGuide = guide === "person" && guideVisible && !hasReferenceOverlay;
  const framingHint = usePersonGuide
    ? "머리와 발 위치를 맞춰 보세요"
    : hasReferenceOverlay ? "기준 사진에 맞춰 서세요" : "전신이 보이게 서세요";

  return (
    <View style={styles.screen}>
      <PlayUpdateDialog ready={readyForPlayUpdate} />
      <View
        style={[styles.cameraPreviewViewport, cameraPreviewViewportStyle]}
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout;
          setCameraPreviewViewport({ width, height });
        }}
      >
        <View
          style={[styles.cameraPreviewFrame, cameraPreviewFrameStyle]}
          onLayout={(event) => {
            const { width, height } = event.nativeEvent.layout;
            setCameraFrame({ width, height });
          }}
        >
      {cameraDevice ? (
        <Camera
          key={cameraSessionKey}
          ref={cameraRef}
          style={styles.camera}
          device={cameraDevice}
          isActive={isCameraSessionActive}
          outputs={cameraOutputs} orientationSource="interface"
          onStarted={() => {
            if (currentCameraSessionKeyRef.current !== cameraSessionKey || !isCameraSessionActiveRef.current) {
              return;
            }
            cameraZoomReadySessionKeyRef.current = cameraSessionKey;
            connectionAttempts.current = 0;
            setCameraStartedRevision((value) => value + 1);
            isCameraReadyRef.current = true;
            setIsCameraReady(true);
            if (errorMessage === "카메라 연결이 불안정해 다시 시작합니다." || errorMessage === CAMERA_CAPTURE_TIMEOUT_MESSAGE) {
              setErrorMessage(null);
            }
          }}
          onStopped={() => {
            if (currentCameraSessionKeyRef.current !== cameraSessionKey) {
              return;
            }
            stopCameraZoomSession();
            isCameraReadyRef.current = false;
            cancelPendingTimedCapture();
            setIsCameraReady(false);
          }}
          onError={handleCameraSessionError}
        />
      ) : null}

      <View pointerEvents="none" style={cameraColorOverlayStyle} />
      <View pointerEvents="none" style={cameraTintOverlayStyle} />
      <View pointerEvents="none" style={cameraBrightnessOverlayStyle} />
      <View pointerEvents="none" style={cameraContrastOverlayStyle} />
      <View pointerEvents="none" style={cameraSaturationOverlayStyle} />

      <Animated.View
        pointerEvents="none"
        style={styles.guidePositionLayer}
      >
        <CameraGuideOverlay
          guide={guide}
          visible={showJournalGuide(guideVisible, guide, hasReferenceOverlay, isGuidePositionAdjusting)}
          personInsets={roomForGuidance ? { top: frameInsetTop + 28, bottom: frameInsetBottom } : undefined}
          size={guideSize}
          strokeWidth={guideStrokeWidth}
          color={guideColor}
          offsetX={guide !== "grid" ? guideOffsetX : 0}
          offsetY={guide !== "grid" ? guideOffsetY : 0}
          offsetFrameWidth={guideOffsetFrameWidth}
          offsetFrameHeight={guideOffsetFrameHeight}
          gridLinePositions={gridGuideLinePositions}
          selectedGridLine={selectedGridGuideLine}
          shapePoints={guideShapePoints}
          showShapeControlPoints={isGuideShapePointAdjusting}
          selectedShapePointIndex={selectedGuideShapePointIndex}
          aspectRatio={cameraRatioAspect[cameraRatio] ?? undefined}
          opacity={guideLineOpacity}
        />
      </Animated.View>
      <PhotoReferenceOverlay
        ref={referenceOverlayRef}
        visible={previewReady && referenceOverlayVisible}
        uri={referenceUri}
        opacity={overlayOpacity}
        locked={overlayLocked}
        resetKey={overlayResetKey}
      />

      {showFraming && roomForGuidance && (!guideVisible || guide === "person") ? (
        <View pointerEvents="none" style={[styles.frameCorners, {
          top: frameInsetTop + 18, bottom: frameInsetBottom + 8
        }]}>
          {(["0deg", "90deg", "270deg", "180deg"] as const).map((rotation, index) => (
            <View key={rotation} style={[styles.frameCorner, {
              left: index % 2 ? undefined : 0, right: index % 2 ? 0 : undefined,
              top: index < 2 ? 0 : undefined, bottom: index < 2 ? undefined : 0,
              transform: [{ rotate: rotation }]
            }]}>
              <View style={styles.frameHorizontal} />
              <View style={styles.frameVertical} />
            </View>
          ))}
        </View>
      ) : null}
      {showFraming && roomForGuidance ? (
        <View
          pointerEvents="none"
          style={[
            styles.poseAlignmentBanner,
            { top: frameInsetTop },
            liveGuidance?.aligned && styles.poseAlignmentBannerAligned
          ]}
        >
          <Text selectable={false} style={styles.poseAlignmentText}>
            {liveGuidance && poseGuidance ? (poseGuidance.aligned ? "✓ 위치가 맞아요" : poseGuidance.message) : framingHint}
          </Text>
        </View>
      ) : null}

      {isGuideShapePointAdjusting ? (
        <GestureDetector gesture={guideShapePointGesture}>
          <View collapsable={false} pointerEvents="box-only" style={styles.guidePositionDragLayer} />
        </GestureDetector>
      ) : null}

      {isGuidePositionAdjusting && !isGuideShapePointAdjusting ? (
        <GestureDetector gesture={guidePositionAdjustmentGesture}>
          <View collapsable={false} pointerEvents="box-only" style={styles.guidePositionDragLayer} />
        </GestureDetector>
      ) : null}

      {isGridLineControlAdjusting ? (
        <GestureDetector gesture={gridLineControlGesture}>
          <View collapsable={false} pointerEvents="box-only" style={styles.guidePositionDragLayer} />
        </GestureDetector>
      ) : null}

      {!isGuidePositionAdjusting && !isGridLineControlAdjusting ? (
        <GestureDetector gesture={cameraPreviewGesture}>
          <View
            collapsable={false}
            pointerEvents={isCameraModalOpen || overlaySetupActive ? "none" : "box-only"}
            style={styles.cameraSwipeLayer}
          />
        </GestureDetector>
      ) : null}

      {cameraFocusTap && focusIndicatorVisible ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.focusIndicator,
            focusIndicatorAnimatedStyle,
            {
              left: cameraFocusTap.x - CAMERA_FOCUS_INDICATOR_RADIUS,
              top: cameraFocusTap.y - CAMERA_FOCUS_INDICATOR_RADIUS
            }
          ]}
        />
      ) : null}

      {cameraFocusTap && focusIndicatorVisible ? (
        <Animated.View
          style={[
            styles.focusLockButtonWrap,
            focusControlsAnimatedStyle,
            {
              left: cameraFocusTap.x + CAMERA_FOCUS_INDICATOR_RADIUS - CAMERA_FOCUS_LOCK_BUTTON_SIZE,
              top: cameraFocusTap.y - CAMERA_FOCUS_INDICATOR_RADIUS - 2
            }
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={cameraFocusLocked ? "초점 고정 해제" : "초점 고정"}
            onPress={toggleCameraFocusLock}
            style={({ pressed }) => [
              styles.focusLockButton,
              cameraFocusLocked && styles.focusLockButtonActive,
              pressed && styles.focusLockButtonPressed
            ]}
          >
            <Feather name={cameraFocusLocked ? "lock" : "unlock"} size={12} color={colors.inverse} />
          </Pressable>
        </Animated.View>
      ) : null}

      {cameraFocusTap && focusIndicatorVisible && exposureControlPosition &&
      !isCameraModalOpen &&
      !isGuidePositionAdjusting &&
      !isGridLineControlAdjusting &&
      cameraSupportsExposureBias ? (
        <Animated.View
          style={[
            styles.exposureTapControl,
            focusControlsAnimatedStyle,
            {
              left: exposureControlPosition.left,
              top: exposureControlPosition.top
            }
          ]}
        >
          <ExposureBiasControl
            value={cameraExposureBias}
            min={cameraExposureMin}
            max={cameraExposureMax}
            onChange={applyCameraExposureBias}
            onCommit={applyCameraExposureBias}
            onInteractionStart={cancelFocusControlsDismiss}
            onInteractionEnd={scheduleFocusControlsDismiss}
          />
        </Animated.View>
      ) : null}

      {!previewReady ? (
        <View style={styles.cameraUnavailableScreen} accessibilityLiveRegion="polite">
          {!cameraStartupSlow ? <ActivityIndicator color={bodyFrameDarkColors.text} /> : null}
          <Text style={styles.cameraUnavailableText}>
            {cameraStartupSlow
              ? "카메라에 연결하지 못했습니다. 카메라를 사용하는 다른 앱을 닫아 주세요."
              : cameraRecoveryPending ? "카메라를 다시 연결하고 있습니다." : "카메라를 준비하고 있습니다."}
          </Text>
          {cameraStartupSlow ? (
            <View style={styles.cameraErrorActions}>
              <Pressable accessibilityRole="button" style={styles.cameraErrorDismiss} onPress={returnFromPermissionScreen}>
                <Text style={styles.cameraErrorActionText}>기록으로 이동</Text>
              </Pressable>
              <Pressable accessibilityRole="button" style={styles.cameraErrorAction} onPress={retryCameraConnection}>
                <Text style={styles.cameraErrorActionText}>다시 연결</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      ) : null}
        </View>
      </View>

      {countdown ? (
        <View style={styles.countdownOverlay}>
          <Text selectable={false} style={styles.countdownText}>
            {countdown}
          </Text>
        </View>
      ) : null}

      {!isGuidePositionAdjusting && !isGridLineControlAdjusting ? (
        <View
          style={[styles.topBar, { paddingTop: insets.top + 8 }]}
          onLayout={handleCameraTopBarLayout}
        >
          <Pressable
            style={styles.cameraHeaderButton}
            onPress={() => router.push("/account")}
            accessibilityRole="button"
            accessibilityLabel={user ? "마이페이지로 이동" : "로그인으로 이동"}
          >
            <Feather name="user" size={20} color={colors.inverse} />
          </Pressable>
          {headerCenter ? (
            <View style={styles.cameraHeaderCenter}>
              {headerCenter}
            </View>
          ) : (
            <View style={styles.cameraHeaderCenter} />
          )}
          <Pressable
            style={styles.cameraHeaderButton}
            onPress={openCameraSettingsMenu}
            accessibilityRole="button"
            accessibilityLabel="촬영 설정 열기"
          >
            <Feather name="settings" size={20} color={colors.inverse} />
          </Pressable>
        </View>
      ) : null}

      {activeCameraControlPanel === "color" &&
      !isCameraModalOpen &&
      !isGuidePositionAdjusting &&
      !isGridLineControlAdjusting &&
      !overlaySetupActive ? (
        <View
          style={[
            styles.cameraColorFloatingOverlay,
            {
              top: cameraPreviewTopOffset + 8,
              bottom:
                cameraControlsHeight > 0
                  ? cameraControlsHeight + 12
                  : bottomSafePadding + 180
            }
          ]}
        >
          <Animated.View
            entering={FadeIn.duration(140)}
            style={styles.cameraColorFloatingCard}
          >
            <View style={styles.cameraColorPanel}>
                                      <View style={styles.cameraColorHeaderRow}>
                                        <View style={styles.cameraColorHeader}>
                                          <View style={styles.cameraColorTitleRow}>
                                            <Feather
                                              name="sliders"
                                              size={18}
                                              color={bodyFrameDarkColors.text}
                                            />
                                            <Text selectable={false} style={styles.cameraColorTitle}>
                                              색감
                                            </Text>
                                          </View>
                                          <Text selectable={false} style={styles.cameraColorHint} accessibilityLiveRegion="polite">
                                            {cameraSupportsExposureBias && exposureUnavailable
                                              ? "노출을 적용하지 못했습니다. 값을 다시 조절해 주세요."
                                              : "색감을 조절한 뒤 아래 버튼에서 현재 슬롯에 저장하세요."}
                                          </Text>
                                        </View>
                                        <Pressable
                                          style={styles.cameraColorCloseButton}
                                          onPress={openColorControls}
                                          accessibilityRole="button"
                                          accessibilityLabel="색감 설정 닫기"
                                        >
                                          <Feather
                                            name="x"
                                            size={20}
                                            color={bodyFrameDarkColors.text}
                                          />
                                        </Pressable>
                                      </View>
              
              <ScrollView
                style={styles.cameraColorFloatingScroll}
                contentContainerStyle={styles.cameraColorFloatingScrollContent}
                showsVerticalScrollIndicator
                nestedScrollEnabled
                keyboardShouldPersistTaps="handled"
              >
                                      <View style={styles.cameraColorPresetSection}>
                                        <View style={styles.cameraColorPresetHeader}>
                                          <Text selectable={false} style={styles.cameraColorPresetTitle}>
                                            저장 슬롯
                                          </Text>
                                          <Text selectable={false} style={styles.cameraColorPresetHint}>
                                            탭하여 적용
                                          </Text>
                                        </View>
                                        <View style={styles.cameraColorSlotRow}>
                                          {cameraColorSlots.map((slot, index) => (
                                            <Pressable
                                              key={`camera-color-slot-${index}`}
                                              style={[
                                                styles.cameraColorSlotButton,
                                                selectedCameraColorSlot === index &&
                                                  styles.cameraColorSlotButtonActive,
                                                slot && styles.cameraColorSlotButtonSaved
                                              ]}
                                              onPress={() => applyCameraColorSlot(slot, index)}
                                              accessibilityRole="button"
                                              accessibilityState={{
                                                selected: selectedCameraColorSlot === index
                                              }}
                                              accessibilityLabel={`색감 슬롯 ${index + 1}`}
                                            >
                                              <Text
                                                selectable={false}
                                                style={[
                                                  styles.cameraColorSlotText,
                                                  !slot && styles.cameraColorSlotTextMuted
                                                ]}
                                              >
                                                {index + 1}
                                              </Text>
                                              {slot ? <View pointerEvents="none" style={styles.cameraColorSlotSavedDot} /> : null}
                                            </Pressable>
                                          ))}
                                        </View>
                                      </View>
              
                                      <View style={styles.cameraColorSliderList}>
                                        {cameraSupportsExposureBias ? (
                                          <SmoothValueSlider
                                            compact
                                            dark
                                            value={cameraExposureBias}
                                            min={cameraExposureMin}
                                            max={cameraExposureMax}
                                            label="노출"
                                            formatValue={formatCameraExposureValue}
                                            onChange={applyCameraExposureBias}
                                            onCommit={applyCameraExposureBias}
                                          />
                                        ) : (
                                          <Text style={styles.cameraColorHint}>이 카메라는 노출 조절을 지원하지 않습니다.</Text>
                                        )}
                                        <SmoothValueSlider
                                          compact
                                          dark
                                          value={cameraColorTemperature}
                                          min={CAMERA_COLOR_ADJUST_MIN}
                                          max={CAMERA_COLOR_ADJUST_MAX}
                                          label="온도"
                                          formatValue={formatCameraSignedValue}
                                          onChange={applyCameraColorTemperature}
                                          onCommit={applyCameraColorTemperature}
                                        />
                                        <SmoothValueSlider
                                          compact
                                          dark
                                          value={cameraColorTint}
                                          min={CAMERA_COLOR_ADJUST_MIN}
                                          max={CAMERA_COLOR_ADJUST_MAX}
                                          label="틴트"
                                          formatValue={formatCameraSignedValue}
                                          onChange={applyCameraColorTint}
                                          onCommit={applyCameraColorTint}
                                        />
                                        <SmoothValueSlider
                                          compact
                                          dark
                                          value={cameraBrightness}
                                          min={CAMERA_COLOR_ADJUST_MIN}
                                          max={CAMERA_COLOR_ADJUST_MAX}
                                          label="밝기"
                                          formatValue={formatCameraSignedValue}
                                          onChange={applyCameraBrightness}
                                          onCommit={applyCameraBrightness}
                                        />
                                        <SmoothValueSlider
                                          compact
                                          dark
                                          value={cameraContrast}
                                          min={CAMERA_COLOR_ADJUST_MIN}
                                          max={CAMERA_COLOR_ADJUST_MAX}
                                          label="대비"
                                          formatValue={formatCameraSignedValue}
                                          onChange={applyCameraContrast}
                                          onCommit={applyCameraContrast}
                                        />
                                        <SmoothValueSlider
                                          compact
                                          dark
                                          value={cameraSaturation}
                                          min={CAMERA_COLOR_ADJUST_MIN}
                                          max={CAMERA_COLOR_ADJUST_MAX}
                                          label="채도"
                                          formatValue={formatCameraSignedValue}
                                          onChange={applyCameraSaturation}
                                          onCommit={applyCameraSaturation}
                                        />
                                      </View>
              
              </ScrollView>
                                      <View style={styles.cameraColorActions}>
                                        <Pressable accessibilityRole="button"
                                          style={styles.cameraColorSecondaryButton}
                                          onPress={resetCameraColorSettings}
                                          accessibilityLabel="색감 조절값 초기화"
                                        >
                                          <Feather
                                            name="refresh-ccw"
                                            size={16}
                                            color={bodyFrameDarkColors.text}
                                          />
                                          <Text
                                            selectable={false}
                                            style={styles.cameraColorSecondaryButtonText}
                                          >
                                            초기화
                                          </Text>
                                        </Pressable>
                                        <Pressable accessibilityRole="button"
                                          style={styles.cameraColorPrimaryButton}
                                          onPress={saveCameraColorSettings}
                                          accessibilityLabel="선택한 색감 슬롯에 현재 설정 저장"
                                        >
                                          <Feather
                                            name="save"
                                            size={16}
                                            color="#111111"
                                          />
                                          <Text
                                            selectable={false}
                                            style={styles.cameraColorPrimaryButtonText}
                                          >
                                            설정 저장
                                          </Text>
                                        </Pressable>
                                      </View>
            </View>
          </Animated.View>
        </View>
      ) : null}

      <Modal
        visible={cameraSettingsOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setCameraSettingsOpen(false)}
      >
        <View style={[styles.navModalBackdrop, modalSafeStyle]}>
          <View style={[styles.navModal, { paddingBottom: bottomModalPadding }]} accessibilityViewIsModal>
            <View style={styles.cameraSettingsHandle} />
            <View style={styles.cameraSettingsHeader}>
              <View style={styles.modalTitleGroup}>
                <Text selectable={false} style={styles.cameraSettingsEyebrow}>BODY FRAME</Text>
                <Text selectable={false} style={styles.cameraSettingsTitle}>촬영 설정</Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="촬영 설정 닫기" style={styles.cameraSettingsCloseButton} onPress={() => setCameraSettingsOpen(false)}>
                <Feather name="x" size={20} color={bodyFrameDarkColors.text} />
              </Pressable>
            </View>

            <View style={styles.cameraSettingsScrollShell}>
              <ScrollView
                style={styles.cameraSettingsScroll}
                contentContainerStyle={styles.cameraSettingsContent}
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                nestedScrollEnabled
              >
                <View style={styles.cameraSettingBlock}>
                  <View style={styles.cameraToolIntro}>
                    <View style={styles.cameraToolIntroCopy}>
                      <Text selectable={false} style={styles.cameraSettingsSectionTitle}>촬영 도구</Text>
                      <Text selectable={false} style={styles.cameraSettingsSectionDetail}>
                        가이드와 사진 보정을 선택하면 촬영 화면에서 직접 조절합니다.
                      </Text>
                    </View>
                  </View>
                  <View style={styles.cameraToolGrid}>
                    <Pressable
                      style={[
                        styles.cameraToolButton,
                        isLineGuideActive && styles.cameraToolButtonActive
                      ]}
                      onPress={() => openCameraToolFromSettings(openLineGuideSettings)}
                      accessibilityRole="button"
                      accessibilityLabel="라인 가이드 설정 열기"
                    >
                      <Feather name="crosshair" size={24} color={bodyFrameDarkColors.text} />
                      <Text selectable={false} style={styles.cameraToolText}>라인</Text>
                    </Pressable>
                    <Pressable
                      style={[
                        styles.cameraToolButton,
                        isPhotoGuideActive && styles.cameraToolButtonActive
                      ]}
                      onPress={() => openCameraToolFromSettings(openPhotoGuideSettings)}
                      accessibilityRole="button"
                      accessibilityLabel="사진 설정 열기"
                    >
                      <Feather name="image" size={24} color={bodyFrameDarkColors.text} />
                      <Text selectable={false} style={styles.cameraToolText}>사진</Text>
                    </Pressable>
                    <Pressable
                      style={[
                        styles.cameraToolButton,
                        activeCameraControlPanel === "color" && styles.cameraToolButtonActive
                      ]}
                      onPress={() => openCameraToolFromSettings(openColorControls)}
                      accessibilityRole="button"
                      accessibilityLabel="색감 설정 열기"
                    >
                      <Feather name="sliders" size={24} color={bodyFrameDarkColors.text} />
                      <Text selectable={false} style={styles.cameraToolText}>색감</Text>
                    </Pressable>
                    <Pressable
                      style={[
                        styles.cameraToolButton,
                        activeCameraControlPanel === "zoom" && styles.cameraToolButtonActive
                      ]}
                      onPress={() => openCameraToolFromSettings(openZoomControls)}
                      accessibilityRole="button"
                      accessibilityLabel="확대 설정 열기"
                    >
                      <Feather name="zoom-in" size={24} color={bodyFrameDarkColors.text} />
                      <Text selectable={false} style={styles.cameraToolText}>확대</Text>
                    </Pressable>
                    <Pressable
                      style={[
                        styles.cameraToolButton,
                        (activeCameraControlPanel === "light" || visibleTorchEnabled) &&
                          styles.cameraToolButtonActive
                      ]}
                      onPress={() => openCameraToolFromSettings(openLightControls)}
                      accessibilityRole="button"
                      accessibilityLabel="라이트 설정 열기"
                    >
                      <Feather name="zap" size={24} color={bodyFrameDarkColors.text} />
                      <Text selectable={false} style={styles.cameraToolText}>라이트</Text>
                    </Pressable>
                  </View>
                </View>

                <View style={styles.cameraSettingsDivider} />

                <Text selectable={false} style={styles.cameraSettingsGroupTitle}>촬영 옵션</Text>
                <View style={styles.cameraSettingsGroup}>
                <View style={styles.cameraSettingBlock}>
                  <View style={styles.cameraSettingsLabelRow}>
                    <Text selectable={false} style={styles.cameraSettingsSectionTitle}>카메라 방향</Text>
                    <Feather name="refresh-cw" size={16} color={bodyFrameDarkColors.muted} />
                  </View>
                  <View style={styles.cameraSettingsOptionRow}>
                    {CAMERA_FACING_OPTIONS.map((option) => (
                      <Pressable accessibilityRole="button"
                        key={option.value}
                        style={[
                          styles.cameraSettingsOptionButton,
                          cameraFacing === option.value && styles.cameraSettingsOptionButtonActive
                        ]}
                        onPress={() => changeCameraFacing(option.value)}
                        accessibilityState={{ selected: cameraFacing === option.value }}
                      >
                        <Feather
                          name={option.value === "back" ? "camera" : "user"}
                          size={18}
                          color={bodyFrameDarkColors.text}
                        />
                        <Text
                          selectable={false}
                          style={[
                            styles.cameraSettingsOptionButtonText,
                            cameraFacing === option.value && styles.cameraSettingsOptionButtonTextActive
                          ]}
                        >
                          {option.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                <View style={styles.cameraSettingBlock}>
                  <Text selectable={false} style={styles.cameraSettingsSectionTitle}>촬영 타이머</Text>
                  <View style={styles.cameraSettingsOptionRow}>
                    {CAMERA_TIMER_OPTIONS.map((option) => (
                      <Pressable accessibilityRole="button"
                        key={option.value}
                        style={[
                          styles.cameraSettingsOptionButton,
                          shutterTimer === option.value && styles.cameraSettingsOptionButtonActive
                        ]}
                        onPress={() => setShutterTimer(option.value)}
                        accessibilityState={{ selected: shutterTimer === option.value }}
                      >
                        <Feather
                          name={option.value === 0 ? "slash" : "clock"}
                          size={18}
                          color={bodyFrameDarkColors.text}
                        />
                        <Text
                          selectable={false}
                          style={[
                            styles.cameraSettingsOptionButtonText,
                            shutterTimer === option.value && styles.cameraSettingsOptionButtonTextActive
                          ]}
                        >
                          {option.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                <View style={styles.cameraSettingBlock}>
                  <Text selectable={false} style={styles.cameraSettingsSectionTitle}>플래시</Text>
                  <View style={styles.cameraSettingsOptionRow}>
                    {CAMERA_FLASH_OPTIONS.map((option) => (
                      <Pressable accessibilityRole="button"
                        key={option.value}
                        style={[
                          styles.cameraSettingsOptionButton,
                          flashMode === option.value && styles.cameraSettingsOptionButtonActive
                        ]}
                        onPress={() => setFlashMode(option.value)}
                        accessibilityState={{ selected: flashMode === option.value }}
                      >
                        <Feather
                          name={option.value === "off" ? "zap-off" : "zap"}
                          size={18}
                          color={bodyFrameDarkColors.text}
                        />
                        <Text
                          selectable={false}
                          style={[
                            styles.cameraSettingsOptionButtonText,
                            flashMode === option.value && styles.cameraSettingsOptionButtonTextActive
                          ]}
                        >
                          {option.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                  <CameraSettingToggleRow
                    dark
                    title="손전등"
                    detail="어두운 곳에서 계속 켜지는 보조 조명입니다."
                    valueLabel={visibleTorchEnabled ? "켜짐" : "꺼짐"}
                    disabled={!cameraLightAvailable}
                    selected={visibleTorchEnabled}
                    onPress={() => setLightEnabled(!torchEnabled)}
                  />
                </View>
                </View>

                <View style={styles.cameraSettingsDivider} />
                <Text selectable={false} style={styles.cameraSettingsGroupTitle}>품질 및 화면</Text>
                <View style={styles.cameraSettingsGroup}>
                <View style={styles.cameraSettingBlock}>
                  <Text selectable={false} style={styles.cameraSettingsSectionTitle}>촬영 품질</Text>
                  <View style={styles.cameraSettingsOptionRow}>
                    {CAMERA_QUALITY_OPTIONS.map((option) => (
                      <Pressable accessibilityRole="button"
                        key={option.value}
                        style={[
                          styles.cameraSettingsOptionButton,
                          photoQuality === option.value && styles.cameraSettingsOptionButtonActive
                        ]}
                        onPress={() => setPhotoQuality(option.value)}
                        accessibilityState={{ selected: photoQuality === option.value }}
                      >
                        <Text
                          selectable={false}
                          style={[
                            styles.cameraSettingsOptionButtonText,
                            photoQuality === option.value && styles.cameraSettingsOptionButtonTextActive
                          ]}
                        >
                          {option.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                <View style={styles.cameraSettingBlock}>
                  <Text selectable={false} style={styles.cameraSettingsSectionTitle}>카메라 비율</Text>
                  <View style={[styles.cameraSettingsOptionRow, styles.cameraSettingsRatioRow]}>
                    {CAMERA_RATIO_OPTIONS.map((option) => (
                      <Pressable accessibilityRole="button"
                        key={option.value}
                        style={[
                          styles.cameraSettingsOptionButton,
                          styles.cameraSettingsRatioOption,
                          cameraRatio === option.value && styles.cameraSettingsOptionButtonActive
                        ]}
                        onPress={() => updateCameraRatio(option.value)}
                        accessibilityState={{ selected: cameraRatio === option.value }}
                      >
                        <Text
                          selectable={false}
                          style={[
                            styles.cameraSettingsOptionButtonText,
                            cameraRatio === option.value && styles.cameraSettingsOptionButtonTextActive
                          ]}
                        >
                          {option.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                </View>

                <View style={styles.cameraSettingsDivider} />
                <View style={styles.cameraSettingBlock}>
                  <Text selectable={false} style={styles.cameraSettingsGroupTitle}>저장 위치</Text>
                  <Text selectable={false} style={styles.cameraSettingsSectionDetail}>
                    현재 저장 위치 · {destinationText}
                  </Text>
                  <View style={styles.cameraSettingsSaveList}>
                    {bodyFrameCameraSession.projectId ? (
                      <>
                        <View style={styles.cameraSettingsSaveOption}>
                          <View style={styles.cameraSettingsSaveCopy}>
                            <Text style={styles.cameraSettingsOptionButtonText}>앱 보관함 · 필수</Text>
                            <Text style={styles.cameraSettingsSaveDetail}>모든 촬영 기록을 앱 안에 먼저 저장합니다.</Text>
                          </View>
                          <Feather name="check-square" size={21} color={bodyFrameDarkColors.text} />
                        </View>
                        {PROJECT_SAVE_MODE_OPTIONS.map((option) => {
                          const selected = !projectCloudResumeMode && projectSaveMode === option.value;
                          const cloudUnavailable = isProjectCloudSaveMode(option.value) && !canSelectCloudSaveTarget;
                          return (
                            <Pressable
                              key={option.value}
                              accessibilityRole="radio"
                              accessibilityState={{ selected, disabled: !onProjectSaveModeChange }}
                              accessibilityLabel={option.label}
                              accessibilityHint={cloudUnavailable ? "Pro 이상 구독과 백업 프로젝트 선택이 필요합니다." : option.detail}
                              disabled={!onProjectSaveModeChange}
                              style={[styles.cameraSettingsSaveOption, selected && styles.cameraSettingsOptionButtonActive]}
                              onPress={() => {
                                const selectedId = bodyFrameCameraSession.projectId;
                                if (!selectedId || !onProjectSaveModeChange) return;
                                void onProjectSaveModeChange(selectedId, option.value)
                                  .catch((error) => setErrorMessage(
                                    getUserFacingErrorMessage(error, "프로젝트 저장 방식을 변경하지 못했습니다.")
                                  ));
                              }}
                            >
                              <View style={styles.cameraSettingsSaveCopy}>
                                <Text style={styles.cameraSettingsOptionButtonText}>{option.label}</Text>
                                <Text style={styles.cameraSettingsSaveDetail}>{option.detail}</Text>
                              </View>
                              <Feather name={selected ? "check-circle" : "circle"} size={21} color={bodyFrameDarkColors.text} />
                            </Pressable>
                          );
                        })}
                        {projectCloudResumeMode ? (
                          <Text style={styles.cameraSettingsSectionDetail}>
                            {getPausedSaveDescription(projectCloudResumeMode)}
                          </Text>
                        ) : !projectSaveMode ? (
                          <Text style={styles.cameraSettingsSectionDetail}>
                            기존 프로젝트는 이전 저장 설정을 유지합니다. 새로운 방식을 선택하면 이 프로젝트에만 적용됩니다.
                          </Text>
                        ) : null}
                      </>
                    ) : CAMERA_SAVE_SCOPE_OPTIONS.map((option) => {
                      const isCloudSaveTargetDisabled =
                        option.value === "cloud" && !canSelectCloudSaveTarget;
                      const isSelected =
                        getCameraSaveScopeTargets(cameraSaveScope)[option.value] &&
                        !isCloudSaveTargetDisabled;

                      return (
                        <Pressable
                          accessibilityRole="checkbox"
                          key={option.value}
                          disabled={option.value === "app" || isCloudSaveTargetDisabled}
                          style={[
                            styles.cameraSettingsSaveOption,
                            isSelected && styles.cameraSettingsOptionButtonActive,
                            isCloudSaveTargetDisabled && styles.cameraSettingsSaveOptionDisabled
                          ]}
                          onPress={() => toggleCameraSaveTarget(option.value)}
                          accessibilityState={{ disabled: option.value === "app" || isCloudSaveTargetDisabled, checked: isSelected, selected: isSelected }}
                          accessibilityLabel={option.label}
                          accessibilityHint={option.value === "app" ? "앱 내부 저장은 필수입니다." : option.detail}
                        >
                          <View style={styles.cameraSettingsSaveCopy}>
                            <Text selectable={false} style={styles.cameraSettingsOptionButtonText}>{option.label}</Text>
                            <Text selectable={false} style={styles.cameraSettingsSaveDetail}>
                              {option.detail}
                            </Text>
                            {isCloudSaveTargetDisabled ? (
                              <Text selectable={false} style={styles.cameraSettingsSaveNotice}>
                                클라우드 백업을 사용할 수 없는 플랜 또는 상태입니다.
                              </Text>
                            ) : null}
                          </View>
                          <Feather
                            name={isSelected ? "check-square" : "square"}
                            size={21}
                            color={isSelected ? bodyFrameDarkColors.text : bodyFrameDarkColors.muted}
                          />
                        </Pressable>
                      );
                    })}
                  </View>
                  <Text selectable={false} style={styles.cameraSettingsSectionDetail}>
                    클라우드는 로그인, 유료 구독 및 백업 프로젝트 선택이 완료된 경우에 사용됩니다.
                  </Text>
                </View>

                <View style={styles.cameraSettingsDivider} />
                <View style={styles.cameraSettingBlock}>
                  <Text selectable={false} style={styles.cameraSettingsGroupTitle}>촬영 보조</Text>
                  <CameraShutterSoundChoice
                    dark
                    mode={cameraShutterSoundMode}
                    onChange={updateCameraShutterSoundMode}
                  />
                  <CameraSettingToggleRow
                    dark
                    title="가이드 표시"
                    detail="현재 선택한 구도 가이드를 카메라 위에 표시합니다."
                    valueLabel={guideVisible ? "켜짐" : "꺼짐"}
                    selected={guideVisible}
                    onPress={() => updateGuideVisibility(!guideVisible)}
                  />
                  <CameraSettingToggleRow
                    dark
                    title="햅틱 피드백"
                    detail="촬영과 주요 조작 시 짧은 진동 피드백을 사용합니다."
                    valueLabel={hapticEnabled ? "켜짐" : "꺼짐"}
                    selected={hapticEnabled}
                    onPress={() => setHapticEnabled((value) => !value)}
                  />
                </View>
              </ScrollView>
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={guideSettingsOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setGuideSettingsOpen(false)}
      >
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
        >
        <GestureHandlerRootView style={styles.modalGestureRoot}>
          <View style={[styles.modalBackdrop, modalSafeStyle]}>
            <View style={[styles.guideModal, { paddingBottom: bottomModalPadding }]} accessibilityViewIsModal>
              <View style={styles.cameraSettingsHandle} />
              <View style={styles.modalHeader}>
                <View style={styles.modalTitleGroup}>
                  <Text selectable={false} style={styles.modalEyebrow}>BODY FRAME</Text>
                  <Text selectable={false} style={styles.modalTitle}>가이드 설정</Text>
                  <Text selectable={false} style={styles.guideModalDescription}>
                    같은 구도로 반복 촬영하기 위한 기준선을 조정합니다.
                  </Text>
                </View>
                <Pressable accessibilityRole="button" accessibilityLabel="가이드 설정 닫기" style={styles.modalCloseButton} onPress={() => setGuideSettingsOpen(false)}>
                  <Feather name="x" size={20} color={bodyFrameDarkColors.text} />
                </Pressable>
              </View>

              <ScrollView
                style={styles.guideSettingsScroll}
                contentContainerStyle={styles.guideSettingsContent}
                showsVerticalScrollIndicator
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                nestedScrollEnabled
              >
                <View style={styles.modalSection}>
                  <Text selectable={false} style={styles.modalSectionTitle}>가이드라인</Text>
                  {guide === "person" ? (
                    <Text style={styles.cameraSettingsSectionDetail}>
                      머리와 발 위치만 참고하세요. 기준 사진을 겹쳐 보면 사람 윤곽은 잠시 숨겨져요.
                    </Text>
                  ) : null}
                  <View style={[styles.optionGrid, styles.guideTypeGrid]}>
                    {GUIDE_TYPES.map((type) => (
                      <Pressable accessibilityRole="button"
                        key={type}
                        style={[styles.optionButton, styles.guideTypeOption, guide === type && styles.optionButtonActive]}
                        onPress={() => {
                          updateGuideType(type);
                        }}
                        accessibilityState={{ selected: guide === type }}
                      >
                        <Text
                          selectable={false}
                          style={[
                            styles.optionButtonText,
                            guide === type && styles.optionButtonTextActive
                          ]}
                        >
                          {GUIDE_LABELS[type]}
                        </Text>
                        {guide === type ? (
                          <Feather name="check" size={14} color={bodyFrameDarkColors.text} />
                        ) : null}
                      </Pressable>
                    ))}
                  </View>
                </View>

                <View style={styles.modalSection}>
                  <Text selectable={false} style={styles.modalSectionTitle}>크기</Text>
                  <View style={[styles.optionRow, styles.guideSegmentRow]}>
                    {GUIDE_SIZE_OPTIONS.map((option) => (
                      <Pressable accessibilityRole="button"
                        key={option.value}
                        style={[
                          styles.optionButton,
                          guideSize === option.value && styles.optionButtonActive
                        ]}
                        onPress={() => applyGuideSize(option.value)}
                        accessibilityState={{ selected: guideSize === option.value }}
                      >
                        <Text
                          selectable={false}
                          style={[
                            styles.optionButtonText,
                            guideSize === option.value && styles.optionButtonTextActive
                          ]}
                        >
                          {option.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                  <View style={styles.sizeFineControl}>
                    <View style={styles.guideSizeSliderWrap}>
                      <GuideSizeSlider
                        compact
                        dark
                        value={guideSize}
                        min={guideSizeBounds.min}
                        max={guideSizeBounds.max}
                        onChange={previewGuideSize}
                        onCommit={applyGuideSize}
                      />
                    </View>
                    <TextInput
                      value={guideSizeInput}
                      keyboardType="number-pad"
                      maxLength={String(guideSizeBounds.max).length}
                      selectTextOnFocus
                      accessibilityLabel="가이드 크기 직접 입력"
                      style={styles.sizeInput}
                      onChangeText={(value) => setGuideSizeInput(value.replace(/[^0-9]/g, ""))}
                      onBlur={commitGuideSizeInput}
                      onSubmitEditing={commitGuideSizeInput}
                    />
                  </View>
                </View>

                {guide !== "grid" ? (
                  <Pressable accessibilityRole="button" style={styles.guidePositionButton} onPress={startGuidePositionAdjustment}>
                    <Text selectable={false} style={styles.guidePositionButtonText}>
                      위치·모양 조절
                    </Text>
                  </Pressable>
                ) : null}

                {guide === "grid" ? (
                  <Pressable accessibilityRole="button" style={styles.guidePositionButton} onPress={startGridLineControl}>
                    <Text selectable={false} style={styles.guidePositionButtonText}>
                      선 위치 조절
                    </Text>
                  </Pressable>
                ) : null}

                <View style={[styles.modalSection, styles.modalSectionSpaced]}>
                  <Text selectable={false} style={styles.modalSectionTitle}>선 두께</Text>
                  <View style={[styles.optionRow, styles.guideSegmentRow]}>
                    {GUIDE_STROKE_WIDTH_OPTIONS.map((strokeWidth) => {
                      const isActive = guideStrokeWidth === strokeWidth;
                      return (
                        <Pressable accessibilityRole="button"
                          key={strokeWidth}
                          style={[styles.optionButton, isActive && styles.optionButtonActive]}
                          onPress={() => updateGuideStrokeWidth(strokeWidth)}
                          accessibilityState={{ selected: isActive }}
                        >
                          <Text
                            selectable={false}
                            style={[styles.optionButtonText, isActive && styles.optionButtonTextActive]}
                          >
                            {strokeWidth}px
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                <View style={[styles.modalSection, styles.modalSectionSpaced]}>
                  <Text selectable={false} style={styles.modalSectionTitle}>색상</Text>
                  <Text selectable={false} style={styles.guideSectionHint}>
                    배경과 구분되는 색상을 선택하세요.
                  </Text>
                  <View style={styles.colorRow}>
                    {GUIDE_COLOR_OPTIONS.map(({ label, value: swatchColor }) => (
                      <Pressable accessibilityRole="button"
                        key={label}
                        style={[
                          styles.colorOption,
                          guideColor === swatchColor && styles.colorOptionActive
                        ]}
                        onPress={() => updateGuideColor(swatchColor)}
                        accessibilityLabel={`가이드 색상 ${label}`}
                        accessibilityState={{ selected: guideColor === swatchColor }}
                      >
                        <View style={[styles.colorSwatch, { backgroundColor: swatchColor }]} />
                        <Text selectable={false} style={styles.colorLabel}>{label}</Text>
                        {guideColor === swatchColor ? (
                          <Feather name="check" size={12} color={bodyFrameDarkColors.text} />
                        ) : null}
                      </Pressable>
                    ))}
                  </View>
                </View>

                <Pressable accessibilityRole="button"
                  style={[styles.visibilityButton, guideVisible && styles.visibilityButtonActive]}
                  onPress={() => updateGuideVisibility(!guideVisible)}
                  accessibilityState={{ selected: guideVisible }}
                >
                  <Text
                    selectable={false}
                    style={[
                      styles.visibilityButtonText,
                      guideVisible && styles.visibilityButtonTextActive
                    ]}
                  >
                    가이드 {guideVisible ? "숨기기" : "보이기"}
                  </Text>
                </Pressable>
              </ScrollView>
            </View>
          </View>
        </GestureHandlerRootView>
        </KeyboardAvoidingView>
      </Modal>

      {!isCameraModalOpen && !isGuidePositionAdjusting && !isGridLineControlAdjusting ? (
        <View style={controlsStyle}>
          {(!errorMessage || cameraConnectionError || albumPermissionError) && recoveryNotice}
          {errorMessage ? (
            failedCapture && !cameraConnectionError && !albumPermissionError ? recoveryNotice :
            <View style={styles.cameraErrorNotice} accessibilityLiveRegion="polite">
              <View style={styles.cameraErrorHeading}>
                <Feather name="alert-circle" size={18} color={bodyFrameDarkColors.text} />
                <Text style={styles.cameraErrorHeadingText}>촬영 안내</Text>
              </View>
              <Text selectable style={styles.errorText}>{errorMessage}</Text>
              <View style={styles.cameraErrorActions}>
                {cameraConnectionError ? (
                  <Pressable
                    accessibilityRole="button"
                    style={styles.cameraErrorAction}
                    onPress={retryCameraConnection}
                  >
                    <Text style={styles.cameraErrorActionText}>다시 연결</Text>
                  </Pressable>
                ) : null}
                {albumPermissionError ? (
                  <Pressable
                    accessibilityRole="button"
                    style={styles.cameraErrorAction}
                    onPress={openPermissionSettings}
                  >
                    <Text style={styles.cameraErrorActionText}>권한 설정</Text>
                  </Pressable>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  style={styles.cameraErrorDismiss}
                  onPress={() => setErrorMessage(null)}
                >
                  <Text style={styles.cameraErrorActionText}>닫기</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {overlaySetupActive && hasReferenceOverlay ? (
            <View
              style={[styles.overlaySetupViewport, { maxHeight: Math.max(200, cameraPreviewViewport.height * 0.62) }]}
              onLayout={(event) => setReferencePanelHeight(Math.ceil(event.nativeEvent.layout.height))}
            >
              <ScrollView
                style={styles.overlaySetupScroll}
                contentContainerStyle={styles.overlaySetupPanel}
                showsVerticalScrollIndicator
                keyboardShouldPersistTaps="handled"
                nestedScrollEnabled
              >
                <View style={styles.overlaySetupHeader}>
                  <View style={styles.overlaySetupHeaderCopy}>
                    <Text selectable={false} style={styles.overlaySetupTitle}>기준 사진 조정</Text>
                    <Text selectable={false} style={styles.overlaySetupHint}>
                      사진을 끌어 위치를 맞추고 두 손가락으로 크기를 조절하세요. 원본 사진은 변경되지 않습니다.
                    </Text>
                    <Text selectable={false} style={styles.overlaySetupModeNote}>
                      {referenceUri
                        ? "직접 선택한 기준 사진"
                        : bodyFrameCameraSession.projectId
                          ? `현재 기준: ${projectReferenceMode === "first" ? "첫 사진" : "최근 사진"}`
                          : "선택한 기준 사진을 겹쳐 표시합니다."}
                    </Text>
                  </View>
                  <Text selectable={false} style={styles.overlaySetupValue}>
                    {Math.round(overlayOpacity * 100)}%
                  </Text>
                </View>
                <View style={styles.overlayOpacityControl}>
                  <SmoothValueSlider
                    dark
                    value={Math.round(overlayOpacity * 100)}
                    min={OVERLAY_OPACITY_MIN}
                    max={OVERLAY_OPACITY_MAX}
                    label="투명도"
                    onChange={applyOverlayOpacityPercent}
                    onCommit={commitOverlayOpacityPercent}
                  />
                </View>
                <View style={styles.overlaySetupActions}>
                  <Pressable accessibilityRole="button" accessibilityLabel="기준 사진 크기 줄이기" style={[styles.overlayCompactButton, wrapReferenceActions && styles.overlayLargeButton]} onPress={() => referenceOverlayRef.current?.scaleBy(-0.1)}>
                    <Text selectable={false} style={styles.overlayCompactText}>작게</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" accessibilityLabel="기준 사진 크기 키우기" style={[styles.overlayCompactButton, wrapReferenceActions && styles.overlayLargeButton]} onPress={() => referenceOverlayRef.current?.scaleBy(0.1)}>
                    <Text selectable={false} style={styles.overlayCompactText}>크게</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" accessibilityLabel="기준 사진 위치·크기 초기화" style={[styles.overlayCompactButton, wrapReferenceActions && styles.overlayLargeButton]} onPress={resetOverlay}>
                    <Text selectable={false} style={styles.overlayCompactText}>초기화</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" accessibilityLabel="기준 사진 위치 및 투명도 설정 완료" style={[styles.overlayConfirmButton, wrapReferenceActions && styles.overlayLargeButton]} onPress={confirmOverlaySetup}>
                    <Text selectable={false} style={styles.overlayConfirmText}>확인</Text>
                  </Pressable>
                </View>
                <View style={styles.overlaySetupActions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="가이드 이미지만 제거, 원본 사진 유지"
                    style={[styles.overlayCompactButton, styles.overlayRemoveButton]}
                    onPress={removeReferenceOverlay}
                  >
                    <Text selectable={false} numberOfLines={2} style={[styles.overlayCompactText, styles.overlayRemoveText]}>
                      이미지 제거
                    </Text>
                  </Pressable>
                  {onProjectReferenceModeChange && bodyFrameCameraSession.projectId ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={projectReferenceMode === "first" ? "프로젝트 최근 사진을 기준으로 변경" : "프로젝트 첫 사진을 기준으로 변경"}
                      accessibilityState={{ disabled: isReferenceModeChanging || bodyFrameCameraSession.projectPhotoCount === 0, busy: isReferenceModeChanging }}
                      disabled={isReferenceModeChanging || bodyFrameCameraSession.projectPhotoCount === 0}
                      style={[styles.overlayCompactButton, (isReferenceModeChanging || bodyFrameCameraSession.projectPhotoCount === 0) && { opacity: 0.45 }]}
                      onPress={() => void toggleProjectReference()}
                    >
                      <Text selectable={false} style={styles.overlayCompactText}>
                        {isReferenceModeChanging ? "변경 중" : projectReferenceMode === "first" ? "최근 사진으로 변경" : "첫 사진으로 변경"}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              </ScrollView>
            </View>
          ) : (
            <View collapsable={false} style={styles.cameraControlDeck}>
              {activeCameraControlPanel === "zoom" ? (
                <View
                  pointerEvents="box-none"
                  style={[styles.cameraFloatingPanelWrap, styles.cameraFloatingPanelRaised]}
                >
                  <View style={styles.cameraControlPanelViewport}>
                    <Animated.View
                      key={activeCameraControlPanel}
                      entering={FadeIn.duration(140)}
                      style={[styles.cameraControlPage, styles.cameraQuickPanel]}
                    >
                      
                      <View style={styles.cameraQuickPanelHeader}>
                        <Text selectable={false} style={styles.cameraQuickPanelTitle}>확대</Text>
                        <View style={styles.cameraQuickPanelHeaderActions}>
                          <Text selectable={false} style={styles.cameraQuickPanelValue}>{cameraZoomFactor.toFixed(1)}x</Text>
                          <Pressable accessibilityRole="button" accessibilityLabel="확대 설정 닫기" style={styles.cameraColorCloseButton} onPress={() => setActiveCameraControlPanel(null)}>
                            <Feather name="x" size={20} color={bodyFrameDarkColors.text} />
                          </Pressable>
                        </View>
                      </View>
                      <View style={[styles.quickButtonRow, styles.cameraZoomPresetRow]}>
                        {cameraZoomPresets.map((preset, presetIndex) => {
                          const isActive = presetIndex === activeCameraZoomPresetIndex;
                          return (
                            <Pressable accessibilityRole="button"
                              key={preset.label}
                              style={[
                                styles.quickPillButton,
                                isActive && styles.quickPillButtonActive
                              ]}
                              onPress={() => setZoomPreset(preset)}
                              accessibilityLabel={`확대 ${preset.label}`}
                              accessibilityState={{ selected: isActive }}
                            >
                              <Text
                                selectable={false}
                                style={[
                                  styles.quickPillText,
                                  isActive && styles.quickPillTextActive
                                ]}
                              >
                                {preset.label}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    </Animated.View>
                  </View>
                </View>
              ) : null}

              {activeCameraControlPanel === "light" ? (
                <View
                  pointerEvents="box-none"
                  style={[styles.cameraFloatingPanelWrap, styles.cameraFloatingPanelRaised]}
                >
                  <View style={styles.cameraControlPanelViewport}>
                    <Animated.View
                      key={activeCameraControlPanel}
                      entering={FadeIn.duration(140)}
                      style={[styles.cameraControlPage, styles.cameraQuickPanel]}
                    >
                      
                      <View style={styles.cameraQuickPanelHeader}>
                        <Text selectable={false} style={styles.cameraQuickPanelTitle}>조명</Text>
                        <View style={styles.cameraQuickPanelHeaderActions}>
                          <Text selectable={false} style={[styles.cameraQuickPanelValue, styles.cameraQuickPanelStatus]}>
                          {cameraLightAvailable
                            ? visibleTorchEnabled ? "손전등 켜짐" : "손전등 꺼짐"
                            : "후면 카메라에서 사용 가능"}
                          </Text>
                          <Pressable accessibilityRole="button" accessibilityLabel="조명 설정 닫기" style={styles.cameraColorCloseButton} onPress={() => setActiveCameraControlPanel(null)}>
                            <Feather name="x" size={20} color={bodyFrameDarkColors.text} />
                          </Pressable>
                        </View>
                      </View>
                      <View style={styles.quickButtonRow}>
                        <Pressable accessibilityRole="button"
                          disabled={!cameraLightAvailable}
                          style={[
                            styles.quickPillButton,
                            !visibleTorchEnabled && styles.quickPillButtonActive,
                            !cameraLightAvailable && styles.shutterDisabled
                          ]}
                          onPress={() => setLightEnabled(false)}
                          accessibilityLabel="손전등 끄기"
                          accessibilityState={{ disabled: !cameraLightAvailable, selected: !visibleTorchEnabled }}
                        >
                          <Text
                            selectable={false}
                            style={[
                              styles.quickPillText,
                              !visibleTorchEnabled && styles.quickPillTextActive
                            ]}
                          >
                            끄기
                          </Text>
                        </Pressable>
                        <Pressable accessibilityRole="button"
                          disabled={!cameraLightAvailable}
                          style={[
                            styles.quickPillButton,
                            visibleTorchEnabled && styles.quickPillButtonActive,
                            !cameraLightAvailable && styles.shutterDisabled
                          ]}
                          onPress={() => setLightEnabled(true)}
                          accessibilityLabel="손전등 켜기"
                          accessibilityState={{ disabled: !cameraLightAvailable, selected: visibleTorchEnabled }}
                        >
                          <Text
                            selectable={false}
                            style={[
                              styles.quickPillText,
                              visibleTorchEnabled && styles.quickPillTextActive
                            ]}
                          >
                            켜기
                          </Text>
                        </Pressable>
                      </View>
                    </Animated.View>
                  </View>
                </View>
              ) : null}

              {activeCameraControlPanel === null && !errorMessage && !failedCapture ? (
                <View style={styles.cameraShortcutRow} pointerEvents="box-none">
                  {hasReferenceSource && activeReferenceUri ? (
                    <Pressable
                      style={styles.overlayQuickButton}
                      onPress={reopenOverlaySetup}
                      accessibilityRole="button"
                      accessibilityLabel={hasReferenceOverlay
                        ? `기준 사진 투명도 ${Math.round(overlayOpacity * 100)}퍼센트`
                        : "가이드 이미지 다시 표시"}
                      accessibilityHint="기준 사진을 겹쳐 보고 위치와 투명도를 조절합니다."
                    >
                      {hasReferenceOverlay ? (
                        <NativeImage source={{ uri: activeReferenceUri }} resizeMode="contain"
                          style={styles.referenceThumbnail} accessible={false} />
                      ) : (
                        <Feather name="eye-off" size={20} color={bodyFrameDarkColors.text} />
                      )}
                      <Text selectable={false} style={styles.overlayQuickLabel} numberOfLines={1}>
                        {hasReferenceOverlay ? "기준 사진" : "다시 표시"}
                      </Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    style={styles.journalTimer}
                    disabled={isCapturing || !!countdown}
                    accessibilityRole="button"
                    accessibilityLabel={`촬영 타이머 ${shutterTimer ? shutterTimer + "초" : "꺼짐"}`}
                    accessibilityHint="누를 때마다 3초, 10초, 끄기 순서로 바뀝니다."
                    onPress={() => setShutterTimer(nextJournalTimer)}
                  >
                    <Feather name="clock" size={19} color={shutterTimer ? journalAccent : bodyFrameDarkColors.text} />
                    <Text style={styles.overlayQuickLabel}>{shutterTimer ? shutterTimer + "초" : "끔"}</Text>
                  </Pressable>
                </View>
              ) : null}
              <View
                style={[styles.cameraControlBottomTray, { paddingBottom: bottomSafePadding }]}
                onLayout={handleCameraBottomTrayLayout}
              >
                {footerStatus && activeCameraControlPanel === null ? (
                  <View style={styles.cameraCaptureStatus}>{footerStatus}</View>
                ) : null}
                <View style={styles.captureRow}>
                  <Pressable
                    style={styles.galleryButton}
                    onPress={openPersonalGallery}
                    accessibilityRole="button"
                    accessibilityLabel="개인 갤러리 열기"
                  >{recentPhoto ? (
                      <NativeImage source={{ uri: recentPhoto.uri }} style={styles.galleryThumb} resizeMode="cover" />
                    ) : (
                      <View style={styles.galleryEmptyThumb}>
                        <Feather name="image" size={28} color={colors.inverse} />
                      </View>
                    )}
                    {isPhotoSavePending ? (
                      <View pointerEvents="none" style={styles.gallerySavingOverlay}>
                        <ActivityIndicator color={colors.inverse} size="small" />
                        <Text selectable={false} style={styles.gallerySavingText}>
                          {photoSaveStage === "device" ? "앨범\n저장중" : photoSaveStage === "cloud" ? "백업중" : "저장중"}
                        </Text>
                      </View>
                    ) : null}
                  </Pressable>
                  <Pressable
                    android_disableSound
                    disabled={!isCameraReady || isCapturing || !cameraDevice || !bodyFrameCaptureAllowed}
                    style={[
                      styles.shutterOuter,
                      (!isCameraReady || isCapturing || !cameraDevice || !bodyFrameCaptureAllowed) && styles.shutterDisabled
                    ]}
                    onPress={takePhoto}
                    accessibilityRole="button"
                    accessibilityLabel="사진 촬영"
                    accessibilityState={{
                      disabled: !isCameraReady || isCapturing || !cameraDevice || !bodyFrameCaptureAllowed,
                      busy: isCapturing
                    }}
                  >
                    <View style={styles.shutterInner} />
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={cameraFacing === "back" ? "전면 카메라로 전환" : "후면 카메라로 전환"}
                    style={styles.cameraFlipButton}
                    disabled={isCapturing || !!countdown}
                    onPress={toggleCameraFacingBySwipe}
                  >
                    <Feather name="refresh-cw" size={28} color={bodyFrameDarkColors.text} />
                  </Pressable>
                </View>
              </View>
            </View>
          )}
        </View>
      ) : null}

      {isGuidePositionAdjusting || isGridLineControlAdjusting ? (
        <View style={[styles.guidePositionActionGroup, { right: 16, bottom: bottomSafePadding }]}>
          <Pressable accessibilityRole="button"
            style={styles.guidePositionSecondaryButton}
            onPress={() => {
              if (isGridLineControlAdjusting) {
                resetGridLineControlToDefault();
                return;
              }
              resetGuidePositionToCenter();
            }}
          >
            <Text selectable={false} style={styles.guidePositionSecondaryText}>중앙</Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={styles.guidePositionSecondaryButton} onPress={resetCurrentGuideAdjustment}>
            <Text selectable={false} style={styles.guidePositionSecondaryText}>초기화</Text>
          </Pressable>
          {isGuidePositionAdjusting && isShapeGuide(guide) ? (
            <Pressable accessibilityRole="button"
              style={styles.guidePositionSecondaryButton}
              onPress={isGuideShapePointAdjusting ? finishGuideShapePointControl : startGuideShapePointControl}
            >
              <Text selectable={false} style={styles.guidePositionSecondaryText}>선 설정</Text>
            </Pressable>
          ) : null}
          <Pressable accessibilityRole="button"
            style={styles.guidePositionDoneButton}
            onPress={isGridLineControlAdjusting ? finishGridLineControl : finishGuidePositionAdjustment}
          >
            <Text selectable={false} style={styles.guidePositionDoneText}>완료</Text>
          </Pressable>
        </View>
      ) : null}
      {guideOverlay}
    </View>
  );
}

