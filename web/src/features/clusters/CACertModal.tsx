import { Copy, Download } from 'lucide-react';
import { copyText } from '../../lib/clipboard';
import { Button, Modal } from '../../components/ui';
import type { ClusterOpsState } from './useClusterOps';

/** Root CA certificate of the cluster. */
export function CACertModal({ o }: { o: ClusterOpsState }) {
  const { product, cluster, onError, showCACert, setShowCACert, toast, tr } = o;
  return (
    <Modal
      open={showCACert}
      title={tr(`集群根 CA 证书：${cluster?.name || ''}`, `Cluster Root CA Certificate: ${cluster?.name || ''}`)}
      size="lg"
      onClose={() => setShowCACert(false)}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => {
                if (!cluster?.ca_cert_pem) return;
                void copyText(cluster.ca_cert_pem)
                  .then(() => toast.success(tr('CA 证书已复制到剪贴板', 'CA certificate copied')))
                  .catch(() => onError(tr('复制失败，请手动全选复制', 'Failed to copy CA certificate')));
              }}
            >
              <Copy className="h-3.5 w-3.5" />
              <span>{tr('复制 PEM', 'Copy PEM')}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                if (!cluster?.ca_cert_pem) return;
                const blob = new Blob([cluster.ca_cert_pem], { type: 'application/x-pem-file' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `${cluster.name || product}-ca.crt`;
                a.click();
                URL.revokeObjectURL(url);
              }}
            >
              <Download className="h-3.5 w-3.5" />
              <span>{tr('下载 .crt', 'Download .crt')}</span>
            </Button>
          </div>
          <Button type="button" variant="primary" onClick={() => setShowCACert(false)}>
            {tr('关闭', 'Close')}
          </Button>
        </div>
      }
    >
      <div className="space-y-3 text-xs">
        <p className="text-slate-600 dark:text-slate-300">
          {tr(
            '这是公开的集群根 CA 证书链（不含私钥），可用于客户端、脚本或容器校验集群的 HTTPS / TLS 服务身份。',
            'Public cluster root CA bundle (no private keys), used by clients, scripts, or containers to verify cluster HTTPS/TLS endpoints.',
          )}
        </p>
        <pre className="max-h-80 overflow-auto rounded-xl border border-slate-200 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-100 select-all dark:border-slate-800">
          {cluster?.ca_cert_pem || ''}
        </pre>
      </div>
    </Modal>
  );
}
