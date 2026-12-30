import { recordFilters, visibleProjectCards, type RecordFilter, type RecordSort } from "@/lib/body-frame-record-list";
import { openPlans } from "@/lib/plan-navigation";
import { AppText as Text } from "@/components/app-text";
import { Feather } from "@expo/vector-icons";
import { Image } from "@/components/private-media-image";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppGuideOverlay } from "@/components/app-guide-overlay";
import { bodyFrameDesign, bodyFrameTypography } from "@/constants/app-theme";
import { BodyFrameProjectSwitcher } from "@/features/camera/BodyFrameProjectSwitcher";
import { RecordPhotoJournal, RecordProjectPicker, type JournalAction } from "@/features/records/RecordPhotoJournal";
import { useAuth } from "@/lib/auth-context";
import {
  getBodyProjectPhotos,
  getBodyProjectProgressSummary,
  selectActiveBodyProject
} from "@/lib/body-frame-camera-project";
import {
  getBodyFrameProjectCreationLimitState,
  getBodyFrameUpgradeLabel
} from "@/lib/body-frame-plan-limits";
import {
  archiveBodyProject,
  createBodyProject,
  getBodyProjectById,
  getBodyProjects
} from "@/lib/body-project-library";
import { permanentlyDeleteArchivedProject } from "@/lib/body-project-deletion";
import { getUserFacingErrorMessage } from "@/lib/user-facing-error";
import { getLastActiveProjectId, setLastActiveProjectId } from "@/lib/body-project-preferences";
import { quickJournalProject } from "@/lib/quick-journal";
import { getPhotos } from "@/lib/photo-library";
import { initializeNewBodyProjectMeasurements } from "@/lib/body-measurement-library";
import { getPlanEntitlements } from "@/lib/plan-entitlements";
import { useAppAppearance } from "@/lib/app-appearance";
import type { BodyProject } from "@/types/body-project";
import type { PhotoItem } from "@/types/photo";

const getProjectCover = (project: BodyProject, photos: PhotoItem[]) => {
  const projectPhotos = getBodyProjectPhotos(photos, project.id);
  if (project.coverPhotoId) {
    const explicit = projectPhotos.find((photo) => photo.id === project.coverPhotoId);
    if (explicit) return explicit;
  }

  return [...projectPhotos].sort((first, second) => {
    const firstSequence = first.sequence ?? 0;
    const secondSequence = second.sequence ?? 0;
    if (firstSequence !== secondSequence) {
      return secondSequence - firstSequence;
    }
    return new Date(second.createdAt).getTime() - new Date(first.createdAt).getTime();
  })[0] ?? null;
};

const formatDuration = (seconds: number) =>
  seconds < 60
    ? `${seconds.toFixed(1)}초`
    : `${Math.floor(seconds / 60)}분 ${Math.round(seconds % 60)}초`;

const formatProjectDate = (createdAt: string) => {
  const date = new Date(createdAt);
  return Number.isFinite(date.getTime())
    ? `${date.getFullYear()}. ${date.getMonth() + 1}. ${date.getDate()}.`
    : "";
};

type CreateProjectInput = Pick<BodyProject, "name" | "targetPhotoCount" | "referenceMode" | "saveMode">;
type ProjectTarget = Exclude<JournalAction, "capture"> | "select";
type QuickStart = { version: number; activate: (project: BodyProject) => Promise<void> };

