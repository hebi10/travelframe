import { openPlans } from "@/lib/plan-navigation";
import { AppText as Text } from "@/components/app-text";
import { Feather } from "@expo/vector-icons";
import { useAudioPlayer } from "expo-audio";
import * as FileSystem from "expo-file-system/legacy";
import { router,
  useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback,
  useMemo,
  useEffect,
  useRef,
  useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { TripClipRecordingCanvas } from "@/components/trip-clip-recording-canvas";
import { BodyFrameVideoOptionsSheet, type VideoOptionKind } from "@/features/trip-clip/BodyFrameVideoOptionsSheet";
import { bodyFrameDesign, bodyFrameTypography, getBodyFrameControlColors } from "@/constants/app-theme";
import {
  BODY_FRAME_VIDEO_FPS,
  DEFAULT_BODY_FRAME_VIDEO_OPTIONS,
  countMissingVideoPhotos,
  formatBodyFrameVideoDuration as formatDuration,
  getBodyFrameOutputQuality,
  getInitialVideoOption,
  getBodyFrameVideoOutputSize,
  getBodyFrameVideoOverlaySummary,
  getBodyFrameVideoOverlayText,
  getBodyFrameVideoPhotoIndex,
  getBodyFrameVideoMeasurement,
  normalizeBodyFrameVideoOptions,
  getBodyFrameVideoPreviewTransform,
  selectBodyFrameVideoPhotos,
  BODY_FRAME_VIDEO_TEMPLATE,
  BODY_FRAME_VIDEO_TRANSITION,
  BODY_FRAME_VIDEO_TRANSITION_DURATION,
  createBodyFrameVideoDurations,
  getBodyFrameVideoDuration,
  getBodyFrameVideoPhotos,
  getBodyFrameVideoTotalFrames
} from "@/lib/body-frame-video";
import { assertBodyFrameExportActive, assertBodyFrameExportSpace, createBodyFrameImageReadiness, getBodyFrameExportReserveBytes, prepareBodyFrameVideoPhotos, runBodyFrameNativeRecording, stageBodyFrameOriginalFile, withBodyFrameExportTimeout } from "@/lib/body-frame-video-export";
import { downloadPrivateFile } from "@/lib/private-storage";
import { selectActiveBodyProject } from "@/lib/body-frame-camera-project";
import {
  getBodyFrameUpgradeLabel,
  getBodyFrameVideoLimitState
} from "@/lib/body-frame-plan-limits";
import {
  getLastActiveProjectId,
  setLastActiveProjectId
} from "@/lib/body-project-preferences";
import { getBodyProjects } from "@/lib/body-project-library";
import { getBodyMeasurements } from "@/lib/body-measurement-library";
import {
  DEFAULT_GUIDE_COLOR,
  defaultGridGuideLinePositions,
  defaultGuideShapePoints
} from "@/lib/app-settings";
import { useAppAppearance } from "@/lib/app-appearance";
import { useAuth } from "@/lib/auth-context";
import { usePostSaveAd } from "@/lib/use-post-save-ad";
import { ensurePhotoPreviews, getPhotos } from "@/lib/photo-library";
import { getPlanEntitlements } from "@/lib/plan-entitlements";
import {
  getGuestWeeklyVideoExportUsage,
  recordGuestWeeklyVideoExport,
  type WeeklyVideoExportUsage
} from "@/lib/video-export-quota";
import { saveVideoToLibrary } from "@/lib/trip-clip-export";
import { getUserFacingErrorMessage } from "@/lib/user-facing-error";
import { getUserMusicTracks, restoreUserMusicTrackIfNeeded, type UserMusicTrack } from "@/lib/user-music";
import { getMadeVideos, saveMadeVideo, updateMadeVideo } from "@/lib/video-library";
import { assertLocalLibraryCapacity } from "@/lib/local-library-limit";
import {
  isRecordingViewAvailable,
  OptionalRecordingView,
  useOptionalViewRecorder
} from "@/lib/view-recorder";
import { RECORDING_VIEW_WIDTH } from "@/features/trip-clip/trip-clip-screen.constants";
import type { BodyProject } from "@/types/body-project";
import type { BodyMeasurementEntry } from "@/types/body-measurement";
import type { PhotoItem } from "@/types/photo";
import type { MadeVideoItem } from "@/types/video";

const BODY_FRAME_VIDEO_BITRATE = 5_000_000;
const EMPTY_ADJUSTMENTS = {};

const waitForPaint = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });

const toNativeFilePath = (uri: string) => {
  if (uri.startsWith("file:///")) {
    return uri.replace("file://", "");
  }

  if (uri.startsWith("file:/")) {
    return uri.replace("file:", "");
  }

  return uri;
};

const toFileUri = (pathOrUri: string) =>
  pathOrUri.startsWith("file://") ? pathOrUri : `file://${pathOrUri}`;

const confirmVideoSave = (missing: number) =>
  new Promise<"copy" | "replace" | null>(resolve => {
    Alert.alert(
      missing ? "원본 사진 일부가 없습니다" : "편집한 영상을 어떻게 저장할까요?",
      missing
        ? `원본 사진 ${missing}장이 없어 선택한 사진만 새 영상으로 저장합니다. 기존 영상은 유지됩니다.`
        : "사본을 저장하면 기존 영상이 유지됩니다. 교체하면 앱에 저장된 이전 영상으로 되돌릴 수 없습니다.",
      [
        { text: "취소", style: "cancel", onPress: () => resolve(null) },
        ...(missing ? [] : [{ text: "기존 영상 교체", style: "destructive" as const, onPress: () => resolve("replace") }]),
        { text: "사본 저장", onPress: () => resolve("copy") }
      ],
      { cancelable: true, onDismiss: () => resolve(null) }
    );
  });

