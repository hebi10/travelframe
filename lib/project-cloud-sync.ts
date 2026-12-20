import type { User } from "firebase/auth";
import { collection, documentId, getDocsFromServer, query, where } from "firebase/firestore";
import { isPhotoBackupCurrent } from "@/lib/body-project-backup";

import { getAppSettings, isCloudBackupTargetEnabled } from "@/lib/app-settings";
import { clearBackupFailure, getBackupFailures } from "@/lib/backup-failure-queue";
import { getBodyProjects, getBodyProjectById } from "@/lib/body-project-library";
import { getSelectedCloudBackupProjectIds } from "@/lib/cloud-backup-project-slots";
import {
  backupImageBundleWork,
  backupMadeVideo,
  backupPausedProjectMetadata,
  backupProjectPhotoMetadata,
  deleteProjectBackupItem,
  deleteCloudProjectBackup,
  backupPhotoIfEnabled,
  backupProjectSupplementIfEnabled
} from "@/lib/cloud-backup";
import { firebaseAuth, firestore } from "@/lib/firebase";
import { localStorageAdapter } from "@/lib/local-storage";
import { assertLocalLibraryOwner } from "@/lib/local-library-owner";
import { getPlanEntitlements } from "@/lib/plan-entitlements";
import { projectWantsCloudBackup } from "@/lib/project-save-policy";
import {
  enqueueProjectCloudSync,
  getProjectCloudSyncTasks,
  processProjectCloudSyncQueue,
  type ProjectCloudSyncTask
} from "@/lib/project-cloud-sync-queue";
import { getDeletedPhotoIds, getPhotos, markPhotoVersionsBackedUp } from "@/lib/photo-library";
import { isCreatorSubscriptionActive, type UserSubscription } from "@/lib/subscription";
import { getMadeVideos } from "@/lib/video-library";
import { getImageBundleWorks } from "@/lib/work-library";

const INITIAL_SYNC_KEY = "body-frame.initial-cloud-project-sync.v1";

