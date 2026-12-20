import type { PhotoItem } from "@/types/photo";

export type ComparisonOrder = "sequence" | "date";
type ComparisonPhoto = Pick<PhotoItem, "id" | "projectId" | "sequence" | "createdAt">;

const bySequence = (a: ComparisonPhoto, b: ComparisonPhoto) =>
  (a.sequence ?? 0) - (b.sequence ?? 0) ||
  (a.createdAt ?? "").localeCompare(b.createdAt ?? "") ||
  a.id.localeCompare(b.id);

export const hasReversedComparisonDates = (
  pair: { before: ComparisonPhoto; after: ComparisonPhoto } | null
) => Boolean(pair && Date.parse(pair.before.createdAt) > Date.parse(pair.after.createdAt));

const orderPhotos = <T extends ComparisonPhoto>(
  photos: T[],
  projectId: string,
  order: ComparisonOrder
) => photos
    .filter(
      (photo) =>
        photo.projectId === projectId &&
        typeof photo.sequence === "number" &&
        Number.isInteger(photo.sequence) &&
        photo.sequence > 0 &&
        (order !== "date" || Number.isFinite(Date.parse(photo.createdAt)))
    )
    .sort(order === "date"
      ? (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || bySequence(a, b)
      : bySequence);

export const getBodyFrameComparisonPhotos = <T extends ComparisonPhoto>(
  photos: T[],
  projectId: string,
  order: ComparisonOrder = "sequence"
): { before: T; after: T } | null => {
  const ordered = orderPhotos(photos, projectId, order);
  if (ordered.length < 2) return null;
  return { before: ordered[0], after: ordered[ordered.length - 1] };
};

export const getBodyFrameComparisonCandidates = <T extends Pick<PhotoItem, "id" | "projectId" | "sequence" | "createdAt" | "uri">>(
  photos: T[],
  projectId: string,
  order: ComparisonOrder = "sequence"
): T[] => orderPhotos(
  photos.filter(photo =>
    typeof photo.id === "string" && photo.id.length > 0 &&
    typeof photo.uri === "string" && photo.uri.length > 0
  ),
  projectId,
  order
);

export const selectBodyFrameComparisonPhotos = <T extends Pick<PhotoItem, "id" | "projectId" | "sequence" | "createdAt" | "uri">>(
  photos: T[],
  projectId: string,
  beforeId: string,
  afterId: string,
  order: ComparisonOrder = "sequence"
): { before: T; after: T } | null => {
  if (!beforeId || !afterId || beforeId === afterId) return null;
  const pair = getBodyFrameComparisonCandidates(
    photos.filter(photo => photo.id === beforeId || photo.id === afterId),
    projectId, order
  );
  const [before, after] = pair;
  if (before?.id !== beforeId || after?.id !== afterId) return null;
  if (order === "sequence" && before.sequence === after.sequence) return null;
  return { before, after };
};
