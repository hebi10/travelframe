import { openPlans } from "@/lib/plan-navigation";
import { AppText as Text } from "@/components/app-text";
import { Feather } from "@expo/vector-icons";
import { Image } from "@/components/private-media-image";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  View
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { bodyFrameDesign, bodyFrameTypography, getBodyFrameControlColors } from "@/constants/app-theme";
import {
  getBodyProjectPhotos,
  getBodyProjectProgressSummary,
  selectActiveBodyProject
} from "@/lib/body-frame-camera-project";
import { getLastActiveProjectId, setLastActiveProjectId } from "@/lib/body-project-preferences";
import { getBodyProjects } from "@/lib/body-project-library";
import { useAppAppearance } from "@/lib/app-appearance";
import { useAuth } from "@/lib/auth-context";
import { getPhotos } from "@/lib/photo-library";
import { getPlanEntitlements } from "@/lib/plan-entitlements";
import {
  getGuestWeeklyVideoExportUsage,
  type WeeklyVideoExportUsage
} from "@/lib/video-export-quota";
import { getMadeVideos } from "@/lib/video-library";
import { formatBodyFrameVideoDuration as formatDuration } from "@/lib/body-frame-video";
import type { BodyProject } from "@/types/body-project";
import type { PhotoItem } from "@/types/photo";
import type { MadeVideoItem } from "@/types/video";

const formatDate = (value: string) =>
  new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date(value));

const getProjectCover = (project: BodyProject, photos: PhotoItem[]) => {
  const projectPhotos = getBodyProjectPhotos(photos, project.id);
  return projectPhotos.find(photo => photo.id === project.coverPhotoId) ??
    projectPhotos.sort((a, b) =>
      (b.sequence ?? 0) - (a.sequence ?? 0) ||
      new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    )[0] ?? null;
};

