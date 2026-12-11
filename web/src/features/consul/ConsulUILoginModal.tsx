import { ExternalLink } from 'lucide-react';
import { Button, MaskedSecret, Modal } from '../../components/ui';
import type { ConsulPageState } from './useConsulPage';

export function ConsulUILoginModal({ c }: { c: ConsulPageState }) {
  const { uiLogin, setUiLogin, revealedToken, setRevealedToken, tr } = c;
  return (
    <>
      <Modal
        open={Boolean(uiLogin)}
        title={tr(`登录 Consul 原生 UI${uiLogin?.label ? ` · ${uiLogin.label}` : ''}`, `Open Consul UI${uiLogin?.label ? ` · ${uiLogin.label}` : ''}`)}
        onClose={() => setUiLogin(null)}
        footer={
          <div className="flex justify-end gap-2">
            <Button onClick={() => setUiLogin(null)}>{tr('关闭', 'Close')}</Button>
            {uiLogin?.url && (
              <a
                href={uiLogin.url}
                target="_blank"
                rel="noopener noreferrer"
                className="primary-button inline-flex items-center gap-1.5"
              >
                <span>{tr('打开 Consul Web UI', 'Open Consul Web UI')}</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        }
      >
        {uiLogin && (
          <div className="space-y-4 text-xs">
            <p className="leading-5 text-slate-600 dark:text-slate-300">
              {tr('打开 Consul 原生 UI 后，点击右上角「Log in」并粘贴下方 Management Token 即可登录（Token 仅本次会话在内存显示，不持久化）。', 'Open the Consul Web UI, click "Log in", and paste the Management Token below.')}
            </p>
            <MaskedSecret value={uiLogin.secret_id} label={tr('Consul Management Token（SecretID）：', 'Consul Management Token (SecretID):')} />
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(revealedToken)}
        title={tr('Consul Management Token', 'Consul Management Token')}
        onClose={() => setRevealedToken('')}
      >
        <div className="space-y-4 text-xs">
          <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
            {tr('此 Management Token 拥有当前 Consul 集群最高 ACL 权限，请妥善保管。', 'This Management Token holds full ACL management privileges on this Consul cluster.')}
          </div>
          <MaskedSecret value={revealedToken} label={tr('SecretID：', 'SecretID:')} />
          <div className="flex justify-end">
            <Button variant="primary" onClick={() => setRevealedToken('')}>{tr('关闭', 'Close')}</Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
