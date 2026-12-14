import { Button, Card, Input, StatusBadge, TermLabel } from '../../components/ui';
import { collectConfiguredOrigins, normalizeOriginComparison } from './originSecurity';
import type { SettingsPageState } from './useSettingsPage';

/** External public URL and Origin validation policy card (administrators). */
export function OriginSecurityCard({ v }: { v: SettingsPageState }) {
  const {
    tab,
    isAdmin,
    originConfig,
    setOriginConfig,
    startupPublicURL,
    originDirty,
    savingOrigin,
    saveOriginSettings,
    isFocusHighlighted,
    highlightClass,
    tr,
  } = v;

  if (tab !== 'security' || !isAdmin) {
    return null;
  }

  const browserOrigin = typeof window !== 'undefined' ? normalizeOriginComparison(window.location.origin) : '';
  const configuredOrigins = collectConfiguredOrigins(originConfig);
  const strictExcludesBrowser =
    originConfig.origin_mode === 'strict' && browserOrigin !== '' && !configuredOrigins.includes(browserOrigin);

  const focusBox = (id: string) =>
    isFocusHighlighted(id) ? `p-2.5 -m-2.5 ${highlightClass(id)}` : '';

  return (
    <Card
      title={
        <TermLabel
          term={tr('外部访问地址与来源安全（Origin）', 'Public URL & Origin Security')}
          tip={tr(
            '控制哪些浏览器来源（Origin）允许发起登录、变更操作和交互式终端 WebSocket 连接。保存后立即热生效，无需重启控制面。',
            'Control which browser origins may submit logins, state-changing requests, and terminal WebSocket connections. Takes effect immediately without restarting.',
          )}
        />
      }
      actions={
        <StatusBadge
          value={originConfig.origin_mode === 'strict' ? 'warning' : 'enabled'}
          label={
            originConfig.origin_mode === 'strict'
              ? tr('严格模式（仅配置来源）', 'Strict (Configured Only)')
              : tr('兼容本机与白名单', 'Local + Allowlist')
          }
        />
      }
    >
      <form onSubmit={saveOriginSettings} className="max-w-[1040px] space-y-5">
        <p className="max-w-3xl text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
          {tr(
            '通过 Traefik / Nginx 等反向代理域名访问控制面时，在此设置外部地址即可直接通过同源校验，不再需要手动编辑服务器 TOML 文件。',
            'When accessing the control plane via a Traefik / Nginx reverse proxy domain, configure the external origin here without editing server TOML files.',
          )}
        </p>

        <div data-setting-focus="security-origin-mode" className={`max-w-2xl space-y-2 ${focusBox('security-origin-mode')}`}>
          <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
            {tr('来源校验模式', 'Origin Validation Mode')}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setOriginConfig((prev) => ({ ...prev, origin_mode: 'compat' }))}
              className={`text-left rounded-xl border p-3 transition ${
                originConfig.origin_mode === 'compat'
                  ? 'border-indigo-500 bg-indigo-50/70 dark:border-indigo-400 dark:bg-indigo-500/15'
                  : 'border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {tr('兼容本机与配置来源（推荐）', 'Local + Configured (Recommended)')}
                </span>
                <span
                  className={`h-2.5 w-2.5 rounded-full ${
                    originConfig.origin_mode === 'compat' ? 'bg-indigo-600 dark:bg-indigo-400' : 'bg-slate-200 dark:bg-slate-700'
                  }`}
                />
              </div>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {tr(
                  '同时允许本机网卡 IP / 主机名直连与下方配置的反代域名，内网直连与域名访问可共存。',
                  'Allows both local interface IPs/hostname and configured proxy domains simultaneously.',
                )}
              </p>
            </button>

            <button
              type="button"
              onClick={() => setOriginConfig((prev) => ({ ...prev, origin_mode: 'strict' }))}
              className={`text-left rounded-xl border p-3 transition ${
                originConfig.origin_mode === 'strict'
                  ? 'border-indigo-500 bg-indigo-50/70 dark:border-indigo-400 dark:bg-indigo-500/15'
                  : 'border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {tr('严格模式（仅配置来源）', 'Strict (Configured Origins Only)')}
                </span>
                <span
                  className={`h-2.5 w-2.5 rounded-full ${
                    originConfig.origin_mode === 'strict' ? 'bg-indigo-600 dark:bg-indigo-400' : 'bg-slate-200 dark:bg-slate-700'
                  }`}
                />
              </div>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {tr(
                  '仅放行下方显式配置的主外部地址与额外允许来源，拒绝直接用宿主机 IP 或其他域名访问。',
                  'Only allows the explicit Public URL and extra allowlist below; rejects raw host IP or other origins.',
                )}
              </p>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 max-w-2xl">
          <div data-setting-focus="security-public-url" className={focusBox('security-public-url')}>
            <Input
              label={
                <TermLabel
                  term={tr('主外部访问地址 (public_url)', 'Primary Public URL (public_url)')}
                  tip={tr(
                    '格式为 https://域名[:端口]（本地开发允许 http://localhost[:端口]），不可包含路径或通配符。',
                    'Format: https://host[:port] (http://localhost[:port] allowed for loopback); must not include paths or wildcards.',
                  )}
                />
              }
              type="text"
              placeholder={
                startupPublicURL
                  ? tr(`继承：${startupPublicURL}`, `Inherited: ${startupPublicURL}`)
                  : tr('例：https://ndeck.lan.rustez.cc', 'e.g. https://ndeck.lan.rustez.cc')
              }
              value={originConfig.public_url}
              onChange={(e) => setOriginConfig((prev) => ({ ...prev, public_url: e.target.value }))}
              hint={
                startupPublicURL
                  ? tr(
                      `启动配置中预设了 ${startupPublicURL}；在界面保存后将优先以界面配置为准。`,
                      `Startup config presets ${startupPublicURL}; saving here overrides it at runtime.`,
                    )
                  : undefined
              }
            />
          </div>

          <div data-setting-focus="security-allowed-origins" className={`space-y-1.5 ${focusBox('security-allowed-origins')}`}>
            <label htmlFor="security-allowed-origins" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              <TermLabel
                term={tr('额外允许来源 (allowed_origins)', 'Extra Allowed Origins (allowed_origins)')}
                tip={tr(
                  '需要同时从多个域名或备用入口访问时填写，每行或用逗号分隔一条。不允许通配符 *。',
                  'Add extra browser origins when serving via multiple domains or backup proxy URLs. One per line or comma-separated; wildcards are not allowed.',
                )}
              />
            </label>
            <textarea
              id="security-allowed-origins"
              rows={3}
              placeholder={tr('例：https://alt.lan.rustez.cc（每行或逗号分隔一条）', 'e.g. https://alt.lan.rustez.cc (one per line or comma-separated)')}
              value={originConfig.allowed_origins_text}
              onChange={(e) => setOriginConfig((prev) => ({ ...prev, allowed_origins_text: e.target.value }))}
              className="w-full rounded-lg border border-[#dce3ee] bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
        </div>

        {browserOrigin && (
          <div
            className={`max-w-2xl rounded-xl border px-3.5 py-2.5 text-xs ${
              strictExcludesBrowser
                ? 'border-amber-200 bg-amber-50/80 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300'
                : 'border-slate-200/80 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300'
            }`}
          >
            <div>
              {tr('当前浏览器来源：', 'Current browser origin: ')}
              <code className="font-mono font-semibold">{browserOrigin}</code>
            </div>
            {strictExcludesBrowser && (
              <p className="mt-1">
                {tr(
                  '注意：当前浏览器来源不在上述配置列表中。若以严格模式保存，保存后当前标签页将无法继续操作，需改用新配置的地址访问。',
                  'Warning: the current browser origin is not in the configured list. Saving in Strict mode will require switching to a configured origin.',
                )}
              </p>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
          <span role="status" className={`text-xs ${originDirty ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400'}`}>
            {originDirty ? tr('来源策略有未保存更改', 'Unsaved origin policy changes') : tr('已与服务器配置同步', 'Synced with server')}
          </span>
          <Button type="submit" variant="primary" loading={savingOrigin} disabled={!originDirty}>
            {savingOrigin ? tr('保存中...', 'Saving...') : originDirty ? tr('保存来源策略', 'Save Origin Policy') : tr('已保存', 'Saved')}
          </Button>
        </div>
      </form>
    </Card>
  );
}
