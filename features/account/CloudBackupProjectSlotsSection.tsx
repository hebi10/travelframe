import { openPlans } from "@/lib/plan-navigation";
import { AppText as Text } from "@/components/app-text";
import {
  useFocusEffect } from "expo-router";
import { useCallback,
  useMemo,
  useState } from "react";
import { Alert,
  Pressable,
  StyleSheet,
  View
} from "react-native";
import type { User } from "firebase/auth";

import { SectionBlock } from "@/components/section-block";
import { bodyFrameDesign, bodyFrameTypography } from "@/constants/app-theme";
import { useAppAppearance } from "@/lib/app-appearance";
import {
  getCloudBackupProjectSlots,
  replaceCloudBackupProject,
  selectCloudBackupProject,
  type CloudBackupProjectSlot
} from "@/lib/cloud-backup-project-slots";
import { getBodyProjects, updateBodyProject } from "@/lib/body-project-library";
import { getPhotos } from "@/lib/photo-library";
import { getAppSettings } from "@/lib/app-settings";
import { getCloudModePreservingAlbum } from "@/lib/project-save-policy";
import { enqueueProjectCloudSync } from "@/lib/project-cloud-sync-queue";
import { checkBackupDeletion, deletionWarning } from "@/lib/cloud-backup-media";
import type { BodyProject } from "@/types/body-project";
import type { PhotoItem } from "@/types/photo";

