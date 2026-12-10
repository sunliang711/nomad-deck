import { isJobStopped } from './jobSelection.ts';

export function jobMaintenanceRisks(detail: any, english = false): string[] {
  const value = detail?.job;
  if (!value?.summary || isJobStopped(value)) return [];
  const summary = value.summary;
  const rawGroups = value.job?.TaskGroups || [];
  const risks: string[] = [];
  for (const group of summary.groups || []) {
    const raw = rawGroups.find((entry: any) => entry.Name === group.name);
    const reasons: string[] = [];
    if (summary.type === 'service' && group.count === 1) reasons.push(english ? 'single replica; maintenance may interrupt service' : '单副本，维护可能中断服务');
    if (group.volumes?.some((volume: any) => volume.type === 'host')) reasons.push(english ? 'Host Volume data depends on its backing path; replacement nodes need the same volume and available data' : 'Host Volume 的数据保留取决于宿主机路径，目标节点必须具备相同卷及可用数据，否则可能无法调度');
    if (group.volumes?.some((volume: any) => volume.type === 'csi')) reasons.push(english ? 'CSI attachment/access constraints may block migration' : 'CSI 挂载及访问模式可能限制迁移，需确认卷可卸载并重新挂载');
    const stateful = group.tasks?.some((task: any) => /(^|\/)(redis|postgres|mysql|mariadb|mongo|consul|registry)(:|@|$)/i.test(task.image || ''));
    if (stateful && !group.volumes?.length) reasons.push(english ? 'stateful image without a declared persistent volume; cross-node data retention is not guaranteed' : '有状态镜像未声明持久卷，临时盘/容器盘不保证跨节点数据保留；请先备份并配置 Host Volume 或 CSI');
    if (raw?.Networks?.some((network: any) => network.ReservedPorts?.some((port: any) => port.Value > 0))) reasons.push(english ? 'static port requires an available matching port on the destination' : '静态端口要求目标节点存在可用的相同端口');
    if (raw?.Tasks?.some((task: any) => task.Config?.volumes?.length)) reasons.push(english ? 'Docker bind mounts/local volumes require destination data checks' : 'Docker 目录挂载/本地卷需要核对目标节点路径及数据');
    if (raw?.Constraints?.length) reasons.push(english ? 'placement constraints may prevent migration to another node' : '节点放置约束可能阻止迁移到其他节点');
    if (reasons.length) risks.push(`${summary.namespace}/${summary.id} · ${group.name}: ${reasons.join(english ? '; ' : '；')}`);
  }
  return risks;
}
