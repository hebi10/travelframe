import * as FileSystem from "expo-file-system/legacy";
import type { CameraSaveScope, CameraSaveTargets } from "@/lib/app-settings";
import { getDeletedPhotoIds, getPhotos } from "@/lib/photo-library";
import type { SaveCapturedPhotoInput } from "@/types/photo";

type FailedCapture = {
  ownerId: string | null;
  projectId: string | null;
  projectName?: string;
  saveScope: CameraSaveScope;
  captureInput: SaveCapturedPhotoInput;
};
type PendingCapture = FailedCapture & { id: string; durable: boolean };
const directory = FileSystem.documentDirectory && `${FileSystem.documentDirectory}camera-recovery/`;
const listeners = new Set<() => void>();
const busy = new Set<string>();
let pending: readonly PendingCapture[] = [];
let restoring: Promise<void> | undefined;

export const getFailedCaptures = () => pending;
export const subscribeFailedCaptures = (notify: () => void) => {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
};
const update = (items: readonly PendingCapture[]) => {
  pending = items;
  listeners.forEach(notify => notify());
};

// Retry metadata is private to this device. Never persist a user object, an
// arbitrary input path, or any credentials. Only a failed app save gets here.
export const retainFailedCapture = async (item: FailedCapture) => {
  const id = `recover-${Date.now()}-${Math.random().toString(36).slice(2) || "0"}`;
  const { uri, createdAt, ratioLabel, colorAdjustment } = item.captureInput;
  const metadata = {
    ownerId: item.ownerId, projectId: item.projectId, projectName: item.projectName,
    saveScope: item.saveScope, createdAt, ratioLabel, colorAdjustment
  };
  const record: PendingCapture = { ...item, id, durable: false };
  if (directory) {
    const destination = `${directory}${id}.jpg`;
    try {
      await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
      await FileSystem.writeAsStringAsync(`${directory}${id}.json`, JSON.stringify(metadata));
      // A same-volume rename can still work when a second JPEG would not fit.
      await FileSystem.moveAsync({ from: uri, to: destination });
      record.captureInput = { ...item.captureInput, uri: destination };
      record.durable = true;
    } catch {
      // The original camera file is still usable even if persistence is unavailable.
    }
  }
  update([...pending, record]);
};

export const lockCaptureRecovery = (id: string, ownerId: string | null) => {
  if (busy.has(id) || !pending.some(item => item.id === id && item.ownerId === ownerId)) return false;
  busy.add(id);
  return true;
};
export const unlockCaptureRecovery = (id: string) => { busy.delete(id); };

export const finishCaptureRecovery = async (id: string, committed = false) => {
  const item = pending.find(entry => entry.id === id);
  if (!item || !busy.has(id)) return;
  try {
    await FileSystem.deleteAsync(item.captureInput.uri, { idempotent: true });
    if (directory) await FileSystem.deleteAsync(`${directory}${id}.json`, { idempotent: true }).catch(() => undefined);
  } catch (error) {
    // A committed photo must never be offered again. A retained file can be
    // cleaned at next startup, using its committed photo ID.
    if (!committed) throw error;
  } finally {
    unlockCaptureRecovery(id);
  }
  update(pending.filter(entry => entry !== item));
};

const restore = async () => {
  if (!directory || !(await FileSystem.getInfoAsync(directory)).exists) return;
  const names = (await FileSystem.readDirectoryAsync(directory))
    .filter(name => /^recover-[0-9]+-[a-z0-9]+\.json$/.test(name)).sort();
  if (!names.length) return;
  const [photos, deleted] = await Promise.all([getPhotos(), getDeletedPhotoIds()]);
  const committed = new Set(photos.map(photo => photo.id));
  for (const name of names) {
    const id = name.slice(0, -5);
    const uri = `${directory}${id}.jpg`;
    try {
      if (pending.some(item => item.id === id) || busy.has(id)) continue;
      if (committed.has(id) || deleted.has(id)) {
        // The process ended after the app commit, before cleaning the retry file.
        await FileSystem.deleteAsync(uri, { idempotent: true });
        await FileSystem.deleteAsync(directory + name, { idempotent: true });
        continue;
      }
      const data = JSON.parse(await FileSystem.readAsStringAsync(directory + name));
      if (!(await FileSystem.getInfoAsync(uri)).exists ||
          !(data.ownerId === null || typeof data.ownerId === "string") ||
          !(data.projectId === null || typeof data.projectId === "string") ||
          !["app", "app_device", "app_cloud", "all"].includes(data.saveScope) ||
          !Number.isFinite(Date.parse(data.createdAt))) continue;
      update([...pending, {
        id, durable: true, ownerId: data.ownerId, projectId: data.projectId,
        projectName: typeof data.projectName === "string" ? data.projectName : undefined,
        saveScope: data.saveScope,
        captureInput: { uri, createdAt: data.createdAt, ratioLabel: data.ratioLabel, colorAdjustment: data.colorAdjustment }
      }]);
    } catch {
      // A damaged entry must not prevent recovery of other captures.
    }
  }
};

export const restoreFailedCaptures = () => {
  restoring ??= restore().catch(error => {
    restoring = undefined;
    throw error;
  });
  return restoring;
};

export const getRetryTargets = (
  projectId: string | null, activeProjectId: string | null,
  original: CameraSaveTargets, current: CameraSaveTargets
): CameraSaveTargets => {
  if (projectId !== activeProjectId) throw new Error("촬영했던 프로젝트에서 다시 저장해 주세요.");
  return { app: true, device: original.device && current.device, cloud: original.cloud && current.cloud };
};
