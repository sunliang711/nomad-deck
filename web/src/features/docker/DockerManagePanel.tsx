import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getDocker, putDockerConfig, runDockerAction as submitDockerAction, testDockerPullProxy, type DockerView } from '../../api/docker.ts';
import { revealHostProxyPassword } from '../../api/nodes.ts';
import { getSettings } from '../../api/settings.ts';
import { useToast } from '../../components/Toast';
import { Badge, Button, ErrorAlert, Input, StatusBadge } from '../../components/UI';
import { useI18n } from '../../lib/i18n';
import { infraHostPath } from '../../lib/infraNavigation';
import { useOpsDrawer } from '../../lib/opsDrawer';
import {
  buildDockerConfigPayload,
  dockerConfigDraftFrom,
  emptyDockerConfigDraft,
  formatExtraDaemonJSONError,
  parseExtraDaemonJSON,
  type DockerConfigDraft,
} from './config';
import { dockerHostPath } from './navigation';
import { DockerPullProxyFields, DockerDaemonConfigFields } from './DockerConfigFields';

export interface DockerManageTarget {
  id: string;
  name: string;
}

export interface DockerProxyTestResult {
  ok: boolean;
  registry: string;
  status_code: number;
  duration_ms: number;
  error?: string;
}

export function DockerManagePanel({
  node,
  section = 'config',
  onTaskSubmitted,
}: {
  node: DockerManageTarget | null;
  section?: 'config' | 'proxy';
  onTaskSubmitted?: () => Promise<void> | void;
}) {
  const { tr } = useI18n();
  const { openTask } = useOpsDrawer();
  const toast = useToast();

  const [dockerInfo, setDockerInfo] = useState<DockerView | null>(null);
  const [dockerErr, setDockerErr] = useState('');
  const [dockerBusy, setDockerBusy] = useState(false);
  const [dockerVer, setDockerVer] = useState('');
  const [dockerInstallProxyEnabled, setDockerInstallProxyEnabled] = useState(false);
  const [dockerDrain, setDockerDrain] = useState(false);
  const [dockerConfirm, setDockerConfirm] = useState(false);
  const [dockerAllowInterruption, setDockerAllowInterruption] = useState(false);
  const [dockerCfg, setDockerCfg] = useState<DockerConfigDraft>(emptyDockerConfigDraft);
  const [proxyTestRes, setProxyTestRes] = useState<DockerProxyTestResult | null>(null);

  const loadDockerInfo = useCallback(
    async (isActive?: () => boolean) => {
      if (!node) return;
      setDockerInfo(null);
      setDockerErr('');
      setProxyTestRes(null);
      setDockerBusy(true);
      try {
        const [res, defaults] = await Promise.all([
          getDocker(node.id),
          getSettings(),
        ]);
        if (isActive && !isActive()) return;
        // 未安装时留空表示沿用有效版本（主机覆盖 → 集群模板 → 仓库最新版），不预填系统值以免误导。
        setDockerVer(
          res.docker?.mode === 'absent'
            ? res.docker?.host_config?.version || ''
            : res.docker?.host_config?.version || (defaults.settings?.['defaults.docker_version'] as string | undefined) || '',
        );
        setDockerInstallProxyEnabled(
          Boolean(defaults.settings?.['proxy.use_for_docker_install'] ?? defaults.settings?.['proxy.use_for_releases']),
        );
        // Nomad's Docker driver can end tasks when the daemon connection closes.
        setDockerDrain(Boolean(res.docker?.cluster_id));
        setDockerConfirm(false);
        setDockerAllowInterruption(false);
        setDockerInfo(res.docker);
        const hostCfg = res.docker?.host_config || {};
        setDockerCfg(dockerConfigDraftFrom(hostCfg, Boolean(hostCfg.pull_proxy_password_set)));
      } catch (ex: any) {
        if (!isActive || isActive()) {
          setDockerErr(ex?.message || tr('加载 Docker 信息失败', 'Failed to load Docker info'));
        }
      } finally {
        if (!isActive || isActive()) {
          setDockerBusy(false);
        }
      }
    },
    [node?.id, tr],
  );

  useEffect(() => {
    if (!node) return;
    let active = true;
    void loadDockerInfo(() => active);
    return () => {
      active = false;
    };
  }, [node?.id, loadDockerInfo]);

  const runDockerAction = async (action: 'install' | 'upgrade' | 'adopt') => {
    if (!node || dockerBusy) return;
    setDockerErr('');
    setDockerBusy(true);
    try {
      const res = await submitDockerAction(node.id, action, {
        version: dockerVer.trim(),
        drain: dockerDrain,
        confirm: dockerConfirm,
        allow_interruption: dockerAllowInterruption,
      });
      if (res.task?.id) {
        openTask(
          res.task.id,
          tr(
            `Docker ${action === 'install' ? '安装' : action === 'upgrade' ? '升级' : '转为托管'}：${node.name}`,
            `Docker ${action === 'install' ? 'Install' : action === 'upgrade' ? 'Upgrade' : 'Adopt'}: ${node.name}`,
          ),
        );
        await onTaskSubmitted?.();
      }
    } catch (ex: any) {
      setDockerErr(ex?.message || tr(`Docker ${action} 失败`, `Docker ${action} failed`));
    } finally {
      setDockerBusy(false);
    }
  };

  const saveDockerCfg = async () => {
    if (!node || dockerBusy) return;
    setDockerErr('');
    if (dockerInfo?.mode !== 'external') {
      const parsedExtra = parseExtraDaemonJSON(dockerCfg.extra_daemon_json, { allowNull: true });
      if (!parsedExtra.ok) {
        setDockerErr(formatExtraDaemonJSONError(parsedExtra.error, tr));
        return;
      }
    }
    setDockerBusy(true);
    try {
      const payload = buildDockerConfigPayload(dockerCfg, {
        includeDataRoot: dockerInfo?.mode === 'absent',
        externalOnly: dockerInfo?.mode === 'external',
        host: true,
      });
      const res = await putDockerConfig(node.id, payload);
      if (res?.task?.id) {
        openTask(res.task.id, tr(`更新 Docker 配置：${node.name}`, `Update Docker Config: ${node.name}`));
        await onTaskSubmitted?.();
      } else {
        toast.success(tr('已保存节点 Docker 预配置（安装时自动生效）', 'Saved node Docker pre-config (applied on install)'));
        await loadDockerInfo();
        await onTaskSubmitted?.();
      }
    } catch (ex: any) {
      setDockerErr(ex?.message || tr('保存 Docker 配置失败', 'Failed to save Docker config'));
    } finally {
      setDockerBusy(false);
    }
  };

  const testDockerProxy = async () => {
    if (!node || dockerBusy) return;
    setDockerErr('');
    setProxyTestRes(null);
    setDockerBusy(true);
    try {
      const payload = buildDockerConfigPayload(dockerCfg, {
        includeDataRoot: dockerInfo?.mode === 'absent',
        externalOnly: dockerInfo?.mode === 'external',
        host: true,
      });
      const res = await testDockerPullProxy(node.id, payload);
      const r = res.result;
      setProxyTestRes(r);
      if (r.ok) {
        toast.success(tr(`代理测试通过（HTTP ${r.status_code}，${r.duration_ms}ms）`, `Proxy test passed (HTTP ${r.status_code}, ${r.duration_ms}ms)`));
      } else {
        toast.error(r.error || tr(`代理测试失败（HTTP ${r.status_code}）`, `Proxy test failed (HTTP ${r.status_code})`));
      }
    } catch (ex: any) {
      setDockerErr(ex?.message || tr('代理测试失败', 'Proxy test failed'));
    } finally {
      setDockerBusy(false);
    }
  };

  if (!node) return null;

  return (
    <div className="space-y-4">
      <ErrorAlert message={dockerErr} onClose={() => setDockerErr('')} />
      {!dockerInfo && (
        <div className="flex flex-col items-center gap-3 py-8 text-center text-sm text-slate-500">
          <p role="status">
            {dockerBusy ? tr('正在读取 Docker 状态…', 'Loading Docker status...') : tr('无法读取 Docker 信息，请重试。', 'Unable to load Docker info; please retry.')}
          </p>
          {!dockerBusy && (
            <Button size="sm" onClick={() => void loadDockerInfo()}>
              {tr('重新读取', 'Retry')}
            </Button>
          )}
        </div>
      )}
      {dockerInfo && (
        <div className="space-y-4 text-xs">
          <div className="grid gap-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-950 sm:grid-cols-3">
            <div>
              {tr('管理方式：', 'Mode: ')}
              <span className="font-semibold">
                {{
                  absent: tr('未安装', 'Not Installed'),
                  managed: tr('平台托管', 'Managed'),
                  external: tr('外部安装', 'External'),
                }[dockerInfo.mode as string] || dockerInfo.mode}
              </span>
            </div>
            <div>
              {tr('版本：', 'Version: ')}<span className="font-mono">{dockerInfo.version || '-'}</span>
            </div>
            <div>
              {tr('状态：', 'Status: ')}{dockerInfo.mode === 'absent' ? <Badge tone="neutral">{tr('未安装', 'Not Installed')}</Badge> : <StatusBadge value={dockerInfo.status} />}
            </div>
            {dockerInfo.config_state && (
              <div className="sm:col-span-3 flex flex-wrap items-center gap-2">
                {dockerInfo.config_state === 'synced' && <Badge tone="green">{tr('守护进程配置已同步', 'Daemon config in sync')}</Badge>}
                {dockerInfo.config_state === 'pending' && (
                  <>
                    <Badge tone="amber">{tr('有未下发的配置变更', 'Config changes not applied')}</Badge>
                    <span className="text-amber-700 dark:text-amber-300">
                      {section === 'proxy'
                        ? tr('集群模板、系统代理或集群成员变化后，主机上的配置还是旧的；点击下方「应用镜像拉取代理」下发。', 'The cluster template, system proxy or cluster members changed since the last apply; click Apply Pull Proxy below.')
                        : tr('集群模板、系统代理或集群成员变化后，主机上的 daemon.json 还是旧的；点击下方「应用守护进程配置」下发。', 'The cluster template, system proxy or cluster members changed since the last apply; click Apply Daemon Config below.')}
                    </span>
                  </>
                )}
                {dockerInfo.config_state === 'unknown' && (
                  <Badge tone="neutral">{tr('未记录下发状态（下发一次后开始跟踪）', 'Apply state unknown (tracked after the next apply)')}</Badge>
                )}
              </div>
            )}
            {dockerInfo.repository && (
              <div className="sm:col-span-3 text-slate-500 dark:text-slate-400">
                {tr('软件源：', 'Repository: ')}<span className="font-mono">{dockerInfo.repository}</span>
              </div>
            )}
            {dockerInfo.unsupported_reason && (
              <div className="sm:col-span-3 text-amber-700 dark:text-amber-300">
                {dockerInfo.unsupported_reason}
              </div>
            )}
          </div>

          {section === 'config' && (
            <>
              <div className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                <div className="text-sm font-semibold">{dockerInfo.mode === 'absent' ? tr('1. 安装容器运行环境', '1. Install Container Runtime') : tr('版本与维护', 'Version & Maintenance')}</div>
                <p className="text-xs leading-5 text-slate-500">
                  {tr(
                    'Docker 用于支撑 Nomad Client 运行容器任务。安装包由控制面下载、验签并分发到当前主机。',
                    'Docker powers Nomad Client container workloads. Packages are downloaded, verified, and distributed from the control plane.',
                  )}
                </p>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="w-48">
                    <Input
                      label={dockerInfo.mode === 'absent' ? tr('安装版本（可选）', 'Version (optional)') : tr('目标版本', 'Target Version')}
                      placeholder={
                        dockerInfo.mode === 'absent'
                          ? dockerInfo.cluster_defaults?.version
                            ? tr(`继承：${dockerInfo.cluster_defaults.version}`, `Inherited: ${dockerInfo.cluster_defaults.version}`)
                            : tr('默认：最新版', 'Default: latest')
                          : tr('请输入完整版本号', 'Enter full version')
                      }
                      value={dockerVer}
                      onChange={(e) => setDockerVer(e.target.value)}
                    />
                  </div>
                  {dockerInfo.mode === 'absent' && (
                    <Button variant="primary" loading={dockerBusy} onClick={() => void runDockerAction('install')}>
                      {tr('安装 Docker', 'Install Docker')}
                    </Button>
                  )}
                  {dockerInfo.mode === 'managed' && (
                    <Button loading={dockerBusy} disabled={!dockerVer.trim()} onClick={() => void runDockerAction('upgrade')}>
                      {tr('升级 Docker', 'Upgrade Docker')}
                    </Button>
                  )}
                  {dockerInfo.mode === 'external' && (
                    <Button loading={dockerBusy} onClick={() => void runDockerAction('adopt')}>
                      {tr('转为托管', 'Adopt as Managed')}
                    </Button>
                  )}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-slate-500 dark:text-slate-400">
                  <span>{tr('安装/升级下载：', 'Install/Upgrade download: ')}{dockerInstallProxyEnabled ? tr('通过系统代理', 'Via System Proxy') : tr('直连', 'Direct')}</span>
                  <Link to="/settings?tab=proxy" className="text-indigo-600 hover:underline dark:text-indigo-400">
                    {tr('前往下载代理设置', 'Proxy Settings')}
                  </Link>
                </div>
              </div>

              {dockerInfo.mode !== 'absent' && (
                <details className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                  <summary className="cursor-pointer font-medium">{tr('升级策略与中断确认', 'Upgrade Policy & Interruption Confirmations')}</summary>
                  <div className="mt-3 space-y-3">
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={dockerDrain} onChange={(e) => setDockerDrain(e.target.checked)} />
                      <span>{tr('升级前疏散 Nomad 工作负载', 'Drain Nomad workloads before upgrade')}</span>
                    </label>
                    <p className="text-slate-500">
                      {tr(
                        'Nomad 客户端默认疏散，需有可调度的替代节点；关闭疏散时，Docker 驱动重连可能中断 Task。',
                        'Nomad Clients drain by default and require alternative schedulable nodes; disabling drain may interrupt tasks when Docker reconnects.',
                      )}
                    </p>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={dockerConfirm} onChange={(e) => setDockerConfirm(e.target.checked)} />
                      <span>{tr('确认跨主版本升级', 'Confirm major version upgrade')}</span>
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={dockerAllowInterruption}
                        onChange={(e) => setDockerAllowInterruption(e.target.checked)}
                      />
                      <span>{tr('允许无法疏散节点的容器中断', 'Allow container interruption if node cannot be drained')}</span>
                    </label>
                  </div>
                </details>
              )}

              <div className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-semibold">
                    {dockerInfo.mode === 'absent'
                      ? tr('2. 守护进程预配置（可选）', '2. Pre-Install Daemon Config (Optional)')
                      : tr('守护进程配置', 'Daemon Configuration')}
                  </div>
                  <Link to={dockerHostPath(node.id, 'proxy')} className="text-indigo-600 hover:underline dark:text-indigo-400">
                    {tr('配置镜像拉取代理 →', 'Image Pull Proxy →')}
                  </Link>
                </div>
                {dockerInfo.mode === 'external' ? (
                  <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
                    {tr(
                      '当前主机为外部 Docker，平台仅在「镜像拉取代理」页签托管拉取代理（systemd drop-in）；如需托管完整 daemon.json，请先点击上方「转为托管」。',
                      'This host uses external Docker; only pull proxy (systemd drop-in) is managed under the Pull Proxy tab. Click "Adopt as Managed" above to manage full daemon.json.',
                    )}
                  </p>
                ) : (
                  <>
                    <DockerDaemonConfigFields
                      value={dockerCfg}
                      onChange={setDockerCfg}
                      disabled={dockerBusy}
                      dataRootEditable={dockerInfo.mode === 'absent'}
                      effectiveDataRoot={dockerInfo.effective?.data_root}
                      clusterDefaults={dockerInfo.cluster_defaults}
                      showPullProxy={false}
                      includePullProxyInPreview
                      pullProxyEffective={dockerInfo.pull_proxy_effective}
                      pullProxyInherited={dockerInfo.pull_proxy_inherited}
                      controlPlane={dockerInfo.control_plane_proxy}
                    />
                    {dockerInfo.mode !== 'absent' && dockerInfo.cluster_id && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {tr(
                          '应用会重启本机 Docker，Nomad 会原地重启该主机上的容器任务；需要先疏散工作负载时，请在「集群策略与滚动升级」的节点同步状态中下发。',
                          'Applying restarts Docker here and Nomad restarts this host\'s container tasks in place; to drain first, apply from the cluster template page.',
                        )}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Button variant="primary" loading={dockerBusy} onClick={() => void saveDockerCfg()}>
                        {dockerInfo.mode === 'absent' ? tr('保存预配置', 'Save Pre-Config') : tr('应用守护进程配置', 'Apply Daemon Config')}
                      </Button>
                    </div>
                  </>
                )}
              </div>
            </>
          )}

          {section === 'proxy' && (
            <div className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-semibold">
                  {tr('镜像拉取代理（Pull Proxy）', 'Image Pull Proxy')}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <Link to={infraHostPath(node.id, 'proxy')} className="text-indigo-600 hover:underline dark:text-indigo-400">
                    {tr('主机出站代理', 'Host Outbound Proxy')}
                  </Link>
                  {dockerInfo.cluster_id && (
                    <Link
                      to={`/nomad?id=${encodeURIComponent(dockerInfo.cluster_id)}&tab=ops&sub=proxy`}
                      className="text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      {tr('集群代理', 'Cluster Proxy')}
                    </Link>
                  )}
                  <Link to="/settings?tab=proxy" className="text-indigo-600 hover:underline dark:text-indigo-400">
                    {tr('控制面代理设置', 'Control-Plane Proxy')}
                  </Link>
                </div>
              </div>
              {dockerInfo.mode === 'external' && (
                <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
                  {tr(
                    '当前主机为外部 Docker，此处修改将通过 systemd drop-in 下发并重启 Docker 守护进程。',
                    'This host uses external Docker; changes here are applied via a systemd drop-in and restart the Docker daemon.',
                  )}
                </p>
              )}
              {dockerInfo.mode === 'absent' && (
                <p className="rounded-lg bg-slate-50 px-3 py-2 text-slate-600 dark:bg-slate-900/60 dark:text-slate-300">
                  {tr(
                    '当前主机尚未安装 Docker，此处保存的拉取代理会作为预配置在首次安装 Docker 时自动生效。',
                    'Docker is not installed on this host yet; the pull proxy saved here will be applied automatically on install.',
                  )}
                </p>
              )}
              <DockerPullProxyFields
                value={dockerCfg}
                onChange={setDockerCfg}
                disabled={dockerBusy}
                pullProxyEffective={dockerInfo.pull_proxy_effective}
                pullProxyInherited={dockerInfo.pull_proxy_inherited}
                controlPlane={dockerInfo.control_plane_proxy}
                onRevealPullProxyPassword={async () => {
                  const r = await revealHostProxyPassword(node.id, 'docker_pull');
                  return r.password || '';
                }}
              />
              {proxyTestRes && (
                <div
                  className={`rounded-lg border px-3 py-2 ${
                    proxyTestRes.ok
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200'
                      : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200'
                  }`}
                >
                  <div>
                    {proxyTestRes.ok ? tr('测试通过', 'Passed') : tr('测试失败', 'Failed')} · HTTP {proxyTestRes.status_code || '-'} · {proxyTestRes.duration_ms}ms ·{' '}
                    <span className="font-mono">{proxyTestRes.registry}</span>
                  </div>
                  {proxyTestRes.error && <div className="mt-1">{proxyTestRes.error}</div>}
                </div>
              )}
              {dockerInfo.mode !== 'absent' && dockerInfo.cluster_id && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {tr(
                    '应用会重启本机 Docker，Nomad 会原地重启该主机上的容器任务；需要先疏散工作负载时，请在「集群策略与滚动升级」的节点同步状态中下发。',
                    'Applying restarts Docker here and Nomad restarts this host\'s container tasks in place; to drain first, apply from the cluster template page.',
                  )}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button variant="primary" loading={dockerBusy} onClick={() => void saveDockerCfg()}>
                  {dockerInfo.mode === 'absent' ? tr('保存预配置', 'Save Pre-Config') : tr('应用镜像拉取代理', 'Apply Pull Proxy')}
                </Button>
                <Button disabled={dockerBusy} onClick={() => void testDockerProxy()}>
                  {tr('从节点测试代理', 'Test Proxy from Host')}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