export default function BodyFrameRecordsScreen() {
  const insets = useSafeAreaInsets();
  const { width: windowWidth, fontScale: systemFontScale } = useWindowDimensions();
  const { palette, fontSizeScale } = useAppAppearance();
  const fontScale = systemFontScale * fontSizeScale;
  const outerWidth = Math.min(windowWidth, bodyFrameDesign.contentMaxWidth);
  const contentWidth = Math.min(bodyFrameDesign.gridMaxWidth, outerWidth - bodyFrameDesign.horizontalPadding * 2);
  const { isLoggedIn, subscription } = useAuth();
  const planEntitlements = useMemo(
    () => getPlanEntitlements({ isLoggedIn, subscription }),
    [isLoggedIn, subscription]
  );
  const upgradePlanLabel = getBodyFrameUpgradeLabel(planEntitlements.tier);
  const [projects, setProjects] = useState<BodyProject[]>([]);
  const [archivedProjects, setArchivedProjects] = useState<BodyProject[]>([]);
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [creatingFirstProject, setCreatingFirstProject] = useState(false);
  const [viewportHeight, setViewportHeight] = useState(0);
  const activeProject = selectActiveBodyProject(projects, activeId);
  const [filter, setFilter] = useState<RecordFilter>("all");
  const [sort, setSort] = useState<RecordSort>("recent");
  const [loadError, setLoadError] = useState(false);
  const stacked = contentWidth < 400 || fontScale >= 1.3;
  const [loading, setLoading] = useState(true);
  const projectActivationInFlight = useRef(false);
  const focusVersion = useRef(0);
  const reloadVersion = useRef(0);
  const navigationPending = useRef(false);
  const [openingProjectId, setOpeningProjectId] = useState<string | null>(null);
  const [restoringProjectId, setRestoringProjectId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const request = ++reloadVersion.current;
    setLoading(true);
    try {
      const [storedProjects, storedPhotos, lastActiveId] = await Promise.all([
        getBodyProjects(),
        getPhotos(),
        getLastActiveProjectId().catch(() => null)
      ]);
      if (request !== reloadVersion.current) return;
      setActiveId(lastActiveId);
      setProjects(storedProjects.filter((project) => !project.archived));
      setArchivedProjects(storedProjects.filter((project) => project.archived));
      setPhotos(storedPhotos);
      setLoadError(false);
    } catch {
      if (request === reloadVersion.current) setLoadError(true);
    } finally {
      if (request === reloadVersion.current) setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void reload();
      return () => {
        focusVersion.current += 1;
        reloadVersion.current += 1;
        if (navigationPending.current) {
          navigationPending.current = false;
          projectActivationInFlight.current = false;
          setOpeningProjectId(null);
        }
      };
    }, [reload])
  );

  const cards = useMemo(
    () =>
      projects.map((project) => ({
        project,
        summary: getBodyProjectProgressSummary(photos, project),
        cover: getProjectCover(project, photos)
      })),
    [photos, projects]
  );

  const visibleCards = useMemo(() => visibleProjectCards(cards, filter, sort), [cards, filter, sort]);

  const wideTitle = visibleCards.some(({ project }) => project.name.length > 16);
  const projectColumnCount = fontScale >= 1.3 || wideTitle ? 1 : contentWidth >= 560 ? 2 : 1;
  const projectCardWidth = Math.max(
    0,
    (contentWidth - 12 * (projectColumnCount - 1)) / projectColumnCount
  );
  const highlightColor = palette.text;
  const coverWidth = fontScale >= 1.3
    ? Math.min(120, Math.max(100, Math.round(projectCardWidth * 0.32)))
    : Math.min(144, Math.max(116, Math.round(projectCardWidth * 0.40)));

  const startCapture = async (project: BodyProject): Promise<void> => {
    if (project.archived || projectActivationInFlight.current) return;
    const version = focusVersion.current;
    projectActivationInFlight.current = true;
    setOpeningProjectId(project.id);
    try {
      const stored = await getBodyProjectById(project.id);
      if (focusVersion.current !== version) return;
      if (!stored || stored.archived || stored.id !== project.id ||
          await setLastActiveProjectId(project.id) !== project.id) {
        throw new Error("프로젝트 선택 실패");
      }
      if (focusVersion.current === version) {
        navigationPending.current = true;
        router.push({ pathname: "/camera", params: { captureProjectId: project.id } });
      }
    } catch {
      navigationPending.current = false;
      if (focusVersion.current === version) {
        Alert.alert("촬영", "프로젝트를 선택하지 못했어요. 다시 시도해 주세요.");
      }
    } finally {
      if (!navigationPending.current) {
        projectActivationInFlight.current = false;
        setOpeningProjectId(null);
      }
    }
  };

  const openProject = useCallback(async (project: BodyProject, target: ProjectTarget = "detail") => {
    if (projectActivationInFlight.current || (project.archived && target !== "detail")) return;
    const version = focusVersion.current;
    projectActivationInFlight.current = true;
    setOpeningProjectId(project.id);
    try {
      if (!project.archived) {
        const stored = await getBodyProjectById(project.id);
        if (focusVersion.current !== version) return;
        if (!stored || stored.archived || stored.id !== project.id ||
            await setLastActiveProjectId(project.id) !== project.id) {
          throw new Error("프로젝트 선택 실패");
        }
        if (focusVersion.current !== version) return;
        setActiveId(project.id);
      }
      if (target === "select") return;
      navigationPending.current = true;
      if (target === "import") {
        router.push({ pathname: "/project/[id]", params: { id: project.id, importPhotos: "1" } });
      } else if (target === "compare") {
        router.push({ pathname: "/project/[id]/compare", params: { id: project.id } });
      } else if (typeof target === "object") {
        router.push({ pathname: "/photo/[id]", params: { id: target.photoId } });
      } else {
        router.push({ pathname: "/project/[id]", params: { id: project.id } });
      }
    } catch {
      navigationPending.current = false;
      if (focusVersion.current === version) {
        Alert.alert("기록", "프로젝트를 열지 못했어요. 다시 시도해 주세요.");
      }
    } finally {
      if (!navigationPending.current) {
        projectActivationInFlight.current = false;
        setOpeningProjectId(null);
      }
    }
  }, []);

  const restoreProject = useCallback(
    async (project: BodyProject) => {
      if (projectActivationInFlight.current) return;
      projectActivationInFlight.current = true;
      setRestoringProjectId(project.id);
      try {
        const storedProjects = await getBodyProjects();
        const activeProjectCount = storedProjects.filter((item) => !item.archived).length;
        const projectLimitState = getBodyFrameProjectCreationLimitState({
          activeProjectCount,
          maxProjectCount: planEntitlements.maxProjectCount
        });
        if (!projectLimitState.allowed) {
          Alert.alert(
            "프로젝트 복원 한도",
            `현재 플랜에서는 활성 프로젝트를 최대 ${projectLimitState.limit ?? activeProjectCount}개까지 사용할 수 있습니다. 다른 프로젝트를 보관한 후 다시 복원해 주세요.`
          );
          return;
        }
        await archiveBodyProject(project.id, false);
        await setLastActiveProjectId(project.id);
        await reload();
      } catch {
        Alert.alert("프로젝트 복원 실패", "프로젝트를 복원하지 못했습니다. 다시 시도해 주세요.");
      } finally {
        projectActivationInFlight.current = false;
        setRestoringProjectId(null);
      }
    },
    [planEntitlements.maxProjectCount, reload]
  );

  const [deletingProjectId, setDeletingProjectId] = useState<string | null>(null);
  const confirmDeleteProject = (project: BodyProject) => {
    Alert.alert(
      "보관된 프로젝트를 영구 삭제할까요?",
      `"${project.name}"의 프로젝트 기록, 사진, 수치와 연결 영상이 삭제됩니다.${isLoggedIn ? " 계정에 백업된 프로젝트도 삭제를 요청합니다." : ""} 기기 앨범으로 내보낸 파일은 유지됩니다.`,
      [
        { text: "취소", style: "cancel" },
        {
          text: "영구 삭제",
          style: "destructive",
          onPress: () => void (async () => {
            if (projectActivationInFlight.current) return;
            projectActivationInFlight.current = true;
            setDeletingProjectId(project.id);
            try {
              await permanentlyDeleteArchivedProject(project.id, isLoggedIn);
              await reload();
              if (isLoggedIn) Alert.alert("기기에서 프로젝트를 삭제했습니다", "계정 백업 삭제를 대기열에 등록했습니다.");
            } catch (error) {
              Alert.alert("프로젝트 삭제 실패", getUserFacingErrorMessage(error, "잠시 후 다시 시도해 주세요."));
            } finally {
              projectActivationInFlight.current = false;
              setDeletingProjectId(null);
            }
          })()
        }
      ]
    );
  };

  const handleCreateProject = useCallback(
    async (input: CreateProjectInput, quickStart?: QuickStart) => {
      if (projectActivationInFlight.current) {
        throw new Error("프로젝트 작업이 진행 중입니다. 잠시 후 다시 시도해 주세요.");
      }
      projectActivationInFlight.current = true;
      let project: BodyProject;
      try {
        const storedProjects = await getBodyProjects();
        if (quickStart && quickStart.version !== focusVersion.current) return;
        const activeProjectCount = storedProjects.filter((project) => !project.archived).length;
        if (quickStart && activeProjectCount > 0) {
          await reload();
          throw new Error("진행 중인 프로젝트가 있어요. 기록할 프로젝트를 선택해 주세요.");
        }
        const projectLimitState = getBodyFrameProjectCreationLimitState({
          activeProjectCount,
          maxProjectCount: planEntitlements.maxProjectCount
        });

        if (!projectLimitState.allowed) {
          throw new Error(
            `현재 플랜에서는 프로젝트를 최대 ${projectLimitState.limit ?? activeProjectCount}개까지 만들 수 있습니다.`
          );
        }

        project = await createBodyProject(input);
        await initializeNewBodyProjectMeasurements(project.id).catch(() => {
          Alert.alert("수치 기록 설정", "프로젝트를 만들었지만 수치 기록 설정을 저장하지 못했어요. 프로젝트 설정에서 확인해 주세요.");
        });
        if (!quickStart) await setLastActiveProjectId(project.id);
        await reload();
      } finally {
        projectActivationInFlight.current = false;
      }
      // Transfer the lock synchronously to the existing capture or import handler.
      if (quickStart && quickStart.version === focusVersion.current) await quickStart.activate(project);
    },
    [planEntitlements.maxProjectCount, reload]
  );

  const onJournalAction = async (action: JournalAction) => {
    if (projectActivationInFlight.current) return;
    const activate = (project: BodyProject) =>
      action === "capture" ? startCapture(project) : openProject(project, action);
    if (activeProject) return activate(activeProject);
    if (action !== "capture" && action !== "import") return;

    const version = focusVersion.current;
    setCreatingFirstProject(true);
    try {
      await handleCreateProject(quickJournalProject, { version, activate });
    } catch (error) {
      if (version === focusVersion.current) {
        Alert.alert("첫 기록", getUserFacingErrorMessage(error, "프로젝트를 만들지 못했어요. 다시 시도해 주세요."));
      }
    } finally {
      setCreatingFirstProject(false);
    }
  };

  const projectBusy = creatingFirstProject || openingProjectId !== null ||
    restoringProjectId !== null || deletingProjectId !== null;

  if (loadError && !loading) {
    return (
      <View style={[styles.centered, { backgroundColor: palette.background }]}>
        <Text accessibilityRole="alert" style={[styles.emptyDetail, { color: palette.text }]}>
          프로젝트 기록을 불러오지 못했습니다.
        </Text>
        <Pressable accessibilityRole="button" style={styles.filterButton} onPress={() => void reload()}>
          <Text style={{ color: palette.text }}>다시 시도</Text>
        </Pressable>
      </View>
    );
  }
  if (loading) {
    return (
      <View style={[styles.centered, { backgroundColor: palette.background }]}>
        <ActivityIndicator color={palette.text} />
        <Text style={[styles.emptyDetail, { color: palette.muted }]}>
          프로젝트 기록을 불러오는 중입니다.
        </Text>
      </View>
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: palette.background }]}>
      <ScrollView
        style={{ marginTop: insets.top }}
        onLayout={event => setViewportHeight(event.nativeEvent.layout.height)}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: 6,
            paddingHorizontal: (outerWidth - contentWidth) / 2,
            paddingBottom: insets.bottom + 36
          }
        ]}
      >
        <View style={styles.header}>
          <Text
            accessibilityRole="header"
            accessibilityLabel={activeProject ? "기록" : "기록, 내 프로젝트"}
            style={[styles.pageTitle, { color: palette.text }]}
          >
            기록
          </Text>
          <View style={[styles.quickActions, fontScale >= 1.3 && styles.quickActionsLargeFont]}>
            <BodyFrameProjectSwitcher
              createOnly
              disabled={projectBusy}
              compact
              projects={projects}
              photos={photos}
              activeProject={null}
              maxProgressPhotos={planEntitlements.maxProgressPhotos}
              maxProjectCount={planEntitlements.maxProjectCount}
              upgradePlanLabel={upgradePlanLabel}
              onSelectProject={() => undefined}
              onCreateProject={handleCreateProject}
              onUpgrade={() => openPlans("records", upgradePlanLabel)}
            />
          </View>
        </View>

        {activeProject ? (
          <RecordProjectPicker
            activeProject={activeProject}
            projects={projects}
            disabled={projectBusy}
            onSelect={project => void openProject(project, "select")}
            onOpen={() => void openProject(activeProject)}
          />
        ) : null}

        <RecordPhotoJournal
          project={activeProject}
          photos={photos}
          width={contentWidth}
          viewportHeight={viewportHeight}
          fontScale={fontScale}
          disabled={projectBusy}
          onAction={onJournalAction}
        />

        <View style={[styles.projectsHeading, stacked && styles.headingStack]}>
          <View style={[styles.projectsHeadingIntro, stacked && styles.headingIntroStack]}>
            <View style={styles.projectsHeadingCopy}>
              <Text style={[styles.projectsTitle, { color: palette.text }]}>내 프로젝트</Text>
              <Text style={[styles.projectsCount, { color: palette.muted }]}>{cards.length}개</Text>
            </View>
            <Text style={[styles.projectsDescription, { color: palette.muted }]}>
              촬영한 사진으로 변화 과정을 기록하세요.
            </Text>
          </View>
        </View>

        {cards.length > 1 ? (
          <View style={styles.filters}>
            {recordFilters.map(({ id, label }) => (
              <Pressable
                key={id}
                accessibilityRole="button"
                accessibilityState={{ selected: filter === id }}
                style={[styles.filterButton, { backgroundColor: filter === id ? palette.text : palette.surface }]}
                onPress={() => setFilter(id)}
              >
                <Text style={[styles.filterText, { color: filter === id ? palette.inverse : palette.text }]}>
                  {label}
                </Text>
              </Pressable>
            ))}
            <Pressable
              accessibilityRole="button"
              accessibilityHint="최근 수정순과 이름순을 전환합니다."
              onPress={() => setSort(sort === "recent" ? "name" : "recent")}
              style={[styles.filterButton, styles.sortButton]}
            >
              <Feather name="repeat" size={15} color={palette.text} />
              <Text style={[styles.filterText, { color: palette.text }]}>
                {sort === "recent" ? "최근 수정순" : "이름순"}
              </Text>
            </Pressable>
          </View>
        ) : null}
        {cards.length === 0 ? (
          <View
            style={[
              styles.emptyCard,
              {
                backgroundColor: palette.surface,
                borderColor: palette.line
              }
            ]}
          >
            <Feather name="folder" size={40} color={palette.muted} accessible={false} />
            <Text style={[styles.emptyTitle, { color: palette.text }]}>
              아직 프로젝트가 없습니다.
            </Text>
            <Text style={[styles.emptyDetail, { color: palette.muted }]}>
              새 프로젝트를 만든 후 같은 구도로 사진을 기록해 보세요.
            </Text>
          </View>
        ) : visibleCards.length === 0 ? (
          <View style={[styles.emptyCard, { borderColor: palette.line }]}>
            <Text accessibilityLiveRegion="polite" style={[styles.emptyDetail, { color: palette.text }]}>
              이 조건에 맞는 프로젝트가 없습니다.
            </Text>
            <Pressable accessibilityRole="button" style={styles.filterButton} onPress={() => setFilter("all")}>
              <Text style={{ color: palette.text }}>전체 보기</Text>
            </Pressable>
          </View>
        ) : (
          <View style={[styles.projectGrid, visibleCards.length === 1 && styles.centeredGrid]}>
            {visibleCards.map(({ project, summary, cover }) => {
              const progress = Math.min(
                1,
                summary.photoCount / Math.max(1, summary.targetPhotoCount)
              );
              const progressPercent = Math.round(progress * 100);

              return (
                <View
                  key={project.id}
                  style={[styles.projectCard, {
                    width: projectCardWidth, backgroundColor: palette.surface, borderColor: palette.line
                  }]}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${project.name} 프로젝트 열기`}
                    accessibilityHint={`기록 ${summary.photoCount}장, 목표 ${summary.targetPhotoCount}장, 진행률 ${progressPercent}%, 예상 영상 ${formatDuration(summary.durationSeconds)}입니다.`}
                    disabled={projectBusy}
                    onPress={() => void openProject(project)}
                    style={({ pressed }) => [styles.projectBody, pressed && { opacity: 0.82 }]}
                  >
                    <View
                      style={[
                        styles.coverFrame,
                        { width: coverWidth, backgroundColor: palette.surfaceStrong }
                      ]}
                    >
                      {cover ? (
                        <Image
                          source={{ uri: cover.previewUri ?? cover.uri }}
                          style={styles.coverImage}
                          contentFit="contain"
                          cachePolicy="memory-disk"
                        />
                      ) : (
                        <View style={styles.coverEmpty}>
                          <Feather name="image" size={32} color={palette.muted} accessible={false} />
                          <Text style={[styles.coverEmptyText, { color: palette.muted }]}>
                            첫 기록 전
                          </Text>
                        </View>
                      )}
                    </View>

                    <View style={styles.projectCopy}>
                      <View style={styles.projectNameRow}>
                        <Text numberOfLines={2} style={[styles.projectName, { color: palette.text }]}>
                          {project.name}
                        </Text>
                        <Feather name="chevron-right" size={16} color={palette.muted} />
                      </View>
                      <Text style={[styles.projectDate, { color: palette.muted }]}>
                        {formatProjectDate(project.createdAt)}
                      </Text>
                      <View style={styles.projectStatsRow}>
                        <Text style={[styles.projectMeta, { color: palette.muted }]}>
                          기록 {summary.photoCount} / {summary.targetPhotoCount}장
                        </Text>
                        <Text style={[styles.projectPercent, { color: palette.text }]}>
                          {progressPercent}%
                        </Text>
                      </View>
                      <View
                        accessible
                        accessibilityRole="progressbar"
                        accessibilityLabel={`${project.name} 기록 진행률`}
                        accessibilityValue={{ min: 0, max: 100, now: progressPercent }}
                        style={[
                          styles.progressTrack,
                          { backgroundColor: palette.surfaceStrong }
                        ]}
                      >
                        <View
                          style={[
                            styles.progressFill,
                            {
                              backgroundColor: highlightColor,
                               width: `${progressPercent}%`
                            }
                          ]}
                        />
                      </View>
                    </View>
                  </Pressable>
                  <View style={styles.cardActions}>
                    <Text style={[styles.projectDuration, { color: palette.muted }]}>
                      예상 영상 {formatDuration(summary.durationSeconds)}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${project.name} 프로젝트 촬영`}
                      accessibilityState={{ disabled: projectBusy, busy: openingProjectId === project.id }}
                      disabled={projectBusy}
                      onPress={() => void startCapture(project)}
                      style={({ pressed }) => [
                        styles.captureButton,
                        { borderColor: palette.controlBorder, opacity: pressed || projectBusy ? 0.65 : 1 }
                      ]}
                    >
                      <Feather name="camera" size={18} color={palette.text} />
                      <Text style={[styles.captureButtonText, { color: palette.text }]}>촬영</Text>
                    </Pressable>
                  </View>
                </View>
              );
            })}
          </View>
        )}

        {archivedProjects.length > 0 ? (
          <View style={styles.archivedSection}>
            <Text style={[styles.archivedTitle, { color: palette.text }]}>
              보관된 프로젝트
            </Text>
            <Text style={[styles.archivedDetail, { color: palette.muted }]}>
              보관한 프로젝트는 촬영 목록에서 숨겨집니다. 필요할 때 다시 복원할 수 있습니다.
            </Text>
            <View style={styles.archivedList}>
              {archivedProjects.map((project) => (
                <View
                  key={project.id}
                  style={[
                    styles.archivedRow,
                    {
                      borderColor: palette.line,
                      backgroundColor: palette.surface
                    }
                  ]}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${project.name} 보관 기록 열기`}
                    disabled={projectBusy}
                    onPress={() => void openProject(project)}
                    style={styles.archivedCopy}
                  >
                    <Text
                      numberOfLines={1}
                      style={[styles.archivedName, { color: palette.text }]}
                    >
                      {project.name}
                    </Text>
                    <Text style={[styles.archivedMeta, { color: palette.muted }]}>
                      목표 {project.targetPhotoCount}장 · 기준{" "}
                      {project.referenceMode === "first" ? "첫 사진" : "최근 사진"}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${project.name} 영구 삭제`}
                    style={[styles.restoreButton, { borderColor: palette.line }]}
                    disabled={projectBusy}
                    onPress={() => confirmDeleteProject(project)}
                  >
                    <Text style={[styles.restoreButtonText, { color: palette.text }]}>
                      {deletingProjectId === project.id ? "삭제 중" : "삭제"}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    style={[styles.restoreButton, { borderColor: palette.line }]}
                    disabled={projectBusy}
                    accessibilityState={{ disabled: projectBusy, busy: restoringProjectId === project.id }}
                    onPress={() => void restoreProject(project)}
                  >
                    <Text style={[styles.restoreButtonText, { color: palette.text }]}>
                      {restoringProjectId === project.id ? "복원 중" : "복원"}
                    </Text>
                  </Pressable>
                </View>
              ))}
            </View>
          </View>
        ) : null}

      </ScrollView>

      <AppGuideOverlay tabKey="studio" />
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
    gap: 10,
    paddingHorizontal: 24
  },
  header: {
    flexWrap: "wrap",
    marginBottom: 8,
    minHeight: bodyFrameDesign.primaryButtonHeight,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: bodyFrameDesign.controlGap
  },
  quickActions: {
    width: 184,
    maxWidth: "100%",
    minHeight: bodyFrameDesign.primaryButtonHeight,
    flexDirection: "row",
    alignItems: "stretch",
    gap: 8
  },
  quickActionsLargeFont: {
    width: 232
  },
  pageTitle: {
    fontSize: bodyFrameTypography.pageTitle,
    fontWeight: "600"
  },
  pageDetail: {
    fontSize: bodyFrameTypography.body,
    lineHeight: 20
  },
  cardActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    alignItems: "center",
    justifyContent: "space-between",
    padding: 10
  },
  captureButton: {
    flexDirection: "row",
    paddingHorizontal: 14,
    gap: 6,
    borderWidth: bodyFrameDesign.borderWidth,
    minHeight: bodyFrameDesign.primaryButtonHeight,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: bodyFrameDesign.buttonRadius
  },
  captureButtonText: {
    fontSize: bodyFrameTypography.button,
    fontWeight: "600"
  },
  projectsHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 12
  },
  headingStack: { flexDirection: "column", alignItems: "stretch", flexWrap: "nowrap" },
  headingIntroStack: { flex: 0, width: "100%" },
  filters: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4, marginBottom: 10 },
  filterButton: {
    minWidth: 48, minHeight: 48, flexDirection: "row", alignItems: "center",
    justifyContent: "center", paddingHorizontal: 8, gap: 5
  },
  sortButton: { marginLeft: "auto" },
  filterText: { fontSize: bodyFrameTypography.caption, fontWeight: "500" },
  projectsHeadingIntro: {
    flex: 1,
    minWidth: 0,
    gap: 4
  },
  projectsDescription: {
    fontSize: bodyFrameTypography.caption,
    lineHeight: 17
  },
  projectsHeadingCopy: {
    flexDirection: "row",
    alignItems: "baseline",
    flexWrap: "wrap",
    gap: 8
  },
  projectsTitle: {
    fontSize: bodyFrameTypography.sectionTitle,
    fontWeight: "600"
  },
  projectsCount: {
    fontSize: bodyFrameTypography.caption,
    fontVariant: ["tabular-nums"]
  },
  projectGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-start",
    justifyContent: "flex-start",
    gap: 12
  },
  centeredGrid: { justifyContent: "center" },
  projectBody: {
    minHeight: 154,
    flexDirection: "row",
    alignItems: "center"
  },
  projectCard: {
    overflow: "hidden",
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius
  },
  coverFrame: {
    width: "100%",
    aspectRatio: 3 / 4,
    overflow: "hidden"
  },
  coverImage: {
    width: "100%",
    height: "100%"
  },
  coverEmpty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 8
  },
  coverEmptyText: {
    fontSize: bodyFrameTypography.caption,
    textAlign: "center"
  },
  projectCopy: {
    flex: 1,
    minWidth: 0,
    gap: 6,
    padding: 12,
    justifyContent: "space-between"
  },
  projectNameRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6
  },
  projectName: {
    flex: 1,
    fontSize: bodyFrameTypography.sectionTitle,
    lineHeight: 24,
    fontWeight: "700"
  },
  projectDate: {
    fontSize: bodyFrameTypography.caption,
    lineHeight: 16
  },
  projectStatsRow: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8
  },
  projectMeta: {
    flexShrink: 1,
    fontSize: bodyFrameTypography.body,
    fontWeight: "600",
    lineHeight: 20
  },
  projectPercent: {
    fontSize: bodyFrameTypography.body,
    fontWeight: "700",
    fontVariant: ["tabular-nums"]
  },
  projectDuration: {
    flexShrink: 1,
    fontSize: bodyFrameTypography.caption,
    lineHeight: 17
  },
  progressTrack: {
    height: 6,
    overflow: "hidden",
    borderRadius: 2
  },
  progressFill: {
    height: "100%",
    borderRadius: 2
  },
  archivedSection: {
    gap: 8,
    marginTop: 28
  },
  archivedTitle: {
    fontSize: bodyFrameTypography.sectionTitle,
    fontWeight: "600"
  },
  archivedDetail: {
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 4
  },
  archivedList: {
    gap: 8
  },
  archivedRow: {
    minHeight: Math.max(64, bodyFrameDesign.minTouchSize),
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius
  },
  archivedCopy: {
    flex: 1,
    gap: 3
  },
  archivedName: {
    fontSize: 14,
    fontWeight: "600"
  },
  archivedMeta: {
    fontSize: 12,
    lineHeight: 17
  },
  restoreButton: {
    minWidth: 58,
    minHeight: bodyFrameDesign.minTouchSize,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 10,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  restoreButtonText: {
    fontSize: 13,
    fontWeight: "600"
  },
  emptyCard: {
    gap: 12,
    padding: 18,
    borderWidth: 1,
    borderRadius: 8
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: "600"
  },
  emptyDetail: {
    fontSize: 14,
    lineHeight: 20
  },
  primaryButton: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    marginTop: 4
  },
  primaryButtonText: {
    fontSize: bodyFrameTypography.button,
    fontWeight: "600"
  },
});
