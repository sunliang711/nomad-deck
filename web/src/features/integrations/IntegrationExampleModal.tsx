import {
  AlertTriangle,
  ArrowRight,
  Copy,
} from 'lucide-react';
import { CodeEditor } from '../../components/CodeEditor';
import {
  Button,
  Input,
  Modal,
} from '../../components/ui';
import { copyText } from '../../lib/clipboard';
import { EXAMPLE_KINDS } from './constants';
import type { IntegrationsPageState } from './useIntegrationsPage';

/** Example jobs per role, with handing the job to Job Center. */
export function IntegrationExampleModal({ v }: { v: IntegrationsPageState }) {
  const { items, selected, exampleModal, setExampleModal, toast, fetchExample, sendExampleToJobCenter, isEn, tr } = v;
  const isConsul = selected?.integration_type === 'nomad_consul';
  const availableKinds = EXAMPLE_KINDS.filter((k) => (isConsul ? !k.vaultOnly : !k.consulOnly));
  return (
    <Modal
      open={Boolean(exampleModal)}
      title={tr(`示例 Nomad Job · Role: ${exampleModal?.role?.role_name || ''}`, `Sample Nomad Job · Role: ${exampleModal?.role?.role_name || ''}`)}
      onClose={() => setExampleModal(null)}
      wide
    >
      {exampleModal && (
        <div className="space-y-3 text-xs">
          {(selected?.status !== 'applied' || (exampleModal.role?.id !== '_connect' && exampleModal.role?.status !== 'applied')) && (
            <div className="flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{tr('提示：当前联动或该 Role 尚未点击「应用联动」下发，直接提交此 Job 会鉴权失败。', 'Note: Integration or Role has not been applied yet; submitting this Job will fail auth until applied.')}</span>
            </div>
          )}

          <div className="flex flex-wrap gap-1.5">
            {availableKinds.map((k) => (
              <Button
                key={k.id}
                size="sm"
                variant={exampleModal.kind === k.id ? 'primary' : 'secondary'}
                onClick={() => void fetchExample(exampleModal.role, k.id, exampleModal.secretPath)}
              >
                {isEn ? k.labelEn : k.label}
              </Button>
            ))}
          </div>

          <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] leading-5 text-slate-600 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-300">
            {(() => {
              const found = EXAMPLE_KINDS.find((k) => k.id === exampleModal.kind);
              return found ? (isEn ? found.descEn : found.desc) : '';
            })()}
          </p>

          {exampleModal.kind !== 'connect' && (
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-0 flex-1">
                <Input
                  label={isConsul ? tr('示例读取的 Consul KV 路径', 'Consul KV Key Path') : tr('示例要读取的 Secret 路径（格式 <KV挂载>/<路径>，无需写 data/）', 'Secret Path to Read (<mount>/<path>, without data/)')}
                  value={exampleModal.secretPath}
                  onChange={(e) => setExampleModal({ ...exampleModal, secretPath: e.target.value })}
                  placeholder={isConsul ? tr('例：apps/demo/config', 'e.g. apps/demo/config') : tr('例：secret/apps/postgres', 'e.g. secret/apps/postgres')}
                />
              </div>
              <Button
                size="sm"
                loading={exampleModal.loading}
                onClick={() => void fetchExample(exampleModal.role, exampleModal.kind, exampleModal.secretPath)}
              >
                {tr('重新生成 HCL', 'Regenerate HCL')}
              </Button>
            </div>
          )}

          <CodeEditor value={exampleModal.hcl} readOnly height="300px" />

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <Button
              size="sm"
              onClick={() =>
                void copyText(exampleModal.hcl)
                  .then(() => toast.success(tr('已复制示例 HCL', 'Copied sample HCL')))
                  .catch((ex) => toast.error(ex.message))
              }
            >
              <Copy className="h-3.5 w-3.5" />
              <span>{tr('复制 HCL', 'Copy HCL')}</span>
            </Button>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => setExampleModal(null)}>{tr('关闭', 'Close')}</Button>
              <Button size="sm" variant="primary" onClick={sendExampleToJobCenter}>
                <span>{tr('一键带入 Job 中心', 'Open in Job Center')}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
