import { privateStorageUrl } from "@/lib/private-storage";
import { assertLocalLibraryOwner } from "@/lib/local-library-owner";
import * as FileSystem from "expo-file-system/legacy";
import { type User } from "firebase/auth";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  serverTimestamp,
  setDoc
} from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { ref, uploadBytes } from "firebase/storage";

import {
  getAppSettings,
  isCloudBackupTargetEnabled,
  type AppSettings
} from "@/lib/app-settings";
import {
  IMAGE_BACKUP_SIZE_EXCEEDED_MESSAGE,
  IMAGE_OPTIMIZATION_FAILED_MESSAGE
} from "@/constants/image";
import {
  canBackupMoreVideos,
  getCloudBackupStorageLimitBytes,
  getCloudBackupVideoLimit,
  type CloudBackupLimitTier
} from "@/lib/cloud-backup-limits";
import {
  getSelectedCloudBackupProjectIds
} from "@/lib/cloud-backup-project-slots";
import { firebaseAuth, firebaseFunctions, firestore, firebaseStorage } from "@/lib/firebase";
import { getBodyProjectById, getBodyProjects, mergeBodyProjectsFromBackup } from "@/lib/body-project-library";
import {
  getBodyMeasurements,
  getBodyMeasurementSettings,
  mergeBodyMeasurementsFromBackup,
  mergeBodyMeasurementSettingsFromBackup
} from "@/lib/body-measurement-library";
import {
  getBodyPoseAlignmentSettings,
  mergeBodyPoseAlignmentSettingsFromBackup
} from "@/lib/body-pose-alignment";
import {
  getBodyCaptureContextState,
  mergeBodyCaptureContextStatesFromBackup
} from "@/lib/body-frame-capture-context";
import { getCloudBodyMeasurement, normalizeBodyMeasurementEntry, normalizeBodyMeasurementSettings } from "@/lib/body-measurement-normalization";
import type { BodyMeasurementEntry, BodyMeasurementSettings } from "@/types/body-measurement";
import type { BodyCaptureContextState } from "@/types/body-capture-context";
import { canUploadLinkedProjectWork, isProjectCloudSaveMode, projectWantsCloudBackup } from "@/lib/project-save-policy";
import { normalizeBodyFrameVideoOptions } from "@/lib/body-frame-video";
import { isPhotoBackupCurrent, recoverMissingBodyProjects } from "@/lib/body-project-backup";
import { getProjectCloudSyncTasks, type ProjectCloudSyncTask } from "@/lib/project-cloud-sync-queue";
import { selectCloudProjectRestoreItems } from "@/lib/project-restore-selection";
import type { BodyProject } from "@/types/body-project";
import {
  calculateCombinedImageBackupSize,
  isImageBackupSizeExceeded,
  optimizeImageForBackup,
  type OptimizedBackupImage
} from "@/lib/image-backup-utils";
import { localStorageAdapter } from "@/lib/local-storage";
import { getPlanEntitlements, getPlanTier } from "@/lib/plan-entitlements";
import {
  getPhotos,
  markPhotoCloudOnly,
  markPhotoVersionBackedUp,
  mergePhotosFromBackup,
  wasPhotoDeletedLocally
} from "@/lib/photo-library";
import { isCreatorSubscriptionActive, type UserSubscription } from "@/lib/subscription";
import { isStorageSaverMode, shouldUseCloudBackupForStorageMode } from "@/lib/storage-mode";
import {
  getMadeVideos,
  markMadeVideoCloudOnly,
  mergeMadeVideosFromBackup,
  wasVideoDeletedLocally
} from "@/lib/video-library";
import {
  getImageBundleWorks,
  markImageBundleCloudOnly,
  mergeImageBundleWorksFromBackup,
  wasImageWorkDeletedLocally
} from "@/lib/work-library";
import type { PhotoItem } from "@/types/photo";
import type { MadeVideoItem } from "@/types/video";
import type { ImageBundleWorkItem } from "@/types/work";

const BACKUP_IMAGE_OPTIMIZATION_CONCURRENCY = 2;

type OptimizedBackupImageCleanup = {
  optimized: OptimizedBackupImage;
  sourceUri: string;
};

const mapWithConcurrencyLimit = async <T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>
) => {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const currentIndex = nextIndex;
        nextIndex += 1;
        results[currentIndex] = await mapper(items[currentIndex], currentIndex);
      }
    })
  );

  return results;
};

const cleanupOptimizedBackupImage = async ({
  optimized,
  sourceUri
}: OptimizedBackupImageCleanup) => {
  if (optimized.uri === sourceUri || !optimized.uri.startsWith("file:")) {
    return;
  }

  await FileSystem.deleteAsync(optimized.uri, { idempotent: true }).catch(() => undefined);
};

const cleanupOptimizedBackupImages = async (items: OptimizedBackupImageCleanup[]) => {
  await Promise.all(items.map((item) => cleanupOptimizedBackupImage(item)));
};

export type BackupSummary = {
  photoCount: number;
  imageBundleCount: number;
  videoCount: number;
  imageBackupBytes: number;
  deleteAfter: string | null;
};

export type BackupProgressUpdate = {
  percent: number;
  detail: string;
};

export type CloudBackupOverview = BackupSummary & {
  status: string;
  backedUpAt: string | null;
  deletedAt: string | null;
};

export type LocalWorkspaceSummary = {
  photoCount: number;
  imageBundleCount: number;
  videoCount: number;
  totalCount: number;
};

const applyStorageSaverPolicy = async ({
  settings,
  photo,
  photoBackup,
  imageBundle,
  imageBundleBackup,
  video,
  videoBackup
}: {
  settings: AppSettings;
  photo?: PhotoItem;
  photoBackup?: Partial<PhotoItem> | null;
  imageBundle?: ImageBundleWorkItem;
  imageBundleBackup?: Partial<ImageBundleWorkItem> | null;
  video?: MadeVideoItem;
  videoBackup?: Partial<MadeVideoItem> | null;
}) => {
  if (!isStorageSaverMode(settings.storageMode, true)) {
    return;
  }

  if (photo) {
    await markPhotoCloudOnly(photo.id, {
      ...photoBackup,
      localUri: photo.uri,
      updatedAt: photo.updatedAt ?? photo.createdAt
    });
  }

  if (imageBundle) {
    await markImageBundleCloudOnly(imageBundle.id, imageBundleBackup ?? null);
  }

  if (video) {
    await markMadeVideoCloudOnly(video.id, videoBackup ?? null);
  }
};

const DEVICE_ID_STORAGE_KEY = "travel-frame.backup-device-id.v1";

const emitBackupProgress = (
  onProgress: ((progress: BackupProgressUpdate) => void) | undefined,
  percent: number,
  detail: string
) => {
  onProgress?.({
    percent: Math.max(0, Math.min(100, Math.round(percent))),
    detail
  });
};

const fileNameFromUri = (uri: string, fallback: string) => {
  const cleanUri = uri.split("?")[0] ?? uri;
  const fileName = cleanUri.split("/").pop();
  return fileName && fileName.includes(".") ? fileName : fallback;
};

const getContentType = (uri: string) => {
  const lowerUri = uri.toLowerCase();
  if (lowerUri.endsWith(".png")) {
    return "image/png";
  }

  if (lowerUri.endsWith(".webp")) {
    return "image/webp";
  }

  if (lowerUri.endsWith(".mp4")) {
    return "video/mp4";
  }

  return "image/jpeg";
};

type BackupMediaKind = "image" | "video" | "audio";

type ReserveBackupUploadResponse = {
  backupSessionId: string;
  storagePath: string;
  expiresInSeconds: number;
};

type CompleteBackupUploadResponse = {
  usage: {
    imageTotalBytes: number;
    videoCount: number;
    audioTotalBytes: number;
  };
};

type UploadedBackupFile = {
  downloadURL: string;
  fileSize: number;
  backupSessionId: string;
  storagePath: string;
};

const callBackupFunction = async <Request, Response>(
  name: string,
  data: Request
): Promise<Response> => {
  if (!firebaseFunctions) {
    throw new Error("클라우드 백업을 지금 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.");
  }

  const callable = httpsCallable<Request, Response>(firebaseFunctions, name);
  try {
    const result = await callable(data);
    return result.data;
  } catch (error) {
    const code =
      typeof error === "object" && error && "code" in error
        ? String((error as { code?: unknown }).code)
        : "";
    const message = error instanceof Error ? error.message : String(error);

    if (
      code.includes("not-found") ||
      message.includes("not-found") ||
      message.includes("NOT_FOUND")
    ) {
      throw new Error("클라우드 백업을 지금 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.");
    }

    if (
      code.includes("permission-denied") ||
      message.includes("Active backup subscription")
    ) {
      throw new Error(
        "구독이 활성화된 계정만 백업할 수 있습니다. 관리자 페이지에서 구독 상태를 확인해 주세요."
      );
    }

    throw error;
  }
};

const reserveBackupUpload = (data: {
  mediaKind: BackupMediaKind;
  fileSize: number;
  contentType: string;
  storagePath: string;
  itemType?: "photo" | "imageWork" | "video";
  projectId?: string;
  itemId?: string;
}) =>
  callBackupFunction<typeof data, ReserveBackupUploadResponse>(
    "reserveBackupUpload",
    data
  );

const completeBackupUpload = (data: { backupSessionId: string; privateDownload?: boolean }) =>
  callBackupFunction<typeof data, CompleteBackupUploadResponse>(
    "completeBackupUpload",
    data
  );

const completeImageWorkBackup = async (data: {
  workId: string;
  imageWork: Record<string, unknown>;
}) => {
  const userId = data.imageWork.userId;
  const previous = firestore && typeof userId === "string"
    ? (await getDoc(doc(firestore, "users", userId, "imageWorks", data.workId))).data()
    : undefined;
  const result = await callBackupFunction<typeof data, { saved: boolean }>(
    "completeImageWorkBackup",
    data
  );
  if (Array.isArray(previous?.backupSessionIds)) {
    await releaseBackupUploads(previous.backupSessionIds.filter((id): id is string => typeof id === "string"));
  }
  return result;
};

