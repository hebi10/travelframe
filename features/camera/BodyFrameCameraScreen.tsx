import { openPlans } from "@/lib/plan-navigation";
import { AppText as Text } from "@/components/app-text";
import {
  router,
  useFocusEffect,
  useLocalSearchParams } from "expo-router";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from "react";
import { Alert,
  Pressable,
  StyleSheet,
  View
} from "react-native";

import { bodyFrameDarkColors, bodyFrameDesign, bodyFrameTypography } from "@/constants/app-theme";
import { FirstRecord } from "@/features/camera/FirstRecord";
import { getJournalReview, quickJournalProject } from "@/lib/quick-journal";
import { BodyFrameProjectSwitcher } from "@/features/camera/BodyFrameProjectSwitcher";
import { BodyMeasurementEditorSheet } from "@/features/records/BodyMeasurementEditorSheet";
import { createCaptureMeasurementPromptQueue, getProjectCapturePrompt, type CaptureMeasurementPrompt } from "@/lib/capture-measurement-prompt";
import CameraScreen from "@/features/camera/CameraScreen";
import { hasStoredAppSettings, updateAppSettings } from "@/lib/app-settings";
import { useAuth } from "@/lib/auth-context";
import {
  getBodyProjectProgressSummary,
  getBodyProjectReferenceUri,
  getNextBodyProjectSequence,
  resolveCaptureProject,
  selectBodyProjectReferencePhoto
} from "@/lib/body-frame-camera-project";
import {
  clearBodyFrameCameraSession,
  getBodyFrameCameraSessionSnapshot,
  setBodyFrameCameraSession,
  subscribeBodyFrameCameraSession
} from "@/lib/body-frame-camera-session";
import {
  getBodyFrameCaptureLimitState,
  getBodyFrameProjectCreationLimitState,
  getBodyFrameUpgradeLabel
} from "@/lib/body-frame-plan-limits";
import {
  getLastActiveProjectId,
  setLastActiveProjectId
} from "@/lib/body-project-preferences";
import { getBodyMeasurementSettings, getBodyMeasurementByPhotoId, initializeNewBodyProjectMeasurements } from "@/lib/body-measurement-library";
import { getBodyPoseAlignmentSettings } from "@/lib/body-pose-alignment";
import {
  createBodyProject,
  getBodyProjectById,
  getBodyProjects,
  updateBodyProject
} from "@/lib/body-project-library";
import { getPhotos } from "@/lib/photo-library";
import { getPlanEntitlements } from "@/lib/plan-entitlements";
import { getSelectedCloudBackupProjectIds } from "@/lib/cloud-backup-project-slots";
import { enqueueProjectCloudSync } from "@/lib/project-cloud-sync-queue";
import { isProjectCloudSaveMode } from "@/lib/project-save-policy";
import type { BodyProject, ProjectSaveMode, ReferencePhotoMode } from "@/types/body-project";
import type { PhotoItem } from "@/types/photo";

type CreateProjectInput = {
  name: string;
  targetPhotoCount: number;
  referenceMode: ReferencePhotoMode;
  saveMode?: ProjectSaveMode;
};

