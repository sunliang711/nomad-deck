import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Globe } from 'lucide-react';
import {
  getHostProxy,
  previewHostProxySync,
  putHostProxy,
  revealHostProxyPassword,
  syncHostProxy,
  testHostProxy,
  type HostProxyInput,
  type HostProxyScope,
  type HostProxyTestInput,
  type HostProxyView,
} from '../../api/nodes.ts';
import { useAuth } from '../../lib/auth';
import { dockerHostPath } from '../docker/navigation';
import { useI18n } from '../../lib/i18n';
import { useOpsDrawer } from '../../lib/opsDrawer';
import {
  effectiveProxyText,
  isProxyDraftEqual,
  proxyDraftFrom,
  proxyPayloadPassword,
  proxyPayloadValue,
  type ProxyDraft,
  type ProxyTestResult,
} from '../../lib/proxyChain';
import { useConfirm } from '../../components/ConfirmDialog';
import { ScopedProxyFields } from '../../components/ScopedProxyFields';
import { useToast } from '../../components/Toast';
import { Button } from '../../components/ui';

/**
 * Host detail card for the host proxy chain: the host default outbound
 * proxy and the package manager proxy are edited and tested here; Docker
 * pulls and Nomad artifacts show what they use and link to their settings.
 */
export function HostProxyCard({ nodeId, nodeName, hideHeader = false }: { nodeId: string; nodeName: string; hideHeader?: boolean }) {
  const { tr } = useI18n();
  const { isAdmin } = useAuth();
  const toast = useToast();
  const askConfirm = useConfirm();
  const { openTask, openTaskList } = useOpsDrawer();
  const [view, setView] = useState<HostProxyView | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [outDraft, setOutDraft] = useState<ProxyDraft>(proxyDraftFrom(null, 'host'));
  const [pkgDraft, setPkgDraft] = useState<ProxyDraft>(proxyDraftFrom(null));
  const [saving, setSaving] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const [testing, setTesting] = useState<'' | 'outbound' | 'pkg_manager'>('');
  const [outTest, setOutTest] = useState<ProxyTestResult | null>(null);
  const [pkgTest, setPkgTest] = useState<ProxyTestResult | null>(null);
  const [outTarget, setOutTarget] = useState('');
  const [pkgTarget, setPkgTarget] = useState('');

  const applyView = useCallback((v: HostProxyView | null) => {
    setView(v);
    setOutDraft(proxyDraftFrom(v?.outbound_proxy, 'host'));
    setPkgDraft(proxyDraftFrom(v?.pkg_proxy));
    setResetKey((k) => k + 1);
  }, []);

  const load = useCallback(async () => {
    try {
      const r = await getHostProxy(nodeId);
      applyView(r.proxy || null);
      setLoadErr('');
    } catch (ex: any) {
      setLoadErr(ex?.message || tr('加载代理设置失败', 'Failed to load proxy settings'));
    }
  }, [nodeId, applyView, tr]);

  useEffect(() => {
    void load();
  }, [load]);

  const savedOut = useMemo(() => proxyDraftFrom(view?.outbound_proxy, 'host'), [view]);
  const savedPkg = useMemo(() => proxyDraftFrom(view?.pkg_proxy), [view]);
  const outDirty = !isProxyDraftEqual(outDraft, savedOut);
  const pkgDirty = !isProxyDraftEqual(pkgDraft, savedPkg);
  const clusterName = view?.cluster?.name;

  const patchValue = (d: ProxyDraft) => (d.mode ? proxyPayloadValue(d) : null);

  const revealPassword = (scope: HostProxyScope) => async () => {
    const r = await revealHostProxyPassword(nodeId, scope);
    return r.password || '';
  };

  // Docker and the Nomad client pick up a changed host default only after a
  // re-apply, which restarts their service.
  const offerSync = async () => {
    try {
      const pv = await previewHostProxySync(nodeId);
      const parts: string[] = [];
      if (pv?.docker) parts.push(tr('Docker 守护进程（将重启 Docker）', 'Docker daemon (restarts Docker)'));
      if (pv?.nomad_cluster) {
        parts.push(tr(`Nomad Client（集群 ${pv.nomad_cluster}，将重启 Nomad）`, `Nomad client (cluster ${pv.nomad_cluster}, restarts Nomad)`));
      }
      if (parts.length === 0) return;
      const singleNote = pv?.requires_single_confirm
        ? tr('该主机是单机 Nomad 集群的唯一节点，重启期间会短暂中断 API 与调度。', 'This host is the only node of a single-node Nomad cluster; API and scheduling pause briefly during restart.')
        : '';
      const ok = await askConfirm(
        tr(
          `主机「${nodeName}」的默认出站代理已变更，需重新下发以下配置才会生效：${parts.join('、')}。${singleNote}是否立即同步？`,
          `The default outbound proxy of host "${nodeName}" changed. It takes effect after re-applying: ${parts.join(', ')}. ${singleNote}Apply now?`,
        ),
        { title: tr('同步主机出站代理', 'Apply Host Outbound Proxy'), confirmText: tr('立即同步', 'Apply Now') },
      );
      if (!ok) {
        toast.info(
          tr('已保存，Docker 与 Nomad Client 将在下次配置下发时生效', 'Saved; Docker and Nomad client pick it up on the next config rollout'),
          { position: 'top-right', durationMs: 6000 },
        );
        return;
      }
      const res = await syncHostProxy(nodeId, Boolean(pv?.requires_single_confirm));
      const tasks: string[] = Array.isArray(res?.task_ids) ? res.task_ids : [];
      if (tasks.length === 1) openTask(tasks[0], tr('同步主机出站代理', 'Apply Host Outbound Proxy'));
      else if (tasks.length > 1) openTaskList();
    } catch (ex: any) {
      toast.error(ex?.message || tr('同步主机出站代理失败', 'Failed to apply host outbound proxy'), { position: 'top-right', durationMs: 6000 });
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const payload: HostProxyInput = {};
      if (outDirty) {
        payload.outbound_proxy = patchValue(outDraft);
        const pw = proxyPayloadPassword(outDraft);
        if (pw !== undefined) payload.outbound_proxy_password = pw;
      }
      if (pkgDirty) {
        payload.pkg_proxy = patchValue(pkgDraft);
        const pw = proxyPayloadPassword(pkgDraft);
        if (pw !== undefined) payload.pkg_proxy_password = pw;
      }
      const res = await putHostProxy(nodeId, payload);
      applyView(res.proxy || null);
      setOutTest(null);
      setPkgTest(null);
      toast.success(tr('出站代理已保存', 'Outbound proxy saved'), { position: 'top-right' });
      if (res.outbound_changed) await offerSync();
    } catch (ex: any) {
      toast.error(ex?.message || tr('保存出站代理失败', 'Failed to save outbound proxy'), { position: 'top-right', durationMs: 6000 });
    } finally {
      setSaving(false);
    }
  };

  const runTest = async (scope: 'outbound' | 'pkg_manager') => {
    const draft = scope === 'outbound' ? outDraft : pkgDraft;
    setTesting(scope);
    try {
      const body: HostProxyTestInput = {
        scope,
        proxy: draft.mode ? proxyPayloadValue(draft) : null,
        target_url: (scope === 'outbound' ? outTarget : pkgTarget).trim(),
      };
      const pw = proxyPayloadPassword(draft);
      if (pw !== undefined) body.password = pw;
      const res = await testHostProxy(nodeId, body);
      if (scope === 'outbound') setOutTest(res.result || null);
      else setPkgTest(res.result || null);
    } catch (ex: any) {
      toast.error(ex?.message || tr('测试代理失败', 'Proxy test failed'), { position: 'top-right', durationMs: 6000 });
    } finally {
      setTesting('');
    }
  };

  if (loadErr) {
    return <div className="text-xs text-rose-600 dark:text-rose-400">{loadErr}</div>;
  }
  if (!view) {
    return <div className="text-xs text-slate-500">{tr('加载出站代理…', 'Loading outbound proxy…')}</div>;
  }

  const hostInheritLabel = view.cluster
    ? tr(`跟随集群代理（${clusterName}）`, `Follow cluster proxy (${clusterName})`)
    : tr('未设置（直连，主机未加入 Nomad 集群）', 'Unset (direct; host is not in a Nomad cluster)');

  return (
    <div className="space-y-3">
      {!hideHeader && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100">
            <Globe className="h-4 w-4 text-indigo-500" />
            {tr('出站代理', 'Outbound Proxy')}
          </div>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            {tr('生效顺序：各用途设置 → 主机默认出站代理 → 集群代理 → 直连', 'Order: per-use setting → host default → cluster proxy → direct')}
          </span>
        </div>
      )}

      <ScopedProxyFields
        title={tr('主机默认出站代理', 'Host Default Outbound Proxy')}
        tip={tr(
          '本机包管理器、Docker 镜像拉取与 Nomad Artifact 下载在没有单独设置时都使用它；未设置时跟随所属 Nomad 集群的集群代理。跨子网主机连不上控制面的局域网代理时，可设为直连或配置本机可达的自定义代理。',
          'Used by the package manager, Docker image pulls and Nomad artifacts unless they set their own; when unset it follows the Nomad cluster proxy. Cross-subnet hosts that cannot reach a LAN proxy can use Direct or a reachable custom proxy.',
        )}
        level="host"
        inheritLabel={hostInheritLabel}
        value={outDraft}
        onChange={setOutDraft}
        effective={view.effective?.host_default}
        inherited={view.effective?.cluster}
        clusterName={clusterName}
        controlPlane={view.control_plane}
        disabled={!isAdmin || saving}
        resetKey={`out-${resetKey}`}
        onTest={() => void runTest('outbound')}
        testing={testing === 'outbound'}
        testTarget={outTarget}
        onTestTargetChange={setOutTarget}
        testTargetPlaceholder={tr('默认：https://github.com', 'Default: https://github.com')}
        testResult={outTest}
        onRevealPassword={isAdmin ? revealPassword('outbound') : undefined}
      />

      <ScopedProxyFields
        title={tr('包管理器代理（apt-get / dnf）', 'Package Manager Proxy (apt-get / dnf)')}
        tip={tr(
          '安装或升级托管 Docker 时，本机 apt-get / dnf 刷新软件源与安装依赖使用的代理。apt 只能对完整主机名直连，通配符、域名后缀与网段由代理处理。',
          'Proxy used by apt-get / dnf when installing or upgrading managed Docker. apt bypasses exact host names only.',
        )}
        level="consumer"
        inheritLabel={tr('跟随主机默认出站代理', 'Follow host default outbound proxy')}
        value={pkgDraft}
        onChange={setPkgDraft}
        effective={view.effective?.pkg_manager}
        inherited={view.effective?.host_default}
        clusterName={clusterName}
        controlPlane={view.control_plane}
        disabled={!isAdmin || saving}
        resetKey={`pkg-${resetKey}`}
        onTest={() => void runTest('pkg_manager')}
        testing={testing === 'pkg_manager'}
        testTarget={pkgTarget}
        onTestTargetChange={setPkgTarget}
        testTargetPlaceholder={tr('默认：系统官方软件源', 'Default: distro repository')}
        testResult={pkgTest}
        onRevealPassword={isAdmin ? revealPassword('pkg_manager') : undefined}
      />

      <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-2 text-xs">
        {view.cluster && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-slate-700 dark:text-slate-200">
                {tr(`Nomad 集群代理（${clusterName}）`, `Nomad Cluster Proxy (${clusterName})`)}
              </span>
              {isAdmin && (
                <Link
                  to={`/nomad?id=${encodeURIComponent(view.cluster.id)}&tab=ops&sub=proxy`}
                  className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  {tr('在集群代理中修改 →', 'Edit in Cluster Proxy →')}
                </Link>
              )}
            </div>
            <div className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
              {effectiveProxyText(view.effective?.cluster, tr, clusterName)}
            </div>
          </>
        )}
        <div className={`flex flex-wrap items-center justify-between gap-2${view.cluster ? ' pt-1' : ''}`}>
          <span className="font-medium text-slate-700 dark:text-slate-200">{tr('Docker 镜像拉取', 'Docker Image Pulls')}</span>
          {isAdmin && (
            <Link to={dockerHostPath(nodeId, 'proxy')} className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline">
              {tr('在镜像拉取代理中修改 →', 'Edit in Pull Proxy →')}
            </Link>
          )}
        </div>
        <div className="font-mono text-[11px] text-slate-600 dark:text-slate-300">{effectiveProxyText(view.effective?.docker_pull, tr, clusterName)}</div>
        {view.effective?.artifact && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="font-medium text-slate-700 dark:text-slate-200">{tr('Nomad Artifact 下载', 'Nomad Artifact Downloads')}</span>
              {isAdmin && view.cluster && (
                <Link
                  to={`/nomad?id=${encodeURIComponent(view.cluster.id)}&node=${encodeURIComponent(nodeId)}&node_tab=proxy`}
                  className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  {tr('在节点代理与安全中修改 →', 'Edit in Node Proxy & Security →')}
                </Link>
              )}
            </div>
            <div className="font-mono text-[11px] text-slate-600 dark:text-slate-300">{effectiveProxyText(view.effective.artifact, tr, clusterName)}</div>
          </>
        )}
      </div>

      {isAdmin && (outDirty || pkgDirty) && (
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={() => applyView(view)}>
            {tr('放弃修改', 'Discard')}
          </Button>
          <Button type="button" size="sm" loading={saving} onClick={() => void save()}>
            {tr('保存出站代理', 'Save Outbound Proxy')}
          </Button>
        </div>
      )}
    </div>
  );
}