const releaseBackupUpload = async (data: { backupSessionId: string }) => {
  try {
    return await callBackupFunction<typeof data, { released: boolean }>("releaseBackupUpload", data);
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (!/unavailable|deadline-exceeded|internal|unknown/.test(code)) throw error;
    // Releasing is idempotent; retry transient Storage cleanup failures once.
    await new Promise(resolve => setTimeout(resolve, 250));
    return callBackupFunction<typeof data, { released: boolean }>("releaseBackupUpload", data);
  }
};

const deleteCloudBackupDataCallable = () =>
  callBackupFunction<{ confirmation: "DELETE_ALL_CLOUD_BACKUPS" }, BackupSummary>(
    "deleteCloudBackupData",
    { confirmation: "DELETE_ALL_CLOUD_BACKUPS" }
  );

const deleteUserBackupItem = (data: {
  itemType: "photo" | "imageWork" | "video" | "music" | "measurement";
  itemId: string;
  projectId?: string;
}) =>
  callBackupFunction<typeof data, { deleted: boolean; summary: BackupSummary }>(
    "deleteUserBackupItem",
    data
  );

export const deleteCloudProjectBackup = async (user: User, projectId: string) => {
  await assertLocalLibraryOwner(user.uid);
  if (firebaseAuth?.currentUser?.uid !== user.uid) throw new Error("백업 계정이 변경되었습니다.");
  await callBackupFunction("deleteCloudBackupProject", { projectId, confirmDeleteProjectId: projectId });
};

export const deleteProjectBackupItem = async ({
  user,
  projectId,
  itemType,
  itemId
}: {
  user: User;
  projectId: string;
  itemType: "photo" | "video" | "measurement";
  itemId: string;
}) => {
  await assertLocalLibraryOwner(user.uid);
  if (firebaseAuth?.currentUser?.uid !== user.uid) throw new Error("백업 계정이 변경되었습니다.");
  await deleteUserBackupItem({ projectId, itemType, itemId });
};

const serializeVideoForBackup = (video: MadeVideoItem) =>
  Object.fromEntries(Object.entries(video).filter(([key, value]) =>
    key !== "containsLocalHealthData" && value !== undefined
  ));

const normalizeDateValue = (value: unknown) => {
  if (!value) {
    return null;
  }

  if (typeof value === "string") {
    return value;
  }

  if (
    typeof value === "object" &&
    "toDate" in value &&
    typeof (value as { toDate?: unknown }).toDate === "function"
  ) {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }

  return null;
};

