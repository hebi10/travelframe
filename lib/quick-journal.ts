import type { BodyProject } from "@/types/body-project";
import type { PhotoItem } from "@/types/photo";

export const quickJournalProject = {
  name: "나의 눈바디",
  targetPhotoCount: 100,
  referenceMode: "latest",
  saveMode: "app_only"
} as const;

// Yield to the user's own reference. Other drawing guides can still be combined with a photo.
export const showJournalGuide = (
  visible: boolean, guide: string, referenceVisible: boolean, adjusting: boolean
) => visible && (guide !== "person" || !referenceVisible || adjusting);

export const nextJournalTimer = (seconds: number) =>
  seconds === 0 ? 3 : seconds === 3 ? 10 : 0;

// Order and sequence can change after an import. Only review a persisted, matching ID.
export function getJournalReview(
  photos: readonly Pick<PhotoItem, "projectId" | "id" | "uri" | "sequence">[],
  projectId: string | null,
  capturedId: string | null
) {
  if (!projectId || !capturedId) return null;
  let saved = false;
  let prior = false;
  for (const photo of photos) {
    if (photo.projectId !== projectId || !photo.id || !photo.uri) continue;
    if (photo.id === capturedId) saved = true;
    else if (Number.isInteger(photo.sequence) && (photo.sequence ?? 0) > 0) prior = true;
  }
  return !saved ? null : prior ? "compare" : "first";
}

export const shouldOpenJournalImport = (
  request: string | undefined,
  projectId: string | undefined,
  project: Pick<BodyProject, "id" | "archived"> | null | undefined
) => request === "1" && !!project && !project.archived && project.id === projectId;
