// 期望副本数仅来自 Job 定义，不能由运行中实例数推断。
export function desiredGroupCounts(detail: any): Record<string, number> {
  const result: Record<string, number> = {};
  const value = detail?.job;
  const groups = value?.summary?.groups ?? value?.job?.TaskGroups ?? value?.TaskGroups ?? [];
  for (const group of groups) {
    const name = group?.name ?? group?.Name;
    const count = group?.count ?? group?.Count;
    if (name && Number.isInteger(count) && count >= 0) result[name] = count;
  }
  return result;
}
