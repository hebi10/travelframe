export const emptyComparisonFields = () => ({ date: false, weight: false, bodyFat: false });
type Fields = ReturnType<typeof emptyComparisonFields>;

export const includedComparisonMetrics = <T extends { field: "weight" | "bodyFat" }>(
  metrics: readonly T[],
  fields: Fields
) => metrics.filter(metric => fields[metric.field] === true);
