import { ExternalLink } from 'lucide-react';
import { Button, Modal } from '../../components/UI';
import type { NomadPageState } from './useNomadPage';

/** Single-use Nomad UI login link. */
export function NomadUILoginModal({ v }: { v: NomadPageState }) {
  const { uiLoginModal, setUiLoginModal, tr } = v;
  return (
    <Modal
      open={Boolean(uiLoginModal)}
      title={tr(`快捷登录UI · Nomad${uiLoginModal?.targetLabel ? ` · ${uiLoginModal.targetLabel}` : ''}`, `Quick UI Login · Nomad${uiLoginModal?.targetLabel ? ` · ${uiLoginModal.targetLabel}` : ''}`)}
      onClose={() => setUiLoginModal(null)}
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" onClick={() => setUiLoginModal(null)}>{tr('关闭', 'Close')}</Button>
          {uiLoginModal && (
            <a
              href={uiLoginModal.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setUiLoginModal(null)}
              data-autofocus
              className="primary-button"
            >
              <span>{tr('快捷登录UI', 'Quick UI Login')}</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      }
    >
      {uiLoginModal && (
        <div className="space-y-3 text-xs leading-5 text-slate-600 dark:text-slate-300">
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 px-3.5 py-2.5 text-indigo-950 dark:border-indigo-500/30 dark:bg-indigo-950/30 dark:text-indigo-100">
            <p>
              {tr(
                <>已生成<strong>单次一次性票据链接（OTT）</strong>（约 {Math.max(1, Math.round(uiLoginModal.ottTTL / 60))} 分钟内有效，兑换一次即作废）。</>,
                <>A <strong>One-Time Ticket (OTT)</strong> link has been generated (valid for ~{Math.max(1, Math.round(uiLoginModal.ottTTL / 60))} min, single use).</>,
              )}
            </p>
            <p className="mt-1">
              {tr(
                <>打开后 Nomad UI 会自动兑换临时会话并清掉地址栏里的票据，会话有效期为 <strong>{uiLoginModal.tokenTTL}</strong>，到期自动失效。</>,
                <>Nomad UI automatically exchanges it for a temporary session (TTL: <strong>{uiLoginModal.tokenTTL}</strong>) and clears the ticket from the URL bar.</>,
              )}
            </p>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {tr('提示：如果节点使用自签名 TLS 证书，浏览器首次打开提示“证书风险”时点击“继续访问”后，页面仍会自动完成登录。', 'Tip: If the node uses a self-signed TLS certificate, click Proceed on the browser warning page and SSO login will complete automatically.')}
          </p>
        </div>
      )}
    </Modal>
  );
}
