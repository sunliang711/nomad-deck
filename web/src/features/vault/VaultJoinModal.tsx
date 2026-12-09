import { Link } from 'react-router-dom';
import { joinClusterNode } from '../../api/clusters.ts';
import { isLoopbackAddress } from '../../lib/net';
import { Button, ErrorAlert, Input, Modal, Select } from '../../components/ui';
import type { VaultPageState } from './useVaultPage';

/** Add a node to the cluster. */
export function VaultJoinModal({ v }: { v: VaultPageState }) {
  const { nodes, selectedId, err, setErr, proxyEnabled, joinBusy, setJoinBusy, showJoin, setShowJoin, joinNodeId, setJoinNodeId, joinAdvertiseAddr, setJoinAdvertiseAddr, joinClusterAddr, setJoinClusterAddr, confirmSwap, setConfirmSwap, tab, cluster, clusterNodes, tr, openTask } = v;
  return (
    <Modal open={showJoin} title={tr('扩容 Vault 节点', 'Add Vault Node')} onClose={() => setShowJoin(false)}>
      <form
        className="space-y-3 text-xs"
        onSubmit={async (e) => {
          e.preventDefault();
          setJoinBusy(true);
          try {
            const r = await joinClusterNode(selectedId, joinNodeId, {
              confirm_swap: confirmSwap,
              advertise_addr: joinAdvertiseAddr.trim() || undefined,
              cluster_addr: joinClusterAddr.trim() || undefined,
            });
            setShowJoin(false);
            if (r.task?.id) openTask(r.task.id, tr('扩容 Vault 节点', 'Add Vault Node'));
          } catch (ex: any) {
            setErr(ex?.message || tr('扩容失败', 'Failed to join node'));
          } finally {
            setJoinBusy(false);
          }
        }}
      >
        <ErrorAlert message={err} onClose={() => setErr('')} />
        <Select
          label={tr('待加入主机', 'Host to Join')}
          required
          value={joinNodeId}
          onChange={(e) => {
            const id = e.target.value;
            setJoinNodeId(id);
            const matched = nodes.find((n) => n.id === id);
            setJoinAdvertiseAddr(matched?.host || '');
            setJoinClusterAddr('');
          }}
        >
          <option value="">{tr('选择主机', 'Select host')}</option>
          {nodes.filter((n) => !clusterNodes.some((m: any) => m.node_id === n.id)).map((n) => <option key={n.id} value={n.id}>{n.name} ({n.host})</option>)}
        </Select>
        <div>
          <Input
            label={tr('管理地址 (advertise_addr)', 'Management Address (advertise_addr)')}
            required
            placeholder={tr('例：10.0.0.12', 'e.g. 10.0.0.12')}
            value={joinAdvertiseAddr}
            onChange={(e) => setJoinAdvertiseAddr(e.target.value)}
            hint={tr('控制面访问该节点 API 的地址，默认填入主机 SSH 地址（勿填 127.0.0.1）。', 'Address the control plane uses to reach the node API; prefilled with the SSH host address (not 127.0.0.1).')}
          />
          {isLoopbackAddress(joinAdvertiseAddr) && (
            <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
              {tr('跨机加入集群不能使用回环地址（127.0.0.1 / localhost），请改为真实内网 IP。', 'Loopback addresses (127.0.0.1 / localhost) cannot be used when joining a multi-node cluster.')}
            </p>
          )}
        </div>
        <Input
          label={tr('集群通信地址（可选）', 'Cluster Address (optional)')}
          placeholder={tr('自动选择', 'Auto')}
          value={joinClusterAddr}
          onChange={(e) => setJoinClusterAddr(e.target.value)}
          hint={tr('节点之间通信使用的地址。留空时：集群成员使用管理地址通信则沿用管理地址，否则选择与集群成员同网段的本机网卡地址。', 'Address used between nodes. When empty: the management address if members talk over theirs, otherwise a local NIC address in the members\' subnet.')}
        />
        <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
          <span>{tr('下载网络：', 'Download Network: ')}{proxyEnabled ? tr('通过系统代理', 'Via system proxy') : tr('直连', 'Direct')}</span>
          <Link to="/settings?tab=proxy" className="text-indigo-600 dark:text-indigo-400 hover:underline">{tr('前往下载代理设置', 'Configure download proxy')}</Link>
        </div>
        <label className="flex items-center gap-2"><input type="checkbox" checked={confirmSwap} onChange={(e) => setConfirmSwap(e.target.checked)} />{tr('确认未加密 Swap 风险', 'Confirm unencrypted swap risk')}</label>
        <p className="text-slate-500">{tr('加入主机使用集群当前版本，完成 Raft 加入与解封后核对投票成员状态。', 'Joined node uses current cluster version and verifies Raft voter membership after unseal.')}</p>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={() => setShowJoin(false)}>{tr('取消', 'Cancel')}</Button>
          <Button type="submit" variant="primary" loading={joinBusy}>{tr('确认扩容', 'Join Node')}</Button>
        </div>
      </form>
    </Modal>
  );
}
