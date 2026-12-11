import { useEffect, useState } from 'react';
import { updateConsulNodeConfig } from '../../api/consul.ts';
import { CodeEditor } from '../../components/CodeEditor';
import { Button, ErrorAlert, Input, Modal } from '../../components/ui';
import type { ConsulPageState } from './useConsulPage';

export function ConsulNodeConfigModal({ c }: { c: ConsulPageState }) {
  const { cluster, nodeConfigTarget, setNodeConfigTarget, openTask, toast, loadDetail, tr } = c;
  const [extraSANs, setExtraSANs] = useState('');
  const [customHCL, setCustomHCL] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!nodeConfigTarget) return;
    const cfg = nodeConfigTarget.config || {};
    setExtraSANs(Array.isArray(cfg.extra_sans) ? cfg.extra_sans.join(', ') : '');
    setCustomHCL(String(cfg.custom_hcl || ''));
    setErr('');
  }, [nodeConfigTarget]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cluster || !nodeConfigTarget) return;
    setBusy(true);
    setErr('');
    try {
      const sans = extraSANs
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await updateConsulNodeConfig(cluster.id, nodeConfigTarget.node_id, {
        extra_sans: sans,
        custom_hcl: customHCL,
        confirm_single_node: true,
      });
      setNodeConfigTarget(null);
      if (res?.task?.id) {
        openTask(res.task.id, tr(`更新节点 ${nodeConfigTarget.name} 配置`, `Update Node ${nodeConfigTarget.name} Config`));
      } else {
        toast.success(tr('节点配置未变更', 'No node configuration changes'));
      }
      await loadDetail();
    } catch (ex: unknown) {
      setErr(ex instanceof Error ? ex.message : tr('更新节点配置失败', 'Failed to update node config'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={Boolean(nodeConfigTarget)}
      title={tr(`Consul 节点配置：${nodeConfigTarget?.name || ''}`, `Consul Node Config: ${nodeConfigTarget?.name || ''}`)}
      busy={busy}
      onClose={() => setNodeConfigTarget(null)}
    >
      <form className="space-y-4 text-xs" onSubmit={(e) => void submit(e)}>
        <ErrorAlert message={err} onClose={() => setErr('')} />
        <Input
          label={tr('扩展证书 SAN（逗号分隔）', 'Extra Certificate SANs (comma separated)')}
          placeholder={tr('例：consul.internal, 10.2.1.50', 'e.g. consul.internal, 10.2.1.50')}
          value={extraSANs}
          onChange={(e) => setExtraSANs(e.target.value)}
        />
        <div className="space-y-1.5">
          <div className="font-medium text-slate-700 dark:text-slate-300">{tr('节点级自定义 HCL（95-node-custom.hcl，可选）', 'Node Custom HCL (95-node-custom.hcl, optional)')}</div>
          <CodeEditor value={customHCL} onChange={setCustomHCL} height="160px" />
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" disabled={busy} onClick={() => setNodeConfigTarget(null)}>{tr('取消', 'Cancel')}</Button>
          <Button type="submit" variant="primary" loading={busy}>{tr('保存并应用', 'Save & Apply')}</Button>
        </div>
      </form>
    </Modal>
  );
}
