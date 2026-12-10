import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Cluster } from '../../api/clusters.ts';
import {
  applyClusterDocker,
  getClusterDockerStatus,
  installDockerBatch,
  planClusterDockerUpgrade,
  putClusterDockerDefaults,
  upgradeClusterDocker,
  type ClusterDockerHost,
  type DockerUpgradePlan,
} from '../../api/docker.ts';
import { getJob, listJobs } from '../../api/jobs.ts';
import { useConfirm } from '../../components/ConfirmDialog';
import { useToast } from '../../components/Toast';
import { useI18n } from '../../lib/i18n';
import { jobMaintenanceRisks } from '../../lib/jobMaintenance';
import { isJobStopped } from '../../lib/jobSelection';
import { useOpsDrawer } from '../../lib/opsDrawer';
import { buildDockerConfigPayload, dockerConfigDraftFrom, emptyDockerConfigDraft, formatExtraDaemonJSONError, parseExtraDaemonJSON, type DockerConfigDraft } from './config';
import type { DockerBatch } from './DockerBatchProgress';

/** Docker defaults stored in a Nomad cluster's settings (secrets replaced by *_set flags). */
interface ClusterDockerDefaults {
  version?: string;
  auto_install?: boolean;
  pull_proxy?: { password_set?: boolean };
  [key: string]: unknown;
}

/**
 * Cluster policy tab state: the selected Nomad cluster, its Docker template
 * form, the template sync status of its clients and the rolling upgrade.
 * The state lives with the page so drafts survive switching tabs.
 */