const getSourceDeviceId = async () => {
  const storedDeviceId = await localStorageAdapter.getItem(DEVICE_ID_STORAGE_KEY);
  if (storedDeviceId) {
    return storedDeviceId;
  }

  const nextDeviceId = `device-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  await localStorageAdapter.setItem(DEVICE_ID_STORAGE_KEY, nextDeviceId);
  return nextDeviceId;
};

const getBackupLimitTier = (
  subscription?: UserSubscription | null
): CloudBackupLimitTier =>
  getPlanTier({ isLoggedIn: Boolean(subscription), subscription: subscription ?? null });

const backupBodyProjects = async (userId: string, projectId?: string) => {
  if (!firestore) return;
  const projects = await getBodyProjects();
  for (const project of projects) {
    if (projectId && project.id !== projectId) continue;
    if (project.saveMode === "app_only") continue;
    const { cloudResumeMode, ...data } = project;
    await setDoc(doc(firestore, "users", userId, "bodyProjects", project.id), {
      ...data,
      ...(cloudResumeMode ? { cloudResumeMode } : {})
    });
  }
};

export const backupPausedProjectMetadata = async (user: User, projectId: string) => {
  const project = await getBodyProjectById(projectId);
  if (project?.saveMode !== "local_only" || !project.cloudResumeMode) return;
  if (firebaseAuth?.currentUser?.uid !== user.uid) throw new Error("백업 계정이 변경되었습니다.");
  await backupBodyProjects(user.uid, projectId);
};

const backupBodyProjectSupplement = async (
  userId: string,
  projectId: string,
  {
    mode = "all",
    measurementId
  }: {
    mode?: "all" | "settings" | "measurement";
    measurementId?: string;
  } = {}
) => {
  if (!firestore) throw new Error("Firebase 연결 정보가 아직 설정되지 않았습니다.");
  const backedUpAt = new Date().toISOString();
  if (mode !== "measurement") {
    const [measurementSettings, poseSettings, captureContextState] =
      await Promise.all([
        getBodyMeasurementSettings(projectId),
        getBodyPoseAlignmentSettings(projectId),
        getBodyCaptureContextState(projectId)
      ]);
    await setDoc(
      doc(firestore, "users", userId, "bodyProjectSettings", projectId),
      {
        id: projectId,
        userId,
        projectId,
        schemaVersion: 1,
        measurementSettings,
        poseAlignmentEnabled: poseSettings.enabled,
        captureContextState,
        backedUpAt
      }
    );
  }
  if (mode !== "settings") {
    const measurements = await getBodyMeasurements(projectId);
    for (const entry of measurements) {
      if (measurementId && entry.id !== measurementId) continue;
      const backupEntry = getCloudBodyMeasurement(entry, backedUpAt);
      if (!backupEntry) {
        if (entry.manualRecordedAt) {
          await deleteUserBackupItem({ itemType: "measurement", itemId: entry.id, projectId });
        }
        continue;
      }
      await setDoc(
        doc(firestore, "users", userId, "bodyMeasurements", entry.id),
        {
          ...backupEntry,
          userId,
          schemaVersion: 1,
          backedUpAt
        }
      );
    }
  }
};

export const backupProjectSupplementIfEnabled = async ({
  user,
  subscription,
  projectId,
  mode = "all",
  measurementId
}: {
  user: User | null;
  subscription: UserSubscription;
  projectId: string;
  mode?: "all" | "settings" | "measurement";
  measurementId?: string;
}) => {
  if (!user || !isCreatorSubscriptionActive(subscription)) return false;
  if (firebaseAuth?.currentUser?.uid !== user.uid) {
    throw new Error("백업 계정이 변경되었습니다.");
  }
  await assertLocalLibraryOwner(user.uid);
  const [project, settings, selected] = await Promise.all([
    getBodyProjectById(projectId),
    getAppSettings(),
    getSelectedCloudBackupProjectIds(
      user, getPlanEntitlements({ isLoggedIn: true, subscription }).maxCloudBackupProjects
    )
  ]);
  if (!project || !selected.has(projectId) ||
      !projectWantsCloudBackup(project, isCloudBackupTargetEnabled(settings, "photos"))) {
    return false;
  }
  if (firebaseAuth?.currentUser?.uid !== user.uid) {
    throw new Error("백업 계정이 변경되었습니다.");
  }
  if (mode === "measurement" && !measurementId) return false;
  await backupBodyProjects(user.uid, projectId);
  await backupBodyProjectSupplement(user.uid, projectId, { mode, measurementId });
  return true;
};

const uploadLocalFile = async ({
  uri,
  storagePath,
  mediaKind,
  itemType,
  projectId,
  itemId
}: {
  uri: string;
  storagePath: string;
  mediaKind: BackupMediaKind;
  itemType?: "photo" | "imageWork" | "video";
  projectId?: string;
  itemId?: string;
}): Promise<UploadedBackupFile> => {
  if (!firebaseStorage) {
    throw new Error("클라우드 백업을 지금 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.");
  }

  const uploadUser = firebaseAuth?.currentUser;
  if (!uploadUser || !storagePath.startsWith(`users/${uploadUser.uid}/`)) {
    throw new Error("계정이 변경되어 백업을 중단했습니다. 다시 로그인해 주세요.");
  }
  await assertLocalLibraryOwner(uploadUser.uid);
  const assertUploadAccount = () => {
    if (firebaseAuth?.currentUser !== uploadUser) throw new Error("계정이 변경되어 백업을 중단했습니다.");
  };
  const response = await fetch(uri);
  const blob = await response.blob();
  const contentType = getContentType(uri);
  assertUploadAccount();
  const reservation = await reserveBackupUpload({
    mediaKind,
    fileSize: blob.size,
    contentType,
    storagePath,
    itemType,
    projectId,
    itemId
  });
  const uploadStoragePath = reservation.storagePath;
  const fileRef = ref(firebaseStorage, uploadStoragePath);

  try {
    assertUploadAccount();
    await uploadBytes(fileRef, blob, {
      contentType,
      customMetadata: {
        backupSessionId: reservation.backupSessionId
      }
    });
    assertUploadAccount();
    await completeBackupUpload({
      privateDownload: true,
      backupSessionId: reservation.backupSessionId
    });
    assertUploadAccount();

    return {
      downloadURL: privateStorageUrl(uploadStoragePath),
      fileSize: blob.size,
      backupSessionId: reservation.backupSessionId,
      storagePath: uploadStoragePath
    };
  } catch (error) {
    await releaseBackupUpload({
      backupSessionId: reservation.backupSessionId
    }).catch(() => undefined);
    throw error;
  }
};

const emptyBackupOverview: CloudBackupOverview = {
  photoCount: 0,
  imageBundleCount: 0,
  videoCount: 0,
  imageBackupBytes: 0,
  deleteAfter: null,
  status: "none",
  backedUpAt: null,
  deletedAt: null
};

const getCollectionSize = async (userId: string, collectionName: string) => {
  if (!firestore) {
    return 0;
  }

  const snapshot = await getDocs(collection(firestore, "users", userId, collectionName));
  return snapshot.size;
};

export const getLocalWorkspaceSummary = async (): Promise<LocalWorkspaceSummary> => {
  const [photos, imageBundles, videos] = await Promise.all([
    getPhotos(),
    getImageBundleWorks(),
    getMadeVideos()
  ]);

  return {
    photoCount: photos.length,
    imageBundleCount: imageBundles.length,
    videoCount: videos.length,
    totalCount: photos.length + imageBundles.length + videos.length
  };
};

const getDocImageBackupSize = (data: Record<string, unknown>) => {
  const directSize = data.imageBackupSize ?? data.optimizedSize ?? data.size;
  if (typeof directSize === "number") {
    return directSize;
  }

  if (Array.isArray(data.optimizedImages)) {
    return data.optimizedImages.reduce((sum, image) => {
      if (image && typeof image === "object" && "size" in image) {
        const size = (image as { size?: unknown }).size;
        return sum + (typeof size === "number" ? size : 0);
      }

      return sum;
    }, 0);
  }

  return 0;
};

const getCurrentImageBackupSize = async ({
  userId,
  excludePhotoIds = [],
  excludeImageWorkIds = []
}: {
  userId: string;
  excludePhotoIds?: string[];
  excludeImageWorkIds?: string[];
}) => {
  if (!firestore) {
    return 0;
  }

  const excludePhotoSet = new Set(excludePhotoIds);
  const excludeImageWorkSet = new Set(excludeImageWorkIds);
  const [photoSnapshot, imageWorkSnapshot] = await Promise.all([
    getDocs(collection(firestore, "users", userId, "photoBackups")),
    getDocs(collection(firestore, "users", userId, "imageWorks"))
  ]);

  const photoBytes = photoSnapshot.docs.reduce((sum, item) => {
    if (excludePhotoSet.has(item.id)) {
      return sum;
    }

    return sum + getDocImageBackupSize(item.data());
  }, 0);
  const imageWorkBytes = imageWorkSnapshot.docs.reduce((sum, item) => {
    if (excludeImageWorkSet.has(item.id)) {
      return sum;
    }

    return sum + getDocImageBackupSize(item.data());
  }, 0);

  return photoBytes + imageWorkBytes;
};

const assertImageBackupCapacity = async ({
  userId,
  newImages,
  excludePhotoIds,
  excludeImageWorkIds,
  tier = "pro"
}: {
  userId: string;
  newImages: OptimizedBackupImage[];
  excludePhotoIds?: string[];
  excludeImageWorkIds?: string[];
  tier?: CloudBackupLimitTier;
}) => {
  const currentSize = await getCurrentImageBackupSize({
    userId,
    excludePhotoIds,
    excludeImageWorkIds
  });
  const totalSize = calculateCombinedImageBackupSize(
    currentSize,
    newImages.map((image) => image.size)
  );

  if (isImageBackupSizeExceeded(totalSize, getCloudBackupStorageLimitBytes(tier))) {
    throw new Error(IMAGE_BACKUP_SIZE_EXCEEDED_MESSAGE);
  }

  return totalSize;
};

const refreshBackupOverview = async (userId: string, backedUpAt?: string) => {
  if (!firestore) {
    return emptyBackupOverview;
  }

  const [photoCount, imageBundleCount, videoCount, imageBackupBytes] = await Promise.all([
    getCollectionSize(userId, "photoBackups"),
    getCollectionSize(userId, "imageWorks"),
    getCollectionSize(userId, "videos"),
    getCurrentImageBackupSize({ userId })
  ]);

  const overview: CloudBackupOverview = {
    ...emptyBackupOverview,
    photoCount,
    imageBundleCount,
    videoCount,
    imageBackupBytes,
    status: photoCount + imageBundleCount + videoCount > 0 ? "active" : "none"
  };

  await setDoc(
    doc(firestore, "users", userId, "backups", "current"),
    {
      userId,
      photoCount,
      imageBundleCount,
      videoCount,
      imageBackupBytes,
      status: overview.status,
      ...(backedUpAt ? { backedUpAt } : {}),
      updatedAt: serverTimestamp()
    },
    { merge: true }
  );

  return overview;
};

const isPhotoStillBackupEligible = async (photoId: string) => {
  if (await wasPhotoDeletedLocally(photoId)) {
    return false;
  }

  const photos = await getPhotos();
  return photos.some((photo) => photo.id === photoId);
};

const removeBackupIfPhotoWasDeleted = async ({
  user,
  photo,
  backupSessionId
}: {
  user: User;
  photo: PhotoItem;
  backupSessionId?: string | null;
}) => {
  if (!(await wasPhotoDeletedLocally(photo.id))) {
    return false;
  }

  if (!firebaseFunctions) {
    return false;
  }

  await deleteUserBackupItem({ itemType: "photo", itemId: photo.id });
  return true;
};

const releaseBackupUploads = async (backupSessionIds: string[]) => {
  await Promise.all(
    [...new Set(backupSessionIds)]
      .filter((backupSessionId) => backupSessionId.length > 0)
      .map((backupSessionId) =>
        releaseBackupUpload({ backupSessionId }).catch(() => undefined)
      )
  );
};

const isImageWorkStillBackupEligible = async (workId: string) => {
  if (await wasImageWorkDeletedLocally(workId)) {
    return false;
  }

  const works = await getImageBundleWorks();
  return works.some((work) => work.id === workId);
};

const isVideoStillBackupEligible = async (videoId: string) => {
  if (await wasVideoDeletedLocally(videoId)) {
    return false;
  }

  const videos = await getMadeVideos();
  return videos.some((video) => video.id === videoId);
};

const removeBackupIfImageWorkWasDeleted = async ({
  user,
  work,
  backupSessionIds
}: {
  user: User;
  work: ImageBundleWorkItem;
  backupSessionIds: string[];
}) => {
  if (!(await wasImageWorkDeletedLocally(work.id))) {
    return false;
  }

  if (!firebaseFunctions) {
    return false;
  }

  await deleteUserBackupItem({ itemType: "imageWork", itemId: work.id });
  return true;
};

const removeBackupIfVideoWasDeleted = async ({
  user,
  video,
  backupSessionId
}: {
  user: User;
  video: MadeVideoItem;
  backupSessionId?: string | null;
}) => {
  if (!(await wasVideoDeletedLocally(video.id))) {
    return false;
  }

  if (!firebaseFunctions) {
    return false;
  }

  await deleteUserBackupItem({ itemType: "video", itemId: video.id });
  return true;
};

export const subscribeCloudBackupOverview = ({
  user,
  onChange
}: {
  user: User | null;
  onChange: (overview: CloudBackupOverview) => void;
}) => {
  if (!user || !firestore) {
    onChange(emptyBackupOverview);
    return () => undefined;
  }

  return onSnapshot(doc(firestore, "users", user.uid, "backups", "current"), (snapshot) => {
    const data = snapshot.data() as Partial<CloudBackupOverview> | undefined;
    onChange({
      ...emptyBackupOverview,
      ...data,
      status: data?.status ?? (snapshot.exists() ? "active" : "none"),
      photoCount: data?.photoCount ?? 0,
      imageBundleCount: data?.imageBundleCount ?? 0,
      videoCount: data?.videoCount ?? 0,
      imageBackupBytes: data?.imageBackupBytes ?? 0,
      deleteAfter: data?.deleteAfter ?? null,
      backedUpAt: data?.backedUpAt ?? null,
      deletedAt: data?.deletedAt ?? null
    });
  });
};

export const getCloudBackupOverview = async ({
  user
}: {
  user: User | null;
}): Promise<CloudBackupOverview> => {
  if (!user || !firestore) {
    return emptyBackupOverview;
  }

  const [overviewSnapshot, photoCount, imageBundleCount, videoCount, imageBackupBytes] =
    await Promise.all([
      getDoc(doc(firestore, "users", user.uid, "backups", "current")),
      getCollectionSize(user.uid, "photoBackups"),
      getCollectionSize(user.uid, "imageWorks"),
      getCollectionSize(user.uid, "videos"),
      getCurrentImageBackupSize({ userId: user.uid })
    ]);
  const data = overviewSnapshot.data() as Partial<CloudBackupOverview> | undefined;
  const hasBackupData = photoCount + imageBundleCount + videoCount > 0;

  return {
    ...emptyBackupOverview,
    ...data,
    status: data?.status ?? (hasBackupData ? "active" : "none"),
    photoCount,
    imageBundleCount,
    videoCount,
    imageBackupBytes,
    deleteAfter: data?.deleteAfter ?? null,
    backedUpAt: normalizeDateValue(data?.backedUpAt),
    deletedAt: normalizeDateValue(data?.deletedAt)
  };
};

export const ensureBackupAvailable = (subscription: UserSubscription) => {
  if (isCreatorSubscriptionActive(subscription)) {
    return;
  }

  throw new Error(
    "구독 기간이 만료되어 백업을 사용할 수 없습니다. 기존 백업 데이터 삭제는 설정에서 직접 요청할 수 있습니다."
  );
};

export const backupCurrentWorkspace = async ({
  user,
  subscription,
  onProgress
}: {
  user: User | null;
  subscription: UserSubscription;
  onProgress?: (progress: BackupProgressUpdate) => void;
}): Promise<BackupSummary> => {
  if (!user) {
    throw new Error("로그인 후 백업할 수 있습니다.");
  }

  if (firebaseAuth?.currentUser?.uid !== user.uid) throw new Error("계정이 변경되었습니다. 다시 시도해 주세요。");
  await assertLocalLibraryOwner(user.uid);

  if (!firestore || !firebaseStorage) {
    throw new Error("Firebase 연결 정보가 아직 설정되지 않았습니다.");
  }

  ensureBackupAvailable(subscription);
  const backupLimitTier = getBackupLimitTier(subscription);
  emitBackupProgress(onProgress, 3, "백업할 데이터를 준비하고 있습니다.");

  const [settings, photos, imageBundles, videos, selectedProjectIds, projects] =
    await Promise.all([
      getAppSettings(),
      getPhotos(),
      getImageBundleWorks(),
      getMadeVideos(),
      getSelectedCloudBackupProjectIds(
        user,
        getPlanEntitlements({
          isLoggedIn: Boolean(user),
          subscription
        }).maxCloudBackupProjects
      ),
      getBodyProjects()
    ]);
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const cloudProjectIds = new Set(
    [...selectedProjectIds].filter((id) => {
      const project = projectById.get(id);
      return Boolean(project && (!project.saveMode || isProjectCloudSaveMode(project.saveMode)));
    })
  );
  if (
    isCloudBackupTargetEnabled(settings, "photos") &&
    selectedProjectIds.size === 0 &&
    photos.some((photo) => Boolean(photo.projectId))
  ) {
    throw new Error(
      "클라우드에 백업할 프로젝트를 먼저 선택해 주세요. 계정 화면에서 백업 프로젝트를 선택할 수 있습니다."
    );
  }

  const selectedPhotoBackups = photos.filter(
    (photo) =>
      Boolean(photo.projectId) &&
      cloudProjectIds.has(photo.projectId as string) &&
      projectWantsCloudBackup(
        projectById.get(photo.projectId as string),
        isCloudBackupTargetEnabled(settings, "photos")
      )
  );
  const selectedImageBundleBackups = imageBundles.filter(
    (work) => canUploadLinkedProjectWork({
      photoIds: work.photoIds,
      photos,
      projects,
      selectedProjectIds: cloudProjectIds,
      legacyEnabled: isCloudBackupTargetEnabled(settings, "imageBundles")
    })
  );
  const selectedVideoBackups = videos.filter((video) => !video.containsLocalHealthData).filter(
    (video) =>
      video.projectId
        ? cloudProjectIds.has(video.projectId) &&
          projectWantsCloudBackup(
            projectById.get(video.projectId),
            isCloudBackupTargetEnabled(settings, "videos")
          )
        : canUploadLinkedProjectWork({
            photoIds: video.photoIds ?? [],
            photos,
            projects,
            selectedProjectIds: cloudProjectIds,
            legacyEnabled: isCloudBackupTargetEnabled(settings, "videos")
          })
  );
  for (const projectId of cloudProjectIds) {
    const localProject = projectById.get(projectId);
    if (!localProject) continue;
    if (projectWantsCloudBackup(
      localProject,
      isCloudBackupTargetEnabled(settings, "photos")
    )) {
      await backupBodyProjects(user.uid, projectId);
      await backupBodyProjectSupplement(user.uid, projectId);
    }
  }
  const existingPhotoSnapshot = await getDocs(collection(firestore, "users", user.uid, "photoBackups"));
  const existingPhotoBackups = new Map(
    existingPhotoSnapshot.docs.map(item => [item.id, item.data()])
  );
  const backupablePhotoBackups: PhotoItem[] = [];
  for (const photo of selectedPhotoBackups) {
    if (photo.localFileStatus === "cloud_only") {
      const existingData = existingPhotoBackups.get(photo.id);
      if (!isPhotoBackupCurrent(photo, existingData)) {
        await updateCloudOnlyPhotoMetadata(user.uid, photo, existingData);
      }
      continue;
    }
    if (!(await isPhotoStillBackupEligible(photo.id))) {
      continue;
    }
    if (isPhotoBackupCurrent(photo, existingPhotoBackups.get(photo.id))) {
      if (photo.backupStatus !== "backed_up" && photo.backupStatus !== "restored") await markPhotoVersionBackedUp(photo);
      continue;
    }
    backupablePhotoBackups.push(photo);
  }
  const backupableImageBundleBackups: ImageBundleWorkItem[] = [];
  for (const work of selectedImageBundleBackups) {
    if (work.localFileStatus === "cloud_only") {
      continue;
    }
    if (!(await isImageWorkStillBackupEligible(work.id))) {
      continue;
    }
    backupableImageBundleBackups.push(work);
  }
  const backupableVideoBackups: MadeVideoItem[] = [];
  for (const video of selectedVideoBackups) {
    if (video.localFileStatus === "cloud_only") {
      continue;
    }
    if (!(await isVideoStillBackupEligible(video.id))) {
      continue;
    }
    backupableVideoBackups.push(video);
  }
  emitBackupProgress(onProgress, 8, "백업할 데이터를 확인하고 있습니다.");
  const backedUpAt = new Date().toISOString();
  const sourceDeviceId = await getSourceDeviceId();
  const totalOptimizeItems =
    backupablePhotoBackups.length +
    backupableImageBundleBackups.reduce((sum, work) => sum + work.imageUris.length, 0);
  let optimizedItemCount = 0;
  const updateOptimizationProgress = () => {
    optimizedItemCount += 1;
    emitBackupProgress(
      onProgress,
      10 + (optimizedItemCount / Math.max(1, totalOptimizeItems)) * 35,
      "이미지를 최적화하고 있습니다."
    );
  };
  const optimizedImagesForCleanup: OptimizedBackupImageCleanup[] = [];
  try {
  const optimizedPhotos = (await mapWithConcurrencyLimit(
    backupablePhotoBackups,
    BACKUP_IMAGE_OPTIMIZATION_CONCURRENCY,
    async (photo) => {
      if (!(await isPhotoStillBackupEligible(photo.id))) {
        return null;
      }

      const optimized = await optimizeImageForBackup({
        uri: photo.uri,
        width: photo.width,
        height: photo.height,
        sourceImageQuality: photo.imageQuality ?? null,
        imageQuality: settings.imageBackupQuality
      });
      optimizedImagesForCleanup.push({ optimized, sourceUri: photo.uri });
      updateOptimizationProgress();
      return { photo, optimized };
    }
  ).catch(() => {
    throw new Error(IMAGE_OPTIMIZATION_FAILED_MESSAGE);
  })).filter((item): item is { photo: PhotoItem; optimized: OptimizedBackupImage } =>
    Boolean(item)
  );
  const optimizedImageBundles = (await mapWithConcurrencyLimit(
    backupableImageBundleBackups,
    BACKUP_IMAGE_OPTIMIZATION_CONCURRENCY,
    async (work) => {
      if (!(await isImageWorkStillBackupEligible(work.id))) {
        return null;
      }

      const images = await mapWithConcurrencyLimit(
        work.imageUris,
        BACKUP_IMAGE_OPTIMIZATION_CONCURRENCY,
        async (imageUri, index) => {
          if (!(await isImageWorkStillBackupEligible(work.id))) {
            return null;
          }

          const optimized = await optimizeImageForBackup({
            uri: imageUri,
            width: work.imageWidths?.[index] ?? null,
            height: work.imageHeights?.[index] ?? null,
            sourceImageQuality: work.imageQuality ?? null,
            imageQuality: settings.imageBackupQuality
          });
          optimizedImagesForCleanup.push({ optimized, sourceUri: imageUri });
          updateOptimizationProgress();
          return optimized;
        }
      );

      if (images.some((image) => !image)) {
        return null;
      }

      return { work, images: images as OptimizedBackupImage[] };
    }
  ).catch(() => {
    throw new Error(IMAGE_OPTIMIZATION_FAILED_MESSAGE);
  })).filter((item): item is { work: ImageBundleWorkItem; images: OptimizedBackupImage[] } =>
    Boolean(item)
  );
  if (totalOptimizeItems === 0) {
    emitBackupProgress(onProgress, 45, "백업할 이미지가 있는지 확인하고 있습니다.");
  }
  const allOptimizedImages = [
    ...optimizedPhotos.map((item) => item.optimized),
    ...optimizedImageBundles.flatMap((item) => item.images)
  ];
  await assertImageBackupCapacity({
    userId: user.uid,
    newImages: allOptimizedImages,
    excludePhotoIds: optimizedPhotos.map(({ photo }) => photo.id),
    excludeImageWorkIds: optimizedImageBundles.map(({ work }) => work.id),
    tier: backupLimitTier
  });
  emitBackupProgress(onProgress, 50, "백업 용량을 확인했습니다.");

  const totalUploadItems =
    backupablePhotoBackups.length +
    optimizedImageBundles.reduce((sum, item) => sum + item.images.length, 0) +
    backupableVideoBackups.length;
  let uploadedItemCount = 0;
  const updateUploadProgress = () => {
    uploadedItemCount += 1;
    emitBackupProgress(
      onProgress,
      52 + (uploadedItemCount / Math.max(1, totalUploadItems)) * 40,
      "Firebase에 백업하고 있습니다."
    );
  };

  for (const { photo, optimized } of optimizedPhotos) {
    if (!(await isPhotoStillBackupEligible(photo.id))) {
      continue;
    }

    const photoFileName = fileNameFromUri(photo.uri, `${photo.id}.jpg`);
    const photoPath = `users/${user.uid}/backups/photos/${photo.id}-${photoFileName}.jpg`;
    const photoUpload = await uploadLocalFile({
      uri: optimized.uri,
      storagePath: photoPath,
      mediaKind: "image",
      itemType: "photo",
      projectId: photo.projectId,
      itemId: photo.id
    });
    const photoDownloadUrl = photoUpload.downloadURL;

    if (!(await isPhotoStillBackupEligible(photo.id))) {
      await releaseBackupUpload({
        backupSessionId: photoUpload.backupSessionId
      });
      continue;
    }

    try {
    await setDoc(doc(firestore, "users", user.uid, "photoBackups", photo.id), {
      ...photo,
      sourceUpdatedAt: photo.updatedAt ?? photo.createdAt,
      userId: user.uid,
      localId: photo.id,
      uri: photoDownloadUrl,
      localUri: photo.uri,
      storagePath: photoUpload.storagePath,
      downloadURL: photoDownloadUrl,
      previewUri: photoDownloadUrl,
      localPreviewUri: photo.previewUri ?? null,
      previewStoragePath: null,
      optimizedWidth: optimized.width,
      optimizedHeight: optimized.height,
      optimizedSize: optimized.size,
      imageBackupSize: optimized.size,
      optimizedQuality: optimized.quality,
      imageQuality: optimized.imageQuality,
      originalSize: optimized.originalSize,
      fileSize: photoUpload.fileSize,
      fileType: "image/jpeg",
      backupSessionId: photoUpload.backupSessionId,
      backupStatus: "backed_up",
      backupEnabledAt: backedUpAt,
      lastBackedUpAt: backedUpAt,
      sourceDeviceId,
      backedUpAt,
      updatedAt: serverTimestamp()
    });
    } catch (error) {
      await releaseBackupUpload({ backupSessionId: photoUpload.backupSessionId }).catch(() => undefined);
      throw error;
    }
    const previousSessionId = existingPhotoBackups.get(photo.id)?.backupSessionId;
    if (typeof previousSessionId === "string" && previousSessionId !== photoUpload.backupSessionId) {
      await releaseBackupUpload({ backupSessionId: previousSessionId }).catch(() => undefined);
    }
    if (
      await removeBackupIfPhotoWasDeleted({
        user,
        photo,
        backupSessionId: photoUpload.backupSessionId
      })
    ) {
      continue;
    }

    if (photo.backupStatus !== "backed_up" && photo.backupStatus !== "restored") await markPhotoVersionBackedUp(photo);
    await applyStorageSaverPolicy({
      settings,
      photo,
      photoBackup: {
        downloadURL: photoDownloadUrl,
        storagePath: photoUpload.storagePath,
        previewUri: photo.previewUri,
        backupStatus: "backed_up"
      }
    });
    updateUploadProgress();
  }

  for (const { work, images } of optimizedImageBundles) {
    if (!(await isImageWorkStillBackupEligible(work.id))) {
      continue;
    }

    const backedUpImageUris: string[] = [];
    const storagePaths: string[] = [];
    const backupSessionIds: string[] = [];
    let uploadedFileSize = 0;
    let cancelled = false;
    try {
    for (const [index, optimized] of images.entries()) {
      if (!(await isImageWorkStillBackupEligible(work.id))) {
        cancelled = true;
        break;
      }

      const fileName = fileNameFromUri(work.imageUris[index], `${work.id}-${index}.jpg`);
      const storagePath = `users/${user.uid}/backups/image-works/${work.id}/${index}-${fileName}.jpg`;
      const upload = await uploadLocalFile({
        uri: optimized.uri,
        storagePath,
        mediaKind: "image",
        itemType: "imageWork",
        itemId: work.id
      });
      storagePaths.push(upload.storagePath);
      backupSessionIds.push(upload.backupSessionId);
      uploadedFileSize += upload.fileSize;
      backedUpImageUris.push(upload.downloadURL);
      if (!(await isImageWorkStillBackupEligible(work.id))) {
        cancelled = true;
        break;
      }
      updateUploadProgress();
    }

    if (cancelled || !(await isImageWorkStillBackupEligible(work.id))) {
      await releaseBackupUploads(backupSessionIds);
      continue;
    }

    const imageWorkBackup = {
      ...work,
      localImageUris: work.imageUris,
      imageUris: backedUpImageUris,
      storagePaths,
      backupSessionIds,
      optimizedImages: images,
      imageBackupSize: images.reduce((sum, image) => sum + image.size, 0),
      fileSize: uploadedFileSize,
      originalBackupSize: images.reduce((sum, image) => sum + image.originalSize, 0),
      imageQuality: settings.imageBackupQuality,
      userId: user.uid,
      localId: work.id,
      backupStatus: "backed_up",
      backupEnabledAt: backedUpAt,
      lastBackedUpAt: backedUpAt,
      sourceDeviceId,
      backedUpAt,
      updatedAt: backedUpAt
    };
    await completeImageWorkBackup({
      workId: work.id,
      imageWork: imageWorkBackup
    });
    if (
      await removeBackupIfImageWorkWasDeleted({
        user,
        work,
        backupSessionIds
      })
    ) {
      continue;
    }
    await applyStorageSaverPolicy({
      settings,
      imageBundle: work,
      imageBundleBackup: {
        imageUris: backedUpImageUris,
        storagePath: storagePaths[0],
        backupStatus: "backed_up"
      }
    });
    } finally {
      // The server retains sessions referenced by a successfully committed backup.
      await releaseBackupUploads(backupSessionIds);
    }
  }

  for (const video of backupableVideoBackups) {
    if (!(await isVideoStillBackupEligible(video.id))) {
      continue;
    }

    const videoSnapshot = await getDoc(
      doc(firestore, "users", user.uid, "videos", video.id)
    );
    const existingVideo = videoSnapshot.data() as
      | {
          backupStatus?: string;
          localId?: string;
          storagePath?: string;
        }
      | undefined;

    if (
      videoSnapshot.exists() &&
      existingVideo?.backupStatus === "backed_up" &&
      existingVideo?.localId === video.id &&
      existingVideo?.storagePath
    ) {
      updateUploadProgress();
      continue;
    }

    const fileName = fileNameFromUri(video.uri, `${video.id}.mp4`);
    const storagePath = `users/${user.uid}/backups/videos/${video.id}-${fileName}`;
    const upload = await uploadLocalFile({
      uri: video.uri,
      storagePath,
      mediaKind: "video",
      itemType: "video",
      projectId: video.projectId,
      itemId: video.id
    });
    const downloadUrl = upload.downloadURL;

    if (!(await isVideoStillBackupEligible(video.id))) {
      await releaseBackupUploads([upload.backupSessionId]);
      continue;
    }

    try {
    await setDoc(
      doc(firestore, "users", user.uid, "videos", video.id),
      {
        ...serializeVideoForBackup(video),
        userId: user.uid,
        localId: video.id,
        localUri: video.uri,
        uri: downloadUrl,
        storagePath: upload.storagePath,
        fileSize: upload.fileSize,
        backupSessionId: upload.backupSessionId,
        backupStatus: "backed_up",
        backupEnabledAt: backedUpAt,
        lastBackedUpAt: backedUpAt,
        sourceDeviceId,
        fileType: "video/mp4",
        backedUpAt,
        updatedAt: serverTimestamp()
      },
      { merge: true }
    );
    } catch (error) {
      await releaseBackupUploads([upload.backupSessionId]);
      throw error;
    }
    if (
      await removeBackupIfVideoWasDeleted({
        user,
        video,
        backupSessionId: upload.backupSessionId
      })
    ) {
      continue;
    }
    await applyStorageSaverPolicy({
      settings,
      video,
      videoBackup: {
        downloadURL: downloadUrl,
        uri: downloadUrl,
        storagePath: upload.storagePath,
        backupStatus: "backed_up"
      }
    });
    updateUploadProgress();
  }

  if (totalUploadItems === 0) {
    emitBackupProgress(onProgress, 92, "Firebase에 백업할 파일을 확인했습니다.");
  }

  emitBackupProgress(onProgress, 96, "백업을 마무리하고 있습니다.");
  const overview = await refreshBackupOverview(user.uid, backedUpAt);
  // Media lives in the filtered project collections. Do not copy local-only
  // entries into the overview or overwrite legacy arrays already stored there.
  await setDoc(
    doc(firestore, "users", user.uid, "backups", "current"),
    {
      userId: user.uid,
      settings,
      deleteAfter: null,
      updatedAt: serverTimestamp()
    },
    { merge: true }
  );
  emitBackupProgress(onProgress, 100, "백업을 완료했습니다.");

  return {
    photoCount: overview.photoCount,
    imageBundleCount: overview.imageBundleCount,
    videoCount: overview.videoCount,
    imageBackupBytes: overview.imageBackupBytes,
    deleteAfter: null
  };
  } finally {
    await cleanupOptimizedBackupImages(optimizedImagesForCleanup);
  }
};

const updateCloudOnlyPhotoMetadata = async (
  userId: string,
  photo: PhotoItem,
  existingData: Record<string, unknown> | undefined
) => {
  // A metadata update may only reference an existing backup of this same photo
  // in its original project. It must never create an incomplete backup record.
  if (!firestore || !existingData || existingData.localId !== photo.id ||
      existingData.projectId !== photo.projectId ||
      typeof existingData.storagePath !== "string" ||
      existingData.backupStatus !== "backed_up") return null;
  if (!(await isPhotoStillBackupEligible(photo.id))) return null;
  const metadata = {
    ...(typeof photo.sequence === "number" ? { sequence: photo.sequence } : {}),
    createdAt: photo.createdAt,
    ...(photo.backupStatus === "pending" ? {} : { sourceUpdatedAt: photo.updatedAt ?? photo.createdAt }),
    updatedAt: serverTimestamp()
  };
  await setDoc(doc(firestore, "users", userId, "photoBackups", photo.id), metadata, { merge: true });
  return { ...existingData, ...metadata };
};

export const backupProjectPhotoMetadata = async (user: User, photo: PhotoItem) => {
  if (!firestore || firebaseAuth?.currentUser?.uid !== user.uid) {
    throw new Error("백업 계정이 변경되었습니다.");
  }
  if (photo.projectId && !projectWantsCloudBackup(await getBodyProjectById(photo.projectId), true)) return;
  const snapshot = await getDoc(doc(firestore, "users", user.uid, "photoBackups", photo.id));
  const existing = snapshot.data();
  if (existing && !isPhotoBackupCurrent(photo, existing)) {
    await updateCloudOnlyPhotoMetadata(user.uid, photo, existing);
  }
};

export const backupPhoto = async ({
  user,
  photo,
  enabled,
  subscription,
  backupEnabledAt
}: {
  user: User | null;
  photo: PhotoItem;
  enabled: boolean;
  subscription?: UserSubscription | null;
  backupEnabledAt?: string | null;
}) => {
  if (!enabled || !user) {
    return null;
  }

  if (firebaseAuth?.currentUser?.uid !== user.uid) throw new Error("계정이 변경되었습니다. 다시 시도해 주세요。");
  await assertLocalLibraryOwner(user.uid);

  if (!firestore || !firebaseStorage) {
    throw new Error("Firebase 연결 정보가 아직 설정되지 않았습니다.");
  }

  if (!photo.projectId) {
    return null;
  }
  const currentProject = await getBodyProjectById(photo.projectId);
  if (currentProject?.saveMode === "local_only" || currentProject?.saveMode === "app_only") {
    return null;
  }
  const selectedProjectIds = await getSelectedCloudBackupProjectIds(
    user,
    getPlanEntitlements({
      isLoggedIn: Boolean(user),
      subscription: subscription ?? null
    }).maxCloudBackupProjects
  );
  if (!selectedProjectIds.has(photo.projectId)) {
    return null;
  }

  if (!(await isPhotoStillBackupEligible(photo.id))) {
    await removeBackupIfPhotoWasDeleted({ user, photo });
    return null;
  }

  const existingSnapshot = await getDoc(
    doc(firestore, "users", user.uid, "photoBackups", photo.id)
  );
  const existingData = existingSnapshot.data() as
    | Record<string, unknown>
    | undefined;

  // A different device may have saved a newer version since the recovery scan.
  if (existingData && (existingData.projectId !== photo.projectId || existingData.localId !== photo.id ||
      Date.parse(existingData.sourceUpdatedAt as string) > Date.parse(photo.updatedAt ?? photo.createdAt))) {
    return null;
  }
  if (photo.projectId) await backupBodyProjects(user.uid, photo.projectId);
  if (existingSnapshot.exists() && isPhotoBackupCurrent(photo, existingData)) {
    if (photo.backupStatus !== "backed_up" && photo.backupStatus !== "restored") await markPhotoVersionBackedUp(photo);
    return existingData;
  }

  if (photo.localFileStatus === "cloud_only") {
    return updateCloudOnlyPhotoMetadata(user.uid, photo, existingData);
  }

  const [settings, sourceDeviceId] = await Promise.all([
    getAppSettings(),
    getSourceDeviceId()
  ]);
  const backedUpAt = new Date().toISOString();
  const optimized = await optimizeImageForBackup({
    uri: photo.uri,
    width: photo.width,
    height: photo.height,
    sourceImageQuality: photo.imageQuality ?? null,
    imageQuality: settings.imageBackupQuality
  }).catch(() => {
    throw new Error(IMAGE_OPTIMIZATION_FAILED_MESSAGE);
  });

  try {
  await assertImageBackupCapacity({
    userId: user.uid,
    newImages: [optimized],
    excludePhotoIds: [photo.id],
    tier: getBackupLimitTier(subscription)
  });

  const photoFileName = fileNameFromUri(photo.uri, `${photo.id}.jpg`);
  const storagePath = `users/${user.uid}/backups/photos/${photo.id}-${photoFileName}.jpg`;
  const upload = await uploadLocalFile({
    uri: optimized.uri,
    storagePath,
    mediaKind: "image",
    itemType: "photo",
    projectId: photo.projectId,
    itemId: photo.id
  });

  if (!(await isPhotoStillBackupEligible(photo.id))) {
    await releaseBackupUpload({
      backupSessionId: upload.backupSessionId
    });
    return null;
  }

  const downloadURL = upload.downloadURL;

  try {
  await setDoc(
    doc(firestore, "users", user.uid, "photoBackups", photo.id),
    {
      ...photo,
      sourceUpdatedAt: photo.updatedAt ?? photo.createdAt,
      userId: user.uid,
      localId: photo.id,
      uri: downloadURL,
      localUri: photo.uri,
      storagePath: upload.storagePath,
      downloadURL,
      previewUri: downloadURL,
      localPreviewUri: photo.previewUri ?? null,
      optimizedWidth: optimized.width,
      optimizedHeight: optimized.height,
      optimizedSize: optimized.size,
      imageBackupSize: optimized.size,
      optimizedQuality: optimized.quality,
      imageQuality: optimized.imageQuality,
      originalSize: optimized.originalSize,
      fileSize: upload.fileSize,
      fileType: "image/jpeg",
      backupSessionId: upload.backupSessionId,
      backupStatus: "backed_up",
      backupEnabledAt: backupEnabledAt ?? backedUpAt,
      lastBackedUpAt: backedUpAt,
      sourceDeviceId,
      backedUpAt,
      updatedAt: serverTimestamp()
    },
    { merge: true }
  );
  } catch (error) {
    await releaseBackupUpload({ backupSessionId: upload.backupSessionId }).catch(() => undefined);
    throw error;
  }
  const previousSessionId = existingData?.backupSessionId;
  if (typeof previousSessionId === "string" && previousSessionId !== upload.backupSessionId) {
    await releaseBackupUpload({ backupSessionId: previousSessionId }).catch(() => undefined);
  }
  if (
    await removeBackupIfPhotoWasDeleted({
      user,
      photo,
      backupSessionId: upload.backupSessionId
    })
  ) {
    return null;
  }

  if (photo.backupStatus !== "backed_up" && photo.backupStatus !== "restored") await markPhotoVersionBackedUp(photo);
  await refreshBackupOverview(user.uid, backedUpAt);
  await applyStorageSaverPolicy({
    settings,
    photo,
    photoBackup: {
      downloadURL,
      uri: downloadURL,
      storagePath: upload.storagePath,
      previewUri: photo.previewUri,
      backupStatus: "backed_up"
    }
  });

  return {
    ...photo,
    uri: downloadURL,
    previewUri: downloadURL,
    storagePath: upload.storagePath,
    downloadURL,
    backupStatus: "backed_up" as const
  };
  } finally {
    await cleanupOptimizedBackupImage({ optimized, sourceUri: photo.uri });
  }
};

export const backupPhotoIfEnabled = async ({
  user,
  subscription,
  photo
}: {
  user: User | null;
  subscription: UserSubscription;
  photo: PhotoItem;
}) => {
  if (!user || !photo.projectId) {
    return null;
  }
  const [settings, project] = await Promise.all([
    getAppSettings(),
    getBodyProjectById(photo.projectId)
  ]);
  const isSubscribed = isCreatorSubscriptionActive(subscription);
  const cloudEnabled = isSubscribed && projectWantsCloudBackup(
    project,
    shouldUseCloudBackupForStorageMode(settings.storageMode, isSubscribed) &&
      isCloudBackupTargetEnabled(settings, "photos")
  );
  if (!cloudEnabled) return null;

  const selectedProjectIds = await getSelectedCloudBackupProjectIds(
    user,
    getPlanEntitlements({
      isLoggedIn: Boolean(user),
      subscription
    }).maxCloudBackupProjects
  );
  if (!selectedProjectIds.has(photo.projectId)) {
    return null;
  }

  return backupPhoto({
    user,
    photo,
    subscription,
    enabled: cloudEnabled
  });
};

export const backupImageBundleWork = async ({
  user,
  work,
  enabled,
  subscription
}: {
  user: User | null;
  work: ImageBundleWorkItem;
  enabled: boolean;
  subscription?: UserSubscription | null;
}) => {
  if (!enabled || !user) {
    return null;
  }

  if (firebaseAuth?.currentUser?.uid !== user.uid) throw new Error("계정이 변경되었습니다. 다시 시도해 주세요。");
  await assertLocalLibraryOwner(user.uid);

  if (!firestore || !firebaseStorage) {
    throw new Error("Firebase 연결 정보가 아직 설정되지 않았습니다.");
  }

  const [settings, photos, projects, selectedProjectIds] = await Promise.all([
    getAppSettings(),
    getPhotos(),
    getBodyProjects(),
    getSelectedCloudBackupProjectIds(
      user,
      getPlanEntitlements({ isLoggedIn: true, subscription: subscription ?? null }).maxCloudBackupProjects
    )
  ]);
  if (!canUploadLinkedProjectWork({
    photoIds: work.photoIds,
    photos,
    projects,
    selectedProjectIds,
    legacyEnabled: isCloudBackupTargetEnabled(settings, "imageBundles")
  })) {
    return null;
  }

  if (!(await isImageWorkStillBackupEligible(work.id))) {
    await removeBackupIfImageWorkWasDeleted({
      user,
      work,
      backupSessionIds: []
    });
    return null;
  }

  if (work.localFileStatus === "cloud_only") {
    return null;
  }

  const existingWorkSnapshot = await getDoc(
    doc(firestore, "users", user.uid, "imageWorks", work.id)
  );
  const existingWork = existingWorkSnapshot.data();
  if (existingWorkSnapshot.exists() &&
      existingWork?.backupStatus === "backed_up" &&
      existingWork?.localId === work.id &&
      existingWork?.sourceUpdatedAt === (work.updatedAt ?? work.createdAt) &&
      Array.isArray(existingWork?.storagePaths) &&
      existingWork.storagePaths.length > 0) {
    return existingWork;
  }

  const sourceDeviceId = await getSourceDeviceId();
  const backedUpAt = new Date().toISOString();
  const optimizedImagesForCleanup: OptimizedBackupImageCleanup[] = [];
  const backupSessionIds: string[] = [];
  try {
  const optimizedImages = await mapWithConcurrencyLimit(
    work.imageUris,
    BACKUP_IMAGE_OPTIMIZATION_CONCURRENCY,
    async (imageUri, index) => {
      if (!(await isImageWorkStillBackupEligible(work.id))) {
        return null;
      }

      const optimized = await optimizeImageForBackup({
        uri: imageUri,
        width: work.imageWidths?.[index] ?? null,
        height: work.imageHeights?.[index] ?? null,
        sourceImageQuality: work.imageQuality ?? null,
        imageQuality: settings.imageBackupQuality
      });
      optimizedImagesForCleanup.push({ optimized, sourceUri: imageUri });
      return optimized;
    }
  ).catch(() => {
    throw new Error(IMAGE_OPTIMIZATION_FAILED_MESSAGE);
  });
  if (optimizedImages.some((image) => !image)) {
    return null;
  }
  const safeOptimizedImages = optimizedImages as OptimizedBackupImage[];
  await assertImageBackupCapacity({
    userId: user.uid,
    newImages: safeOptimizedImages,
    excludeImageWorkIds: [work.id],
    tier: getBackupLimitTier(subscription)
  });

  const backedUpImageUris: string[] = [];
  const storagePaths: string[] = [];
  let uploadedFileSize = 0;
  for (const [index, imageUri] of work.imageUris.entries()) {
    if (!(await isImageWorkStillBackupEligible(work.id))) {
      await releaseBackupUploads(backupSessionIds);
      return null;
    }

    const fileName = fileNameFromUri(imageUri, `${work.id}-${index}.jpg`);
    const storagePath = `users/${user.uid}/backups/image-works/${work.id}/${index}-${fileName}.jpg`;
    const upload = await uploadLocalFile({
      uri: safeOptimizedImages[index].uri,
      storagePath,
      mediaKind: "image"
    });
    storagePaths.push(upload.storagePath);
    backupSessionIds.push(upload.backupSessionId);
    uploadedFileSize += upload.fileSize;
    backedUpImageUris.push(upload.downloadURL);
    if (!(await isImageWorkStillBackupEligible(work.id))) {
      await releaseBackupUploads(backupSessionIds);
      return null;
    }
  }

  if (!(await isImageWorkStillBackupEligible(work.id))) {
    await releaseBackupUploads(backupSessionIds);
    return null;
  }

  const imageWorkBackup = {
    ...work,
    localImageUris: work.imageUris,
    imageUris: backedUpImageUris,
    storagePaths,
    backupSessionIds,
    optimizedImages: safeOptimizedImages,
    imageBackupSize: safeOptimizedImages.reduce((sum, image) => sum + image.size, 0),
    fileSize: uploadedFileSize,
    originalBackupSize: safeOptimizedImages.reduce(
      (sum, image) => sum + image.originalSize,
      0
    ),
    imageQuality: settings.imageBackupQuality,
    userId: user.uid,
    localId: work.id,
    sourceUpdatedAt: work.updatedAt ?? work.createdAt,
    backupStatus: "backed_up",
    backupEnabledAt: backedUpAt,
    lastBackedUpAt: backedUpAt,
    sourceDeviceId,
    backedUpAt,
    updatedAt: backedUpAt
  };
  await completeImageWorkBackup({
    workId: work.id,
    imageWork: imageWorkBackup
  });
  if (
    await removeBackupIfImageWorkWasDeleted({
      user,
      work,
      backupSessionIds
    })
  ) {
    return null;
  }

  await refreshBackupOverview(user.uid, backedUpAt);
  await applyStorageSaverPolicy({
    settings,
    imageBundle: work,
    imageBundleBackup: {
      imageUris: backedUpImageUris,
      storagePath: storagePaths[0],
      backupStatus: "backed_up"
    }
  });

  return {
    ...work,
    imageUris: backedUpImageUris
  };
  } finally {
    await releaseBackupUploads(backupSessionIds);
    await cleanupOptimizedBackupImages(optimizedImagesForCleanup);
  }
};

export const backupMadeVideo = async ({
  user,
  video,
  enabled,
  subscription
}: {
  user: User | null;
  video: MadeVideoItem;
  enabled: boolean;
  subscription?: UserSubscription | null;
}) => {
  if (!enabled || !user || video.containsLocalHealthData) {
    return null;
  }

  if (firebaseAuth?.currentUser?.uid !== user.uid) throw new Error("계정이 변경되었습니다. 다시 시도해 주세요。");
  await assertLocalLibraryOwner(user.uid);

  if (!firestore || !firebaseStorage) {
    throw new Error("Firebase 연결 정보가 아직 설정되지 않았습니다.");
  }

  const [sourceDeviceId, settings, project] = await Promise.all([
    getSourceDeviceId(),
    getAppSettings(),
    video.projectId ? getBodyProjectById(video.projectId) : Promise.resolve(null)
  ]);
  if (!projectWantsCloudBackup(project, isCloudBackupTargetEnabled(settings, "videos"))) {
    return null;
  }
  if (video.projectId) {
    if (!project) return null;
    const selectedProjectIds = await getSelectedCloudBackupProjectIds(
      user,
      getPlanEntitlements({
        isLoggedIn: true,
        subscription: subscription ?? null
      }).maxCloudBackupProjects
    );
    if (!selectedProjectIds.has(video.projectId)) return null;
  }
  if (!video.projectId) {
    const [photos, projects, selectedProjectIds] = await Promise.all([
      getPhotos(),
      getBodyProjects(),
      getSelectedCloudBackupProjectIds(
        user,
        getPlanEntitlements({ isLoggedIn: true, subscription: subscription ?? null }).maxCloudBackupProjects
      )
    ]);
    if (!canUploadLinkedProjectWork({
      photoIds: video.photoIds,
      photos,
      projects,
      selectedProjectIds,
      legacyEnabled: isCloudBackupTargetEnabled(settings, "videos")
    })) return null;
  }

  if (!(await isVideoStillBackupEligible(video.id))) {
    await removeBackupIfVideoWasDeleted({ user, video });
    return null;
  }

  const backedUpAt = new Date().toISOString();
  const existingSnapshot = await getDoc(
    doc(firestore, "users", user.uid, "videos", video.id)
  );
  const existingVideo = existingSnapshot.data() as
    | {
        backupStatus?: string;
        localId?: string;
        storagePath?: string;
        backupSessionId?: string;
        sourceUpdatedAt?: string;
      }
    | undefined;
  if (
    existingSnapshot.exists() &&
    existingVideo?.backupStatus === "backed_up" &&
    existingVideo.localId === video.id &&
    existingVideo.storagePath &&
    existingVideo.sourceUpdatedAt === (video.updatedAt ?? video.createdAt)
  ) {
    return existingVideo;
  }

  if (video.localFileStatus === "cloud_only") {
    return null;
  }

  const currentVideoCount = await getCollectionSize(user.uid, "videos");
  const backupLimitTier = getBackupLimitTier(subscription);
  const videoLimit = getCloudBackupVideoLimit(backupLimitTier);
  if (!existingSnapshot.exists() && !canBackupMoreVideos(currentVideoCount, backupLimitTier)) {
    throw new Error(
      `영상 백업 한도 ${videoLimit}개를 모두 사용했습니다. 설정에서 기존 영상 백업을 정리한 뒤 다시 시도해 주세요.`
    );
  }

  const fileName = fileNameFromUri(video.uri, `${video.id}.mp4`);
  const storagePath = `users/${user.uid}/backups/videos/${video.id}-${fileName}`;
  const upload = await uploadLocalFile({
    uri: video.uri,
    storagePath,
    mediaKind: "video",
    itemType: "video",
    projectId: video.projectId,
    itemId: video.id
  });
  const downloadUrl = upload.downloadURL;

  if (!(await isVideoStillBackupEligible(video.id))) {
    await releaseBackupUploads([upload.backupSessionId]);
    return null;
  }

  try {
  await setDoc(
    doc(firestore, "users", user.uid, "videos", video.id),
    {
      ...serializeVideoForBackup(video),
      userId: user.uid,
      localId: video.id,
      localUri: video.uri,
      uri: downloadUrl,
      storagePath: upload.storagePath,
      fileSize: upload.fileSize,
      backupSessionId: upload.backupSessionId,
      backupStatus: "backed_up",
      backupEnabledAt: settings.cloudBackupEnabled ? backedUpAt : null,
      lastBackedUpAt: backedUpAt,
      sourceUpdatedAt: video.updatedAt ?? video.createdAt,
      sourceDeviceId,
      fileType: "video/mp4",
      backedUpAt,
      updatedAt: serverTimestamp()
    },
    { merge: true }
  );
  } catch (error) {
    await releaseBackupUploads([upload.backupSessionId]);
    throw error;
  }
  if (
    await removeBackupIfVideoWasDeleted({
      user,
      video,
      backupSessionId: upload.backupSessionId
    })
  ) {
    return null;
  }

  if (existingVideo?.backupSessionId &&
      existingVideo.backupSessionId !== upload.backupSessionId) {
    await releaseBackupUploads([existingVideo.backupSessionId]).catch(() => undefined);
  }
  await refreshBackupOverview(user.uid, backedUpAt);
  await applyStorageSaverPolicy({
    settings,
    video,
    videoBackup: {
      downloadURL: downloadUrl,
      uri: downloadUrl,
      storagePath: upload.storagePath,
      backupStatus: "backed_up"
    }
  });

  return {
    ...video,
    uri: downloadUrl,
    storagePath: upload.storagePath
  };
};

const normalizePhotoBackup = (data: Record<string, unknown>, id: string): PhotoItem => ({
  ...(data as PhotoItem),
  id,
  uri:
    (typeof data.downloadURL === "string" && data.downloadURL) ||
    (typeof data.uri === "string" && data.uri) ||
    "",
  previewUri:
    (typeof data.previewUri === "string" && data.previewUri) ||
    (typeof data.downloadURL === "string" && data.downloadURL) ||
    undefined,
  createdAt: normalizeDateValue(data.createdAt) ?? new Date().toISOString(),
  updatedAt: normalizeDateValue(data.sourceUpdatedAt) ?? normalizeDateValue(data.createdAt) ?? undefined,
  width: typeof data.width === "number" ? data.width : 0,
  height: typeof data.height === "number" ? data.height : 0,
  ratioLabel: typeof data.ratioLabel === "string" ? data.ratioLabel : "Original",
  kind: data.kind === "edited" ? "edited" : "original",
  edited: Boolean(data.edited),
  addedToVideo: Boolean(data.addedToVideo),
  downloadURL:
    (typeof data.downloadURL === "string" && data.downloadURL) ||
    (typeof data.uri === "string" && /^https?:\/\//i.test(data.uri) && data.uri) ||
    undefined,
  localFileStatus: "cloud_only",
  backupStatus: "backed_up"
});

const normalizeImageWorkBackup = (
  data: Record<string, unknown>,
  id: string
): ImageBundleWorkItem => ({
  ...(data as ImageBundleWorkItem),
  id,
  kind: "image-bundle",
  title: typeof data.title === "string" ? data.title : "클라우드 백업 작업",
  createdAt: normalizeDateValue(data.createdAt) ?? new Date().toISOString(),
  ratio:
    data.ratio === "4:5" || data.ratio === "1:1" || data.ratio === "16:9" || data.ratio === "3:4"
      ? data.ratio
      : "3:4",
  photoIds: Array.isArray(data.photoIds) ? (data.photoIds as string[]) : [],
  imageUris: Array.isArray(data.imageUris) ? (data.imageUris as string[]) : [],
  localFileStatus: "cloud_only",
  backupStatus: "backed_up"
});

const normalizeVideoBackup = (
  data: Record<string, unknown>,
  id: string
): MadeVideoItem => ({
  ...(data as MadeVideoItem),
  id,
  uri: typeof data.uri === "string" ? data.uri : "",
  coverUri: typeof data.coverUri === "string" ? data.coverUri : undefined,
  createdAt: normalizeDateValue(data.createdAt) ?? new Date().toISOString(),
  title: typeof data.title === "string" ? data.title : "클라우드 백업 영상",
  ratio:
    data.ratio === "4:5" || data.ratio === "1:1" || data.ratio === "16:9" || data.ratio === "3:4"
      ? data.ratio
      : "3:4",
  template:
    data.template === "film-log" || data.template === "center-cut" || data.template === "reel-basic"
      ? data.template
      : "minimal",
  transition: data.transition === "slide" || data.transition === "zoom" ? data.transition : "fade",
  transitionDuration: typeof data.transitionDuration === "number" ? data.transitionDuration : 0.45,
  duration: typeof data.duration === "number" ? data.duration : 0,
  photoIds: Array.isArray(data.photoIds) ? (data.photoIds as string[]) : [],
  durations:
    data.durations && typeof data.durations === "object"
      ? (data.durations as Record<string, number>)
      : {},
  musicId: data.musicId === "custom" || typeof data.musicId === "string" ? (data.musicId as MadeVideoItem["musicId"]) : "none",
  musicLabel: typeof data.musicLabel === "string" ? data.musicLabel : "무음",
  bodyFrameOptions: normalizeBodyFrameVideoOptions(data.bodyFrameOptions),
  downloadURL:
    (typeof data.downloadURL === "string" && data.downloadURL) ||
    (typeof data.uri === "string" && /^https?:\/\//i.test(data.uri) && data.uri) ||
    undefined,
  localFileStatus: "cloud_only",
  backupStatus: "backed_up"
});

export type RestorableCloudProject = {
  id: string;
  name: string;
  updatedAt: string;
  photoCount: number;
  videoCount: number;
  measurementCount: number;
};

export const getRestorableCloudProjects = async ({
  user
}: { user: User | null }): Promise<RestorableCloudProject[]> => {
  if (!user || firebaseAuth?.currentUser?.uid !== user.uid) {
    throw new Error("로그인한 계정의 백업만 확인할 수 있습니다.");
  }
  await assertLocalLibraryOwner(user.uid);
  if (!firestore) {
    throw new Error("Firebase 연결 정보가 아직 설정되지 않았습니다.");
  }
  const [projectSnapshot, photoSnapshot, videoSnapshot, measurementSnapshot] = await Promise.all([
    getDocs(collection(firestore, "users", user.uid, "bodyProjects")),
    getDocs(collection(firestore, "users", user.uid, "photoBackups")),
    getDocs(collection(firestore, "users", user.uid, "videos")),
    getDocs(collection(firestore, "users", user.uid, "bodyMeasurements"))
  ]);
  if (firebaseAuth?.currentUser?.uid !== user.uid) {
    throw new Error("계정이 변경되어 백업 조회를 중단했습니다.");
  }
  const photos = photoSnapshot.docs.map((item) => normalizePhotoBackup(item.data(), item.id));
  const projects = recoverMissingBodyProjects(
    projectSnapshot.docs.map((item) => ({ ...item.data(), id: item.id }) as BodyProject),
    photos
  );
  const videos = videoSnapshot.docs.map((item) => normalizeVideoBackup(item.data(), item.id));
  const counts = projects.map((project) => {
    const projectPhotos = photos.filter((photo) => photo.projectId === project.id);
    const photoIds = new Set(projectPhotos.map((photo) => photo.id));
    const videoCount = videos.filter((video) =>
      video.projectId === project.id ||
      (!video.projectId && video.photoIds.length > 0 &&
        video.photoIds.every((id) => photoIds.has(id)))
    ).length;
    return {
      id: project.id,
      name: project.name,
      updatedAt: project.updatedAt,
      photoCount: projectPhotos.length,
      videoCount,
      measurementCount: measurementSnapshot.docs.filter((item) =>
        item.data().projectId === project.id
      ).length
    };
  });
  return counts.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
};

export const restoreCloudBackupToLocal = async ({
  user,
  projectIds
}: { user: User | null; projectIds?: string[] }) => {
  if (!user) {
    throw new Error("로그인이 필요합니다.");
  }

  if (firebaseAuth?.currentUser?.uid !== user.uid) throw new Error("계정이 변경되었습니다. 다시 시도해 주세요。");
  await assertLocalLibraryOwner(user.uid);

  if (!firestore) {
    throw new Error("Firebase 연결 정보가 아직 설정되지 않았습니다.");
  }

  const pendingBeforeRestore = projectIds ? await getProjectCloudSyncTasks() : [];
  const deletingAtStart = new Set(pendingBeforeRestore
    .filter((task) => task.kind === "delete-project").map((task) => task.projectId));

  const [
    photoSnapshot, imageWorkSnapshot, videoSnapshot, projectSnapshot,
    measurementSnapshot, projectSettingsSnapshot
  ] = await Promise.all([
    getDocs(collection(firestore, "users", user.uid, "photoBackups")),
    getDocs(collection(firestore, "users", user.uid, "imageWorks")),
    getDocs(collection(firestore, "users", user.uid, "videos")),
    getDocs(collection(firestore, "users", user.uid, "bodyProjects")),
    getDocs(collection(firestore, "users", user.uid, "bodyMeasurements")),
    getDocs(collection(firestore, "users", user.uid, "bodyProjectSettings"))
  ]);
  const allPhotos = photoSnapshot.docs.map((item) =>
    normalizePhotoBackup(item.data(), item.id)
  );
  const allImageWorks = imageWorkSnapshot.docs.map((item) =>
    normalizeImageWorkBackup(item.data(), item.id)
  );
  const allVideos = videoSnapshot.docs.map((item) =>
    normalizeVideoBackup(item.data(), item.id)
  );
  if (firebaseAuth?.currentUser?.uid !== user.uid) throw new Error("계정이 변경되어 복원을 중단했습니다.");
  await assertLocalLibraryOwner(user.uid);

  const remoteProjects = recoverMissingBodyProjects(
    projectSnapshot.docs.map((item) => ({ ...item.data(), id: item.id }) as BodyProject),
    allPhotos
  );
  const selected = selectCloudProjectRestoreItems({
    requestedProjectIds: projectIds,
    projects: remoteProjects,
    photos: allPhotos,
    imageWorks: allImageWorks,
    videos: allVideos,
    measurements: measurementSnapshot.docs
      .map((item) => normalizeBodyMeasurementEntry({ ...item.data(), id: item.id }))
      .filter((item): item is BodyMeasurementEntry => Boolean(item)),
    settings: projectSettingsSnapshot.docs.map((item) => {
      const data = item.data() as Record<string, unknown>;
      return {
        projectId: item.id,
        measurementSettings: data.measurementSettings,
        poseAlignmentEnabled: data.poseAlignmentEnabled,
        captureContextState: data.captureContextState
      };
    })
  });

  const counts = await mergeBodyProjectsFromBackup(selected.projects, async (
    projects, deletedProjectIds, explicitlyRestoredIds
  ) => {
    const pending = explicitlyRestoredIds.size
      ? [...pendingBeforeRestore, ...await getProjectCloudSyncTasks()]
      : [];
    const canRestore = (kind: ProjectCloudSyncTask["kind"], id: string) =>
      !pending.some((task) => task.kind === kind && task.itemId === id);
    const deletedProjectPhotoIds = new Set(selected.photos
      .filter((photo) => photo.projectId && deletedProjectIds.has(photo.projectId))
      .map((photo) => photo.id));
    const explicitlyRestoredPhotoIds = new Set(selected.photos
      .filter((photo) => photo.projectId && explicitlyRestoredIds.has(photo.projectId))
      .map((photo) => photo.id));
    const fromRestoredPhotos = (photoIds: string[]) =>
      photoIds.length > 0 && photoIds.every((id) => explicitlyRestoredPhotoIds.has(id));
    const [missingPhotos, missingImageWorks, missingVideos] = await Promise.all([
      mergePhotosFromBackup(
        selected.photos.filter((photo) => !deletedProjectPhotoIds.has(photo.id)),
        new Set([...explicitlyRestoredPhotoIds].filter((id) => canRestore("delete-photo", id)))
      ),
      mergeImageBundleWorksFromBackup(
        selected.imageWorks.filter((work) => !work.photoIds.some((id) => deletedProjectPhotoIds.has(id))),
        new Set(selected.imageWorks.filter((work) => fromRestoredPhotos(work.photoIds)).map((work) => work.id))
      ),
      mergeMadeVideosFromBackup(
        selected.videos.filter((video) => (!video.projectId || !deletedProjectIds.has(video.projectId)) &&
          !video.photoIds.some((id) => deletedProjectPhotoIds.has(id))),
        new Set(selected.videos
          .filter((video) => canRestore("delete-video", video.id) &&
            (video.projectId ? explicitlyRestoredIds.has(video.projectId) : fromRestoredPhotos(video.photoIds)))
          .map((video) => video.id))
      )
    ]);

    const restoredProjectIds = new Set(projects
      .filter((project) => !deletedProjectIds.has(project.id)).map((project) => project.id));
    const remoteMeasurements = selected.measurements.filter((entry) => restoredProjectIds.has(entry.projectId));
    const remoteProjectSettings = selected.settings.filter((entry) => restoredProjectIds.has(entry.projectId));
    const addedMeasurements = await mergeBodyMeasurementsFromBackup(
      remoteMeasurements,
      new Set(remoteMeasurements.filter((entry) =>
        explicitlyRestoredIds.has(entry.projectId) && canRestore("delete-measurement", entry.id)
      ).map((entry) => entry.id))
    );
    await Promise.all([
      mergeBodyMeasurementSettingsFromBackup(
        remoteProjectSettings.map((item) => ({
          projectId: item.projectId,
          settings: normalizeBodyMeasurementSettings(item.measurementSettings) as BodyMeasurementSettings
        }))
      ),
      mergeBodyPoseAlignmentSettingsFromBackup(
        remoteProjectSettings.map((item) => ({
          projectId: item.projectId,
          enabled: item.poseAlignmentEnabled === true
        }))
      ),
      mergeBodyCaptureContextStatesFromBackup(
        remoteProjectSettings.map((item) => ({
          projectId: item.projectId,
          state: item.captureContextState as BodyCaptureContextState
        }))
      )
    ]);

    return {
      photoCount: missingPhotos.length,
      imageBundleCount: missingImageWorks.length,
      measurementCount: addedMeasurements.length,
      videoCount: missingVideos.length
    };
  }, projectIds !== undefined, deletingAtStart);

  return {
    ...counts,
    imageBackupBytes: await getCurrentImageBackupSize({ userId: user.uid }),
    deleteAfter: null
  };
};

export const markBackupExpired = async ({
  user,
  subscription
}: {
  user: User | null;
  subscription: UserSubscription;
}) => {
  if (!user || !firestore || isCreatorSubscriptionActive(subscription)) {
    return;
  }

  const [photoCount, imageBundleCount, videoCount, imageBackupBytes] = await Promise.all([
    getCollectionSize(user.uid, "photoBackups"),
    getCollectionSize(user.uid, "imageWorks"),
    getCollectionSize(user.uid, "videos"),
    getCurrentImageBackupSize({ userId: user.uid })
  ]);

  await setDoc(
    doc(firestore, "users", user.uid, "backups", "current"),
    {
      userId: user.uid,
      photoCount,
      imageBundleCount,
      videoCount,
      imageBackupBytes,
      status: "expired",
      deleteAfter: null,
      updatedAt: serverTimestamp()
    },
    { merge: true }
  );
};

export const deleteCloudBackupData = async ({ user }: { user: User | null }) => {
  if (!user) {
    throw new Error("로그인 후 백업 데이터를 삭제할 수 있습니다.");
  }
  await assertLocalLibraryOwner(user.uid);
  if (firebaseAuth?.currentUser?.uid !== user.uid) throw new Error("백업 계정이 변경되었습니다.");
  return deleteCloudBackupDataCallable();
};
