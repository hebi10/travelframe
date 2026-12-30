import type { User } from "firebase/auth";
import { collection, getDocs, type DocumentData, type QueryDocumentSnapshot } from "firebase/firestore";

import { getBodyProjects } from "@/lib/body-project-library";
import { getCloudBackupProjectSlots } from "@/lib/cloud-backup-project-slots";
import { firebaseAuth, firestore } from "@/lib/firebase";
import { assertLocalLibraryOwner } from "@/lib/local-library-owner";
import { getPhotos } from "@/lib/photo-library";
import { getProjectCloudSyncTasks } from "@/lib/project-cloud-sync-queue";

export type ProjectCloudBackupStatus = {
  projectId: string;
  name: string;
  slotNumber: number | null;
  slotStatus: "active" | "paused" | "over_limit" | "replacing" | "unselected";
  localPhotos: number;
  cloudPhotos: number;
  cloudVideos: number;
  cloudMeasurements: number;
  cloudBytes: number;
  waitingItems: number;
  lastFileBackedUpAt: string | null;
  lastBackedUpAt: string | null;
};

const finiteSize = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;

const dateValue = (value: unknown): string | null => {
  if (typeof value === "string" && !Number.isNaN(Date.parse(value))) return value;
  if (value && typeof value === "object" && "toDate" in value &&
      typeof value.toDate === "function") {
    return value.toDate().toISOString();
  }
  return null;
};

const latestDate = (values: Array<string | null>) => values.reduce<string | null>(
  (latest, value) => value && (!latest || Date.parse(value) > Date.parse(latest)) ? value : latest,
  null
);

const groupBackupDocuments = (documents: QueryDocumentSnapshot[]) => {
  const byProject = new Map<string, DocumentData[]>();
  for (const document of documents) {
    const data = document.data();
    if (typeof data.projectId !== "string") continue;
    const group = byProject.get(data.projectId);
    if (group) group.push(data);
    else byProject.set(data.projectId, [data]);
  }
  return byProject;
};

const backupTime = (data: DocumentData) => dateValue(data.lastBackedUpAt ?? data.backedUpAt);

export const getProjectCloudBackupStatuses = async ({
  user
}: { user: User | null }): Promise<ProjectCloudBackupStatus[]> => {
  if (!user || !firestore || firebaseAuth?.currentUser?.uid !== user.uid) return [];
  await assertLocalLibraryOwner(user.uid);
  const [projects, slots, photos, tasks, remoteProjects, remotePhotos, remoteVideos, remoteMeasurements, remoteSettings] =
    await Promise.all([
      getBodyProjects(),
      getCloudBackupProjectSlots(user),
      getPhotos(),
      getProjectCloudSyncTasks(),
      getDocs(collection(firestore, "users", user.uid, "bodyProjects")),
      getDocs(collection(firestore, "users", user.uid, "photoBackups")),
      getDocs(collection(firestore, "users", user.uid, "videos")),
      getDocs(collection(firestore, "users", user.uid, "bodyMeasurements")),
      getDocs(collection(firestore, "users", user.uid, "bodyProjectSettings"))
    ]);
  if (firebaseAuth?.currentUser?.uid !== user.uid) {
    throw new Error("계정이 변경되어 프로젝트 백업 현황을 확인하지 못했습니다.");
  }

  const names = new Map(projects.map((project) => [project.id, project.name]));
  const localById = new Map(projects.map((project) => [project.id, project]));
  const projectsById = new Map(remoteProjects.docs.map(item => [item.id, item.data()]));
  for (const [id, data] of projectsById) {
    if (!names.has(id)) {
      names.set(id, typeof data.name === "string" && data.name ? data.name : "복원 가능한 프로젝트");
    }
  }
  const photosByProject = groupBackupDocuments(remotePhotos.docs);
  const videosByProject = groupBackupDocuments(remoteVideos.docs);
  const measurementsByProject = groupBackupDocuments(remoteMeasurements.docs);
  const settingsDates = new Map(remoteSettings.docs.map(item => [item.id, dateValue(item.data().backedUpAt)]));
  const localCounts = new Map<string, number>();
  for (const { projectId } of photos) {
    if (typeof projectId === "string") localCounts.set(projectId, (localCounts.get(projectId) ?? 0) + 1);
  }
  const slotMap = new Map(slots.map((slot) => [slot.projectId, slot]));

  return [...names.entries()].map(([projectId, name]) => {
    const slot = slotMap.get(projectId);
    const local = localById.get(projectId);
    const saveMode = local ? local.saveMode : projectsById.get(projectId)?.saveMode;
    const paused = saveMode === "local_only" || saveMode === "app_only";
    const projectPhotos = photosByProject.get(projectId) ?? [];
    const projectVideos = videosByProject.get(projectId) ?? [];
    const projectMeasurements = measurementsByProject.get(projectId) ?? [];
    const lastFileBackedUpAt = latestDate([...projectPhotos, ...projectVideos].map(backupTime));
    const measurementDates = projectMeasurements.map(backupTime);
    const settingsDate = settingsDates.get(projectId) ?? null;
    const cloudBytes =
      projectPhotos.reduce((sum, item) => sum + finiteSize(item.imageBackupSize ?? item.fileSize), 0) +
      projectVideos.reduce((sum, item) => sum + finiteSize(item.fileSize), 0);

    return {
      projectId, name,
      slotNumber: slot?.slotNumber ?? null,
      slotStatus: paused && slot?.status === "active" ? "paused" : slot?.status ?? "unselected",
      localPhotos: localCounts.get(projectId) ?? 0,
      cloudPhotos: projectPhotos.length,
      cloudVideos: projectVideos.length,
      cloudMeasurements: projectMeasurements.length,
      cloudBytes,
      waitingItems: tasks.filter((task) => task.projectId === projectId).length,
      lastFileBackedUpAt,
      lastBackedUpAt: latestDate([lastFileBackedUpAt, settingsDate, ...measurementDates])
    };
  });
};