export function useClusterDocker({
  clusters,
  settings,
  queryCluster,
  setErr,
  reload,
  saveInstallBatch,
}: {
  clusters: Cluster[];
  settings: Record<string, any>;
  queryCluster: string;
  setErr: (msg: string) => void;
  reload: () => Promise<void>;
  saveInstallBatch: (batch: DockerBatch | null) => void;
}) {
  const { locale, tr } = useI18n();
  const { openTask } = useOpsDrawer();
  const askConfirm = useConfirm();
  const toast = useToast();

  const [selectedClusterId, setSelectedClusterId] = useState<string>(() => queryCluster);
  useEffect(() => {
    if (queryCluster) setSelectedClusterId(queryCluster);
  }, [queryCluster]);
  const [upgradeTargetVer, setUpgradeTargetVer] = useState('');
  const [upgradePlan, setUpgradePlan] = useState<DockerUpgradePlan | null>(null);
  const [planBusy, setPlanBusy] = useState(false);
  const [upgradeBusy, setUpgradeBusy] = useState(false);
  const [upgradeDrain, setUpgradeDrain] = useState(true);
  const [upgradeConfirm, setUpgradeConfirm] = useState(false);
  const [upgradeAllowInt, setUpgradeAllowInt] = useState(false);

  const [clusterDefaultVer, setClusterDefaultVer] = useState('');
  const [clusterAutoInstall, setClusterAutoInstall] = useState(false);
  const [clusterCfg, setClusterCfg] = useState<DockerConfigDraft>(emptyDockerConfigDraft);
  const [defaultsBusy, setDefaultsBusy] = useState(false);

  const nomadClusters = useMemo(() => clusters.filter((c) => c.type === 'nomad'), [clusters]);
  const selectedCluster = useMemo(
    () => nomadClusters.find((c) => c.id === selectedClusterId) || nomadClusters[0] || null,
    [nomadClusters, selectedClusterId],
  );

  /** Called by the page after each load: keeps the selection valid and seeds the upgrade target. */
  const syncLoaded = useCallback((nextNomadClusters: Cluster[], nextSettings: Record<string, any>) => {
    setSelectedClusterId((cur) => {
      if (cur && nextNomadClusters.some((c) => c.id === cur)) return cur;
      return nextNomadClusters[0]?.id || '';
    });
    setUpgradeTargetVer((cur) => cur || nextSettings['defaults.docker_version'] || '');
  }, []);

  // 集群内各 Client 的 Docker 安装与配置同步状态（模板保存后据此提示下发或补装）。
  const [clusterDockerHosts, setClusterDockerHosts] = useState<ClusterDockerHost[]>([]);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncDrain, setSyncDrain] = useState(true);
  const loadClusterDockerHosts = useCallback(async () => {
    if (!selectedCluster?.id) {
      setClusterDockerHosts([]);
      return;
    }
    try {
      const r = await getClusterDockerStatus(selectedCluster.id);
      setClusterDockerHosts(r.hosts || []);
    } catch {
      setClusterDockerHosts([]);
    }
  }, [selectedCluster?.id]);
  useEffect(() => {
    void loadClusterDockerHosts();
  }, [loadClusterDockerHosts, selectedCluster?.settings]);

  const pendingDockerHosts = clusterDockerHosts.filter((h) => h.config_state === 'pending' || h.config_state === 'unknown');
  const absentDockerHosts = clusterDockerHosts.filter((h) => h.mode === 'absent');

  const confirmMaintenanceRisks = async () => {
    if (!selectedCluster) return false;
    try {
      const response = await listJobs(selectedCluster.id, { namespace: '*' });
      const activeJobs = (response.jobs || []).filter((job) => !isJobStopped(job));
      const risks: string[] = [];
      // 限制并发请求，完整读取每个 Job 后再允许进入维护确认。
      for (let offset = 0; offset < activeJobs.length; offset += 6) {
        const details = await Promise.all(activeJobs.slice(offset, offset + 6).map((job) => getJob(selectedCluster.id, job.namespace || 'default', job.id)));
        for (const detail of details) risks.push(...jobMaintenanceRisks(detail, locale === 'en'));
      }
      if (!risks.length) return true;
      return await askConfirm(tr('以下为集群内运行 Job 的维护风险。任务重新运行不能证明数据和连接恢复；请核对备份及目标节点存储后继续。\n\n', 'Running Jobs have the following maintenance risks. A running allocation does not prove data or connection recovery. Verify backups and destination storage before continuing.\n\n') + risks.join('\n\n'), {
        title: tr('维护前工作负载风险', 'Workload maintenance risks'),
        confirmText: tr('已核对，继续选择维护方案', 'Reviewed; continue'),
        danger: true,
      });
    } catch (ex: any) {
      setErr(tr('维护风险检查失败，请重试：', 'Maintenance risk check failed; retry: ') + ex.message);
      return false;
    }
  };

  const handleApplyClusterDocker = async () => {
    if (!selectedCluster || syncBusy) return;
    if (!(await confirmMaintenanceRisks())) return;
    const ok = await askConfirm(
      tr(
        syncDrain
          ? `将按集群模板逐台下发 ${pendingDockerHosts.length} 台主机的 daemon.json：每台先疏散工作负载、重启 Docker、等待 Nomad Docker 驱动恢复健康后恢复调度，再处理下一台。确认继续？`
          : `将按集群模板逐台下发 ${pendingDockerHosts.length} 台主机的 daemon.json。未勾选疏散：Docker 重启时 Nomad 会原地重启这些主机上的容器任务，单副本服务会短暂中断。确认继续？`,
        syncDrain
          ? `Apply daemon.json on ${pendingDockerHosts.length} host(s) one at a time, draining each first. Continue?`
          : `Apply daemon.json on ${pendingDockerHosts.length} host(s) without draining; containers on each host restart. Continue?`,
      ),
      { title: tr('下发 Docker 配置', 'Apply Docker Config'), confirmText: tr('开始下发', 'Apply') },
    );
    if (!ok) return;
    setSyncBusy(true);
    setErr('');
    try {
      const res = await applyClusterDocker(selectedCluster.id, { drain: syncDrain });
      if (res?.task?.id) openTask(res.task.id, tr(`下发 Docker 配置：${selectedCluster.name}`, `Apply Docker Config: ${selectedCluster.name}`));
    } catch (ex: any) {
      setErr(ex?.message || tr('下发 Docker 配置失败', 'Failed to apply Docker config'));
    } finally {
      setSyncBusy(false);
    }
  };

  const handleInstallMissingDocker = async () => {
    if (!selectedCluster || syncBusy || absentDockerHosts.length === 0) return;
    setSyncBusy(true);
    setErr('');
    try {
      const res = await installDockerBatch({
        node_ids: absentDockerHosts.map((h) => h.node_id),
        version: clusterDefaultVer.trim(),
      });
      const results = res?.results || [];
      const failed = results.filter((r) => r.error);
      const started = results.filter((r) => r.task_id);
      saveInstallBatch({ version: clusterDefaultVer.trim(), items: results.map((item) => ({ ...item, node_name: clusterDockerHosts.find((host) => host.node_id === item.node_id)?.node || item.node_id })) });
      if (started.length) toast.success(tr(`已提交 ${started.length} 台主机的 Docker 安装任务`, `Started Docker install on ${started.length} host(s)`));
      if (failed.length) setErr(failed.map((f) => `${clusterDockerHosts.find((h) => h.node_id === f.node_id)?.node || f.node_id}：${f.error}`).join('；'));
    } catch (ex: any) {
      setErr(ex?.message || tr('批量安装 Docker 失败', 'Failed to install Docker'));
    } finally {
      setSyncBusy(false);
    }
  };

  // Sync cluster defaults form when selected cluster changes
  useEffect(() => {
    if (!selectedCluster) return;
    const dd = (selectedCluster.settings?.docker_defaults || {}) as ClusterDockerDefaults;
    setClusterDefaultVer(dd.version || '');
    setClusterAutoInstall(Boolean(dd.auto_install));
    setClusterCfg(dockerConfigDraftFrom(dd, Boolean(dd.pull_proxy?.password_set)));
    setUpgradePlan(null);
    if (!upgradeTargetVer) {
      setUpgradeTargetVer(dd.version || settings['defaults.docker_version'] || '');
    }
  }, [selectedCluster?.id, selectedCluster?.settings]);

  const handlePlanClusterUpgrade = async () => {
    if (!selectedCluster || !upgradeTargetVer.trim() || planBusy) return;
    setPlanBusy(true);
    setErr('');
    try {
      const res = await planClusterDockerUpgrade(selectedCluster.id, upgradeTargetVer.trim());
      setUpgradePlan(res.plan || null);
    } catch (ex: any) {
      setErr(ex?.message || tr('生成升级预演失败', 'Failed to generate upgrade plan'));
    } finally {
      setPlanBusy(false);
    }
  };

  const handleStartClusterUpgrade = async () => {
    if (!selectedCluster || !upgradeTargetVer.trim() || upgradeBusy) return;
    if (!(await confirmMaintenanceRisks())) return;
    const upgradeTargets = upgradePlan?.items?.filter((i) => i.action === 'upgrade').length;
    const confirmed = await askConfirm(
      tr(
        `将对集群「${selectedCluster.name}」内符合条件的托管 Docker Client 逐台滚动升级到 ${upgradeTargetVer.trim()}${upgradeTargets !== undefined ? `（预计 ${upgradeTargets} 台主机）` : ''}，任一节点失败将自动熔断。确认继续？`,
        `Roll out Docker ${upgradeTargetVer.trim()} across managed Client nodes in cluster "${selectedCluster.name}"${upgradeTargets !== undefined ? ` (${upgradeTargets} host(s))` : ''}, aborting on first failure. Continue?`,
      ),
      {
        title: tr('确认集群 Docker 滚动升级', 'Confirm Cluster Docker Rolling Upgrade'),
        confirmText: tr('开始滚动升级', 'Start Rolling Upgrade'),
      },
    );
    if (!confirmed) return;
    setUpgradeBusy(true);
    setErr('');
    try {
      const res = await upgradeClusterDocker(selectedCluster.id, {
        version: upgradeTargetVer.trim(),
        drain: upgradeDrain,
        confirm: upgradeConfirm,
        allow_interruption: upgradeAllowInt,
      });
      if (res?.task?.id) {
        openTask(res.task.id, tr(`集群滚动升级 Docker：${selectedCluster.name}`, `Cluster Docker Upgrade: ${selectedCluster.name}`));
        void reload();
      }
    } catch (ex: any) {
      setErr(ex?.message || tr('发起集群 Docker 滚动升级失败', 'Failed to start cluster Docker upgrade'));
    } finally {
      setUpgradeBusy(false);
    }
  };

  const handleSaveClusterDefaults = async () => {
    if (!selectedCluster || defaultsBusy) return;
    const parsedExtra = parseExtraDaemonJSON(clusterCfg.extra_daemon_json);
    if (!parsedExtra.ok) {
      setErr(formatExtraDaemonJSONError(parsedExtra.error, tr));
      return;
    }
    setDefaultsBusy(true);
    setErr('');
    try {
      const cfgPayload = buildDockerConfigPayload(clusterCfg, { includeDataRoot: true });
      await putClusterDockerDefaults(selectedCluster.id, {
        version: clusterDefaultVer.trim(),
        auto_install: clusterAutoInstall,
        ...cfgPayload,
      });
      toast.success(tr(`已保存集群「${selectedCluster.name}」的 Docker 默认模板`, `Saved Docker defaults for "${selectedCluster.name}"`));
      await reload();
      await loadClusterDockerHosts();
    } catch (ex: any) {
      setErr(ex?.message || tr('保存集群 Docker 默认配置失败', 'Failed to save cluster Docker defaults'));
    } finally {
      setDefaultsBusy(false);
    }
  };

  return {
    nomadClusters,
    selectedCluster,
    setSelectedClusterId,
    syncLoaded,
    upgradeTargetVer,
    setUpgradeTargetVer,
    upgradePlan,
    setUpgradePlan,
    planBusy,
    upgradeBusy,
    upgradeDrain,
    setUpgradeDrain,
    upgradeConfirm,
    setUpgradeConfirm,
    upgradeAllowInt,
    setUpgradeAllowInt,
    clusterDefaultVer,
    setClusterDefaultVer,
    clusterAutoInstall,
    setClusterAutoInstall,
    clusterCfg,
    setClusterCfg,
    defaultsBusy,
    clusterDockerHosts,
    loadClusterDockerHosts,
    pendingDockerHosts,
    absentDockerHosts,
    syncBusy,
    syncDrain,
    setSyncDrain,
    handleApplyClusterDocker,
    handleInstallMissingDocker,
    handlePlanClusterUpgrade,
    handleStartClusterUpgrade,
    handleSaveClusterDefaults,
  };
}

export type ClusterDockerState = ReturnType<typeof useClusterDocker>;