export default function BodyFrameCameraScreen() {
  const { isLoggedIn, subscription, user } = useAuth();
  const planEntitlements = useMemo(
    () => getPlanEntitlements({ isLoggedIn, subscription }),
    [isLoggedIn, subscription]
  );
  const upgradePlanLabel = getBodyFrameUpgradeLabel(planEntitlements.tier);
  const session = useSyncExternalStore(
    subscribeBodyFrameCameraSession,
    getBodyFrameCameraSessionSnapshot,
    getBodyFrameCameraSessionSnapshot
  );
  const { captureProjectId } = useLocalSearchParams<{ captureProjectId?: string }>();
  const requestedProject = useRef(captureProjectId);
  requestedProject.current = captureProjectId;
  const selectionVersion = useRef(0);
  const [selectionStatus, setSelectionStatus] = useState<"loading" | "ready" | "error">("loading");
  const [quickStartAvailable, setQuickStartAvailable] = useState(true);
  const [projects, setProjects] = useState<BodyProject[]>([]);
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const latestSavedPhotoId = useRef<string | null>(null);
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [firstRecord, setFirstRecord] = useState<PhotoItem | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [measurementPromptPhotoId, setMeasurementPromptPhotoId] =
    useState<string | null>(null);
  const [poseAlignmentEnabled, setPoseAlignmentEnabled] = useState(false);
  const [isScreenFocused, setIsScreenFocused] = useState(false);
  const [projectSheetOpen, setProjectSheetOpen] = useState(false);
  const [capturePrompts, setCapturePrompts] = useState<CaptureMeasurementPrompt[]>([]);
  const capturePromptQueueRef = useRef<ReturnType<typeof createCaptureMeasurementPromptQueue> | null>(null);
  if (!capturePromptQueueRef.current) {
    capturePromptQueueRef.current = createCaptureMeasurementPromptQueue({
      load: async (photo) => {
        const projectId = photo.projectId;
        if (!projectId) return null;
        const [measurementSettings, entry, project] = await Promise.all([
          getBodyMeasurementSettings(projectId),
          getBodyMeasurementByPhotoId(projectId, photo.id),
          getBodyProjectById(projectId)
        ]);
        if (!measurementSettings.enabled) return null;
        if (latestSavedPhotoId.current === photo.id &&
            getBodyFrameCameraSessionSnapshot().projectId === projectId) {
          setMeasurementPromptPhotoId(photo.id);
        }
        if (!measurementSettings.promptAfterCapture) return null;
        return {
          photo,
          settings: measurementSettings,
          projectName: project?.name ?? "프로젝트 기록",
          entry: entry?.source === "manual" ? entry : null
        };
      },
      onChange: setCapturePrompts
    });
  }

  const reloadProjectState = useCallback(async (requestedId?: string) => {
    const version = ++selectionVersion.current;
    try {
      const [storedProjects, storedPhotos, lastActiveProjectId] = await Promise.all([
        getBodyProjects(),
        getPhotos(),
        getLastActiveProjectId()
      ]);
      if (version !== selectionVersion.current) return;
      const selectedProject = resolveCaptureProject(storedProjects, lastActiveProjectId, requestedId);
      setQuickStartAvailable(!requestedId && !storedProjects.some(project => !project.archived));
      setProjects(storedProjects);
      setPhotos(storedPhotos);
      if (selectedProject && !requestedId && selectedProject.id !== lastActiveProjectId) {
        await setLastActiveProjectId(selectedProject.id);
      }
      if (version !== selectionVersion.current) return;
      setActiveProjectId(selectedProject?.id ?? null);
      setSelectionStatus(requestedId && !selectedProject ? "error" : "ready");
    } catch {
      if (version !== selectionVersion.current) return;
      setActiveProjectId(null);
      setQuickStartAvailable(false);
      setSelectionStatus("error");
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      // Consume a card selection once. Later visits via the tab use the saved project.
      const requestedId = requestedProject.current;
      if (requestedId) router.setParams({ captureProjectId: "" });
      setIsScreenFocused(true);
      setSelectionStatus("loading");
      setActiveProjectId(null);
      latestSavedPhotoId.current = null;
      setSaveMessage(null);
      setMeasurementPromptPhotoId(null);
      clearBodyFrameCameraSession();
      void reloadProjectState(requestedId);
      return () => {
        selectionVersion.current += 1;
        latestSavedPhotoId.current = null;
        setReviewId(null);
        setFirstRecord(null);
        setIsScreenFocused(false);
        clearBodyFrameCameraSession();
      };
    }, [reloadProjectState])
  );

  const activeProject = useMemo(
    () => projects.find((project) => project.id === activeProjectId && !project.archived) ?? null,
    [activeProjectId, projects]
  );
  const captureTargetReady = isScreenFocused && selectionStatus === "ready" &&
    activeProject !== null && session.projectId === activeProjectId;

  useEffect(() => {
    latestSavedPhotoId.current = null;
    setReviewId(null);
    setFirstRecord(null);
    setSaveMessage(null);
    setMeasurementPromptPhotoId(null);
  }, [activeProjectId]);

  useEffect(() => {
    let active = true;
    setPoseAlignmentEnabled(false);

    if (!activeProject) {
      return () => {
        active = false;
      };
    }

    void getBodyPoseAlignmentSettings(activeProject.id)
      .then((settings) => {
        if (active) {
          setPoseAlignmentEnabled(settings.enabled);
        }
      })
      .catch(() => {
        if (active) {
          setPoseAlignmentEnabled(false);
        }
      });

    return () => {
      active = false;
    };
  }, [activeProject?.id]);

  const nextProjectSequence = useMemo(
    () =>
      activeProject
        ? getNextBodyProjectSequence(photos, activeProject.id)
        : 1,
    [activeProject, photos]
  );

  const referencePhoto = useMemo(
    () =>
      activeProject
        ? selectBodyProjectReferencePhoto(photos, activeProject)
        : null,
    [activeProject, photos]
  );
  const automaticReferenceUri = getBodyProjectReferenceUri(referencePhoto);

  const activeSummary = useMemo(
    () =>
      activeProject
        ? getBodyProjectProgressSummary(photos, activeProject)
        : null,
    [activeProject, photos]
  );

  const captureLimitState = useMemo(
    () =>
      getBodyFrameCaptureLimitState({
        photoCount: activeSummary?.photoCount ?? 0,
        maxProgressPhotos: planEntitlements.maxProgressPhotos
      }),
    [activeSummary?.photoCount, planEntitlements.maxProgressPhotos]
  );

  const captureBlockedReason =
    activeProject && !captureLimitState.allowed && captureLimitState.limit
      ? `${planEntitlements.label} 플랜은 프로젝트당 ${captureLimitState.limit}장까지 기록할 수 있습니다.`
      : null;

  useEffect(() => {
    if (!isScreenFocused || selectionStatus !== "ready" || !activeProject) {
      clearBodyFrameCameraSession();
      return;
    }

    setBodyFrameCameraSession({
      projectId: activeProject.id,
      sequence: nextProjectSequence,
      automaticReferenceUri,
      poseAlignmentEnabled,
      projectPhotoCount: activeSummary?.photoCount ?? 0,
      maxProgressPhotos: planEntitlements.maxProgressPhotos,
      captureBlockedReason
    });
  }, [
    activeProject,
    isScreenFocused,
    selectionStatus,
    activeSummary?.photoCount,
    automaticReferenceUri,
    poseAlignmentEnabled,
    captureBlockedReason,
    nextProjectSequence,
    planEntitlements.maxProgressPhotos
  ]);

  const handleCapturedPhotoSaved = useCallback((photo: PhotoItem) => {
    const isCurrentProject = () => {
      const current = getBodyFrameCameraSessionSnapshot();
      return Boolean(photo.projectId) && current.projectId === photo.projectId &&
        current.projectRevision === session.projectRevision;
    };
    if (photo.projectId && isCurrentProject()) {
      latestSavedPhotoId.current = photo.id;
      setReviewId(null);
      setSaveMessage(`${photo.sequence ?? 1}번째 사진을 저장했습니다.`);
      setMeasurementPromptPhotoId(null);
      void reloadProjectState(photo.projectId);
    }
    // A delayed save can finish after navigation. Queue it for its own project.
    void capturePromptQueueRef.current?.enqueue(photo).then(() => {
      if (isCurrentProject() && latestSavedPhotoId.current === photo.id) {
        setReviewId(photo.id);
      }
    }).catch(() => {
      if (isCurrentProject() && latestSavedPhotoId.current === photo.id) {
        setSaveMessage("사진은 저장했습니다. 수치 정보는 사진 상세에서 입력할 수 있습니다.");
      }
    });
  }, [reloadProjectState, session.projectRevision]);

  const dismissCapturePrompt = useCallback((photoId: string) => {
    capturePromptQueueRef.current?.dismiss(photoId);
  }, []);

  const activeCapturePrompt = captureTargetReady
    ? getProjectCapturePrompt(capturePrompts, activeProjectId)
    : null;

  useEffect(() => {
    if (!saveMessage) {
      return;
    }

    const timeout = setTimeout(() => {
      setSaveMessage(null);
      setMeasurementPromptPhotoId(null);
    }, 4200);

    return () => clearTimeout(timeout);
  }, [saveMessage]);

  // Wait for queued photos, any opted-in editor, and the persisted project snapshot.
  const openSavedReview = useCallback(() => {
    if (!captureTargetReady || !activeProjectId || !reviewId ||
        activeCapturePrompt || projectSheetOpen || session.pendingSaveCount > 0 ||
        latestSavedPhotoId.current !== reviewId ||
        getBodyFrameCameraSessionSnapshot().projectId !== activeProjectId) return;
    const result = getJournalReview(photos, activeProjectId, reviewId);
    if (!result) return;
    latestSavedPhotoId.current = null;
    setReviewId(null);
    setSaveMessage(null);
    if (result === "first") {
      setFirstRecord(photos.find(photo => photo.id === reviewId && photo.projectId === activeProjectId) ?? null);
    } else {
      router.push({
        pathname: "/project/[id]/compare",
        params: { id: activeProjectId, capturedId: reviewId }
      });
    }
  }, [activeCapturePrompt, activeProjectId, captureTargetReady, photos, projectSheetOpen, reviewId, session.pendingSaveCount]);

  const handleSelectProject = useCallback(
    async (project: BodyProject) => {
      if (session.pendingSaveCount > 0 || project.archived) return;
      const version = ++selectionVersion.current;
      setSelectionStatus("loading");
      try {
        const selectedId = await setLastActiveProjectId(project.id);
        if (version !== selectionVersion.current) return;
        if (selectedId !== project.id) throw new Error("프로젝트 선택 실패");
        setActiveProjectId(selectedId);
        setSelectionStatus("ready");
      } catch {
        if (version !== selectionVersion.current) return;
        setActiveProjectId(null);
        setSelectionStatus("error");
      }
    },
    [session.pendingSaveCount]
  );

  const createAndSelectProject = useCallback(
    async ({
      name,
      targetPhotoCount,
      referenceMode,
      saveMode
    }: CreateProjectInput) => {
      const activeProjectCount = projects.filter(
        (project) => !project.archived
      ).length;
      const projectLimitState = getBodyFrameProjectCreationLimitState({
        activeProjectCount,
        maxProjectCount: planEntitlements.maxProjectCount
      });
      if (!projectLimitState.allowed) {
        throw new Error(
          `현재 플랜에서는 프로젝트를 최대 ${projectLimitState.limit ?? activeProjectCount}개까지 만들 수 있습니다.`
        );
      }

      const version = ++selectionVersion.current;
      const project = await createBodyProject({
        name,
        targetPhotoCount,
        referenceMode,
        saveMode
      });
      await initializeNewBodyProjectMeasurements(project.id).catch(() => {
        Alert.alert("수치 입력 설정", "프로젝트는 생성됐지만 수치 기록 설정을 저장하지 못했어요. 프로젝트 설정에서 확인해 주세요.");
      });
      const storedPhotos = await getPhotos();
      const storedProjects = await getBodyProjects();
      if (version !== selectionVersion.current) return;
      setProjects(storedProjects);
      setPhotos(storedPhotos);
      if (await setLastActiveProjectId(project.id) !== project.id) {
        throw new Error("생성한 프로젝트를 다시 선택해 주세요.");
      }
      if (version !== selectionVersion.current) return;
      setActiveProjectId(project.id);
      setSelectionStatus("ready");
      return project.id;
    },
    [planEntitlements.maxProjectCount, projects]
  );

  const handleCreateProject = useCallback(async (input: CreateProjectInput) => {
    await createAndSelectProject(input);
  }, [createAndSelectProject]);

  const prepareJournal = useCallback(async (mode: "app_only" | "local_only") => {
    if (selectionStatus !== "ready" || session.pendingSaveCount) {
      throw new Error("프로젝트를 확인한 뒤 다시 시도해 주세요.");
    }
    // Also covers retrying after a previous selection or preference write failed.
    const existing = (await getBodyProjects()).find(project => !project.archived);
    if (existing) {
      await reloadProjectState(existing.id);
      throw new Error("기존 프로젝트가 있어요. 촬영할 프로젝트를 선택해 주세요.");
    }
    // Preserve the line guide chosen by returning users.
    if (!(await hasStoredAppSettings())) {
      await updateAppSettings({ defaultGuide: "person", guideVisible: true });
    }
    const id = await createAndSelectProject({ ...quickJournalProject, saveMode: mode });
    if (!id) throw new Error("생성한 프로젝트를 다시 선택해 주세요.");
    return id;
  }, [createAndSelectProject, reloadProjectState, selectionStatus, session.pendingSaveCount]);

  const handleChangeReferenceMode = useCallback(async (projectId: string, referenceMode: ReferencePhotoMode) => {
    if (activeProject?.id !== projectId) throw new Error("선택한 프로젝트가 변경되었습니다. 다시 시도해주세요.");
    const updatedProject = await updateBodyProject(projectId, { referenceMode });
    if (!updatedProject) throw new Error("프로젝트를 찾을 수 없습니다.");
    setProjects((current) => current.map((project) => project.id === projectId ? updatedProject : project));
  }, [activeProject?.id]);

  const handleChangeProjectSaveMode = useCallback(async (projectId: string, mode: ProjectSaveMode) => {
    if (!activeProject || activeProject.id !== projectId ||
        session.pendingSaveCount > 0 ||
        getBodyFrameCameraSessionSnapshot().projectId !== projectId) {
      throw new Error("프로젝트가 변경되거나 사진 저장 중입니다. 다시 시도해 주세요.");
    }
    if (isProjectCloudSaveMode(mode)) {
      if (!user || !planEntitlements.canBackupToCloud) {
        openPlans("backup", "Pro");
        return;
      }
      const eligibleIds = await getSelectedCloudBackupProjectIds(
        user, planEntitlements.maxCloudBackupProjects
      );
      if (!eligibleIds.has(projectId)) {
        Alert.alert(
          "백업 프로젝트 선택 필요",
          "먼저 계정 화면에서 이 프로젝트를 클라우드 백업 프로젝트로 선택해 주세요.",
          [
            { text: "취소", style: "cancel" },
            { text: "계정으로 이동", onPress: () => router.push("/account") }
          ]
        );
        return;
      }
    }
    if (getBodyFrameCameraSessionSnapshot().projectId !== projectId) {
      throw new Error("촬영 프로젝트가 변경되었습니다.");
    }
    const updated = await updateBodyProject(projectId, { saveMode: mode });
    if (!updated) throw new Error("프로젝트를 찾지 못했습니다.");
    setProjects((current) => current.map((item) => item.id === projectId ? updated : item));
    if (isProjectCloudSaveMode(mode) && mode !== activeProject.saveMode) {
      await enqueueProjectCloudSync({ projectId, kind: "initial" }).catch(() => undefined);
    }
  }, [
    activeProject, planEntitlements.canBackupToCloud,
    planEntitlements.maxCloudBackupProjects, session.pendingSaveCount, user
  ]);

  const selectionHint = selectionStatus === "error"
    ? "촬영할 프로젝트를 다시 선택해 주세요."
    : selectionStatus === "loading" ? "촬영할 프로젝트를 확인하고 있어요." : null;
  const firstPhotoHint = selectionHint ?? captureBlockedReason ?? (
    activeProject && activeSummary?.photoCount === 0
      ? "첫 사진을 찍어 기준을 만들어주세요."
      : activeProject
        ? `프로젝트 ${nextProjectSequence}번째 사진`
        : "프로젝트를 먼저 만들어주세요."
  );

  return (
    <View style={styles.screen}>
      <CameraScreen
        captureTargetReady={captureTargetReady}
        projectReferenceMode={activeProject?.referenceMode}
        onProjectReferenceModeChange={activeProject ? handleChangeReferenceMode : undefined}
        projectSaveMode={activeProject?.saveMode ?? null}
        projectCloudResumeMode={activeProject?.cloudResumeMode}
        onProjectSaveModeChange={activeProject ? handleChangeProjectSaveMode : undefined}
        onPhotoSaved={handleCapturedPhotoSaved}
        onReviewReady={reviewId ? openSavedReview : undefined}
        reviewingFirst={!!firstRecord}
        prepareJournal={quickStartAvailable ? prepareJournal : undefined}
        checkingJournal={selectionStatus === "loading"}
        externalModalOpen={projectSheetOpen || Boolean(isScreenFocused && (activeCapturePrompt || firstRecord))}
        headerCenter={
          <BodyFrameProjectSwitcher
            compact
            onSheetVisibilityChange={setProjectSheetOpen}
            projects={projects}
            photos={photos}
            activeProject={activeProject}
            disabled={session.pendingSaveCount > 0 || selectionStatus === "loading"}
            maxProgressPhotos={planEntitlements.maxProgressPhotos}
            maxProjectCount={planEntitlements.maxProjectCount}
            upgradePlanLabel={upgradePlanLabel}
            onSelectProject={handleSelectProject}
            onCreateProject={handleCreateProject}
            onUpgrade={() => openPlans("camera", upgradePlanLabel)}
            onManageProjects={() => router.push("/studio")}
          />
        }
        footerStatus={
          saveMessage && selectionStatus === "ready" ? (
            <View style={styles.captureStatusRow} accessibilityLiveRegion="polite">
              <Text style={styles.captureSavedText} numberOfLines={2}>
                {saveMessage}
              </Text>
              {measurementPromptPhotoId ? (
                <Pressable
                  accessibilityRole="button"
                  style={styles.captureStatusAction}
                  onPress={() => {
                    dismissCapturePrompt(measurementPromptPhotoId);
                    router.push({
                      pathname: "/photo/[id]",
                      params: { id: measurementPromptPhotoId, measurement: "1" }
                    });
                  }}
                >
                  <Text style={styles.captureStatusActionText}>수치 기록</Text>
                </Pressable>
              ) : null}
            </View>
          ) : selectionHint || captureBlockedReason || !activeProject ? (
            <View style={styles.captureStatusRow}>
              <Text style={styles.captureStatusText} numberOfLines={2}>
                {firstPhotoHint}
              </Text>
              {captureBlockedReason && upgradePlanLabel ? (
                <Pressable
                  accessibilityRole="button"
                  style={styles.captureStatusAction}
                  onPress={() => openPlans("camera", upgradePlanLabel)}
                >
                  <Text style={styles.captureStatusActionText}>
                    플랜 보기 · {upgradePlanLabel}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null
        }
      />
      {firstRecord && isScreenFocused && firstRecord.projectId === activeProjectId ? (
        <FirstRecord photo={firstRecord} onClose={() => setFirstRecord(null)} />
      ) : null}
      {activeCapturePrompt ? (
        <BodyMeasurementEditorSheet
          key={activeCapturePrompt.photo.id}
          visible={isScreenFocused}
          projectId={activeCapturePrompt.photo.projectId ?? ""}
          photoId={activeCapturePrompt.photo.id}
          sequence={activeCapturePrompt.photo.sequence}
          recordedAt={activeCapturePrompt.photo.createdAt}
          settings={activeCapturePrompt.settings}
          entry={activeCapturePrompt.entry}
          capturePhoto={{
            uri: activeCapturePrompt.photo.previewUri ?? activeCapturePrompt.photo.uri,
            projectName: activeCapturePrompt.projectName,
            sequence: activeCapturePrompt.photo.sequence
          }}
          onClose={() => dismissCapturePrompt(activeCapturePrompt.photo.id)}
          onSaved={() => {
            if (getBodyFrameCameraSessionSnapshot().projectId === activeCapturePrompt.photo.projectId) {
              setSaveMessage("사진과 수치 기록을 저장했습니다.");
            }
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: bodyFrameDarkColors.background
  },
  captureStatusRow: {
    width: "100%",
    minHeight: 24,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 6
  },
  captureStatusText: {
    flexShrink: 1,
    color: "#D5D9DE",
    fontSize: bodyFrameTypography.caption,
    lineHeight: 18,
    textAlign: "center"
  },
  captureSavedText: {
    flexShrink: 1,
    color: bodyFrameDarkColors.text,
    fontSize: bodyFrameTypography.caption,
    lineHeight: 18,
    fontWeight: "600",
    textAlign: "center"
  },
  captureStatusAction: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
    borderWidth: bodyFrameDesign.borderWidth,
    borderColor: bodyFrameDarkColors.controlBorder,
    borderRadius: bodyFrameDesign.buttonRadius,
    backgroundColor: bodyFrameDarkColors.surface
  },
  captureStatusActionText: {
    color: bodyFrameDarkColors.text,
    fontSize: bodyFrameTypography.caption,
    fontWeight: "600"
  }
});
