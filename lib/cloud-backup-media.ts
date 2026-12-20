import * as FileSystem from "expo-file-system/legacy";
import type { User } from "firebase/auth";
import { collection, getDocsFromServer } from "firebase/firestore";

import { firebaseAuth, firestore } from "@/lib/firebase";
import { assertLocalLibraryOwner } from "@/lib/local-library-owner";
import { getPhotos, restorePhotoOriginalIfNeeded } from "@/lib/photo-library";
import { getMadeVideos, restoreMadeVideoIfNeeded } from "@/lib/video-library";
import { getImageBundleWorks, restoreImageBundleWorkIfNeeded } from "@/lib/work-library";
import type { PhotoItem } from "@/types/photo";
import type { MadeVideoItem } from "@/types/video";
import type { ImageBundleWorkItem } from "@/types/work";

type Media = PhotoItem | MadeVideoItem | ImageBundleWorkItem;
type MediaList = { photos: PhotoItem[]; videos: MadeVideoItem[]; works: ImageBundleWorkItem[] };

function assertBackupAccount(user: User) {
  if (firebaseAuth?.currentUser?.uid !== user.uid) {
    throw new Error("계정이 변경되었습니다. 백업을 다시 확인해 주세요.");
  }
}

const loadLibrary = async (user: User): Promise<MediaList> => {
  assertBackupAccount(user);
  await assertLocalLibraryOwner(user.uid);
  const [photos, videos, works] = await Promise.all([getPhotos(), getMadeVideos(), getImageBundleWorks()]);
  assertBackupAccount(user);
  return { photos, videos, works };
};

const belongs = (projectId: string | undefined, photoIds: Set<string>, item: {
  projectId?: unknown; photoIds?: unknown;
}) => !projectId || (item.projectId ? item.projectId === projectId :
  Array.isArray(item.photoIds) && item.photoIds.length > 0 &&
    item.photoIds.every(id => photoIds.has(id)));

const mediaUris = (item: Media) => "imageUris" in item ? item.imageUris : [item.uri];
const needsDownload = (item: Media) => item.localFileStatus === "cloud_only" ||
  mediaUris(item).some(uri => /^https?:\/\//i.test(uri));

// A restored list row, preview or cache entry is not proof that a durable copy exists.
const hasDeviceFiles = async (item?: Media) => {
  if (!item || needsDownload(item)) return false;
  const uris = mediaUris(item);
  if (!uris.length) return false;
  for (const uri of uris) {
    if (!uri?.startsWith("file://") ||
        (FileSystem.cacheDirectory && uri.startsWith(FileSystem.cacheDirectory))) return false;
    const info = await FileSystem.getInfoAsync(uri).catch(() => null);
    if (!info?.exists || info.isDirectory || !(info.size > 0)) return false;
  }
  return true;
};

export const pendingBackupMedia = async (user: User, projectId?: string): Promise<MediaList> => {
  const { photos, videos, works } = await loadLibrary(user);
  const scopedPhotos = photos.filter(item => !projectId || item.projectId === projectId);
  const ids = new Set(scopedPhotos.map(item => item.id));
  return {
    photos: scopedPhotos.filter(needsDownload),
    videos: videos.filter(item => belongs(projectId, ids, item) && needsDownload(item)),
    works: works.filter(item => belongs(projectId, ids, item) && needsDownload(item))
  };
};

// Snapshot only the entries the user agreed to download. The library helpers re-read
// each current entry under its write lock and honor local deletions and edits.
export const downloadBackupMedia = async (
  user: User, batch: MediaList, signal: AbortSignal,
  onProgress?: (processed: number, total: number) => void
) => {
  assertBackupAccount(user);
  await assertLocalLibraryOwner(user.uid);
  const items = [...batch.photos, ...batch.videos, ...batch.works];
  let saved = 0;
  let failed = 0;
  for (const item of items) {
    if (signal.aborted) break;
    assertBackupAccount(user);
    try {
      const sources = "imageUris" in item ? item.imageUris : [item.downloadURL ?? item.uri];
      if (!item.id || /[/\\]/.test(item.id) || item.id === "." || item.id === ".." ||
          sources.some(uri => !uri?.startsWith("https://firebasestorage.googleapis.com/")) ||
          (item.userId && item.userId !== user.uid)) {
        throw new Error("백업 항목을 확인할 수 없습니다.");
      }
      const restored = "imageUris" in item ? await restoreImageBundleWorkIfNeeded(item)
        : "photoIds" in item ? await restoreMadeVideoIfNeeded(item)
          : await restorePhotoOriginalIfNeeded(item);
      if (await hasDeviceFiles(restored)) saved++;
      else failed++;
    } catch {
      failed++;
    }
    assertBackupAccount(user);
    onProgress?.(saved + failed, items.length);
  }
  return { saved, failed, remaining: items.length - saved - failed };
};

// Include files that exist only on the server, even before the first list restore.
export const checkBackupDeletion = async (user: User, projectId?: string) => {
  const local = await loadLibrary(user);
  const db = firestore;
  if (!db) throw new Error("백업에 연결할 수 없습니다.");
  const read = (name: string) => getDocsFromServer(collection(db, "users", user.uid, name));
  const [photos, videos, works] = await Promise.all([read("photoBackups"), read("videos"), read("imageWorks")]);
  assertBackupAccount(user);
  const selected = photos.docs.filter(doc => !projectId || doc.data().projectId === projectId);
  const ids = new Set(selected.map(doc => doc.id));
  const linked = (doc: typeof videos.docs[number]) => belongs(projectId, ids, doc.data());
  const countMissing = async (docs: typeof photos.docs, entries: Media[]) => {
    const byId = new Map(entries.map(item => [item.id, item]));
    let missing = 0;
    for (const doc of docs) {
      const item = byId.get(doc.id);
      if (!item || (item.userId && item.userId !== user.uid) || !await hasDeviceFiles(item)) missing++;
    }
    return missing;
  };
  const [photoCount, videoCount, imageBundleCount] = await Promise.all([
    countMissing(selected, local.photos),
    countMissing(videos.docs.filter(linked), local.videos),
    countMissing(works.docs.filter(linked), local.works)
  ]);
  assertBackupAccount(user);
  return { photoCount, videoCount, imageBundleCount };
};

export const deletionWarning = ({ photoCount, videoCount, imageBundleCount }: Awaited<ReturnType<typeof checkBackupDeletion>>) =>
  `이 기기에서 파일을 확인할 수 없는 항목은 사진 ${photoCount}장, 영상 ${videoCount}개, 사진 작업 ${imageBundleCount}개입니다. ` +
  "필요한 파일은 삭제하기 전에 목록을 복원하고 내려받아 주세요. 목록 복원만으로는 기기에 저장되지 않습니다.";
