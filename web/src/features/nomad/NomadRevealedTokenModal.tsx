import { fmtTime } from '../../lib/api';
import { Badge, Button, MaskedSecret, Modal } from '../../components/ui';
import type { NomadPageState } from './useNomadPage';

/** A revealed or newly issued ACL token secret. */
export function NomadRevealedTokenModal({ v }: { v: NomadPageState }) {
  const { policies, roles, revealedToken, setRevealedToken, tr } = v;
  return (
    <Modal
      open={Boolean(revealedToken)}
      title={
        revealedToken?.newlyIssued
          ? tr('新签发 ACL Token Secret', 'Newly Issued ACL Token Secret')
          : tr('ACL Token Secret', 'ACL Token Secret')
      }
      onClose={() => setRevealedToken(null)}
      footer={
        <div className="flex justify-end">
          <Button variant="primary" onClick={() => setRevealedToken(null)}>{tr('关闭', 'Close')}</Button>
        </div>
      }
    >
      {revealedToken && (
        <div className="space-y-4">
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 px-4 py-3 text-xs leading-relaxed text-indigo-950 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-100">
            {revealedToken.newlyIssued
              ? tr(
                  '关闭弹窗后将清除页面内存中的明文；后续可随时在 ACL Tokens 列表中点击「查看 Secret」，验证管理员密码后再次查看。',
                  'Closing this modal clears the plaintext from memory. You can reveal it again anytime from the ACL Tokens list after verifying your password.',
                )
              : tr(
                  '关闭弹窗后将清除页面内存中的明文，下次查看需重新验证管理员密码。',
                  'Closing this modal clears the plaintext from memory; next reveal requires password verification again.',
                )}
          </div>
          <div className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-950/40 sm:grid-cols-2">
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('名称', 'Name')}</div>
              <div className="mt-0.5 flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100">
                <span className="truncate">{revealedToken.name || 'unnamed'}</span>
                {revealedToken.type && <Badge tone={revealedToken.type === 'management' ? 'amber' : 'neutral'}>{revealedToken.type}</Badge>}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Accessor ID</div>
              <div className="mt-0.5 font-mono text-[11px] text-slate-700 dark:text-slate-300 break-all">{revealedToken.accessor_id}</div>
            </div>
            {Array.isArray(revealedToken.policies) && revealedToken.policies.length > 0 && (
              <div className="sm:col-span-2">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Policies</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {revealedToken.policies.map((p) => <Badge key={p} tone="blue">{p}</Badge>)}
                </div>
              </div>
            )}
            {Array.isArray(revealedToken.roles) && revealedToken.roles.length > 0 && (
              <div className="sm:col-span-2">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Roles</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {revealedToken.roles.map((r) => <Badge key={r} tone="neutral">{r}</Badge>)}
                </div>
              </div>
            )}
            {revealedToken.expiration_time && (
              <div className="sm:col-span-2">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr('过期时间', 'Expires At')}</div>
                <div className="mt-0.5 font-mono text-[11px] text-slate-700 dark:text-slate-300">{fmtTime(revealedToken.expiration_time)}</div>
              </div>
            )}
          </div>
          <MaskedSecret value={revealedToken.secret_id} label={tr('ACL Token Secret：', 'ACL Token Secret:')} />
        </div>
      )}
    </Modal>
  );
}
