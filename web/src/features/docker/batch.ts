export interface DockerBatchItem {
  node_id: string;
  node_name: string;
  task_id?: string;
  error?: string;
}

export function dockerBatchCounts(items: DockerBatchItem[], statuses: Record<string, string>) {
  const counts = { total: items.length, active: 0, success: 0, failed: 0 };
  for (const item of items) {
    const status = item.task_id ? statuses[item.task_id] : '';
    if (item.error || ['failed', 'canceled', 'interrupted', 'pending_reconcile'].includes(status)) counts.failed++;
    else if (status === 'success') counts.success++;
    else counts.active++;
  }
  return counts;
}
