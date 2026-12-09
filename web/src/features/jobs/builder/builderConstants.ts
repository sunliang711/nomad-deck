import { type BuilderResult, type HCLDocument, type NodePath } from '../../../lib/hclBuilder';

export interface VisualJobBuilderHandle {
  flush: () => Promise<BuilderResult>;
}

export interface VisualJobBuilderProps {
  clusterId: string;
  source: string;
  initialDocument?: HCLDocument;
  onDocumentChange?: (document: HCLDocument) => void;
  readOnly: boolean;
  onSourceChange: (source: string) => void;
  onValidityChange: (valid: boolean) => void;
}

export const LABELS: Record<string, string> = {
  job: 'Job 名称',
  group: 'Group 名称',
  task: 'Task 名称',
  variable: '变量名称',
  volume: 'Volume 名称',
  port: '端口标签',
  device: '设备名称',
  action: 'Action 名称',
  region: 'Region 名称',
};

export const LABELS_EN: Record<string, string> = {
  job: 'Job Name',
  group: 'Group Name',
  task: 'Task Name',
  variable: 'Variable Name',
  volume: 'Volume Name',
  port: 'Port Label',
  device: 'Device Name',
  action: 'Action Name',
  region: 'Region Name',
};

export const ENUM_VALUES: Record<string, string[]> = {
  'Job.type': ['service', 'batch', 'system', 'sysbatch'],
  'Service.provider': ['nomad', 'consul'],
  'Service.address_mode': ['auto', 'host', 'driver', 'alloc', 'alloc_ipv6'],
  'ServiceCheck.type': ['http', 'tcp', 'script', 'grpc'],
  'ServiceCheck.address_mode': ['host', 'driver', 'alloc', 'alloc_ipv6'],
  'NetworkResource.mode': ['host', 'bridge'],
  'TaskLifecycle.hook': ['prestart', 'poststart', 'poststop'],
  'RestartPolicy.mode': ['fail', 'delay'],
  'ReschedulePolicy.delay_function': ['constant', 'exponential', 'fibonacci'],
  'VolumeRequest.type': ['host', 'csi'],
  'Vault.change_mode': ['restart', 'signal', 'noop'],
  'Template.change_mode': ['restart', 'signal', 'noop', 'script'],
};

export const JOB_TYPES = [
  { id: 'service', title: '长期服务', titleEn: 'Service', desc: '持续在线运行，异常自动拉起（如 Web / DB）', descEn: 'Long-running service with auto-restart (e.g. Web / DB)' },
  { id: 'batch', title: '批处理任务', titleEn: 'Batch', desc: '执行完成后自动退出（如备份 / 迁移脚本）', descEn: 'Runs to completion and exits (e.g. backup / migration)' },
  { id: 'system', title: '全节点守护', titleEn: 'System', desc: '在每个满足条件的 Client 上各跑 1 份', descEn: 'Runs one allocation on every eligible client node' },
  { id: 'sysbatch', title: '全节点批处理', titleEn: 'Sysbatch', desc: '在所有节点各执行一次短任务后结束', descEn: 'Runs a short batch task once on every client node' },
];

export const RESOURCE_PRESETS = [
  { label: '微型', labelEn: 'Micro', cpu: 100, memory: 128, hint: '100 MHz · 128 MiB' },
  { label: '轻量', labelEn: 'Small', cpu: 200, memory: 256, hint: '200 MHz · 256 MiB' },
  { label: '标准', labelEn: 'Standard', cpu: 500, memory: 512, hint: '500 MHz · 512 MiB' },
  { label: '高性能', labelEn: 'High', cpu: 1000, memory: 1024, hint: '1000 MHz · 1 GiB' },
];

export const QUICK_DOCKER_IMAGES = [
  'nginx:alpine',
  'postgres:17-bookworm',
  'redis:7-alpine',
  'alpine:3.20',
];

export const CRON_PRESETS = [
  { label: '每 5 分钟', labelEn: 'Every 5m', value: '*/5 * * * *' },
  { label: '每小时', labelEn: 'Hourly', value: '0 * * * *' },
  { label: '每天 02:00', labelEn: 'Daily 02:00', value: '0 2 * * *' },
];

export const JOB_HANDLED_BLOCKS = new Set(['group', 'update', 'periodic', 'constraint']);
export const GROUP_HANDLED_BLOCKS = new Set(['task', 'network', 'service', 'ephemeral_disk', 'restart', 'volume']);
export const TASK_HANDLED_BLOCKS = new Set(['config', 'resources', 'env', 'vault', 'template', 'volume_mount', 'service']);

export function samePath(a: NodePath, b: NodePath): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function literalValue(expression: string, kind: string): string | number | boolean | string[] | undefined {
  try {
    const value = JSON.parse(expression);
    if (kind === 'list' && Array.isArray(value) && value.every((item) => typeof item === 'string')) return value;
    if (
      (kind === 'string' && typeof value === 'string') ||
      (kind === 'number' && typeof value === 'number') ||
      (kind === 'bool' && typeof value === 'boolean')
    ) {
      return value;
    }
  } catch {
    // Heredocs, traversals and function calls remain native HCL expressions.
  }
  return undefined;
}

export const DOCKER_NETWORK_MODES = ['bridge', 'host', 'none'];

export type FormSection = 'base' | 'network' | 'storage' | 'secrets' | 'advanced';