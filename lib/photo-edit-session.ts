import { clearEditDraft, getEditDraft, isSameEditDraftSource, saveEditDraft } from "@/lib/photo-edit-draft";
import type { PhotoEditTransform } from "@/types/photo";

type Source = { uri: string; sourcePhotoId?: string; width?: number; height?: number };
export type EditDraftState = "loading" | "prompt" | "ready" | "conflict" | "unavailable";

export const hasPhotoEdits = (transform: PhotoEditTransform) =>
  transform.ratioLabel !== "Original" || transform.translateX !== 0 || transform.translateY !== 0 ||
  transform.scale !== 1 || transform.rotation !== 0;

// There is one legacy draft slot. Serialize writes with discard and never
// overwrite another image's work without an explicit decision.
let tail = Promise.resolve();
const serialize = <T>(action: () => Promise<T>) => {
  const result = tail.then(action);
  tail = result.then(() => undefined, () => undefined);
  return result;
};
export const readSessionDraft = () => serialize(getEditDraft);

export const saveSessionDraft = (
  source: Source, transform: PhotoEditTransform, state: EditDraftState, replaceOther = false
) => serialize(async () => {
  if (state !== "ready" && !(state === "conflict" && replaceOther)) return "blocked" as const;
  const existing = await getEditDraft();
  if (existing && !isSameEditDraftSource(existing, source) && !replaceOther) return "conflict" as const;
  if (!hasPhotoEdits(transform)) {
    if (existing && isSameEditDraftSource(existing, source)) await clearEditDraft();
    return "unchanged" as const;
  }
  await saveEditDraft({
    sourceUri: source.uri, sourcePhotoId: source.sourcePhotoId,
    width: source.width, height: source.height, transform
  });
  return "saved" as const;
});

export const discardSessionDraft = (source: Source) => serialize(async () => {
  const existing = await getEditDraft();
  if (existing && isSameEditDraftSource(existing, source)) await clearEditDraft();
});