const getInitialSyncIds = async (): Promise<string[]> => {
  const value = await localStorageAdapter.getItem(INITIAL_SYNC_KEY);
  if (!value) return [];
  try {
    const data: unknown = JSON.parse(value);
    return Array.isArray(data)
      ? data.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
};

const markInitialSynced = async (projectId: string) => {
  const existing = await getInitialSyncIds();
  if (!existing.includes(projectId)) {
    await localStorageAdapter.setItem(
      INITIAL_SYNC_KEY, JSON.stringify([...existing, projectId])
    );
  }
};

export const prepareProjectCloudSync = async ({
  user,
  subscription
}: {
  user: User;
  subscription: UserSubscription;
}) => {
  if (!isCreatorSubscriptionActive(subscription)) return;
  if (firebaseAuth?.currentUser?.uid !== user.uid) return;
  await assertLocalLibraryOwner(user.uid);
  const [projects, completedIds, selectedIds, failures, photos, settings] = await Promise.all([
    getBodyProjects(),
    getInitialSyncIds(),
    getSelectedCloudBackupProjectIds(
      user, getPlanEntitlements({ isLoggedIn: true, subscription }).maxCloudBackupProjects
    ),
    getBackupFailures(),
    getPhotos(),
    getAppSettings()
  ]);
  const [pendingTasks, deleted] = await Promise.all([getProjectCloudSyncTasks(), getDeletedPhotoIds()]);
  if (firebaseAuth?.currentUser?.uid !== user.uid) return;
  const pendingIds = new Set(pendingTasks.map((task) => task.id));
  const selected = projects.filter(
    (project) => selectedIds.has(project.id) &&
      !pendingIds.has(`delete-project:${project.id}:`) &&
      projectWantsCloudBackup(
        project, isCloudBackupTargetEnabled(settings, "photos")
      )
  );
  for (const project of selected) {
    if (!completedIds.includes(project.id) &&
        !pendingIds.has(["initial", project.id, ""].join(":"))) {
      await enqueueProjectCloudSync({ projectId: project.id, kind: "initial" });
    }
  }
  const selectedProjectIds = new Set(selected.map((project) => project.id));
  const available = photos.filter(photo => photo.projectId && selectedProjectIds.has(photo.projectId) &&
    !deleted.has(photo.id) && !pendingIds.has(`delete-photo:${photo.projectId}:${photo.id}`) &&
    (!photo.userId || photo.userId === user.uid));
  const photoById = new Map(available.map((photo) => [photo.id, photo]));
  for (const failure of failures) {
    if (failure.kind !== "photo") continue;
    const photo = photoById.get(failure.id);
    if (photo?.projectId && selectedProjectIds.has(photo.projectId) &&
        !pendingIds.has(["photo", photo.projectId, photo.id].join(":"))) {
      await enqueueProjectCloudSync({
        projectId: photo.projectId,
        kind: "photo",
        itemId: photo.id
      });
      pendingIds.add(`photo:${photo.projectId}:${photo.id}`);
    }
  }

  // Old builds did not queue photos taken while the subscription was inactive.
  // Never infer remote absence from an offline cache or rescan confirmed files.
  if (!firestore) return;
  const candidates = available.filter(photo => photo.projectId && completedIds.includes(photo.projectId) &&
    !pendingIds.has(`initial:${photo.projectId}:`) && !pendingIds.has(`photo:${photo.projectId}:${photo.id}`) &&
    photo.localFileStatus !== "cloud_only" && photo.uri &&
    photo.backupStatus !== "backed_up" && photo.backupStatus !== "restored");
  const backups = collection(firestore, "users", user.uid, "photoBackups");
  for (let offset = 0; offset < candidates.length; offset += 20) {
    if (firebaseAuth?.currentUser?.uid !== user.uid) return;
    const batch = candidates.slice(offset, offset + 20);
    const snapshot = await getDocsFromServer(query(backups, where(documentId(), "in", batch.map(p => p.id))));
    const remote = new Map(snapshot.docs.map(item => [item.id, item.data()]));
    if (firebaseAuth?.currentUser?.uid !== user.uid) return;
    await assertLocalLibraryOwner(user.uid);
    const current = [];
    for (const photo of batch) {
      if (!photo.projectId || firebaseAuth?.currentUser?.uid !== user.uid) return;
      const existing = remote.get(photo.id);
      if (isPhotoBackupCurrent(photo, existing)) {
        current.push(photo);
        continue;
      }
      if (existing && (existing.localId !== photo.id || existing.projectId !== photo.projectId ||
          !(Date.parse(existing.sourceUpdatedAt) < Date.parse(photo.updatedAt ?? photo.createdAt)))) continue;
      await enqueueProjectCloudSync({ projectId: photo.projectId, kind: "photo", itemId: photo.id });
    }
    if (current.length && firebaseAuth?.currentUser?.uid === user.uid) await markPhotoVersionsBackedUp(current);
  }
};

const syncTask = async ({
  user,
  subscription,
  task
}: {
  user: User;
  subscription: UserSubscription;
  task: ProjectCloudSyncTask;
}) => {
  if (firebaseAuth?.currentUser?.uid !== user.uid) {
    throw new Error("백업 계정이 변경되었습니다.");
  }
  await assertLocalLibraryOwner(user.uid);
  if (task.kind === "delete-project") {
    await deleteCloudProjectBackup(user, task.projectId);
    return;
  }
  if (task.itemId && (task.kind === "delete-photo" || task.kind === "delete-video" || task.kind === "delete-measurement")) {
    const itemType = task.kind === "delete-photo" ? "photo" : task.kind === "delete-video" ? "video" : "measurement";
    await deleteProjectBackupItem({ user, projectId: task.projectId, itemType, itemId: task.itemId });
    return;
  }
  if (!isCreatorSubscriptionActive(subscription)) {
    throw new Error("클라우드 구독이 활성화되지 않았습니다.");
  }
  const [project, selectedIds, settings] = await Promise.all([
    getBodyProjectById(task.projectId),
    getSelectedCloudBackupProjectIds(
      user, getPlanEntitlements({ isLoggedIn: true, subscription }).maxCloudBackupProjects
    ),
    getAppSettings()
  ]);
  if (!project || !selectedIds.has(project.id)) return;
  if (task.kind === "project-state") {
    await backupPausedProjectMetadata(user, project.id);
    return;
  }
  if (!projectWantsCloudBackup(
        project, isCloudBackupTargetEnabled(settings, "photos")
      )) return;

  if (task.kind === "supplement" || task.kind === "settings") {
    await backupProjectSupplementIfEnabled({
      user,
      subscription,
      projectId: project.id,
      mode: task.kind === "settings" ? "settings" : "all"
    });
    return;
  }
  if (task.kind === "measurement" && task.itemId) {
    await backupProjectSupplementIfEnabled({
      user,
      subscription,
      projectId: project.id,
      mode: "measurement",
      measurementId: task.itemId
    });
    return;
  }
  if (task.kind === "photo-order") {
    const photos = (await getPhotos()).filter((photo) => photo.projectId === project.id);
    for (const photo of photos) await backupProjectPhotoMetadata(user, photo);
    await backupProjectSupplementIfEnabled({ user, subscription, projectId: project.id });
    return;
  }
  if ((task.kind === "photo" || task.kind === "photo-metadata") && task.itemId) {
    const photo = (await getPhotos()).find((item) =>
      item.id === task.itemId && item.projectId === project.id
    );
    if (photo) {
      if (task.kind === "photo-metadata") {
        await backupProjectPhotoMetadata(user, photo);
        return;
      }
      const backup = await backupPhotoIfEnabled({ user, subscription, photo });
      if (backup) await clearBackupFailure(photo.id).catch(() => undefined);
    } else {
      await clearBackupFailure(task.itemId).catch(() => undefined);
    }
    return;
  }
  if (task.kind === "video" && task.itemId) {
    const video = (await getMadeVideos()).find((item) =>
      item.id === task.itemId && item.projectId === project.id
    );
    if (video) await backupMadeVideo({ user, subscription, video, enabled: true });
    return;
  }
  if (task.kind === "image-work" && task.itemId) {
    const photos = await getPhotos();
    const projectPhotoIds = new Set(
      photos.filter((item) => item.projectId === project.id).map((item) => item.id)
    );
    const work = (await getImageBundleWorks()).find((item) =>
      item.id === task.itemId &&
      item.photoIds.length > 0 &&
      item.photoIds.every((id) => projectPhotoIds.has(id))
    );
    if (work) await backupImageBundleWork({ user, subscription, work, enabled: true });
    return;
  }
  if (task.kind !== "initial") return;

  await backupProjectSupplementIfEnabled({ user, subscription, projectId: project.id });
  const photos = (await getPhotos()).filter((item) => item.projectId === project.id);
  for (const photo of photos) {
    const backedUp = await backupPhotoIfEnabled({ user, subscription, photo });
    if (backedUp) await clearBackupFailure(photo.id).catch(() => undefined);
  }
  const videos = (await getMadeVideos()).filter((item) => item.projectId === project.id);
  for (const video of videos) {
    await backupMadeVideo({ user, subscription, video, enabled: true });
  }
  const photoIds = new Set(photos.map((photo) => photo.id));
  const works = (await getImageBundleWorks()).filter((work) =>
    work.photoIds.length > 0 && work.photoIds.every((id) => photoIds.has(id))
  );
  for (const work of works) {
    await backupImageBundleWork({ user, subscription, work, enabled: true });
  }
  await markInitialSynced(project.id);
};

export const flushProjectCloudSync = ({
  user,
  subscription,
  now
}: {
  user: User | null;
  subscription: UserSubscription;
  now?: number;
}) => {
  if (!user || firebaseAuth?.currentUser?.uid !== user.uid) return Promise.resolve(0);
  return processProjectCloudSyncQueue({
    execute: (task) => syncTask({ user, subscription, task }),
    canExecute: (task) => task.kind.startsWith("delete-") || isCreatorSubscriptionActive(subscription),
    ...(now === undefined ? {} : { now })
  });
};