export default function BodyFrameVideoScreen() {
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const { palette } = useAppAppearance();
  const { primaryBackground: actionColor, primaryText: actionTextColor } =
    getBodyFrameControlColors(palette);
  const recorder = useOptionalViewRecorder();
  const recordingViewAvailable = isRecordingViewAvailable();
  const { videoId, projectId: projectParam, initialOption } = useLocalSearchParams<{
    videoId?: string;
    projectId?: string | string[];
    initialOption?: string;
  }>();
  const requestedProjectId = Array.isArray(projectParam) ? "" : projectParam;
  const pendingOption = useRef(getInitialVideoOption(initialOption));
  const { user, isLoggedIn, subscription } = useAuth();
  const { requestPostSaveAd, cancelPostSaveAd } = usePostSaveAd();
  const planEntitlements = useMemo(
    () => getPlanEntitlements({ isLoggedIn, subscription }),
    [isLoggedIn, subscription]
  );
  const [activeProject, setActiveProject] = useState<BodyProject | null | undefined>(
    undefined
  );
  const [availablePhotos, setAvailablePhotos] = useState<PhotoItem[]>([]);
  const [measurements, setMeasurements] = useState<BodyMeasurementEntry[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[] | null>(null);
  const [draftOptions, setVideoOptions] = useState(DEFAULT_BODY_FRAME_VIDEO_OPTIONS);
  const [editingVideo, setEditingVideo] = useState<MadeVideoItem | null>(null);
  const missingPhotoCount = useMemo(
    () => editingVideo ? countMissingVideoPhotos(editingVideo.photoIds, availablePhotos) : 0,
    [editingVideo, availablePhotos]
  );
  const [musicTracks, setMusicTracks] = useState<UserMusicTrack[]>([]);
  const selectedTrack = planEntitlements.musicTrackLimit > 0
    ? musicTracks.find((track) => track.id === draftOptions.musicTrackId)
    : undefined;
  const videoOptions = useMemo(() => ({
    ...draftOptions,
    quality: getBodyFrameOutputQuality(planEntitlements.canUseAdvancedOutput, draftOptions.quality),
    ...(selectedTrack ? {} : { musicTrackId: undefined })
  }), [draftOptions, planEntitlements.canUseAdvancedOutput, selectedTrack]);
  const [optionKind, setOptionKind] = useState<VideoOptionKind | null>(null);
  const loadedVideoContext = useRef<string | null>(null);
  const loadRequest = useRef(0);
  const projectPhotos = useMemo(
    () => selectBodyFrameVideoPhotos(availablePhotos, selectedIds),
    [availablePhotos, selectedIds]
  );
  const [recordingPhotos, setRecordingPhotos] = useState<PhotoItem[]>([]);
  const [previewWidth, setPreviewWidth] = useState(0);
  const [recordingRunId, setRecordingRunId] = useState("");
  const exportController = useRef<AbortController | null>(null);
  const imageReadiness = useRef(createBodyFrameImageReadiness());
  const [albumRetryUri, setAlbumRetryUri] = useState<string | null>(null);
  const getMeasurementForPhoto = useCallback(
    (photo?: PhotoItem | null) => getBodyFrameVideoMeasurement(photo, measurements),
    [measurements]
  );
  const outputSize = getBodyFrameVideoOutputSize(videoOptions.ratio, videoOptions.quality);
  const frameAspectRatio = outputSize.width / outputSize.height;
  const previewDisplayWidth = Math.max(160, Math.min(360, windowWidth * 0.82, windowHeight * 0.34 * frameAspectRatio));
  const [isLoading, setIsLoading] = useState(true);
  const [projectLoadError, setProjectLoadError] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const canCancelExport = isExporting && exportProgress < 88;
  const [message, setMessage] = useState<string | null>(null);
  const [recordingFrameIndex, setRecordingFrameIndex] = useState(0);
  const [guestUsage, setGuestUsage] = useState<WeeklyVideoExportUsage | null>(null);

  const durations = useMemo(
    () => createBodyFrameVideoDurations(projectPhotos, videoOptions.interval),
    [projectPhotos, videoOptions.interval]
  );
  const totalDuration = getBodyFrameVideoDuration(projectPhotos.length, videoOptions.interval);
  const totalFrames = getBodyFrameVideoTotalFrames(projectPhotos.length, videoOptions.interval);
  const videoLimitState = useMemo(
    () =>
      getBodyFrameVideoLimitState({
        durationSeconds: totalDuration,
        maxProgressVideoSeconds: planEntitlements.maxProgressVideoSeconds
      }),
    [planEntitlements.maxProgressVideoSeconds, totalDuration]
  );
  const upgradePlanLabel = getBodyFrameUpgradeLabel(planEntitlements.tier);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const previewPhoto = projectPhotos[previewIndex] ?? projectPhotos[0] ?? null;
  const previewStartIndex = useRef(0);
  const previewPlayer = useAudioPlayer(null);

  useEffect(() => {
    if (!previewPlaying || projectPhotos.length < 2 || isExporting || optionKind) return;
    let active = true;
    let timer: ReturnType<typeof setInterval> | undefined;
    const intervalMs = videoOptions.interval * 1000;
    const startIndex = Math.min(previewStartIndex.current, projectPhotos.length - 1);
    const startPreview = async () => {
      let playMusic = false;
      if (selectedTrack) {
        try {
          const track = await restoreUserMusicTrackIfNeeded(user, selectedTrack);
          if (!active) return;
          previewPlayer.replace({ uri: track.uri });
          await previewPlayer.seekTo(startIndex * videoOptions.interval);
          if (!active) return;
          previewPlayer.play();
          playMusic = true;
        } catch {
          if (!active) return;
          setMessage("배경음악 미리보기를 재생하지 못했습니다.");
        }
      }
      const startedAt = Date.now();
      let previousCycle = 0;
      timer = setInterval(() => {
        const index = startIndex + Math.floor((Date.now() - startedAt) / intervalMs);
        const cycle = Math.floor(index / projectPhotos.length);
        if (playMusic && cycle !== previousCycle) {
          void previewPlayer.seekTo(0).then(() => {
            if (active) previewPlayer.play();
          }).catch(() => undefined);
        }
        previousCycle = cycle;
        setPreviewIndex(index % projectPhotos.length);
      }, Math.min(50, intervalMs));
    };
    void startPreview();
    const appState = AppState.addEventListener("change", (state) => {
      if (state !== "active") setPreviewPlaying(false);
    });
    return () => {
      active = false;
      clearInterval(timer);
      if (selectedTrack) previewPlayer.pause();
      appState.remove();
    };
  }, [isExporting, optionKind, previewPlayer, previewPlaying, projectPhotos.length, selectedTrack, user, videoOptions.interval]);
  const recordingFrame = useMemo(
    () => ({
      currentPhoto: recordingPhotos[getBodyFrameVideoPhotoIndex(recordingFrameIndex, videoOptions.interval)] ?? null,
      nextPhoto: null,
      transitionProgress: 0
    }),
    [recordingPhotos, recordingFrameIndex, videoOptions.interval]
  );
  const recordingOverlayText = useMemo(
    () =>
      getBodyFrameVideoOverlayText({
        photo: recordingFrame.currentPhoto,
        measurement: getMeasurementForPhoto(recordingFrame.currentPhoto),
        overlay: videoOptions.overlay
      }),
    [getMeasurementForPhoto, recordingFrame.currentPhoto, videoOptions.overlay]
  );
  const previewOverlayText = useMemo(
    () =>
      getBodyFrameVideoOverlayText({
        photo: previewPhoto,
        measurement: getMeasurementForPhoto(previewPhoto),
        overlay: videoOptions.overlay
      }),
    [getMeasurementForPhoto, previewPhoto, videoOptions.overlay]
  );
  const currentImageKey = `${recordingRunId}:${recordingFrame.currentPhoto?.id ?? ""}`;
  const cancelExport = useCallback(() => {
    if (!exportController.current) return;
    exportController.current.abort();
    setMessage("취소를 요청했습니다. 현재 영상 작업이 종료될 때까지 기다려 주세요.");
  }, []);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", state => {
      if (state !== "active") cancelExport();
    });
    return () => { subscription.remove(); cancelExport(); };
  }, [cancelExport]);

  const loadActiveProject = useCallback(async () => {
    const request = ++loadRequest.current;
    setIsLoading(true);
    setProjectLoadError(null);
    try {
      const [
        projects,
        lastActiveProjectId,
        storedPhotos,
        storedMeasurements,
        nextGuestUsage,
        storedVideos,
        storedTracks
      ] = await Promise.all([
        getBodyProjects(),
        getLastActiveProjectId(),
        getPhotos().then(ensurePhotoPreviews),
        getBodyMeasurements(),
        isLoggedIn
          ? Promise.resolve(null)
          : getGuestWeeklyVideoExportUsage(planEntitlements.weeklyVideoExportLimit).catch(() => null),
        videoId ? getMadeVideos() : Promise.resolve([]),
        planEntitlements.musicTrackLimit > 0 ? getUserMusicTracks(user?.uid) : Promise.resolve([])
      ]);
      if (request !== loadRequest.current) return;
      const savedVideo = videoId ? storedVideos.find((video) => video.id === videoId) : null;
      const targetProjectId = videoId ? savedVideo?.projectId : requestedProjectId;
      const selectedProject = videoId || requestedProjectId !== undefined
        ? projects.find((project) => project.id === targetProjectId && !project.archived) ?? null
        : selectActiveBodyProject(projects, lastActiveProjectId);
      setEditingVideo(savedVideo ?? null);
      setMusicTracks(storedTracks);

      setActiveProject(selectedProject);
      const context = JSON.stringify([selectedProject?.id ?? null, videoId ?? null]);
      if (loadedVideoContext.current !== context) {
        setSelectedIds(savedVideo ? savedVideo.photoIds : null);
        if (savedVideo) {
          const options = normalizeBodyFrameVideoOptions(savedVideo.bodyFrameOptions ?? {
            interval: savedVideo.durations[savedVideo.photoIds[0]],
            ratio: savedVideo.ratio
          });
          setVideoOptions(options ?? DEFAULT_BODY_FRAME_VIDEO_OPTIONS);
        } else {
          setVideoOptions(DEFAULT_BODY_FRAME_VIDEO_OPTIONS);
        }
        setPreviewPlaying(false);
        setPreviewIndex(0);
        setAlbumRetryUri(null);
        setMessage(null);
        setOptionKind(!videoId && selectedProject ? pendingOption.current : null);
        if (selectedProject) pendingOption.current = null;
        loadedVideoContext.current = context;
      }
      setAvailablePhotos(
        selectedProject
          ? getBodyFrameVideoPhotos(storedPhotos, selectedProject.id)
          : []
      );
      setMeasurements(
        selectedProject
          ? storedMeasurements.filter(
              (entry) => entry.projectId === selectedProject.id
            )
          : []
      );
      setGuestUsage(nextGuestUsage);

      if (!videoId && selectedProject && selectedProject.id !== lastActiveProjectId) {
        await setLastActiveProjectId(selectedProject.id);
      }
    } catch (error) {
      if (request !== loadRequest.current) return;
      setActiveProject(null);
      setAvailablePhotos([]);
      setMeasurements([]);
      setProjectLoadError(
        getUserFacingErrorMessage(error, "프로젝트 사진을 불러오지 못했습니다.")
      );
    } finally {
      if (request === loadRequest.current) setIsLoading(false);
    }
  }, [isLoggedIn, planEntitlements.musicTrackLimit, planEntitlements.weeklyVideoExportLimit, requestedProjectId, user?.uid, videoId]);

  useFocusEffect(
    useCallback(() => {
      void loadActiveProject();
      return () => {
        loadRequest.current++;
        setPreviewPlaying(false);
        cancelExport();
      };
    }, [cancelExport, loadActiveProject])
  );

  const recordProjectVideo = useCallback(async (signal: AbortSignal) => {
    if (!recordingViewAvailable) {
      throw new Error(
        "MP4 저장 기능을 사용할 수 없습니다. 앱을 최신 버전으로 업데이트해 주세요."
      );
    }

    if (!FileSystem.cacheDirectory) {
      throw new Error("영상 파일을 만들 임시 저장소를 찾지 못했습니다.");
    }

    if (projectPhotos.length === 0 || totalFrames <= 0) {
      throw new Error("영상으로 만들 프로젝트 사진이 없습니다.");
    }

    const reserveBytes = getBodyFrameExportReserveBytes(totalFrames, BODY_FRAME_VIDEO_FPS, BODY_FRAME_VIDEO_BITRATE);
    assertBodyFrameExportSpace(await FileSystem.getFreeDiskStorageAsync(), reserveBytes);
    assertBodyFrameExportActive(signal);
    const runId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const directory = `${FileSystem.cacheDirectory}body-frame-export-${runId}/`;
    const outputUri = `${FileSystem.cacheDirectory}body-frame-${runId}.mp4`;
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
    const cleanup = async () => {
      setRecordingPhotos([]);
      await FileSystem.deleteAsync(directory, { idempotent: true }).catch(() => undefined);
      await FileSystem.deleteAsync(outputUri, { idempotent: true }).catch(() => undefined);
    };
    let completed = false;
    try {
      const stagedPhotos = await prepareBodyFrameVideoPhotos(projectPhotos, (uri, photoId, attemptSignal) =>
        stageBodyFrameOriginalFile({
          uri,
          destination: `${directory}${encodeURIComponent(photoId)}-${Math.random().toString(36).slice(2)}.image`,
          signal: attemptSignal,
          reserveBytes,
          getInfo: FileSystem.getInfoAsync,
          getFreeBytes: FileSystem.getFreeDiskStorageAsync,
          copy: (from, to) => FileSystem.copyAsync({ from, to }),
          download: downloadPrivateFile,
          discard: (uri) => FileSystem.deleteAsync(uri, { idempotent: true })
        }), signal, (prepared, total) => setExportProgress(5 + Math.round(prepared / total * 15)));
      imageReadiness.current = createBodyFrameImageReadiness();
      setRecordingPhotos(stagedPhotos);
      setRecordingRunId(runId);
      setRecordingFrameIndex(0);
      await imageReadiness.current.wait(`${runId}:${stagedPhotos[0].id}`, signal);
      await withBodyFrameExportTimeout(waitForPaint(), signal, 15_000);

      const track = selectedTrack ? await restoreUserMusicTrackIfNeeded(user, selectedTrack) : null;
      assertBodyFrameExportActive(signal);
      if (track && !track.uri.startsWith("file://")) {
        throw new Error("배경음악 파일을 열 수 없습니다. 음악을 다시 선택해 주세요.");
      }
      assertBodyFrameExportSpace(await FileSystem.getFreeDiskStorageAsync(), reserveBytes);
      assertBodyFrameExportActive(signal);
      const recordedPath = await runBodyFrameNativeRecording(() => recorder.record({
        output: toNativeFilePath(outputUri),
        fps: BODY_FRAME_VIDEO_FPS,
        totalFrames,
        width: outputSize.width,
        height: outputSize.height,
        codec: "h264",
        quality: 0.92,
        bitrate: BODY_FRAME_VIDEO_BITRATE,
        keyFrameInterval: 1,
        ...(track ? { audioFile: { path: toNativeFilePath(track.uri), startTime: 0 } } : {}),
        onFrame: async ({ frameIndex }) => {
          assertBodyFrameExportActive(signal);
          const photo = stagedPhotos[getBodyFrameVideoPhotoIndex(frameIndex, videoOptions.interval)];
          const ready = imageReadiness.current.wait(`${runId}:${photo.id}`, signal);
          setRecordingFrameIndex(frameIndex);
          await ready;
          await withBodyFrameExportTimeout(waitForPaint(), signal, 15_000);
          assertBodyFrameExportActive(signal);
        },
        onProgress: ({ framesEncoded }) => {
          if (signal.aborted) return;
          setExportProgress(
            Math.min(84, Math.max(20, 20 + Math.round((framesEncoded / totalFrames) * 64)))
          );
        }
      }), signal, Math.max(60_000, totalFrames * 1_000));
      assertBodyFrameExportActive(signal);

      const recordedUri = toFileUri(recordedPath);
      const fileInfo = await FileSystem.getInfoAsync(recordedUri);
      if (!fileInfo.exists || !(fileInfo.size > 0)) {
        throw new Error("MP4 파일 생성은 완료됐지만 저장할 파일을 찾지 못했습니다.");
      }

      const coverInfo = await FileSystem.getInfoAsync(stagedPhotos[0].uri);
      assertBodyFrameExportSpace(await FileSystem.getFreeDiskStorageAsync(),
        fileInfo.size + (coverInfo.exists && !coverInfo.isDirectory ? coverInfo.size : 0));
      assertBodyFrameExportActive(signal);
      completed = true;
      return { uri: recordedUri, coverUri: stagedPhotos[0].uri, cleanup };
    } finally {
      if (!completed) await cleanup();
    }
  }, [
    projectPhotos,
    videoOptions.interval,
    recorder,
    recordingViewAvailable,
    outputSize.width,
    outputSize.height,
    selectedTrack,
    user,
    totalFrames
  ]);

  const createVideo = useCallback(async () => {
    if (!activeProject || projectPhotos.length === 0 || isExporting || exportController.current) {
      return;
    }

    if (!planEntitlements.canExportVideo) {
      setMessage("현재 상태에서는 영상을 만들 수 없습니다.");
      return;
    }

    if (editingVideo && !isLoggedIn) {
      setMessage("다시 편집하려면 로그인하세요.");
      return;
    }

    if (!isLoggedIn && !guestUsage) {
      setMessage("남은 출력 횟수를 다시 확인해 주세요.");
      return;
    }

    if (!isLoggedIn && guestUsage && guestUsage.remaining <= 0) {
      setMessage(
        `비로그인 상태에서는 주 1회만 영상을 만들 수 있습니다. 다음 주에 다시 만들거나 로그인해 주세요.`
      );
      return;
    }

    if (!videoLimitState.allowed) {
      setMessage(
        `${planEntitlements.label} 플랜의 변화 영상 한도는 ${formatDuration(
          videoLimitState.limit ?? 0
        )}입니다. 현재 영상은 ${formatDuration(totalDuration)}입니다.`
      );
      return;
    }

    const missing = editingVideo ? countMissingVideoPhotos(editingVideo.photoIds, availablePhotos) : 0;
    const saveMode = editingVideo ? await confirmVideoSave(missing) : "new";
    if (!saveMode || exportController.current || (missing && saveMode === "replace")) return;
    const replacing = editingVideo && saveMode === "replace" ? editingVideo : null;
    let saved = false;
    let appSaved = false;
    let recordingResult: Awaited<ReturnType<typeof recordProjectVideo>> | null = null;
    const controller = new AbortController();
    exportController.current = controller;
    try {
      setIsExporting(true);
      setExportProgress(5);
      setMessage(null);
      cancelPostSaveAd();

      const storedVideos = await getMadeVideos();
      if (!replacing) {
        assertLocalLibraryCapacity({
          currentCount: storedVideos.length,
          limit: planEntitlements.localVideoLimit,
          label: "영상"
        });
      }
      assertBodyFrameExportActive(controller.signal);
      recordingResult = await recordProjectVideo(controller.signal);
      const videoUri = recordingResult.uri;
      assertBodyFrameExportActive(controller.signal);
      // Durable writes cannot be undone. End the cancellable stage before either save.
      exportController.current = null;
      setExportProgress(88);
      const videoToSave = {
        uri: videoUri,
        coverUri: recordingResult.coverUri,
        projectId: activeProject.id,
        title: editingVideo
          ? replacing ? editingVideo.title : `${editingVideo.title} 사본`
          : `${activeProject.name} 변화 영상`,
        ratio: videoOptions.ratio,
        template: BODY_FRAME_VIDEO_TEMPLATE,
        transition: BODY_FRAME_VIDEO_TRANSITION,
        transitionDuration: BODY_FRAME_VIDEO_TRANSITION_DURATION,
        duration: totalDuration,
        photoIds: projectPhotos.map((photo) => photo.id),
        durations,
        musicId: selectedTrack ? "custom" as const : "none" as const,
        musicLabel: selectedTrack?.name ?? "무음",
        bodyFrameOptions: normalizeBodyFrameVideoOptions(videoOptions),
        containsLocalHealthData: projectPhotos.some((photo) => {
          const entry = getMeasurementForPhoto(photo);
          return entry?.source === "health_connect" &&
            ((videoOptions.overlay.showWeight && entry.weightKg !== undefined) ||
             (videoOptions.overlay.showBodyFat && entry.bodyFatPercent !== undefined));
        }),
        localFileStatus: "available" as const,
        backupStatus: "pending" as const
      };
      const savedVideo = replacing
        ? await updateMadeVideo(replacing.id, videoToSave)
        : await saveMadeVideo(videoToSave, { localVideoLimit: planEntitlements.localVideoLimit });
      if (!savedVideo) throw new Error("편집 중에 영상이 삭제되었습니다.");

      appSaved = true;
      if (replacing) setEditingVideo(savedVideo);
      await FileSystem.deleteAsync(videoUri, { idempotent: true }).catch(() => undefined);
      setAlbumRetryUri(savedVideo.uri);
      setExportProgress(94);

      if (!isLoggedIn) {
        const nextUsage = await recordGuestWeeklyVideoExport(
          planEntitlements.weeklyVideoExportLimit
        );
        setGuestUsage(nextUsage);
      }

      await saveVideoToLibrary(savedVideo.uri);
      setAlbumRetryUri(null);
      setExportProgress(100);
      setMessage(
        `${projectPhotos.length}장 · ${formatDuration(totalDuration)} 변화 영상을 Body Frame 앨범에 저장했습니다.`
      );
      saved = true;
    } catch (error) {
      controller.abort();
      const detail = getUserFacingErrorMessage(error, "변화 영상을 만들지 못했습니다.");
      setMessage(appSaved ? `영상은 앱에 저장했습니다. ${detail} 앨범 저장을 다시 시도하세요.` : detail);
    } finally {
      await recordingResult?.cleanup();
      if (exportController.current === controller) exportController.current = null;
      setIsExporting(false);
    }

    if (saved) {
      try {
        requestPostSaveAd();
      } catch {
        // Advertising must never change a successfully saved video's result.
      }
    }
  }, [
    activeProject,
    availablePhotos,
    cancelPostSaveAd,
    durations,
    editingVideo,
    getMeasurementForPhoto,
    guestUsage,
    isExporting,
    isLoggedIn,
    planEntitlements.canExportVideo,
    planEntitlements.localVideoLimit,
    planEntitlements.label,
    planEntitlements.weeklyVideoExportLimit,
    projectPhotos,
    recordProjectVideo,
    requestPostSaveAd,
    selectedTrack,
    totalDuration,
    videoOptions,
    videoLimitState.allowed,
    videoLimitState.limit
  ]);

  const retryAlbumSave = async () => {
    if (!albumRetryUri || isExporting) return;
    setIsExporting(true);
    setExportProgress(94);
    setMessage(null);
    try {
      await saveVideoToLibrary(albumRetryUri);
      setAlbumRetryUri(null);
      setExportProgress(100);
      setMessage("앱에 저장한 영상을 Body Frame 앨범에 저장했습니다.");
    } catch (error) {
      setMessage(getUserFacingErrorMessage(error, "앨범 저장을 다시 시도해 주세요."));
    } finally {
      setIsExporting(false);
    }
  };

  if (isLoading || activeProject === undefined) {
    return (
      <View style={[styles.centered, { backgroundColor: palette.background }]}>
        <ActivityIndicator color={palette.text} />
        <Text style={[styles.detail, { color: palette.muted }]}>
          프로젝트를 불러오는 중입니다.
        </Text>
      </View>
    );
  }

  if (projectLoadError) {
    return (
      <View style={[styles.centered, { backgroundColor: palette.background }]}>
        <Text accessibilityRole="alert" style={[styles.detail, { color: palette.text }]}>
          {projectLoadError}
        </Text>
        <Pressable accessibilityRole="button" onPress={() => void loadActiveProject()} style={styles.previewControl}>
          <Text style={{ color: palette.text }}>다시 시도</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => router.back()} style={styles.previewControl}>
          <Text style={{ color: palette.text }}>돌아가기</Text>
        </Pressable>
      </View>
    );
  }

  if (!activeProject || (editingVideo && !isLoggedIn)) {
    return (
      <View style={[styles.centered, { backgroundColor: palette.background }]}>
        <Text style={[styles.title, { color: palette.text }]}>
          {editingVideo && !isLoggedIn ? "다시 편집하려면 로그인하세요." :
            videoId ? "편집할 프로젝트를 찾을 수 없습니다." :
              requestedProjectId !== undefined ? "선택한 프로젝트를 찾을 수 없습니다." : "변화 영상을 만들 프로젝트가 없습니다."}
        </Text>
        {editingVideo && !isLoggedIn ? (
          <Pressable accessibilityRole="button" onPress={() => router.push("/account")} style={styles.previewControl}>
            <Text style={{ color: palette.text }}>로그인하기</Text>
          </Pressable>
        ) : (
          <Text style={[styles.detail, { color: palette.muted }]}>
            {videoId || requestedProjectId !== undefined
              ? "프로젝트가 보관되었거나 삭제되었는지 확인하세요."
              : "촬영 화면에서 프로젝트를 만든 뒤 다시 확인해 주세요."}
          </Text>
        )}
        <Pressable accessibilityRole="button" onPress={() => router.back()} style={styles.previewControl}>
          <Text style={{ color: palette.text }}>돌아가기</Text>
        </Pressable>
        {message ? (
          <Text style={[styles.errorText, { color: palette.muted }]}>{message}</Text>
        ) : null}
      </View>
    );
  }

  const exportDisabled = isExporting || projectPhotos.length === 0 ||
    !videoLimitState.allowed || (!isLoggedIn && (!guestUsage || guestUsage.remaining <= 0));

  return (
    <View style={[styles.screen, { backgroundColor: palette.background }]}>
      <ScrollView
        style={{ marginTop: insets.top }}
        contentContainerStyle={[
          styles.content,
          { paddingTop: Math.max(insets.top + 12, 20) - insets.top, paddingBottom: 24 }
        ]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.topBar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="영상 화면으로 돌아가기"
            disabled={isExporting}
            onPress={() => router.back()}
            style={[styles.backButton, { borderColor: palette.controlBorder }]}
          >
            <Feather name="chevron-left" size={24} color={palette.text} />
          </Pressable>
          <Text style={[styles.pageTitle, { color: palette.text }]}>{editingVideo ? "변화 영상 다시 편집" : "변화 영상 만들기"}</Text>
          <Pressable
            accessibilityRole="button"
            disabled={isExporting}
            onPress={() => router.push("/video-library")}
            style={styles.manageButton}
          >
            <Text style={[styles.manageButtonText, { color: palette.text }]}>
              관리
            </Text>
          </Pressable>
        </View>
        <Text style={[styles.projectName, { color: palette.muted }]}>
          {activeProject.name}
        </Text>
        {missingPhotoCount > 0 ? (
          <Text accessibilityLiveRegion="polite" style={[styles.guestLimitText, { color: palette.text }]}>
            원본 사진 {missingPhotoCount}장을 찾지 못했습니다. {availablePhotos.length
              ? "선택한 사진으로 사본만 저장할 수 있습니다."
              : "프로젝트에 사진을 추가한 뒤 사본을 만들 수 있습니다."} 기존 영상은 유지됩니다.
          </Text>
        ) : null}

        <View style={styles.previewHeader}>
          <Text style={[styles.sectionTitle, { color: palette.text }]}>미리보기</Text>
          <Text style={[styles.previewMeta, { color: palette.muted }]}>
            {projectPhotos.length}장 · {formatDuration(totalDuration)} · {videoOptions.ratio}
          </Text>
        </View>

        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel={previewPhoto
            ? `영상 미리보기 ${previewIndex + 1}번째 사진, ${projectPhotos.length}장, 영상 길이 ${formatDuration(totalDuration)}, 화면 비율 ${videoOptions.ratio}`
            : "영상에 사용할 사진을 선택해 주세요."}
          style={[
            styles.previewFrame,
            {
              borderColor: palette.line,
              backgroundColor: palette.surface,
              width: previewDisplayWidth,
              aspectRatio: frameAspectRatio
            }
          ]}
        >
          {previewPhoto ? (
            <View style={styles.previewViewport} onLayout={event => setPreviewWidth(event.nativeEvent.layout.width)}>
              <View style={[styles.previewLogicalCanvas, getBodyFrameVideoPreviewTransform(previewWidth, frameAspectRatio, RECORDING_VIEW_WIDTH)]}>
                <TripClipRecordingCanvas
                  frame={{ currentPhoto: previewPhoto, nextPhoto: null, transitionProgress: 0 }}
                  template={BODY_FRAME_VIDEO_TEMPLATE}
                  transition={BODY_FRAME_VIDEO_TRANSITION}
                  showWatermark={planEntitlements.showWatermark}
                  frameAspectRatio={frameAspectRatio}
                  guideVisible={false}
                  guide="circle"
                  guideSize={44}
                  guideStrokeWidth={1}
                  guideColor={DEFAULT_GUIDE_COLOR}
                  guideOffsetX={0}
                  guideOffsetY={0}
                  guideOffsetFrameWidth={0}
                  guideOffsetFrameHeight={0}
                  gridGuideLinePositions={defaultGridGuideLinePositions}
                  guideShapePoints={defaultGuideShapePoints}
                  photoAdjustments={EMPTY_ADJUSTMENTS}
                  bodyFrameOverlayText={previewOverlayText}
                  bodyFrameOverlayPosition={videoOptions.overlay.position}
                />
              </View>
            </View>
          ) : (
            <View style={styles.previewEmpty}>
              <Text style={[styles.previewEmptyText, { color: palette.faint }]}>
                영상에 사용할 사진을 선택해 주세요.
              </Text>
            </View>
          )}
        </View>

        {projectPhotos.length > 1 ? (
          <View style={styles.previewControls}>
            <Pressable style={styles.previewControl} disabled={isExporting} accessibilityRole="button" onPress={() => {
              setPreviewPlaying(false);
              setPreviewIndex((index) => Math.max(0, index - 1));
            }}>
              <Text style={{ color: palette.text }}>이전 사진</Text>
            </Pressable>
            <Pressable style={styles.previewControl} disabled={isExporting} accessibilityRole="button" onPress={() => {
              previewStartIndex.current = previewIndex;
              setPreviewPlaying(!previewPlaying);
            }}>
              <Text style={{ color: palette.text }}>{previewPlaying ? "일시 정지" : "미리보기 재생"}</Text>
            </Pressable>
            <Pressable style={styles.previewControl} disabled={isExporting} accessibilityRole="button" onPress={() => {
              setPreviewPlaying(false);
              setPreviewIndex((index) => Math.min(projectPhotos.length - 1, index + 1));
            }}>
              <Text style={{ color: palette.text }}>다음 사진</Text>
            </Pressable>
          </View>
        ) : null}
        <View style={styles.settingsHeading}>
          <Text style={[styles.sectionTitle, styles.settingsTitle, { color: palette.text }]}>
            영상 설정
          </Text>
          <Text style={[styles.settingsMeta, { color: palette.muted }]}>
            {videoOptions.quality}p · {videoOptions.ratio}
          </Text>
        </View>
        <View
          style={[
            styles.summaryCard,
            {
              borderColor: palette.line,
              backgroundColor: palette.surface
            }
          ]}
        >
          <SummaryRow label="사진 수" value={`${projectPhotos.length} / ${availablePhotos.length}장`} disabled={isExporting} onPress={() => setOptionKind("photos")} />
          <SummaryRow label="사진 간격" value={`${videoOptions.interval}초`} disabled={isExporting} onPress={() => setOptionKind("interval")} />
          <SummaryRow label="영상 길이" value={formatDuration(totalDuration)} />
          <SummaryRow label="화질" value={`${videoOptions.quality}p`} disabled={isExporting} onPress={() => setOptionKind("quality")} />
          <SummaryRow
            label="배경음악"
            value={planEntitlements.musicTrackLimit > 0 ? selectedTrack?.name ?? "무음" : "Pro 이상"}
            disabled={isExporting}
            onPress={() => planEntitlements.musicTrackLimit > 0 ? setOptionKind("music") : openPlans("video", "Pro")}
          />
          <SummaryRow label="화면 비율" value={videoOptions.ratio} disabled={isExporting} onPress={() => setOptionKind("ratio")} />
          <SummaryRow
            label="텍스트"
            value={getBodyFrameVideoOverlaySummary(videoOptions.overlay)}
            disabled={isExporting}
            onPress={() => setOptionKind("overlay")}
          />
        </View>

        <Text style={[styles.orderHint, { color: palette.muted }]}>
영상은 프로젝트의 사진 순서(#1 → #2 → #3 …)대로 만들어집니다. 순서 변경은 프로젝트 상세의 순서 조정에서 가능합니다.
        </Text>

        {!videoLimitState.allowed ? (
          <View
            style={[
              styles.limitNotice,
              {
                borderColor: palette.line,
                backgroundColor: palette.surface
              }
            ]}
          >
            <Text style={[styles.limitNoticeText, { color: palette.muted }]}>
              {planEntitlements.label} 플랜에서는 최대{" "}
              {formatDuration(videoLimitState.limit ?? 0)}까지 만들 수 있습니다.
              현재 프로젝트는 {formatDuration(totalDuration)}입니다.
            </Text>
            {upgradePlanLabel ? (
              <Pressable
                accessibilityRole="button"
                style={[styles.limitPlanButton, { borderColor: palette.text }]}
                onPress={() => openPlans("video", upgradePlanLabel)}
              >
                <Text style={[styles.limitPlanButtonText, { color: palette.text }]}>
                  플랜 보기 · {upgradePlanLabel}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

      </ScrollView>

      <View
        style={[
          styles.exportFooter,
          {
            backgroundColor: palette.chrome,
            paddingBottom: Math.max(insets.bottom, 12)
          }
        ]}
      >
        {message ? (
          <View
            style={[styles.exportFeedback, { backgroundColor: palette.surface, borderColor: palette.line }]}
            accessibilityLiveRegion="polite"
          >
            <Text style={[styles.message, { color: palette.text }]}>{message}</Text>
          </View>
        ) : null}
        {!isExporting && albumRetryUri ? (
          <SummaryRow label="앨범 저장" value="다시 시도" onPress={() => void retryAlbumSave()} />
        ) : null}
        {!isLoggedIn && !isExporting ? (
          <Text accessibilityLiveRegion="polite" style={[styles.guestLimitText, { color: palette.muted }]}>
            {guestUsage
              ? `비로그인 영상 출력 · 이번 주 ${guestUsage.remaining}회 남음`
              : "이번 주 남은 출력 횟수를 확인할 수 없습니다."}
          </Text>
        ) : null}
        {!isLoggedIn && !isExporting && !guestUsage ? (
          <Pressable accessibilityRole="button" onPress={() => void loadActiveProject()} style={styles.previewControl}>
            <Text style={{ color: palette.text }}>출력 횟수 다시 확인</Text>
          </Pressable>
        ) : null}
        {!isLoggedIn && !isExporting && !albumRetryUri && guestUsage && guestUsage.remaining <= 0 ? (
          <Pressable accessibilityRole="button" onPress={() => router.push("/account")} style={styles.previewControl}>
            <Text style={{ color: palette.text }}>로그인하고 횟수 제한 없이 만들기</Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          disabled={exportDisabled}
          accessibilityState={{ disabled: exportDisabled, busy: isExporting }}
          onPress={() => void createVideo()}
          style={({ pressed }) => [
            styles.primaryButton,
            styles.exportFooterButton,
            { backgroundColor: actionColor },
            exportDisabled && styles.disabled,
            pressed && !exportDisabled && styles.pressed
          ]}
        >
          {isExporting ? (
            <View style={styles.buttonLoadingRow}>
              <ActivityIndicator size="small" color={actionTextColor} />
              <Text style={[styles.primaryButtonText, { color: actionTextColor }]}>
                {canCancelExport ? `영상 만드는 중 ${exportProgress}%`
                  : exportProgress < 94 ? "앱에 저장 중" : "앨범에 저장 중"}
              </Text>
            </View>
          ) : (
            <Text style={[styles.primaryButtonText, { color: actionTextColor }]}>
              {editingVideo ? missingPhotoCount ? "사본 저장" : "편집 저장" : "영상 만들기"}
            </Text>
          )}
        </Pressable>


        {canCancelExport ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="영상 만들기 취소"
            onPress={cancelExport}
            style={styles.cancelFooterButton}
          >
            <Text style={[styles.cancelFooterText, { color: palette.muted }]}>
              영상 만들기 취소
            </Text>
          </Pressable>
        ) : null}
      </View>

      {optionKind ? (
        <BodyFrameVideoOptionsSheet
          kind={optionKind}
          options={videoOptions}
          photos={availablePhotos}
          selectedIds={selectedIds}
          canUseAdvancedOutput={planEntitlements.canUseAdvancedOutput}
          musicTracks={musicTracks}
          onCancel={() => setOptionKind(null)}
          onApply={(options, ids) => {
            setVideoOptions(options);
            setSelectedIds(ids);
            setRecordingFrameIndex(0);
            setPreviewIndex(0);
            setPreviewPlaying(false);
            setMessage(null);
            setOptionKind(null);
          }}
        />
      ) : null}

      {recordingViewAvailable ? (
        <View pointerEvents="none" style={[styles.recordingHost, { height: RECORDING_VIEW_WIDTH / frameAspectRatio }]}>
          <OptionalRecordingView
            available={recordingViewAvailable}
            sessionId={recorder.sessionId}
            style={[styles.recordingView, { aspectRatio: frameAspectRatio }]}
          >
            <TripClipRecordingCanvas
              frame={recordingFrame}
              currentImageKey={currentImageKey}
              onCurrentImageDisplay={imageReadiness.current.displayed}
              onCurrentImageError={imageReadiness.current.failed}
              template={BODY_FRAME_VIDEO_TEMPLATE}
              transition={BODY_FRAME_VIDEO_TRANSITION}
              showWatermark={planEntitlements.showWatermark}
              frameAspectRatio={frameAspectRatio}
              guideVisible={false}
              guide="circle"
              guideSize={44}
              guideStrokeWidth={1}
              guideColor={DEFAULT_GUIDE_COLOR}
              guideLineOpacity={1}
              guideOffsetX={0}
              guideOffsetY={0}
              guideOffsetFrameWidth={0}
              guideOffsetFrameHeight={0}
              gridGuideLinePositions={defaultGridGuideLinePositions}
              guideShapePoints={defaultGuideShapePoints}
              photoAdjustments={EMPTY_ADJUSTMENTS}
              bodyFrameOverlayText={recordingOverlayText}
              bodyFrameOverlayPosition={videoOptions.overlay.position}
            />
          </OptionalRecordingView>
        </View>
      ) : null}
    </View>
  );
}

function SummaryRow({
  label,
  value,
  onPress,
  disabled = false
}: {
  label: string;
  value: string;
  onPress?: () => void;
  disabled?: boolean;
}) {
  const { palette, fontSizeScale } = useAppAppearance();
  const { width, fontScale } = useWindowDimensions();
  const textScale = fontScale * fontSizeScale;
  const stacked = textScale >= 1.3 || width / textScale < 320 || value.length > 16;

  return (
    <Pressable
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={onPress ? `${label} 설정, 현재 ${value}` : undefined}
      accessibilityState={onPress ? { disabled } : undefined}
      disabled={disabled || !onPress}
      onPress={onPress}
      style={[styles.summaryRow, stacked && styles.summaryRowStacked]}
    >
      <Text style={[styles.summaryLabel, { color: palette.muted }]}>{label}</Text>
      <View style={[styles.summaryValueGroup, stacked && styles.summaryValueGroupStacked]}>
        <Text style={[styles.summaryValue, { color: palette.text }, stacked && styles.summaryValueStacked]}>
          {value}
        </Text>
        {onPress ? <Feather name="chevron-right" size={bodyFrameDesign.iconSize} color={palette.muted} /> : null}
      </View>
    </Pressable>
  );
}

const videoContentLayout = {
  width: "100%",
  maxWidth: bodyFrameDesign.listMaxWidth + bodyFrameDesign.horizontalPadding * 2,
  alignSelf: "center",
  paddingHorizontal: bodyFrameDesign.horizontalPadding
} as const;

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: videoContentLayout,
  centered: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 24,
  },
  topBar: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10
  },
  backButton: {
    width: bodyFrameDesign.primaryButtonHeight,
    height: bodyFrameDesign.primaryButtonHeight,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  pageTitle: {
    flex: 1,
    fontSize: bodyFrameTypography.sectionTitle,
    fontWeight: "600",
    textAlign: "center"
  },
  manageButton: {
    minWidth: bodyFrameDesign.primaryButtonHeight,
    minHeight: bodyFrameDesign.primaryButtonHeight,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4
  },
  manageButtonText: {
    fontSize: bodyFrameTypography.button,
    fontWeight: "600"
  },
  projectName: {
    marginTop: 4,
    marginBottom: 0,
    fontSize: bodyFrameTypography.body
  },
  previewHeader: {
    marginTop: 2,
    marginBottom: 2,
    minHeight: 32,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8
  },
  sectionTitle: {
    fontSize: bodyFrameTypography.sectionTitle,
    fontWeight: "600"
  },
  previewMeta: {
    fontSize: bodyFrameTypography.caption,
    fontVariant: ["tabular-nums"]
  },
  previewControls: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-evenly", gap: 8, paddingVertical: 4 },
  previewControl: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    minWidth: bodyFrameDesign.primaryButtonHeight,
    paddingHorizontal: 4,
    justifyContent: "center",
    alignItems: "center"
  },
  settingsHeading: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginTop: 4,
    marginBottom: 4
  },
  settingsTitle: {
    marginTop: 0,
    marginBottom: 0
  },
  settingsMeta: {
    fontSize: bodyFrameTypography.caption,
    fontVariant: ["tabular-nums"]
  },
  guestLimitText: {
    marginBottom: 6,
    textAlign: "center",
    fontSize: bodyFrameTypography.caption,
    lineHeight: 17
  },
  title: {
    fontSize: 18,
    fontWeight: "600",
    textAlign: "center"
  },
  detail: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center"
  },
  errorText: {
    marginTop: 8,
    fontSize: 13,
    textAlign: "center"
  },
  previewFrame: {
    alignSelf: "center",
    width: "82%",
    maxWidth: 360,
    overflow: "hidden",
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius,
    backgroundColor: "#131315"
  },
  previewViewport: {
    flex: 1,
    overflow: "hidden"
  },
  previewLogicalCanvas: {
    position: "absolute",
    left: 0,
    top: 0
  },
  previewEmpty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16
  },
  previewEmptyText: {
    fontSize: 13,
    textAlign: "center"
  },
  summaryCard: {
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius,
    paddingHorizontal: 12
  },
  summaryRow: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingVertical: 6
  },
  summaryRowStacked: {
    flexDirection: "column",
    alignItems: "stretch",
    gap: 4,
    paddingVertical: 10
  },
  summaryLabel: {
    flexShrink: 0,
    fontSize: bodyFrameTypography.body
  },
  summaryValueGroup: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6
  },
  summaryValueGroupStacked: {
    flex: 0,
    justifyContent: "space-between"
  },
  summaryValue: {
    flexShrink: 1,
    fontSize: bodyFrameTypography.body,
    fontWeight: "600",
    textAlign: "right"
  },
  summaryValueStacked: {
    textAlign: "left"
  },
  orderHint: {
    marginTop: 6,
    fontSize: bodyFrameTypography.caption,
    lineHeight: 17
  },
  limitNotice: {
    marginTop: 16,
    padding: 12,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius,
    backgroundColor: "#131315"
  },
  limitNoticeText: {
    fontSize: 13,
    lineHeight: 19
  },
  limitPlanButton: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    marginTop: 10,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  limitPlanButtonText: {
    fontSize: 13,
    fontWeight: "600"
  },
  exportFooter: {
    ...videoContentLayout,
    paddingTop: 10
  },
  exportFooterButton: {
    marginTop: 0
  },
  exportFeedback: {
    marginBottom: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius
  },
  cancelFooterButton: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    alignItems: "center",
    justifyContent: "center"
  },
  cancelFooterText: {
    fontSize: bodyFrameTypography.button
  },
  primaryButton: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    marginTop: 20,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: bodyFrameDesign.buttonRadius,
    paddingHorizontal: 16
  },
  primaryButtonText: {
    flexShrink: 1,
    textAlign: "center",
    fontSize: bodyFrameTypography.button,
    fontWeight: "700"
  },
  buttonLoadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8
  },
  disabled: {
    opacity: 0.45
  },
  pressed: {
    opacity: 0.82
  },
  message: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center"
  },
  recordingHost: {
    position: "absolute",
    top: 0,
    left: -10000,
    width: RECORDING_VIEW_WIDTH
  },
  recordingView: {
    width: RECORDING_VIEW_WIDTH,
    backgroundColor: "#000000"
  }
});
