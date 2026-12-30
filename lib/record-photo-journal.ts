import { getBodyProjectPhotos } from "@/lib/body-frame-camera-project";
import { getBodyFrameComparisonCandidates } from "@/lib/body-frame-photo-compare";
import { getComparisonDayGap } from "@/lib/comparison-date-label";
import type { PhotoItem } from "@/types/photo";

export function getRecordPhotoJournal(photos: PhotoItem[], projectId?: string) {
  const records = projectId ? getBodyProjectPhotos(photos, projectId) : [];
  // Use the comparison screen's order, including the user's manual reordering.
  const ordered = projectId ? getBodyFrameComparisonCandidates(records, projectId) : [];
  const first = ordered[0] ?? records.find(photo => photo.id && (photo.previewUri || photo.uri));
  const latest = ordered.length > 1 ? ordered[ordered.length - 1] : null;
  const days = first && latest ? getComparisonDayGap(first.createdAt, latest.createdAt) : null;
  const title = records.length === 0
    ? "첫 기록을 시작해 보세요"
    : records.length === 1
      ? "나의 첫 기록"
      : days === null
        ? "나의 기록"
        : days === 0 ? "같은 날의 기록" : `${days}일간의 기록`;

  return { first, latest, ordered, title, count: records.length };
}