export function CloudBackupProjectSlotsSection({
  user,
  maxSlots,
  maxPhotosPerProject,
  backupStorageBytes,
  onBackupChanged
}: {
  user: User | null;
  maxSlots: number;
  maxPhotosPerProject: number;
  backupStorageBytes: number;
  onBackupChanged?: () => void;
}) {
  const { palette } = useAppAppearance();
  const [projects, setProjects] = useState<BodyProject[]>([]);
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [slots, setSlots] = useState<CloudBackupProjectSlot[]>([]);
  const [replacementSlotId, setReplacementSlotId] = useState<string | null>(null);
  const [busyProjectId, setBusyProjectId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!user || maxSlots <= 0) {
      setSlots([]);
      return;
    }

    const [storedProjects, storedPhotos, storedSlots] = await Promise.all([
      getBodyProjects(),
      getPhotos(),
      getCloudBackupProjectSlots(user)
    ]);
    setProjects(storedProjects.filter((project) => !project.archived));
    setPhotos(storedPhotos);
    setSlots(storedSlots);
  }, [maxSlots, user]);

  useFocusEffect(
    useCallback(() => {
      void reload().catch(() => {
        setMessage("클라우드 백업 프로젝트 정보를 불러오지 못했습니다.");
      });
    }, [reload])
  );

  const selectedProjectIds = useMemo(
    () => new Set(
      slots.flatMap((slot) =>
        [slot.projectId, slot.pendingProjectId].filter(
          (projectId): projectId is string => Boolean(projectId)
        )
      )
    ),
    [slots]
  );
  const availableProjects = useMemo(
    () => projects.filter((project) => !selectedProjectIds.has(project.id)),
    [projects, selectedProjectIds]
  );
  const projectById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects]
  );
  const photoCountByProject = useMemo(() => {
    const counts = new Map<string, number>();
    photos.forEach((photo) => {
      if (!photo.projectId) return;
      counts.set(photo.projectId, (counts.get(photo.projectId) ?? 0) + 1);
    });
    return counts;
  }, [photos]);

  if (!user) {
    return null;
  }

  const selectProject = async (project: BodyProject) => {
    if (busyProjectId) return;
    setBusyProjectId(project.id);
    setMessage(null);
    try {
      await selectCloudBackupProject({ user, projectId: project.id });
      await reload();
      onBackupChanged?.();
      setMessage(
        `"${project.name}" 프로젝트를 클라우드 백업 프로젝트로 선택했습니다.`
      );
    } catch (error) {
      await reload().catch(() => undefined);
      setMessage(
        error instanceof Error
          ? error.message
          : "클라우드 백업 프로젝트를 선택하지 못했습니다."
      );
    } finally {
      setBusyProjectId(null);
    }
  };

  const performReplacement = async (
    slot: CloudBackupProjectSlot,
    projectId: string,
    projectName: string
  ) => {
    if (busyProjectId) return;
    setBusyProjectId(projectId);
    setMessage(null);
    try {
      await replaceCloudBackupProject({
        user, slotId: slot.id, projectId,
        confirmDeletePreviousProjectId: slot.projectId
      });
      setReplacementSlotId(null);
      await reload();
      onBackupChanged?.();
      setMessage(
        `"${projectName}" 프로젝트로 백업 슬롯을 변경했습니다. 새 프로젝트는 처음부터 다시 백업됩니다.`
      );
    } catch (error) {
      await reload().catch(() => undefined);
      setMessage(
        error instanceof Error
          ? error.message
          : "백업 프로젝트 변경이 중단되었습니다. 다시 시도할 수 있습니다."
      );
    } finally {
      setBusyProjectId(null);
    }
  };

  const stopProjectCloudBackup = async (project: BodyProject) => {
    if (busyProjectId) return;
    setBusyProjectId(project.id);
    try {
      await updateBodyProject(project.id, {
        saveMode: "local_only",
        cloudResumeMode: getCloudModePreservingAlbum(project, (await getAppSettings()).cameraSaveScope)
      });
      await enqueueProjectCloudSync({ projectId: project.id, kind: "project-state" });
      await reload();
      onBackupChanged?.();
      setMessage(
        `"${project.name}" 프로젝트의 새 클라우드 백업을 중지했습니다. 기기 앨범 저장 여부는 그대로 유지되며 기존 원격 파일은 삭제되지 않습니다. 슬롯은 계속 사용합니다.`
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "백업 중지 설정을 저장하지 못했습니다.");
    } finally {
      setBusyProjectId(null);
    }
  };

  const resumeProjectCloudBackup = async (project: BodyProject) => {
    if (busyProjectId) return;
    setBusyProjectId(project.id);
    try {
      const resumeMode = project.saveMode === "app_only" ||
        project.cloudResumeMode === "cloud" ? "cloud" : "local_cloud";
      await updateBodyProject(project.id, { saveMode: resumeMode, cloudResumeMode: null });
      await enqueueProjectCloudSync({ projectId: project.id, kind: "initial" });
      await reload();
      onBackupChanged?.();
      setMessage(
        `"${project.name}" 프로젝트의 기존 저장 방식으로 클라우드 백업을 재개했습니다. 중지 중 변경된 항목은 동기화 대기열에 등록했습니다.`
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "백업 재개 설정을 저장하지 못했습니다.");
    } finally {
      setBusyProjectId(null);
    }
  };

  const confirmUpload = (project: BodyProject, resume: boolean) => {
    Alert.alert(resume ? "프로젝트 백업을 재개할까요?" : "프로젝트 백업을 시작할까요?",
      `"${project.name}"의 사진·영상·사진 작업·직접 입력한 수치와 설정을 백업합니다. 이전 기록의 백업 대상 설정과 별개로 적용됩니다. 기기 앨범 저장 여부는 유지됩니다.`,
      [
        { text: "취소", style: "cancel" },
        { text: resume ? "백업 재개" : "백업 시작", onPress: () => {
          if (resume) void resumeProjectCloudBackup(project);
          else void selectProject(project);
        } }
      ]
    );
  };

  const checkReplacement = async (slot: CloudBackupProjectSlot) => {
    if (busyProjectId) return null;
    setBusyProjectId(slot.projectId);
    setMessage("교체 전 기기에 저장되지 않은 파일을 확인하고 있습니다.");
    try {
      const warning = deletionWarning(await checkBackupDeletion(user, slot.projectId));
      setMessage(null);
      return warning;
    } catch {
      setMessage("파일 상태를 확인할 수 없어 교체하지 않았습니다. 로그인과 인터넷 연결을 확인해 주세요.");
      return null;
    } finally {
      setBusyProjectId(null);
    }
  };

  const confirmReplaceProject = async (
    slot: CloudBackupProjectSlot,
    project: BodyProject
  ) => {
    const warning = await checkReplacement(slot);
    if (!warning) return;
    const currentName =
      projectById.get(slot.projectId)?.name ?? "현재 백업 프로젝트";
    Alert.alert(
      "백업 프로젝트를 변경할까요?",
      `${warning}\n\n"${currentName}"의 기존 클라우드 사진·영상·측정 기록과 촬영 설정이 영구 삭제됩니다. 이 기기에 원본이 없으면 복구할 수 없습니다. "${project.name}"의 사진·영상·사진 작업·직접 입력한 수치와 설정은 이전 기록 설정과 별개로 새로 백업합니다.`,
      [
        { text: "취소", style: "cancel" },
        {
          text: "기존 백업 삭제 후 변경",
          style: "destructive",
          onPress: () => { void performReplacement(slot, project.id, project.name); }
        }
      ]
    );
  };

  const resumeReplacement = async (slot: CloudBackupProjectSlot) => {
    const pending = slot.pendingProjectId;
    if (!pending || busyProjectId) {
      setMessage("진행 중인 백업 교체의 대상 프로젝트를 확인할 수 없습니다.");
      return;
    }
    const name = projectById.get(pending)?.name ?? "새 프로젝트";
    const warning = await checkReplacement(slot);
    if (!warning) return;
    Alert.alert(
      "중단된 백업 프로젝트 변경",
      `${warning}\n\n기존 클라우드 사진·영상·수치 기록 삭제를 이어서 진행하고 "${name}" 프로젝트로 변경할까요? 이미 삭제된 데이터는 복구되지 않습니다.`,
      [
        { text: "취소", style: "cancel" },
        {
          text: "남은 삭제 후 변경",
          style: "destructive",
          onPress: () => { void performReplacement(slot, pending, name); }
        }
      ]
    );
  };

  const replacementSlot = replacementSlotId
    ? slots.find((slot) => slot.id === replacementSlotId) ?? null
    : null;
  const canAddSlot = slots.filter((slot) => slot.slotNumber <= maxSlots).length < maxSlots;

  if (maxSlots <= 0) {
    return (
      <SectionBlock title="클라우드 프로젝트 백업">
        <View style={[styles.notice, { borderColor: palette.line, backgroundColor: palette.surface }]}>
          <Text style={[styles.noticeTitle, { color: palette.text }]}>
            Pro 이상 구독 후 프로젝트를 클라우드에 백업할 수 있습니다.
          </Text>
          <Text style={[styles.detail, { color: palette.muted }]}>
            Pro는 1개·2GB, Plus는 3개·6GB, Expert는 5개·10GB의 계정 공유 저장 공간을 제공합니다.
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="클라우드 백업 플랜 비교하기"
            onPress={() => openPlans("backup", "Pro")}
            style={[styles.smallButton, { borderColor: palette.line }]}
          >
            <Text style={[styles.buttonText, { color: palette.text }]}>백업 플랜 비교</Text>
          </Pressable>
        </View>
      </SectionBlock>
    );
  }

  return (
    <SectionBlock title="클라우드 프로젝트 백업">
      <View
        style={[
          styles.notice,
          {
            borderColor: palette.line,
            backgroundColor: palette.surface
          }
        ]}
      >
        <Text style={[styles.noticeTitle, { color: palette.text }]}>
          {Math.min(slots.length, maxSlots)} / {maxSlots}개 프로젝트 선택
        </Text>
        <Text style={[styles.detail, { color: palette.muted }]}>
          선택한 프로젝트만 클라우드에 백업됩니다. 계정 전체 저장 용량{" "}
          {Math.round(backupStorageBytes / (1024 * 1024 * 1024))}GB ·
          프로젝트당 사진 최대 {maxPhotosPerProject}장입니다.
          촬영 수치와 설정도 선택한 프로젝트와 함께 백업됩니다.
        </Text>
        <Text style={[styles.warning, { color: palette.text }]}>
          이전 기록의 백업 대상 설정과 별개로 적용됩니다. 새 백업 중지는 원격 데이터를 삭제하지 않습니다.
          슬롯을 교체하면 기존 클라우드 파일을 영구 삭제합니다. 원본이 현재 기기에 있는지 확인하고 필요한 파일을 먼저 내려받으세요.
        </Text>
      </View>

      <View style={styles.list}>
        {slots.map((slot) => {
          const project = projectById.get(slot.projectId);
          const lockedByPlan = slot.slotNumber > maxSlots;
          const replacing = slot.status === "replacing";
          const paused = project?.saveMode === "app_only" || project?.saveMode === "local_only";
          return (
            <View
              key={slot.id}
              style={[styles.row, { borderColor: palette.line }]}
            >
              <View style={styles.rowCopy}>
                <Text style={[styles.title, { color: palette.text }]}>
                  슬롯 {slot.slotNumber} · {project?.name ?? "로컬에 없는 프로젝트"}
                </Text>
                <Text style={[styles.detail, { color: palette.muted }]}>
                  {photoCountByProject.get(slot.projectId) ?? 0} /{" "}
                  {maxPhotosPerProject}장 ·{" "}
                  {lockedByPlan
                    ? "현재 플랜 한도 초과"
                    : replacing
                      ? "교체 중단 · 재시도 필요"
                      : paused ? "새 백업 중지 중" : "백업 대상으로 선택됨"}
                </Text>
              </View>
              {!lockedByPlan && !replacing && project ? (
                <Pressable
                  accessibilityRole="button"
                  disabled={Boolean(busyProjectId)}
                  style={[styles.smallButton, { borderColor: palette.line }]}
                  onPress={() => {
                    if (paused) {
                      confirmUpload(project, true);
                    } else {
                      Alert.alert(
                        "새 백업만 중지",
                        "이 프로젝트의 새 클라우드 업로드만 중지합니다. 기존 원격 사진·영상·측정 기록은 그대로 보존되고 슬롯은 사용 중 상태로 남습니다.",
                        [
                          { text: "취소", style: "cancel" },
                          {
                            text: "백업 중지",
                            onPress: () => { void stopProjectCloudBackup(project); }
                          }
                        ]
                      );
                    }
                  }}
                >
                  <Text style={[styles.buttonText, { color: palette.text }]}>
                    {paused ? "클라우드 재개" : "새 백업 중지"}
                  </Text>
                </Pressable>
              ) : null}
              {!lockedByPlan ? (
                <Pressable
                  accessibilityRole="button"
                  style={[styles.smallButton, { borderColor: palette.line }]}
                  disabled={Boolean(busyProjectId)}
                  onPress={() =>
                    replacing
                      ? resumeReplacement(slot)
                      : setReplacementSlotId((current) =>
                          current === slot.id ? null : slot.id
                        )
                  }
                >
                  <Text style={[styles.buttonText, { color: palette.text }]}>
                    {replacing
                      ? "교체 재시도"
                      : replacementSlotId === slot.id ? "변경 취소" : "삭제 후 변경"}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          );
        })}
      </View>

      {slots.some((slot) => slot.status === "replacing") ? (
        <Text style={[styles.modeText, { color: palette.text }]}>
          교체 중단된 슬롯은 새 백업을 시작할 수 없습니다. 해당 슬롯의 교체 재시도 버튼으로 작업을 마무리해 주세요.
        </Text>
      ) : null}

      {replacementSlot ? (
        <Text style={[styles.modeText, { color: palette.text }]}>
          새 프로젝트를 선택하면 기존 슬롯의 클라우드 데이터 삭제 확인창이
          표시됩니다.
        </Text>
      ) : canAddSlot ? (
        <Text style={[styles.modeText, { color: palette.muted }]}>
          아래에서 클라우드에 백업할 프로젝트를 선택하세요.
        </Text>
      ) : null}

      {(replacementSlot || canAddSlot) && availableProjects.length > 0 ? (
        <View style={styles.list}>
          {availableProjects.map((project) => (
            <View
              key={project.id}
              style={[styles.row, { borderColor: palette.line }]}
            >
              <View style={styles.rowCopy}>
                <Text style={[styles.title, { color: palette.text }]}>
                  {project.name}
                </Text>
                <Text style={[styles.detail, { color: palette.muted }]}>
                  로컬 사진 {photoCountByProject.get(project.id) ?? 0}장
                </Text>
              </View>
              <Pressable
                disabled={Boolean(busyProjectId)}
                accessibilityRole="button"
                style={[
                  styles.smallButton,
                  { borderColor: palette.line },
                  Boolean(busyProjectId) && styles.disabled
                ]}
                onPress={() =>
                  replacementSlot
                    ? confirmReplaceProject(replacementSlot, project)
                    : confirmUpload(project, false)
                }
              >
                <Text style={[styles.buttonText, { color: palette.text }]}>
                  {busyProjectId === project.id
                    ? "처리 중"
                    : replacementSlot
                      ? "이 프로젝트로 변경"
                      : "백업 선택"}
                </Text>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}

      {message ? (
        <Text style={[styles.detail, { color: palette.muted }]}>{message}</Text>
      ) : null}
    </SectionBlock>
  );
}

const styles = StyleSheet.create({
  notice: {
    gap: 6,
    borderWidth: bodyFrameDesign.borderWidth,
    padding: 12
  },
  noticeTitle: {
    fontSize: bodyFrameTypography.body,
    fontWeight: "700"
  },
  title: {
    fontSize: bodyFrameTypography.body,
    fontWeight: "600"
  },
  detail: {
    fontSize: bodyFrameTypography.caption,
    lineHeight: 18
  },
  warning: {
    fontSize: bodyFrameTypography.caption,
    lineHeight: 18,
    fontWeight: "600"
  },
  modeText: {
    fontSize: bodyFrameTypography.caption,
    lineHeight: 18
  },
  list: {
    gap: 8
  },
  row: {
    minHeight: 64,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius,
    paddingHorizontal: 12,
    paddingVertical: 8
  },
  rowCopy: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 155,
    gap: 3
  },
  smallButton: {
    minHeight: bodyFrameDesign.minTouchSize,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: bodyFrameDesign.borderWidth,
    paddingHorizontal: 10
  },
  buttonText: {
    fontSize: bodyFrameTypography.caption,
    fontWeight: "600"
  },
  disabled: {
    opacity: 0.45
  }
});
