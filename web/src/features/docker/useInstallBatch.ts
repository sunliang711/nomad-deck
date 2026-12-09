import { useState } from 'react';
import { installDockerBatch } from '../../api/docker.ts';
import type { Node } from '../../api/nodes.ts';
import { useConfirm } from '../../components/ConfirmDialog';
import { useToast } from '../../components/Toast';
import { useI18n } from '../../lib/i18n';
import type { DockerBatch } from './DockerBatchProgress';

function readStoredBatch(key: string): DockerBatch | null {
  try {
    const batch = JSON.parse(sessionStorage.getItem(key) || 'null');
    return batch && Array.isArray(batch.items) && batch.items.length > 0 && batch.items.every((item: any) =>
      item && typeof item.node_id === 'string' && typeof item.node_name === 'string' &&
      (item.task_id === undefined || typeof item.task_id === 'string') &&
      (item.error === undefined || typeof item.error === 'string')) &&
      (batch.version === undefined || typeof batch.version === 'string') ? batch : null;
  } catch { return null; }
}

/**
 * The batch install overview (kept in session storage per user so it
 * survives navigation) and the host matrix selection that starts one.
 */
export function useInstallBatch({
  userId,
  nodes,
  setErr,
  reload,
}: {
  userId?: string;
  nodes: Node[];
  setErr: (msg: string) => void;
  reload: () => Promise<void>;
}) {
  const { tr } = useI18n();
  const askConfirm = useConfirm();
  const toast = useToast();
  const batchKey = `nd_docker_batch:${userId || 'anonymous'}`;
  const [installBatch, setInstallBatch] = useState<DockerBatch | null>(() => readStoredBatch(batchKey));
  const saveInstallBatch = (batch: DockerBatch | null) => {
    setInstallBatch(batch);
    try { batch ? sessionStorage.setItem(batchKey, JSON.stringify(batch)) : sessionStorage.removeItem(batchKey); } catch { /* 浏览器可能禁用存储。 */ }
  };

  const [batchSelected, setBatchSelected] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const handleBatchInstall = async () => {
    if (batchSelected.length === 0 || batchBusy) return;
    const ok = await askConfirm(
      tr(
        `将为选中的 ${batchSelected.length} 台主机安装 Docker（版本按各主机所属集群的默认版本，未设置时安装仓库最新版），各主机并行执行。确认继续？`,
        `Install Docker on ${batchSelected.length} selected host(s) in parallel (cluster default version, or the newest). Continue?`,
      ),
      { title: tr('批量安装 Docker', 'Batch Install Docker'), confirmText: tr('开始安装', 'Install') },
    );
    if (!ok) return;
    setBatchBusy(true);
    setErr('');
    try {
      const res = await installDockerBatch({ node_ids: batchSelected });
      const results = res?.results || [];
      const started = results.filter((r) => r.task_id);
      const failed = results.filter((r) => r.error);
      saveInstallBatch({ items: results.map((item) => ({ ...item, node_name: nodes.find((node) => node.id === item.node_id)?.name || item.node_id })) });
      if (started.length) toast.success(tr(`已提交 ${started.length} 台主机的 Docker 安装任务，可在「后台任务」中查看全部进度`, `Started ${started.length} install task(s); see Background Tasks`));
      if (failed.length) setErr(failed.map((f) => `${nodes.find((n) => n.id === f.node_id)?.name || f.node_id}：${f.error}`).join('；'));
      setBatchSelected([]);
      void reload();
    } catch (ex: any) {
      setErr(ex?.message || tr('批量安装 Docker 失败', 'Batch install failed'));
    } finally {
      setBatchBusy(false);
    }
  };

  return { installBatch, saveInstallBatch, batchSelected, setBatchSelected, batchBusy, handleBatchInstall };
}

export type InstallBatchState = ReturnType<typeof useInstallBatch>;
