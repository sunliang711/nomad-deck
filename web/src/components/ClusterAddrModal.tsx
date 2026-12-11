import React, { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { checkClusterAddr, migrateClusterAddr, type ClusterAddrCheck } from '../api/clusters.ts';
import { useI18n } from '../lib/i18n';
import { useOpsDrawer } from '../lib/opsDrawer';
import { useConfirm } from './ConfirmDialog';
import { Badge, Button, Modal, Select } from './ui';

interface ClusterAddrModalProps {
  open: boolean;
  product: 'nomad' | 'vault' | 'consul';
  clusterId: string;
  clusterName: string;
  onClose: () => void;
  onError: (msg: string) => void;
}

// ClusterAddrModal checks and migrates the intra-cluster address of a
// single-node cluster: pick a target, run the checks, then migrate.
export function ClusterAddrModal({ open, product, clusterId, clusterName, onClose, onError }: ClusterAddrModalProps) {
  const { tr } = useI18n();
  const askConfirm = useConfirm();
  const { openTask } = useOpsDrawer();
  const [target, setTarget] = useState('');
  const [result, setResult] = useState<ClusterAddrCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [migrating, setMigrating] = useState(false);

  const runCheck = async (t: string) => {
    setChecking(true);
    try {
      const r = await checkClusterAddr(clusterId, t);
      setResult(r.check);
      if (!t && r.check?.target) setTarget(r.check.target);
    } catch (ex: any) {
      onError(ex?.message || tr('检测失败', 'Check failed'));
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setResult(null);
    setTarget('');
    void runCheck('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, clusterId]);

  const options = (() => {
    if (!result) return [] as { value: string; label: string }[];
    const seen = new Set<string>();
    const out: { value: string; label: string }[] = [];
    const add = (v: string | undefined, label: string) => {
      if (!v || seen.has(v)) return;
      seen.add(v);
      out.push({ value: v, label });
    };
    for (const c of result.candidates || []) {
      add(c, c === result.current ? tr(`${c}（本机网卡，当前）`, `${c} (local NIC, current)`) : tr(`${c}（本机网卡）`, `${c} (local NIC)`));
    }
    add(result.advertise_addr, result.advertise_addr === result.current
      ? tr(`${result.advertise_addr}（管理地址，当前）`, `${result.advertise_addr} (management address, current)`)
      : tr(`${result.advertise_addr}（管理地址）`, `${result.advertise_addr} (management address)`));
    add(target, target);
    return out;
  })();

  const migrate = async () => {
    if (!result?.ok) return;
    const productName = product === 'nomad' ? 'Nomad' : product === 'consul' ? 'Consul' : 'Vault';
    const impact = product === 'nomad'
      ? tr('迁移会重启 Nomad 服务，约几十秒内无法调度和提交 Job；已在运行的任务不受影响。', 'Nomad restarts: scheduling and job submission pause for tens of seconds; running tasks keep running.')
      : product === 'consul'
        ? tr('迁移会重启 Consul 服务，期间短时无法解析服务或读写 KV。', 'Consul restarts; service resolution and KV access pause briefly.')
        : tr('迁移会重启 Vault 服务并自动解封，期间约数秒到数十秒无法读取密钥。', 'Vault restarts and is unsealed automatically; secrets are unavailable for a few seconds.');
    const ok = await askConfirm(
      tr(
        `将集群「${clusterName}」的集群通信地址从 ${result.current} 改为 ${result.target}。\n\n${impact}\n\n任一步骤失败会自动恢复原地址。`,
        `Move the intra-cluster address of "${clusterName}" from ${result.current} to ${result.target}.\n\n${impact}\n\nAny failure restores the old address automatically.`,
      ),
      { title: tr(`迁移 ${productName} 集群通信地址`, `Migrate ${productName} Cluster Address`), confirmText: tr('开始迁移', 'Migrate') },
    );
    if (!ok) return;
    setMigrating(true);
    try {
      const r = await migrateClusterAddr(clusterId, result.target);
      if (r.task?.id) openTask(r.task.id, tr('迁移集群通信地址', 'Migrate Cluster Address'));
      onClose();
    } catch (ex: any) {
      onError(ex?.message || tr('迁移失败', 'Migration failed'));
    } finally {
      setMigrating(false);
    }
  };

  return (
    <Modal
      open={open}
      title={tr(`集群通信地址：${clusterName}`, `Cluster Address: ${clusterName}`)}
      busy={checking || migrating}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={onClose}>{tr('关闭', 'Close')}</Button>
          <Button loading={checking} disabled={!result?.eligible || migrating} onClick={() => void runCheck(target)}>
            {tr('重新检测', 'Check Again')}
          </Button>
          <Button variant="primary" loading={migrating} disabled={!result?.ok || checking || result.target !== target} onClick={() => void migrate()}>
            {tr('迁移', 'Migrate')}
          </Button>
        </div>
      }
    >
      <div className="space-y-4 text-sm">
        <p className="text-xs leading-5 text-slate-500 dark:text-slate-400">
          {product === 'nomad'
            ? tr('集群通信地址是 Nomad 节点之间 RPC（4647）和 Serf（4648）使用的地址；管理地址仅供控制面访问 API。同机部署时使用本机网卡地址，通信不经过网关，也不受公网防火墙影响。', 'The cluster address carries Nomad RPC (4647) and Serf (4648); the management address is only used by the control plane. A local NIC address keeps same-host traffic off the gateway and public firewall.')
            : product === 'consul'
              ? tr('集群通信地址是 Consul 节点之间 Server RPC（8300）与 Serf LAN（8301）使用的地址；管理地址仅供控制面访问 API。', 'The cluster address carries Consul Server RPC (8300) and Serf LAN (8301); the management address is only used by the control plane.')
              : tr('集群通信地址是 Vault cluster_addr（8201）使用的地址；管理地址仅供控制面访问 API。同机部署时使用本机网卡地址，通信不经过网关，也不受公网防火墙影响。', 'The cluster address is Vault cluster_addr (8201); the management address is only used by the control plane. A local NIC address keeps traffic off the gateway and public firewall.')}
        </p>
        {!result && (
          <div className="flex items-center gap-2 text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" />
            {tr('正在检测…', 'Checking...')}
          </div>
        )}
        {result && !result.eligible && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
            {result.reason}
          </div>
        )}
        {result?.eligible && (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <div className="text-xs text-slate-500">{tr('节点', 'Node')}</div>
                <div className="font-medium">{result.node}</div>
              </div>
              <div>
                <div className="text-xs text-slate-500">{tr('管理地址', 'Management Address')}</div>
                <div className="font-mono text-xs">{result.advertise_addr}</div>
              </div>
              <div>
                <div className="text-xs text-slate-500">{tr('当前集群通信地址', 'Current Cluster Address')}</div>
                <div className="font-mono text-xs">{result.current}</div>
              </div>
              <div>
                <div className="mb-1 text-xs text-slate-500">{tr('目标集群通信地址', 'Target Cluster Address')}</div>
                <Select
                  value={target}
                  onChange={(e: React.ChangeEvent<HTMLSelectElement>) => {
                    setTarget(e.target.value);
                    void runCheck(e.target.value);
                  }}
                  disabled={checking || migrating}
                >
                  {options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
            <div>
              <div className="mb-2 flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300">
                {tr('检测结果', 'Checks')}
                {checking ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : result.ok ? (
                  <Badge tone="green">{tr('通过', 'Passed')}</Badge>
                ) : result.target === result.current ? (
                  <Badge>{tr('已在使用该地址，无需迁移', 'Already in use, nothing to migrate')}</Badge>
                ) : (
                  <Badge tone="red">{tr('未通过', 'Failed')}</Badge>
                )}
              </div>
              <ul className="space-y-1.5">
                {result.checks.map((c) => (
                  <li key={c.name} className="flex items-start gap-2">
                    {c.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />}
                    <div className="min-w-0">
                      <div className="text-slate-800 dark:text-slate-100">{c.name}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">{c.detail}</div>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
