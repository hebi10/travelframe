import type { CameraSaveScope } from "@/lib/app-settings";
import type { BodyProject, ProjectSaveMode } from "@/types/body-project";

export type ProjectSaveTargets = {
  app: true;
  device: boolean;
  cloud: boolean;
};

export const PROJECT_SAVE_MODE_OPTIONS: readonly {
  value: ProjectSaveMode;
  label: string;
  detail: string;
}[] = [
  {
    value: "app_only",
    label: "앱에만 저장",
    detail: "앱 보관함에만 저장합니다. 기기 앨범에 복사하거나 클라우드에 백업하지 않습니다."
  },
  {
    value: "local_only",
    label: "앱 + 기기 앨범",
    detail: "앱 보관함과 기기 앨범에 저장하며 클라우드로 전송하지 않습니다."
  },
  {
    value: "cloud",
    label: "앱 + 클라우드",
    detail: "앱 보관함과 클라우드에 저장합니다. 기기 앨범에는 별도 저장하지 않습니다."
  },
  {
    value: "local_cloud",
    label: "앱 + 앨범 + 클라우드",
    detail: "앱 보관함, 기기 앨범, 클라우드에 모두 저장합니다."
  }
];

export const isProjectSaveMode = (value: unknown): value is ProjectSaveMode =>
  value === "app_only" || value === "local_only" || value === "cloud" || value === "local_cloud";

export const isProjectCloudSaveMode = (mode: ProjectSaveMode) =>
  mode === "cloud" || mode === "local_cloud";

export const getProjectSaveTargets = ({
  projectMode,
  cloudResumeMode,
  legacyScope = "app_device",
  cloudAllowed = true
}: {
  projectMode?: ProjectSaveMode | null;
  cloudResumeMode?: BodyProject["cloudResumeMode"];
  legacyScope?: CameraSaveScope;
  cloudAllowed?: boolean;
}): ProjectSaveTargets => {
  if (projectMode && isProjectSaveMode(projectMode)) {
    return {
      app: true,
      device: projectMode === "local_cloud" ||
        (projectMode === "local_only" && cloudResumeMode !== "cloud"),
      cloud: isProjectCloudSaveMode(projectMode) && cloudAllowed
    };
  }

  return {
    app: true,
    device: ["device", "app_device", "device_cloud", "all"].includes(legacyScope),
    cloud: cloudAllowed && ["cloud", "app_cloud", "device_cloud", "all"].includes(legacyScope)
  };
};

export const getCloudModePreservingAlbum = (
  project: Pick<BodyProject, "saveMode" | "cloudResumeMode">,
  legacyScope: CameraSaveScope
): NonNullable<BodyProject["cloudResumeMode"]> =>
  getProjectSaveTargets({
    projectMode: project.saveMode, cloudResumeMode: project.cloudResumeMode, legacyScope
  }).device ? "local_cloud" : "cloud";

export const getPausedSaveDescription = (mode: BodyProject["cloudResumeMode"]) =>
  mode === "cloud"
    ? "새 백업 중지 중 · 사진은 앱 보관함에만 저장됩니다. ‘앱 + 기기 앨범’을 선택하면 기기 앨범에도 저장됩니다."
    : "새 백업 중지 중 · 사진은 앱 보관함과 기기 앨범에 저장됩니다.";

export const projectWantsCloudBackup = (
  project: Pick<BodyProject, "saveMode"> | null | undefined,
  legacyEnabled: boolean
) => project?.saveMode ? isProjectCloudSaveMode(project.saveMode) : legacyEnabled;

export const canUploadLinkedProjectWork = ({
  photoIds,
  photos,
  projects,
  selectedProjectIds,
  legacyEnabled
}: {
  photoIds?: readonly string[] | null;
  photos: readonly { id: string; projectId?: string }[];
  projects: readonly Pick<BodyProject, "id" | "saveMode">[];
  selectedProjectIds: ReadonlySet<string>;
  legacyEnabled: boolean;
}) => {
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const photoProjectId = new Map(photos.map((photo) => [photo.id, photo.projectId]));
  if (!Array.isArray(photoIds) || photoIds.length === 0) return false;
  const linkedProjects = new Set<string>();
  for (const photoId of photoIds) {
    const projectId = photoProjectId.get(photoId);
    if (!projectId || !projectById.has(projectId)) return false;
    linkedProjects.add(projectId);
  }
  if (linkedProjects.size !== 1) return false;
  return [...linkedProjects].every(
    (projectId) =>
      selectedProjectIds.has(projectId) &&
      projectWantsCloudBackup(projectById.get(projectId), legacyEnabled)
  );
};
