// Nomad Deployment 的状态说明翻译与“是否需要手动放行”判断。

const DESCRIPTIONS: Array<[RegExp, string, string]> = [
  [/^Deployment is running but requires manual promotion/i, '正在部署，等待手动放行（Promote）', 'Running; waiting for manual promotion'],
  [/^Deployment is running pending automatic promotion/i, '正在部署，等待自动放行', 'Running; waiting for automatic promotion'],
  [/^Deployment is running/i, '正在部署', 'Deployment is running'],
  [/^Deployment completed successfully/i, '部署已成功完成', 'Deployment completed successfully'],
  [/^Deployment is paused/i, '部署已暂停', 'Deployment is paused'],
  [/^Failed due to unhealthy allocations/i, '实例不健康，部署失败', 'Failed due to unhealthy allocations'],
  [/^Failed due to progress deadline/i, '超过进度截止时间，部署失败', 'Failed due to progress deadline'],
  [/^Deployment marked as failed/i, '部署已被标记为失败', 'Deployment marked as failed'],
  [/^Cancelled because job is stopped/i, 'Job 已停止，部署取消', 'Cancelled because the job is stopped'],
  [/^Cancelled due to newer version of job/i, '已被更新的 Job 版本取代', 'Superseded by a newer job version'],
  [/^Deployment is pending/i, '部署等待中', 'Deployment is pending'],
];

export function deploymentDescription(desc: string | undefined, tr: (zh: string, en: string) => string): string {
  if (!desc) return '';
  for (const [re, zh, en] of DESCRIPTIONS) {
    if (re.test(desc)) return tr(zh, en);
  }
  return desc;
}

// deploymentNeedsPromotion 只有存在尚未放行的金丝雀实例时才需要 Promote。
export function deploymentNeedsPromotion(d: any): boolean {
  const groups = d?.TaskGroups && typeof d.TaskGroups === 'object' ? Object.values(d.TaskGroups) : [];
  return groups.some((g: any) => Number(g?.DesiredCanaries) > 0 && !g?.Promoted);
}
