export interface OperationLogChunk { step_id: string; node_id?: string; node_name?: string; name?: string; data: string }

// 按步骤拼接分片，避免并行主机的半行日志混在一起。
export function formatOperationLogs(chunks: OperationLogChunk[], nodeFilter = ''): string {
  const pending = new Map<string, { source: string; text: string }>();
  const lines: string[] = [];
  for (const chunk of chunks) {
    if (nodeFilter && (chunk.node_id || 'control') !== nodeFilter) continue;
    const source = `[${chunk.node_name || chunk.node_id || 'control-plane'} / ${chunk.name || chunk.step_id}]`;
    const text = (pending.get(chunk.step_id)?.text || '') + chunk.data;
    const parts = text.split('\n');
    const rest = parts.pop() || '';
    for (const line of parts) lines.push(`${source} ${line}\n`);
    pending.set(chunk.step_id, { source, text: rest });
  }
  for (const value of pending.values()) if (value.text) lines.push(`${value.source} ${value.text}\n`);
  return lines.join('');
}
