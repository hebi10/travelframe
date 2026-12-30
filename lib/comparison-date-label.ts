const DAY_MS = 24 * 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

// Match the Korean calendar dates used by the video overlays, regardless of device timezone.
const koreanDay = (createdAt: string) => Math.floor((Date.parse(createdAt) + KST_OFFSET_MS) / DAY_MS);

export const getComparisonDateLabel = (createdAt: string) => {
  const date = new Date(koreanDay(createdAt) * DAY_MS);
  if (!Number.isFinite(date.getTime())) return "";
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${month}.${day}`;
};

export const getComparisonDayGap = (before: string, after: string) => {
  const days = Math.abs(koreanDay(after) - koreanDay(before));
  return Number.isFinite(days) ? days : null;
};
