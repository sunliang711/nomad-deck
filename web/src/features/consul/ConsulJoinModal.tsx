import { useEffect, useState } from 'react';
import { joinClusterNode } from '../../api/clusters.ts';
import { isLoopbackAddress } from '../../lib/net';
import { Button, ErrorAlert, Input, Modal, Select } from '../../components/ui';
import type { ConsulPageState } from './useConsulPage';

export function ConsulJoinModal({ c }: { c: ConsulPageState }) {
  const { nodes, selectedId, showJoin, setShowJoin, clusterNodes, confirmSwap, setConfirmSwap, tr, openTask } = c;
  const [nodeId, setNodeId] = useState('');
  const [role, setRole] = useState<'server' | 'client'>('client');
  const [advertiseAddr, setAdvertiseAddr] = useState('');
  const [clusterAddr, setClusterAddr] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!showJoin) return;
    setNodeId('');
    setRole('client');
    setAdvertiseAddr('');
    setClusterAddr('');
    setErr('');
  }, [showJoin]);

  const available = nodes.filter((n) => !clusterNodes.some((m) => m.node_id === n.id));

  return (
    <Modal open={showJoin} title={tr('扩容 Consul 节点', 'Add Consul Node')} busy={busy} onClose={() => setShowJoin(false)}>
      <form
        className="space-y-3 text-xs"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr('');
          try {
            const r = await joinClusterNode(selectedId, nodeId, {
              role,
              confirm_swap: confirmSwap,
              advertise_addr: advertiseAddr.trim() || undefined,
              cluster_addr: clusterAddr.trim() || undefined,
            });
            setShowJoin(false);
            if (r.task?.id) openTask(r.task.id, tr('扩容 Consul 节点', 'Add Consul Node'));
          } catch (ex: unknown) {
            setErr(ex instanceof Error ? ex.message : tr('扩容节点失败', 'Failed to add Consul node'));
          } finally {
            setBusy(false);
          }
        }}
      >
        <ErrorAlert message={err} onClose={() => setErr('')} />
        <Select
          label={tr('选择待加入主机', 'Select Host')}
          required
          value={nodeId}
          onChange={(e) => {
            const id = e.target.value;
            setNodeId(id);
            const matched = nodes.find((n) => n.id === id);
            setAdvertiseAddr(matched?.host || '');
            setClusterAddr('');
          }}
        >
          <option value="">{tr('选择主机', 'Select host')}</option>
          {available.map((n) => (
            <option key={n.id} value={n.id}>
              {n.name} ({n.host})
            </option>
          ))}
        </Select>
        <Select label={tr('Consul 节点角色', 'Consul Role')} value={role} onChange={(e) => setRole(e.target.value as 'server' | 'client')}>
          <option value="client">{tr('Client · 本机代理（推荐在 Nomad Client 主机部署以支持 Connect）', 'Client · Local Agent (recommended on Nomad Client hosts for Connect)')}</option>
          <option value="server">{tr('Server · Consul Raft 仲裁节点', 'Server · Consul Raft Quorum')}</option>
        </Select>
        <div>
          <Input
            label={tr('管理地址 (advertise_addr)', 'Management Address (advertise_addr)')}
            required
            placeholder={tr('例：10.0.0.12', 'e.g. 10.0.0.12')}
            value={advertiseAddr}
            onChange={(e) => setAdvertiseAddr(e.target.value)}
          />
          {isLoopbackAddress(advertiseAddr) && (
            <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
              {tr('跨机加入集群不能使用 127.0.0.1 / localhost。', 'Loopback addresses cannot be used in multi-node clusters.')}
            </p>
          )}
        </div>
        <Input
          label={tr('集群通信地址（可选）', 'Cluster Address (optional)')}
          placeholder={tr('自动选择', 'Auto')}
          value={clusterAddr}
          onChange={(e) => setClusterAddr(e.target.value)}
        />
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={confirmSwap} onChange={(e) => setConfirmSwap(e.target.checked)} />
          <span>{tr('若主机开启了 Swap，允许继续安装', 'Allow install if host Swap is enabled')}</span>
        </label>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" disabled={busy} onClick={() => setShowJoin(false)}>{tr('取消', 'Cancel')}</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!nodeId}>{tr('加入集群', 'Join Cluster')}</Button>
        </div>
      </form>
    </Modal>
  );
}
