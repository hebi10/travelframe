export const recordFilters = [
  { id: "all", label: "전체" },
  { id: "progress", label: "진행 중" },
  { id: "goal", label: "목표 달성" }
] as const;

export type RecordFilter = typeof recordFilters[number]["id"];
export type RecordSort = "recent" | "name";

type Card = {
  project: { name: string; updatedAt: string };
  summary: { photoCount: number; targetPhotoCount: number };
};

export function visibleProjectCards<T extends Card>(
  cards: readonly T[], filter: RecordFilter, sort: RecordSort
) {
  if (cards.length < 2) return cards;
  return cards.filter(({ summary }) => {
    const goal = summary.targetPhotoCount > 0 && summary.photoCount >= summary.targetPhotoCount;
    return filter === "all" || (filter === "goal" ? goal : !goal);
  }).sort((a, b) => sort === "name"
    ? a.project.name.localeCompare(b.project.name, "ko", { numeric: true })
    : Date.parse(b.project.updatedAt) - Date.parse(a.project.updatedAt));
}
