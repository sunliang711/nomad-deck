import {
  Button,
  Input,
  Modal,
  Select,
  StatusBadge,
} from '../../components/ui';
import { STAGE_LABELS } from './constants';
import type { IntegrationsPageState } from './useIntegrationsPage';

/** Integration doctor with an optional live login test. */
export function IntegrationDoctorModal({ v }: { v: IntegrationsPageState }) {
  const { items, selected, doctor, doctorOpen, setDoctorOpen, doctorRunning, doctorWithLogin, setDoctorWithLogin, doctorLoginRole, setDoctorLoginRole, doctorSecretPath, setDoctorSecretPath, doctorDriver, setDoctorDriver, runDoctor, isEn, tr } = v;
  return (
    <Modal open={doctorOpen} title={tr('联动链路体检', 'Integration Doctor Check')} onClose={() => setDoctorOpen(false)} wide>
      <div className="space-y-4 text-xs">
        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-3 dark:border-slate-800 dark:bg-slate-950/40">
          <label className="flex items-center gap-2 font-medium text-slate-800 dark:text-slate-100">
            <input
              type="checkbox"
              checked={doctorWithLogin}
              onChange={(e) => setDoctorWithLogin(e.target.checked)}
            />
            <span>
              {selected?.integration_type === 'nomad_consul'
                ? tr('同时在 Nomad 真实提交一个短探针任务，实测换取 Consul Token 与读取 KV', 'Also submit a short probe job in Nomad to verify live Consul token exchange & KV read')
                : tr('同时在 Nomad 真实提交一个短探针任务，实测换取 Vault Token 与读取密钥', 'Also submit a short probe job in Nomad to verify live Vault token exchange & secret read')}
            </span>
          </label>
          {doctorWithLogin && (
            <div className="grid gap-2.5 sm:grid-cols-3">
              <Select
                label={tr('测试 Role', 'Test Role')}
                value={doctorLoginRole}
                onChange={(e) => {
                  const next = e.target.value;
                  setDoctorLoginRole(next);
                  const found = (selected?.roles || []).find((r: any) => r.role_name === next);
                  const p = (found?.secret_paths || [])[0] || '';
                  if (p && !p.includes('*')) setDoctorSecretPath(p);
                }}
              >
                <option value="">{tr('请选择 Role', 'Select Role')}</option>
                {(selected?.roles || []).map((r: any) => (
                  <option key={r.id} value={r.role_name}>{r.role_name}</option>
                ))}
              </Select>
              <Input
                label={tr('顺带测试读取的密钥路径（可选）', 'Secret Path to Read (optional)')}
                placeholder={tr('例：secret/apps/postgres', 'e.g. secret/apps/postgres')}
                value={doctorSecretPath}
                onChange={(e) => setDoctorSecretPath(e.target.value)}
              />
              <Select
                label={tr('探针 Driver', 'Probe Driver')}
                value={doctorDriver}
                onChange={(e) => setDoctorDriver(e.target.value as 'raw_exec' | 'docker')}
              >
                <option value="docker">{tr('docker（推荐，默认开箱可用）', 'docker (recommended, out-of-the-box)')}</option>
                <option value="raw_exec">{tr('raw_exec（需在集群 Client 默认配置或节点上启用 raw_exec）', 'raw_exec (requires raw_exec in Client Defaults or on the node)')}</option>
              </Select>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-slate-500">
              {doctor?.summary ? tr(`最近结果：${doctor.summary}`, `Latest result: ${doctor.summary}`) : tr('点击右侧按钮执行体检', 'Click the button on the right to run checks')}
            </span>
            <Button size="sm" variant="primary" loading={doctorRunning} onClick={() => void runDoctor()}>
              {doctorWithLogin ? tr('运行全链路实测体检', 'Run Full Live Check') : tr('重新运行基础体检', 'Re-run Basic Check')}
            </Button>
          </div>
        </div>

        {doctor && (
          <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
            {(doctor.checks || []).map((c: any, i: number) => (
              <div key={i} className="rounded-xl border border-slate-200 p-3 dark:border-slate-800 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-800 dark:text-slate-100">
                    <span className="text-slate-400 mr-1.5">{(isEn ? STAGE_LABELS[c.node]?.en : STAGE_LABELS[c.node]?.zh) || c.node}</span>
                    <b>{c.name}</b>
                  </span>
                  <StatusBadge value={c.status} />
                </div>
                <p className="text-slate-600 dark:text-slate-300 break-all">{c.message}</p>
                {c.hint && <p className="text-[11px] text-amber-700 dark:text-amber-300">{tr('建议：', 'Hint: ')}{c.hint}</p>}
              </div>
            ))}
          </div>
        )}

        <div className="flex justify-end">
          <Button size="sm" onClick={() => setDoctorOpen(false)}>{tr('关闭', 'Close')}</Button>
        </div>
      </div>
    </Modal>
  );
}