export default function BodyFrameVideoHomeScreen() {
  const insets = useSafeAreaInsets();
  const { palette } = useAppAppearance();
  const { primaryBackground: primaryColor, primaryText: primaryTextColor } =
    getBodyFrameControlColors(palette);
  const { isLoggedIn, subscription } = useAuth();
  const planEntitlements = useMemo(
    () => getPlanEntitlements({ isLoggedIn, subscription }),
    [isLoggedIn, subscription]
  );
  const [projects, setProjects] = useState<BodyProject[]>([]);
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [videos, setVideos] = useState<MadeVideoItem[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [guestUsage, setGuestUsage] = useState<WeeklyVideoExportUsage | null>(null);
  const loadRequest = useRef(0);
  const videoRequest = useRef<symbol | null>(null);
  const [openingVideo, setOpeningVideo] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const request = ++loadRequest.current;
    setLoadFailed(false);
    setLoading(true);
    setMessage(null);
    try {
      const [storedProjects, storedPhotos, storedVideos, lastActiveProjectId, nextGuestUsage] =
        await Promise.all([
          getBodyProjects(),
          getPhotos(),
          getMadeVideos(),
          getLastActiveProjectId(),
          isLoggedIn
            ? Promise.resolve(null)
            : getGuestWeeklyVideoExportUsage(planEntitlements.weeklyVideoExportLimit).catch(() => null)
        ]);

      if (request !== loadRequest.current) return;
      const visibleProjects = storedProjects.filter((project) => !project.archived);
      const selectedProject = selectActiveBodyProject(
        visibleProjects,
        lastActiveProjectId
      );
      setProjects(visibleProjects);
      setPhotos(storedPhotos);
      setVideos(storedVideos);
      setActiveProjectId(selectedProject?.id ?? null);
      setGuestUsage(nextGuestUsage);
    } catch {
      if (request === loadRequest.current) setLoadFailed(true);
    } finally {
      if (request === loadRequest.current) setLoading(false);
    }
  }, [isLoggedIn, planEntitlements.weeklyVideoExportLimit]);

  useFocusEffect(
    useCallback(() => {
      setOpeningVideo(false);
      void load();
      return () => {
        loadRequest.current++;
        videoRequest.current = null;
      };
    }, [load])
  );

  const activeProject =
    projects.find((project) => project.id === activeProjectId) ??
    projects[0] ??
    null;

  const startVideo = useCallback(
    async (project?: BodyProject | null) => {
      const target = project ?? activeProject;
      if (videoRequest.current) return;
      if (!target || target.archived) {
        setMessage("영상으로 만들 프로젝트가 없습니다.");
        return;
      }

      const request = Symbol();
      videoRequest.current = request;
      setOpeningVideo(true);
      setMessage(null);
      try {
        const selectedId = await setLastActiveProjectId(target.id);
        if (videoRequest.current !== request) return;
        if (selectedId !== target.id) throw new Error("프로젝트 선택 실패");
        router.push({ pathname: "/video-create", params: { projectId: target.id } });
      } catch {
        if (videoRequest.current !== request) return;
        videoRequest.current = null;
        setOpeningVideo(false);
        setMessage("프로젝트를 선택하지 못했어요. 다시 시도해 주세요.");
      }
    },
    [activeProject]
  );

  const activeProjectCover = activeProject ? getProjectCover(activeProject, photos) : null;
  const activeProjectSummary = activeProject
    ? getBodyProjectProgressSummary(photos, activeProject)
    : null;
  const progressPercent = activeProjectSummary
    ? Math.min(100, Math.round(100 * activeProjectSummary.photoCount / activeProjectSummary.targetPhotoCount))
    : 0;
  const recentVideos = videos.slice(0, 3);

  if (loading) {
    return (
      <View style={[styles.centered, { backgroundColor: palette.background }]}>
        <ActivityIndicator color={palette.text} />
        <Text style={[styles.centerDetail, { color: palette.muted }]}>
          영상 정보를 불러오는 중입니다.
        </Text>
      </View>
    );
  }

  if (loadFailed) {
    return (
      <View style={[styles.centered, { backgroundColor: palette.background }]}>
        <Text accessibilityRole="alert" style={[styles.centerDetail, { color: palette.text }]}>
          영상 정보를 불러오지 못했습니다.
        </Text>
        <Pressable accessibilityRole="button" style={styles.textButton} onPress={() => void load()}>
          <Text style={[styles.textButtonText, { color: palette.text }]}>다시 시도</Text>
        </Pressable>
      </View>
    );
  }

  const savedVideosSection = (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <View style={styles.savedHeadingCopy}>
          <Text style={[styles.sectionTitle, { color: palette.text }]}>저장한 영상</Text>
          <Text style={[styles.sectionCount, { color: palette.muted }]}>{videos.length}개</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push("/video-library")}
          style={styles.textButton}
        >
          <Text style={[styles.textButtonText, { color: palette.text }]}>
            전체 보기
          </Text>
        </Pressable>
      </View>

      {recentVideos.length > 0 ? (
        <View style={styles.list}>
          {recentVideos.map((video) => (
            <Pressable
              key={video.id}
              accessibilityRole="button"
              accessibilityLabel={`${video.title} 영상 재생 및 상세, ${formatDuration(video.duration)}, ${formatDate(video.createdAt)}`}
              onPress={() =>
                router.push({
                  pathname: "/video/[id]",
                  params: { id: video.id }
                })
              }
              style={({ pressed }) => [
                styles.videoRow,
                {
                  borderColor: palette.line,
                  backgroundColor: palette.surface,
                  opacity: pressed ? 0.82 : 1
                }
              ]}
            >
              <View
                style={[
                  styles.videoCover,
                  { backgroundColor: palette.surfaceStrong }
                ]}
              >
                {video.coverUri ? (
                  <Image
                    source={{ uri: video.coverUri }}
                    style={styles.videoCoverImage}
                    contentFit="contain"
                    accessible={false}
                  />
                ) : (
                  <Feather name="film" size={20} color={palette.muted} />
                )}
                <View pointerEvents="none" style={styles.videoPlayIndicator}>
                  <Feather name="play" size={14} color="#FFFFFF" />
                </View>
              </View>
              <View style={styles.rowCopy}>
                <Text
                  numberOfLines={2}
                  style={[styles.rowTitle, { color: palette.text }]}
                >
                  {video.title}
                </Text>
                <Text style={[styles.rowDetail, { color: palette.muted }]}>
                  {formatDate(video.createdAt)}
                </Text>
                <Text style={[styles.rowDetail, { color: palette.muted }]}>
                  {formatDuration(video.duration)} · {video.ratio}
                </Text>
              </View>
              <View style={styles.rowAction}>
                <Text style={[styles.rowActionText, { color: palette.text }]}>재생</Text>
                <Feather name="chevron-right" size={16} color={palette.muted} />
              </View>
            </Pressable>
          ))}
        </View>
      ) : (
        <View style={[styles.emptyCard, { borderColor: palette.line }]}>
          <Feather name="film" size={36} color={palette.muted} accessible={false} />
          <Text style={[styles.emptyTitle, { color: palette.text }]}>
            아직 저장한 영상이 없습니다.
          </Text>
          <Text style={[styles.emptyDetail, { color: palette.muted }]}>
            {activeProject ? "위 버튼으로 첫 변화 영상을 만들어 보세요." : "프로젝트에 사진을 기록하면 영상을 만들 수 있습니다."}
          </Text>
        </View>
      )}
    </View>
  );

  return (
    <View style={[styles.screen, { backgroundColor: palette.background }]}>
      <ScrollView
        style={{ marginTop: insets.top }}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: Math.max(insets.top + 20, 28) - insets.top,
            paddingBottom: insets.bottom + 36
          }
        ]}
      >
        <Text accessibilityRole="header" style={[styles.pageTitle, { color: palette.text }]}>영상</Text>

        <View
          style={[
            styles.heroCard,
            {
              borderColor: palette.line,
              backgroundColor: palette.surface
            }
          ]}
        >
          <View style={styles.heroHeader}>
            <View style={[
              styles.heroIllustrationFrame,
              activeProjectCover && styles.heroCoverFrame,
              { backgroundColor: palette.surfaceStrong }
            ]}>
              {activeProjectCover ? (
                <Image
                  source={{ uri: activeProjectCover.previewUri ?? activeProjectCover.uri }}
                  style={styles.heroCoverImage}
                  contentFit="contain"
                  accessible={false}
                />
              ) : (
                <Feather name="folder" size={32} color={palette.muted} accessible={false} />
              )}
            </View>
            <View style={styles.heroCopy}>
              <Text accessibilityLabel={activeProject ? `선택 프로젝트 ${activeProject.name}` : undefined}
                style={[styles.heroTitle, { color: palette.text }]}>
                {activeProject?.name ?? "변화 영상 만들기"}
              </Text>
              {activeProjectSummary ? (
                <>
                  <Text style={[styles.heroDetail, { color: palette.muted }]}>
                    기록 {activeProjectSummary.photoCount} / {activeProjectSummary.targetPhotoCount}장 · {progressPercent}%
                  </Text>
                  <View
                    accessible
                    accessibilityRole="progressbar"
                    accessibilityLabel="프로젝트 기록 진행률"
                    accessibilityValue={{ min: 0, max: 100, now: progressPercent }}
                    style={[styles.progressTrack, { backgroundColor: palette.surfaceStrong }]}
                  >
                    <View style={[styles.progressFill, { width: `${progressPercent}%`, backgroundColor: palette.text }]} />
                  </View>
                  <Text style={[styles.heroDetail, { color: palette.muted }]}>
                    예상 영상 {formatDuration(activeProjectSummary.durationSeconds)}
                  </Text>
                </>
              ) : (
                <Text style={[styles.heroDetail, { color: palette.muted }]}>
                  기록 탭에서 프로젝트를 먼저 만들어 주세요.
                </Text>
              )}
            </View>
          </View>
          {activeProject ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="선택한 프로젝트로 변화 영상 만들기"
              accessibilityHint={activeProject.name}
              disabled={openingVideo}
              accessibilityState={{ disabled: openingVideo, busy: openingVideo }}
              onPress={() => void startVideo()}
              style={[styles.primaryButton, { backgroundColor: primaryColor, opacity: openingVideo ? 0.6 : 1 }]}
            >
              <Feather name="play" size={16} color={primaryTextColor} />
              <Text style={[styles.primaryButtonText, { color: primaryTextColor }]}>변화 영상 만들기</Text>
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="button"
              onPress={() => router.push("/studio")}
              style={[styles.primaryButton, { backgroundColor: primaryColor }]}
            >
              <Text style={[styles.primaryButtonText, { color: primaryTextColor }]}>기록에서 프로젝트 만들기</Text>
            </Pressable>
          )}
          <Text accessibilityLiveRegion="polite" style={[styles.quotaText, { color: palette.muted }]}>
            {isLoggedIn
              ? "영상 출력 횟수 제한 없음"
              : guestUsage
                ? `비로그인 사용자는 주 1회 출력 · 이번 주 ${guestUsage.remaining}회 남음`
                : "이번 주 남은 출력 횟수를 확인할 수 없습니다."}
          </Text>
          {message ? (
            <Text accessibilityRole="alert" style={[styles.message, { color: palette.text }]}>{message}</Text>
          ) : null}
        </View>

        {savedVideosSection}

        {planEntitlements.showWatermark ? (
          <View style={[styles.policyRow, { borderColor: palette.line, backgroundColor: palette.surface }]}>
            <Feather name="film" size={16} color={palette.muted} />
            <Text style={[styles.policyText, { color: palette.muted }]}>
              Pro 이상 · 1080p 출력과 워터마크 제거
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="영상 Pro 플랜 혜택 비교"
              onPress={() => openPlans("video", "Pro")}
              style={styles.textButton}
            >
              <Text style={[styles.textButtonText, { color: palette.text }]}>플랜 보기</Text>
            </Pressable>
          </View>
        ) : null}

        {projects.length > 1 ? (
          <View style={styles.section}>
            <View style={styles.sectionHeader}>
              <Text style={[styles.sectionTitle, { color: palette.text }]}>프로젝트</Text>
              <Text style={[styles.sectionCount, { color: palette.muted }]}>
                {projects.length}개
              </Text>
            </View>

            <View style={styles.list}>
              {projects.map((project) => {
                const summary = getBodyProjectProgressSummary(photos, project);
                const selected = project.id === activeProject?.id;
                const coverPhoto = selected ? activeProjectCover : getProjectCover(project, photos);
                return (
                  <Pressable
                    key={project.id}
                    accessibilityRole="button"
                    accessibilityLabel={`${project.name} 프로젝트로 영상 만들기`}
                    disabled={openingVideo}
                    accessibilityState={{ selected, disabled: openingVideo }}
                    onPress={() => void startVideo(project)}
                    style={({ pressed }) => [
                      styles.projectRow,
                      {
                        borderColor: selected ? palette.text : palette.line,
                        backgroundColor: palette.surface,
                        opacity: pressed ? 0.82 : 1
                      }
                    ]}
                  >
                    <View style={[styles.projectIcon, { backgroundColor: palette.surfaceStrong }]}>
                      {coverPhoto ? (
                        <Image
                          source={{ uri: coverPhoto.previewUri ?? coverPhoto.uri }}
                          style={styles.projectCoverImage}
                          contentFit="contain"
                          accessible={false}
                        />
                      ) : (
                        <Feather name="folder" size={20} color={palette.muted} />
                      )}
                    </View>
                    <View style={styles.rowCopy}>
                      <Text style={[styles.rowTitle, { color: palette.text }]}>
                        {project.name}
                      </Text>
                      <Text style={[styles.rowDetail, { color: palette.muted }]}>
                        기록 {summary.photoCount}장 · 예상 {formatDuration(summary.durationSeconds)}
                      </Text>
                    </View>
                    <View style={styles.rowAction}>
                      <Text style={[styles.rowActionText, { color: palette.text }]}>
                        만들기
                      </Text>
                      <Feather name="chevron-right" size={16} color={palette.muted} />
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}

      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1
  },
  centered: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 24
  },
  centerDetail: {
    fontSize: bodyFrameTypography.body
  },
  content: {
    width: "100%",
    maxWidth: bodyFrameDesign.listMaxWidth + bodyFrameDesign.horizontalPadding * 2,
    alignSelf: "center",
    paddingHorizontal: bodyFrameDesign.horizontalPadding,
    gap: 12
  },
  pageTitle: {
    fontSize: bodyFrameTypography.pageTitle,
    fontWeight: "600"
  },
  heroCard: {
    gap: 8,
    padding: 12,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius
  },
  heroHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12
  },
  heroIllustrationFrame: {
    width: 80,
    height: 80,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    borderRadius: bodyFrameDesign.cardRadius
  },
  heroCoverFrame: {
    width: 98,
    height: 122
  },
  heroCoverImage: {
    width: "100%",
    height: "100%"
  },
  progressTrack: { height: 6, borderRadius: 2, overflow: "hidden" },
  progressFill: { height: "100%" },
  heroCopy: {
    flex: 1,
    minWidth: 0,
    gap: 5
  },
  heroTitle: {
    fontSize: bodyFrameTypography.sectionTitle,
    fontWeight: "700"
  },
  heroDetail: {
    fontSize: bodyFrameTypography.caption,
    lineHeight: 18
  },
  primaryButton: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  primaryButtonText: {
    flexShrink: 1,
    textAlign: "center",
    fontSize: bodyFrameTypography.button,
    fontWeight: "700"
  },
  quotaText: { fontSize: bodyFrameTypography.caption, textAlign: "center" },
  policyRow: {
    minHeight: bodyFrameDesign.minTouchSize,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius
  },
  policyText: {
    flex: 1,
    fontSize: bodyFrameTypography.caption,
    lineHeight: 17
  },
  section: {
    gap: 8
  },
  sectionHeader: {
    minHeight: bodyFrameDesign.minTouchSize,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12
  },
  sectionTitle: {
    fontSize: bodyFrameTypography.sectionTitle,
    fontWeight: "600"
  },
  savedHeadingCopy: {
    flex: 1,
    flexDirection: "row",
    alignItems: "baseline",
    flexWrap: "wrap",
    gap: 8
  },
  sectionCount: {
    fontSize: bodyFrameTypography.caption
  },
  textButton: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    minWidth: bodyFrameDesign.primaryButtonHeight,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4
  },
  textButtonText: {
    fontSize: bodyFrameTypography.button,
    fontWeight: "600"
  },
  list: {
    gap: 8
  },
  projectRow: {
    minHeight: 80,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius
  },
  projectIcon: {
    width: 54,
    height: 64,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: bodyFrameDesign.cardRadius
  },
  projectCoverImage: {
    width: "100%",
    height: "100%"
  },
  rowCopy: {
    flex: 1,
    minWidth: 0,
    gap: 4
  },
  rowTitle: {
    fontSize: bodyFrameTypography.rowTitle,
    fontWeight: "600"
  },
  rowDetail: {
    fontSize: bodyFrameTypography.caption,
    lineHeight: 18
  },
  rowAction: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2
  },
  rowActionText: {
    fontSize: bodyFrameTypography.caption,
    fontWeight: "600"
  },
  videoRow: {
    minHeight: 108,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius
  },
  videoCover: {
    width: 72,
    height: 92,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: bodyFrameDesign.cardRadius
  },
  videoPlayIndicator: {
    position: "absolute",
    right: 4,
    bottom: 4,
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.72)",
    borderRadius: 12
  },
  videoCoverImage: {
    width: "100%",
    height: "100%"
  },
  emptyCard: {
    gap: 8,
    minHeight: 172,
    padding: 16,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius
  },
  emptyTitle: {
    fontSize: bodyFrameTypography.rowTitle,
    fontWeight: "600",
    textAlign: "center"
  },
  emptyDetail: {
    fontSize: bodyFrameTypography.caption,
    lineHeight: 19,
    textAlign: "center"
  },
  message: {
    fontSize: bodyFrameTypography.caption,
    lineHeight: 18,
    textAlign: "center"
  }
});
