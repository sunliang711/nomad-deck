import React, { useEffect, useState } from 'react';
import { Bell, Check, CheckCircle2, ChevronDown, ChevronRight, Copy, Mail, Send, X, XCircle } from 'lucide-react';
import { revealSMTPPassword, testSMTP } from '../../api/settings.ts';
import { copyText } from '../../lib/clipboard';
import { useI18n } from '../../lib/i18n';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Input, SecretInput, Switch } from '../../components/ui';
import {
  buildSMTPPayload,
  SMTP_RULE_GROUPS,
  tlsPortHint,
  validateSMTPForm,
  type NotifyMode,
  type SMTPConfigState,
  type TLSMode,
} from '../../lib/notify';

interface SmtpSettingsTabProps {
  isAdmin: boolean;
  smtp: SMTPConfigState;
  dirty: boolean;
  saving: boolean;
  highlightedFocusId?: string;
  matchedFocusIds?: Set<string>;
  onChange: React.Dispatch<React.SetStateAction<SMTPConfigState>>;
  onSave: (e: React.FormEvent) => Promise<void>;
}

export function SmtpSettingsTab({
  isAdmin,
  smtp,
  dirty,
  saving,
  highlightedFocusId = '',
  matchedFocusIds,
  onChange,
  onSave,
}: SmtpSettingsTabProps) {
  const { isEn, tr } = useI18n();
  const toast = useToast();
  const [serverOpen, setServerOpen] = useState(true);
  const [testing, setTesting] = useState(false);
  const [copyingPw, setCopyingPw] = useState(false);
  const [copiedPw, setCopiedPw] = useState(false);
  const [testBanner, setTestBanner] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    if (highlightedFocusId === 'smtp-server' || matchedFocusIds?.has('smtp-server')) {
      setServerOpen(true);
    }
  }, [highlightedFocusId, matchedFocusIds]);

  const focusClass = (id: string) =>
    highlightedFocusId === id
      ? 'ring-2 ring-indigo-500 ring-offset-2 ring-offset-white dark:ring-indigo-400 dark:ring-offset-slate-900 bg-indigo-50/50 dark:bg-indigo-500/10'
      : matchedFocusIds?.has(id)
        ? 'ring-1 ring-indigo-400/80 bg-indigo-50/40 dark:ring-indigo-400/70 dark:bg-indigo-500/10'
        : '';

  const portHint = tlsPortHint(smtp.tls_mode, Number(smtp.port));
  const canCopyPassword = Boolean(isAdmin && !smtp.clear_password && (smtp.password || smtp.password_set));

  const handleCopyPassword = async () => {
    if (!canCopyPassword) return;
    setCopyingPw(true);
    try {
      let secret = smtp.password;
      if (!secret && smtp.password_set) {
        const res = await revealSMTPPassword();
        secret = res?.password || '';
      }
      if (!secret) {
        toast.info(tr('当前未设置 SMTP 密码', 'No SMTP password configured'));
        return;
      }
      await copyText(secret);
      setCopiedPw(true);
      toast.success(tr('SMTP 密码 / 授权码已复制到剪贴板', 'SMTP password / token copied to clipboard'), { recordHistory: false });
      window.setTimeout(() => setCopiedPw(false), 1500);
    } catch (ex: any) {
      toast.error(ex?.message || tr('复制 SMTP 密码失败', 'Failed to copy SMTP password'));
    } finally {
      setCopyingPw(false);
    }
  };

  const handleModeSelect = (tlsMode: TLSMode) => {
    onChange((prev) => {
      let port = Number(prev.port);
      if (tlsMode === 'tls' && (port === 587 || port === 25 || !port)) port = 465;
      else if (tlsMode === 'starttls' && (port === 465 || port === 25 || !port)) port = 587;
      else if (tlsMode === 'none' && (port === 465 || port === 587 || !port)) port = 25;
      return { ...prev, tls_mode: tlsMode, port };
    });
  };

  const handleTest = async () => {
    const errMsg = validateSMTPForm(smtp, true, isEn);
    if (errMsg) {
      setTestBanner({ ok: false, message: errMsg });
      toast.error(errMsg);
      return;
    }
    setTesting(true);
    setTestBanner(null);
    try {
      const res = await testSMTP(buildSMTPPayload(smtp, true));
      const msg = res?.message || tr('测试邮件发送成功，请检查收件箱', 'Test email sent successfully');
      setTestBanner({ ok: true, message: msg });
      toast.success(msg);
    } catch (ex: any) {
      const msg = ex?.message || tr('测试邮件发送失败', 'Failed to send test email');
      setTestBanner({ ok: false, message: msg });
      toast.error(msg);
    } finally {
      setTesting(false);
    }
  };

  return (
    <Card
      title={
        <div className="flex items-center gap-2">
          <Mail className="h-4 w-4 text-indigo-500" />
          <span>{tr('SMTP 邮件通知与事件订阅', 'SMTP Email Notifications & Event Rules')}</span>
        </div>
      }
      description={tr(
        '配置控制面出站 SMTP 邮件服务器，并按事件类型选择仅在异常时提醒、每次均通知或关闭通知。',
        'Configure outbound SMTP relay settings and select per-event email notification policies.',
      )}
      actions={
        <Badge tone={smtp.enabled ? 'green' : 'neutral'}>
          {smtp.enabled ? tr('通知已启用', 'Enabled') : tr('通知未启用', 'Disabled')}
        </Badge>
      }
    >
      <form onSubmit={onSave} className="space-y-5">
        <div
          data-setting-focus="smtp-enabled"
          className={`flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200/80 bg-slate-50/70 px-4 py-3 dark:border-slate-800 dark:bg-slate-950/40 ${focusClass('smtp-enabled')}`}
        >
          <div className="min-w-0">
            <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
              {tr('启用 SMTP 邮件通知', 'Enable SMTP Email Notifications')}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {tr('开启后，下方选中的集群、定时巡检、灾备与安全审计事件将异步发送邮件提醒（SMTP 密码通过主密钥加密保存）。', 'Selected cluster, cron, backup, and security events will send async emails (password is encrypted with the master key).')}
            </div>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <Switch
              checked={smtp.enabled}
              disabled={!isAdmin}
              label={tr('启用 SMTP 邮件通知', 'Enable SMTP Email Notifications')}
              onChange={(checked) => onChange((prev) => ({ ...prev, enabled: checked }))}
            />
            <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
              {smtp.enabled ? tr('已开启', 'On') : tr('已关闭', 'Off')}
            </span>
          </div>
        </div>

        {/* 1. SMTP Server Configuration (Collapsible) */}
        <section
          data-setting-focus="smtp-server"
          className={`rounded-xl border border-slate-200/80 bg-white dark:border-slate-800 dark:bg-slate-900/40 ${focusClass('smtp-server')}`}
        >
          <button
            type="button"
            onClick={() => setServerOpen((v) => !v)}
            className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-xs font-semibold text-slate-800 hover:bg-slate-50/70 dark:text-slate-100 dark:hover:bg-slate-800/40 rounded-t-xl"
          >
            <div className="flex items-center gap-2 min-w-0">
              {serverOpen ? <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" /> : <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />}
              <span>{tr('1. SMTP 服务器与收发件设置', '1. SMTP Relay & Recipients')}</span>
              {!serverOpen && smtp.host && (
                <span className="truncate font-mono text-[11px] font-normal text-slate-500 dark:text-slate-400">
                  {smtp.host}:{smtp.port} · {smtp.tls_mode.toUpperCase()}
                </span>
              )}
            </div>
            <span className="text-[11px] font-normal text-slate-400 shrink-0">
              {serverOpen ? tr('收起', 'Collapse') : tr('展开', 'Expand')}
            </span>
          </button>

          {serverOpen && (
            <div className="space-y-4 border-t border-slate-100 p-4 dark:border-slate-800">
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-12">
                <div className="sm:col-span-5">
                  <Input
                    label={tr('SMTP 服务器地址', 'SMTP Host')}
                    disabled={!isAdmin}
                    required={smtp.enabled}
                    placeholder={tr('例：smtp.example.com', 'e.g. smtp.example.com')}
                    value={smtp.host}
                    onChange={(e) => onChange((prev) => ({ ...prev, host: e.target.value }))}
                  />
                </div>
                <div className="sm:col-span-2">
                  <Input
                    label={tr('端口', 'Port')}
                    type="number"
                    min={1}
                    max={65535}
                    disabled={!isAdmin}
                    required={smtp.enabled}
                    value={smtp.port}
                    onChange={(e) => onChange((prev) => ({ ...prev, port: Number(e.target.value) }))}
                  />
                </div>
                <div className="sm:col-span-5 space-y-1.5">
                  <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    {tr('传输加密方式', 'Encryption')}
                  </span>
                  <div className="grid grid-cols-3 rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs dark:border-slate-700 dark:bg-slate-950">
                    {(
                      [
                        { id: 'none', label: tr('无加密', 'None') },
                        { id: 'starttls', label: 'STARTTLS' },
                        { id: 'tls', label: 'TLS (SSL)' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        disabled={!isAdmin}
                        onClick={() => handleModeSelect(m.id)}
                        className={`rounded-md py-1.5 font-medium transition-colors ${
                          smtp.tls_mode === m.id
                            ? 'bg-white text-indigo-600 shadow-xs dark:bg-slate-800 dark:text-indigo-400'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {portHint && (
                <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-300">
                  {portHint === 'tls_on_587'
                    ? tr('提示：587 端口通常使用 STARTTLS，而直接 TLS（SMTPS）通常使用 465 端口。', 'Hint: Port 587 typically uses STARTTLS, while implicit TLS uses port 465.')
                    : tr('提示：465 端口通常使用直接 TLS（SSL），而 STARTTLS 通常使用 587 端口。', 'Hint: Port 465 typically uses implicit TLS, while STARTTLS uses port 587.')}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <Input
                  label={tr('SMTP 用户名（可选）', 'SMTP Username (optional)')}
                  disabled={!isAdmin}
                  placeholder={tr('无需认证可留空', 'Leave blank if no auth')}
                  value={smtp.username}
                  onChange={(e) => onChange((prev) => ({ ...prev, username: e.target.value }))}
                />
                <div className="space-y-1.5">
                  <div className="flex items-end gap-2">
                    <div className="min-w-0 flex-1">
                      <SecretInput
                        label={tr('SMTP 密码 / 授权码', 'SMTP Password / App Token')}
                        disabled={!isAdmin || smtp.clear_password}
                        value={smtp.password}
                        hasStoredValue={smtp.password_set && !smtp.clear_password}
                        resetKey={`${smtp.password_set}-${smtp.clear_password}`}
                        onChangeValue={(v) => onChange((prev) => ({ ...prev, password: v, clear_password: false }))}
                        onRevealStored={
                          isAdmin && !smtp.clear_password
                            ? async () => {
                                const r = await revealSMTPPassword();
                                return r.password || '';
                              }
                            : undefined
                        }
                      />
                    </div>
                    {isAdmin && (
                      <Button
                        type="button"
                        loading={copyingPw}
                        disabled={!canCopyPassword}
                        onClick={() => void handleCopyPassword()}
                        title={tr('复制 SMTP 密码 / 授权码', 'Copy SMTP password / token')}
                      >
                        {!copyingPw && (copiedPw ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />)}
                        <span>{copiedPw ? tr('已复制', 'Copied') : tr('复制', 'Copy')}</span>
                      </Button>
                    )}
                  </div>
                  {isAdmin && smtp.password_set && (
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                      <input
                        type="checkbox"
                        checked={smtp.clear_password}
                        onChange={(e) =>
                          onChange((prev) => ({
                            ...prev,
                            clear_password: e.target.checked,
                            password: e.target.checked ? '' : prev.password,
                          }))
                        }
                      />
                      <span>{tr('保存时清空已存储的 SMTP 密码', 'Clear stored SMTP password on save')}</span>
                    </label>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <Input
                  label={tr('发件人地址 (From)', 'From Address')}
                  disabled={!isAdmin}
                  required={smtp.enabled}
                  placeholder={tr('例：NomadDeck <noreply@example.com>', 'e.g. NomadDeck <noreply@example.com>')}
                  value={smtp.from}
                  onChange={(e) => onChange((prev) => ({ ...prev, from: e.target.value }))}
                />
                <Input
                  label={tr('邮件主题前缀', 'Subject Prefix')}
                  disabled={!isAdmin}
                  placeholder={tr('默认：[NomadDeck]', 'Default: [NomadDeck]')}
                  value={smtp.subject_prefix}
                  onChange={(e) => onChange((prev) => ({ ...prev, subject_prefix: e.target.value }))}
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {tr('收件人邮箱（多个地址用逗号或换行分隔）', 'Recipient Emails (comma or newline separated)')}
                </label>
                <textarea
                  rows={2}
                  disabled={!isAdmin}
                  placeholder={tr('例：ops@example.com, sre@example.com', 'e.g. ops@example.com, sre@example.com')}
                  value={smtp.to_text}
                  onChange={(e) => onChange((prev) => ({ ...prev, to_text: e.target.value }))}
                  className="w-full rounded-lg border border-[#dce3ee] bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>

              <div className="flex items-center justify-between gap-4 rounded-lg border border-slate-100 bg-slate-50/50 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950/30">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
                    {tr('跳过 TLS 证书校验', 'Skip TLS Certificate Verification')}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {tr('仅在使用自签名或内网中继证书时开启，公网环境建议关闭。', 'Only enable for internal self-signed mail relays.')}
                  </div>
                </div>
                <Switch
                  checked={smtp.skip_tls_verify}
                  disabled={!isAdmin}
                  label={tr('跳过 TLS 证书校验', 'Skip TLS verification')}
                  onChange={(v) => onChange((prev) => ({ ...prev, skip_tls_verify: v }))}
                />
              </div>
            </div>
          )}
        </section>

        {/* 2. Event Notification Rules */}
        <section
          data-setting-focus="smtp-rules"
          className={`space-y-3 rounded-xl border border-slate-200/80 bg-white p-4 dark:border-slate-800 dark:bg-slate-900/40 ${focusClass('smtp-rules')}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-100">
              <Bell className="h-4 w-4 text-indigo-500" />
              <span>{tr('2. 选择需要通知的消息事件', '2. Event Notification Subscriptions')}</span>
            </div>
            <span className="text-[11px] text-slate-400">
              {tr('按事件分组配置告警策略；定期巡检内置防刷屏冷却机制', 'Per-event alert rules with built-in cooldown for periodic checks')}
            </span>
          </div>

          <div className="space-y-4">
            {SMTP_RULE_GROUPS.map((group) => (
              <div key={group.id} className="rounded-xl border border-slate-200/70 bg-slate-50/40 p-3.5 dark:border-slate-800 dark:bg-slate-950/30">
                <div className="mb-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                  {isEn ? group.titleEn : group.titleZh}
                </div>
                <div className="divide-y divide-slate-200/70 dark:divide-slate-800/80">
                  {group.items.map((item) => {
                    const currentVal = smtp.rules[item.key];
                    const ruleFocusId = `smtp-rule-${item.key}`;
                    const ruleHighlight = focusClass(ruleFocusId);
                    return (
                      <div
                        key={item.key}
                        data-setting-focus={ruleFocusId}
                        className={`flex flex-col gap-2.5 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between ${ruleHighlight ? `rounded-lg px-2.5 -mx-2.5 !py-2.5 ${ruleHighlight}` : ''}`}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
                            {isEn ? item.labelEn : item.labelZh}
                          </div>
                          <div className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                            {isEn ? item.descEn : item.descZh}
                          </div>
                        </div>

                        {item.kind === 'mode' ? (
                          <div className="inline-flex shrink-0 rounded-lg border border-slate-200 bg-white p-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-900">
                            {(
                              [
                                { id: 'off', zh: '关闭', en: 'Off' },
                                { id: 'failure', zh: '异常与恢复', en: 'Fail & Recovery' },
                                { id: 'always', zh: '每次通知', en: 'Always' },
                              ] as const
                            ).map((opt) => {
                              const active = currentVal === opt.id;
                              return (
                                <button
                                  key={opt.id}
                                  type="button"
                                  disabled={!isAdmin}
                                  onClick={() =>
                                    onChange((prev) => ({
                                      ...prev,
                                      rules: { ...prev.rules, [item.key]: opt.id as NotifyMode },
                                    }))
                                  }
                                  className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                                    active
                                      ? opt.id === 'off'
                                        ? 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100'
                                        : 'bg-indigo-600 text-white'
                                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                                  }`}
                                >
                                  {isEn ? opt.en : opt.zh}
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <div className="flex items-center gap-2 shrink-0">
                            <Switch
                              checked={Boolean(currentVal)}
                              disabled={!isAdmin}
                              label={isEn ? item.labelEn : item.labelZh}
                              onChange={(checked) =>
                                onChange((prev) => ({
                                  ...prev,
                                  rules: { ...prev.rules, [item.key]: checked },
                                }))
                              }
                            />
                            <span className="w-12 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                              {currentVal ? tr('开启', 'On') : tr('关闭', 'Off')}
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>

        {testBanner && (
          <div
            role="status"
            className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
              testBanner.ok
                ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-950/30 dark:text-emerald-200'
                : 'border-rose-200 bg-rose-50/70 text-rose-900 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {testBanner.ok ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" /> : <XCircle className="h-4 w-4 shrink-0 text-rose-500" />}
              <span className="break-all">{testBanner.message}</span>
            </div>
            <button
              type="button"
              aria-label={tr('关闭测试结果', 'Dismiss test banner')}
              onClick={() => setTestBanner(null)}
              className="rounded p-1 text-slate-400 hover:bg-white/60 hover:text-slate-700 dark:hover:bg-slate-800"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {isAdmin && (
          <div
            data-setting-focus="smtp-actions"
            className={`flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-200 dark:border-slate-800 ${focusClass('smtp-actions') ? `rounded-xl px-2.5 py-2 -mx-2.5 ${focusClass('smtp-actions')}` : ''}`}
          >
            <span role="status" className={`text-xs ${dirty ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400'}`}>
              {dirty ? tr('通知配置有未保存更改', 'Unsaved notification changes') : tr('已与服务器配置同步', 'Synced with server')}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" loading={testing} onClick={() => void handleTest()}>
                <Send className="h-3.5 w-3.5" />
                <span>{tr('发送测试邮件', 'Send Test Email')}</span>
              </Button>
              <Button variant="primary" type="submit" loading={saving}>
                {tr('保存通知设置', 'Save Notification Settings')}
              </Button>
            </div>
          </div>
        )}
      </form>
    </Card>
  );
}
