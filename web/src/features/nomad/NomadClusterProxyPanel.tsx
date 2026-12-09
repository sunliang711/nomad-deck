import React, { useCallback, useEffect, useState } from 'react';
import { applyClusterDocker, getClusterDockerStatus } from '../../api/docker.ts';
import { revealNomadClusterProxyPassword, testNomadClusterProxy, updateNomadSettings } from '../../api/nomad.ts';
import { getProxy } from '../../api/settings.ts';
import { useAuth } from '../../lib/auth';
import { useI18n } from '../../lib/i18n';
import { useConfirm } from '../../components/ConfirmDialog';
import { useToast } from '../../components/Toast';
import { useOpsDrawer } from '../../lib/opsDrawer';
import { buildProxyPayload, emptyProxyDraft, isProxyDraftEqual, proxyDraftFrom, proxyPayloadPassword, proxyPayloadValue, type ProxyDraft } from '../../lib/proxyChain';
import { ScopedProxyFields, type ClusterProxyTestRow } from '../../components/ScopedProxyFields';
import { Badge, Button, Card, ErrorAlert } from '../../components/UI';

export function NomadClusterProxyPanel({
  cluster,
  members = [],
  isNotDeployed = false,
  onSaved,
}: {
  cluster: any;
  members?: any[];
  isNotDeployed?: boolean;
  onSaved: (taskId?: string) => Promise<void> | void;
}) {
  const { tr } = useI18n();
  const askConfirm = useConfirm();
  const { isAdmin } = useAuth();
  const toast = useToast();
  const { openTask } = useOpsDrawer();
  const [clusterProxy, setClusterProxy] = useState<ProxyDraft>(emptyProxyDraft);
  const [resetKey, setResetKey] = useState(0);
  const [testing, setTesting] = useState(false);
  const [testTarget, setTestTarget] = useState('');
  const [testRows, setTestRows] = useState<ClusterProxyTestRow[] | null>(null);
  const [controlPlaneProxy, setControlPlaneProxy] = useState<any>(null);
  const [confirmSingle, setConfirmSingle] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const isSingleDeployed = cluster?.mode === 'single' && cluster?.init_state === 'initialized';

  const resetDraft = useCallback(() => {
    if (!cluster) return;
    const st = cluster.settings || {};
    setClusterProxy(proxyDraftFrom(st.proxy, 'cluster'));
    setResetKey((k) => k + 1);
    setTestRows(null);
    setConfirmSingle(false);
    setErr('');
  }, [cluster]);

  useEffect(() => {
    resetDraft();
  }, [resetDraft]);

  useEffect(() => {
    void getProxy()
      .then((r) =>
        setControlPlaneProxy(
          r.proxy
            ? {
                configured: Boolean(r.proxy.configured),
                type: r.proxy.type,
                address: r.proxy.host ? `${r.proxy.host}:${r.proxy.port}` : '',
                no_proxy: Array.isArray(r.proxy.no_proxy) ? r.proxy.no_proxy : undefined,
              }
            : null,
        ),
      )
      .catch(() => setControlPlaneProxy(null));
  }, []);

  const st = cluster?.settings || {};
  const initClusterProxy = proxyDraftFrom(st.proxy, 'cluster');
  const isDirty = Boolean(cluster && !isProxyDraftEqual(clusterProxy, initClusterProxy));

  const offerMemberDockerApply = async () => {
    if (!cluster) return;
    try {
      const r = await getClusterDockerStatus(cluster.id);
      const pending = (r.hosts || []).filter((h) => h.config_state === 'pending');
      if (pending.length === 0) return;
      const ok = await askConfirm(
        tr(
          `集群代理已变更，${pending.length} 台成员主机的 Docker 镜像拉取代理需要重新下发才会生效（会依次重启这些主机的 Docker，Nomad 原地重启其上的容器任务）。是否立即下发？如需先疏散，可稍后在 Docker 集群模板页操作。`,
          `The cluster proxy changed; ${pending.length} member host(s) need their Docker pull proxy re-applied (restarts Docker one host at a time; Nomad restarts container tasks in place). Apply now? To drain first, apply later from the Docker cluster page.`,
        ),
        { title: tr('下发成员 Docker 配置', 'Apply Member Docker Config'), confirmText: tr('立即下发', 'Apply Now') },
      );
      if (!ok) return;
      const res = await applyClusterDocker(cluster.id, { all: false, drain: false });
      if (res?.task?.id) openTask(res.task.id, tr('下发成员 Docker 配置', 'Apply Member Docker Config'));
    } catch (ex: any) {
      toast.error(ex?.message || tr('下发成员 Docker 配置失败', 'Failed to apply member Docker config'));
    }
  };

  const testClusterProxy = async () => {
    if (!cluster) return;
    setTesting(true);
    setTestRows(null);
    try {
      const body: Record<string, any> = { proxy: proxyPayloadValue(clusterProxy), target_url: testTarget.trim() };
      const pw = proxyPayloadPassword(clusterProxy);
      if (pw !== undefined) body.password = pw;
      const res = await testNomadClusterProxy(cluster.id, body);
      setTestRows(Array.isArray(res?.results) ? res.results : []);
    } catch (ex: any) {
      toast.error(ex?.message || tr('测试集群代理失败', 'Cluster proxy test failed'));
    } finally {
      setTesting(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cluster) return;
    setBusy(true);
    setErr('');
    try {
      const res = await updateNomadSettings(cluster.id, {
        ...buildProxyPayload(clusterProxy, 'proxy'),
        confirm_single_node: confirmSingle,
      });
      await onSaved(res?.task?.id);
      if (isDirty) await offerMemberDockerApply();
    } catch (ex: any) {
      setErr(ex?.message || tr('更新集群代理失败', 'Failed to update cluster proxy'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title={tr('集群代理', 'Cluster Proxy')}
      description={tr(
        '作为集群内所有成员主机的默认兜底代理（包管理器、Docker 镜像拉取与 Nomad Artifact 下载在未单独设置且主机未设默认出站代理时生效）。',
        'Fallback proxy for all cluster member hosts (used by package managers, Docker image pulls, and Nomad artifacts when neither the consumer nor the host default outbound proxy is set).',
      )}
      actions={isDirty ? <Badge tone="amber">{tr('有未保存修改', 'Unsaved changes')}</Badge> : undefined}
    >
      <form onSubmit={submit} className="space-y-4 text-xs">
        <ErrorAlert message={err} onClose={() => setErr('')} />
        {isNotDeployed && (
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 text-indigo-900 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-200">
            {tr(
              '当前集群尚未完成首次部署：此处保存的集群代理会先写入草稿配置，回到「集群状态详情」点击部署时将自动生效。',
              'This cluster is not deployed yet: the cluster proxy saved here is stored as pre-deploy settings and applied automatically when you deploy from Cluster Status.',
            )}
          </div>
        )}
        <ScopedProxyFields
          title={tr('集群代理', 'Cluster Proxy')}
          tip={tr(
            '集群内所有成员主机的包管理器、Docker 镜像拉取与 Nomad Artifact 下载在没有单独设置、且主机默认出站代理也未设置时使用它。保存后滚动重启 Nomad Client 生效，成员 Docker 需重新下发配置。',
            'Used by every member host for package managers, Docker image pulls and Nomad artifacts unless the consumer or the host default outbound proxy is set. Saving rolls Nomad clients; member Docker config must be re-applied.',
          )}
          level="cluster"
          value={clusterProxy}
          onChange={(next) => {
            setClusterProxy(next);
            setTestRows(null);
          }}
          controlPlane={controlPlaneProxy}
          noProxyHint={tr('直连例外 no_proxy（逗号分隔，Artifact 与 Docker 会自动附加回环和集群节点）', 'Bypass no_proxy (comma-separated; loopback and cluster nodes are added for Artifact and Docker)')}
          resetKey={resetKey}
          disabled={busy}
          onTest={isNotDeployed && members.length === 0 ? undefined : () => void testClusterProxy()}
          testing={testing}
          testLabel={tr('从所有成员主机测试', 'Test from All Members')}
          testTarget={testTarget}
          onTestTargetChange={setTestTarget}
          testTargetPlaceholder={tr('默认：https://github.com', 'Default: https://github.com')}
          testRows={testRows}
          onRevealPassword={
            isAdmin && cluster
              ? async () => {
                  const r = await revealNomadClusterProxyPassword(cluster.id);
                  return r.password || '';
                }
              : undefined
          }
        />
        {isSingleDeployed && (
          <label className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200 cursor-pointer">
            <input
              className="mt-0.5"
              type="checkbox"
              required
              checked={confirmSingle}
              onChange={(e) => setConfirmSingle(e.target.checked)}
            />
            <span>{tr('单机模式滚动下发代理配置会重启唯一节点并短时中断 API 与调度，我已知悉并确认执行。', 'In single-node mode, rolling proxy deployment restarts the sole node and briefly interrupts API and scheduling. I understand and confirm.')}</span>
          </label>
        )}
        <div className="flex justify-end gap-2 pt-2">
          {isDirty && (
            <Button type="button" disabled={busy} onClick={resetDraft}>
              {tr('重置修改', 'Reset')}
            </Button>
          )}
          <Button type="submit" variant="primary" loading={busy} disabled={!isDirty}>
            {isNotDeployed ? tr('保存部署前代理', 'Save Pre-Deploy Proxy') : tr('保存并下发代理', 'Save & Apply Proxy')}
          </Button>
        </div>
      </form>
    </Card>
  );
}
