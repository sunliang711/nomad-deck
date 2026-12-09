import { Check, Plus, Trash2 } from 'lucide-react';
import { addServiceCheck, getAttrExpr, listChildBlocks, listGroupPorts, parseLiteralString, parseLiteralStringList, removeNodeAtPath, setAttrExpr } from '../../../lib/hclVisualModel';
import { Button, Input, Select } from '../../../components/ui';
import { ENUM_VALUES } from './builderConstants';
import type { ReactNode } from 'react';
import { type BuilderContext } from './builderContext';

/** Service cards of a group or task. Called inline by the builder, not rendered as a component. */
export function renderServiceCards(b: BuilderContext, services: ReturnType<typeof listChildBlocks>, ports: ReturnType<typeof listGroupPorts>, emptyText: string): ReactNode {
  const { document, filter, traefikTagDraft, setTraefikTagDraft, commit, readOnly, tr } = b;
  if (services.length === 0) {
    return <div className="text-[11px] text-slate-400">{emptyText}</div>;
  }
  const serviceAddressModes = ENUM_VALUES['Service.address_mode'];
  const checkAddressModes = ENUM_VALUES['ServiceCheck.address_mode'];
  return (
    <div className="space-y-3">
      {services.map((svc) => {
        const svcName = parseLiteralString(getAttrExpr(document, svc.path, 'name')) || '';
        const provider = parseLiteralString(getAttrExpr(document, svc.path, 'provider')) || 'nomad';
        const addrExpr = getAttrExpr(document, svc.path, 'address_mode');
        const addrLiteral = parseLiteralString(addrExpr);
        const addrDynamic = addrExpr !== undefined && addrLiteral === undefined;
        const addressMode = addrLiteral || '';
        const portRef = parseLiteralString(getAttrExpr(document, svc.path, 'port')) || '';
        const tags = parseLiteralStringList(getAttrExpr(document, svc.path, 'tags')) || [];
        const checks = listChildBlocks(document, svc.path, 'check');
        return (
          <div
            key={svc.path.join('.')}
            className="space-y-2.5 rounded-xl border border-slate-200/80 bg-slate-50/40 p-3 dark:border-slate-800 dark:bg-slate-950/30"
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1.1fr)_100px_130px_minmax(0,1fr)_auto] items-end">
              <Input
                label={tr('服务名 (name)', 'Service Name (name)')}
                disabled={readOnly}
                value={svcName}
                onChange={(e) => commit(setAttrExpr(document, svc.path, 'name', JSON.stringify(e.target.value)))}
              />
              <Select
                label={tr('注册中心', 'Provider')}
                size="sm"
                disabled={readOnly}
                value={provider}
                onChange={(e) => commit(setAttrExpr(document, svc.path, 'provider', JSON.stringify(e.target.value)))}
              >
                <option value="nomad">nomad</option>
                <option value="consul">consul</option>
              </Select>
              <Select
                label={tr('地址模式', 'Address Mode')}
                size="sm"
                disabled={readOnly || addrDynamic}
                value={addrDynamic ? '__dynamic__' : addressMode}
                onChange={(e) => commit(setAttrExpr(document, svc.path, 'address_mode', e.target.value ? JSON.stringify(e.target.value) : null))}
              >
                {addrDynamic ? (
                  <option value="__dynamic__">{tr('动态表达式', 'Expression')}</option>
                ) : (
                  <>
                    <option value="">{tr('默认 (auto)', 'Default (auto)')}</option>
                    {Array.from(new Set([...serviceAddressModes, ...(addressMode ? [addressMode] : [])])).map((mode) => (
                      <option key={mode} value={mode}>
                        {mode}
                      </option>
                    ))}
                  </>
                )}
              </Select>
              <Select
                label={tr('绑定端口', 'Port')}
                size="sm"
                disabled={readOnly}
                value={portRef}
                onChange={(e) => commit(setAttrExpr(document, svc.path, 'port', e.target.value ? JSON.stringify(e.target.value) : null))}
              >
                <option value="">{tr('不指定端口', 'No port')}</option>
                {Array.from(new Set([...ports.map((p) => p.label), ...(portRef ? [portRef] : [])])).map((pl) => (
                  <option key={pl} value={pl}>
                    {pl}
                  </option>
                ))}
              </Select>
              {!readOnly && (
                <Button size="sm" variant="danger-outline" onClick={() => commit(removeNodeAtPath(document, svc.path))}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  {tr('服务标签 (tags，逗号分隔，可选)', 'Tags (comma-separated, optional)')}
                </label>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => {
                      const key = svc.path.join('.');
                      const routerName = (svcName || 'app').replace(/[^A-Za-z0-9_-]/g, '-');
                      const existingHost = tags
                        .map((t) => t.match(/^traefik\.http\.routers\.[^.]+\.rule=Host\(`([^`]+)`\)$/)?.[1])
                        .find(Boolean) || `${routerName}.example.com`;
                      const existingResolver = tags
                        .map((t) => t.match(/^traefik\.http\.routers\.[^.]+\.tls\.certresolver=(\S+)$/)?.[1])
                        .find(Boolean);
                      const hasWebOnly = tags.some((t) => /^traefik\.http\.routers\.[^.]+\.entrypoints=web$/.test(t));
                      const resolver: 'none' | 'alidns' | 'cloudflare' =
                        existingResolver === 'cloudflare'
                          ? 'cloudflare'
                          : existingResolver
                            ? 'alidns'
                            : hasWebOnly
                              ? 'none'
                              : 'alidns';
                      setTraefikTagDraft((prev) => (prev?.key === key ? null : { key, host: existingHost, resolver }));
                    }}
                    className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    {tr('生成 Traefik 子域名标签', 'Add Traefik Route Tags')}
                  </button>
                )}
              </div>
              <input
                aria-label={tr('服务标签', 'Service tags')}
                disabled={readOnly}
                value={tags.join(', ')}
                placeholder={tr('例：prod, traefik.enable=true', 'e.g. prod, traefik.enable=true')}
                onChange={(e) => {
                  const next = e.target.value
                    .split(',')
                    .map((item) => item.trim())
                    .filter(Boolean);
                  commit(setAttrExpr(document, svc.path, 'tags', next.length > 0 ? JSON.stringify(next) : null));
                }}
                className="w-full rounded-lg border border-[#dce3ee] bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
              />
              {!readOnly && traefikTagDraft?.key === svc.path.join('.') && (
                <div className="flex flex-wrap items-end gap-2 rounded-lg border border-indigo-200 bg-indigo-50/50 p-2.5 dark:border-indigo-500/30 dark:bg-indigo-950/25">
                  <div className="flex-1 min-w-[200px]">
                    <Input
                      label={tr('访问子域名 (Host)', 'Subdomain (Host)')}
                      placeholder={tr('例：app.lan.example.com', 'e.g. app.lan.example.com')}
                      value={traefikTagDraft.host}
                      onChange={(e) => setTraefikTagDraft({ ...traefikTagDraft, host: e.target.value })}
                    />
                  </div>
                  <div className="min-w-[190px]">
                    <Select
                      label={tr('HTTPS (ACME DNS-01)', 'HTTPS (ACME DNS-01)')}
                      value={traefikTagDraft.resolver}
                      onChange={(e) =>
                        setTraefikTagDraft({
                          ...traefikTagDraft,
                          resolver: e.target.value as 'none' | 'alidns' | 'cloudflare',
                        })
                      }
                    >
                      <option value="none">{tr('仅 HTTP (web · 80)', 'HTTP only (web · 80)')}</option>
                      <option value="alidns">{tr('阿里云 DNS (alidns)', 'Aliyun DNS (alidns)')}</option>
                      <option value="cloudflare">{tr('Cloudflare DNS (cloudflare)', 'Cloudflare DNS (cloudflare)')}</option>
                    </Select>
                  </div>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => {
                      const host = traefikTagDraft.host.trim();
                      if (!host) return;
                      const routerName = (svcName || 'app').replace(/[^A-Za-z0-9_-]/g, '-');
                      const prefix = `traefik.http.routers.${routerName}.`;
                      const kept = tags.filter(
                        (t) =>
                          t !== 'traefik.enable=true' &&
                          t !== 'traefik.enable=false' &&
                          !t.startsWith(prefix),
                      );
                      const generated = [
                        'traefik.enable=true',
                        `${prefix}rule=Host(\`${host}\`)`,
                        ...(traefikTagDraft.resolver !== 'none'
                          ? [`${prefix}entrypoints=websecure`, `${prefix}tls.certresolver=${traefikTagDraft.resolver}`]
                          : [`${prefix}entrypoints=web`]),
                      ];
                      const nextTags = [...kept, ...generated];
                      commit(setAttrExpr(document, svc.path, 'tags', JSON.stringify(nextTags)));
                      setTraefikTagDraft(null);
                    }}
                  >
                    {tr('写入标签', 'Apply Tags')}
                  </Button>
                </div>
              )}
            </div>

            <div className="space-y-1.5 border-t border-slate-200/70 pt-2 dark:border-slate-800">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">{tr(`健康检查 (check · ${checks.length})`, `Health Checks (check · ${checks.length})`)}</span>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => commit(addServiceCheck(document, svc.path))}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    <Plus className="h-3 w-3" />
                    {tr('添加探活', 'Add Check')}
                  </button>
                )}
              </div>
              {checks.map((chk) => {
                const cType = parseLiteralString(getAttrExpr(document, chk.path, 'type')) || 'http';
                const cPath = parseLiteralString(getAttrExpr(document, chk.path, 'path')) || '/';
                const cAddrExpr = getAttrExpr(document, chk.path, 'address_mode');
                const cAddrLiteral = parseLiteralString(cAddrExpr);
                const cAddrDynamic = cAddrExpr !== undefined && cAddrLiteral === undefined;
                const cAddressMode = cAddrLiteral || '';
                const cInterval = parseLiteralString(getAttrExpr(document, chk.path, 'interval')) || '10s';
                const cTimeout = parseLiteralString(getAttrExpr(document, chk.path, 'timeout')) || '2s';
                return (
                  <div key={chk.path.join('.')} className="grid grid-cols-2 gap-1.5 sm:grid-cols-[90px_1fr_110px_80px_80px_auto] items-center">
                    <Select
                      aria-label={tr('检查类型', 'Check type')}
                      size="sm"
                      disabled={readOnly}
                      value={cType}
                      onChange={(e) => commit(setAttrExpr(document, chk.path, 'type', JSON.stringify(e.target.value)))}
                    >
                      <option value="http">http</option>
                      <option value="tcp">tcp</option>
                      <option value="grpc">grpc</option>
                      <option value="script">script</option>
                    </Select>
                    <input
                      aria-label={tr('HTTP 路径', 'HTTP path')}
                      disabled={readOnly || cType !== 'http'}
                      value={cType === 'http' ? cPath : ''}
                      placeholder={cType === 'http' ? tr('例：/health', 'e.g. /health') : tr('无需路径', 'N/A')}
                      onChange={(e) => commit(setAttrExpr(document, chk.path, 'path', JSON.stringify(e.target.value)))}
                      className="min-w-0 rounded-lg border border-[#dce3ee] bg-white px-2 py-1.5 font-mono text-xs disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900"
                    />
                    <Select
                      aria-label={tr('检查地址模式 (address_mode)', 'Check address_mode')}
                      size="sm"
                      disabled={readOnly || cAddrDynamic}
                      value={cAddrDynamic ? '__dynamic__' : cAddressMode}
                      onChange={(e) => commit(setAttrExpr(document, chk.path, 'address_mode', e.target.value ? JSON.stringify(e.target.value) : null))}
                    >
                      {cAddrDynamic ? (
                        <option value="__dynamic__">{tr('动态表达式', 'Expression')}</option>
                      ) : (
                        <>
                          <option value="">{tr('地址: 默认', 'Addr: default')}</option>
                          {Array.from(new Set([...checkAddressModes, ...(cAddressMode ? [cAddressMode] : [])])).map((mode) => (
                            <option key={mode} value={mode}>
                              {mode}
                            </option>
                          ))}
                        </>
                      )}
                    </Select>
                    <input
                      aria-label={tr('检查间隔', 'Interval')}
                      disabled={readOnly}
                      value={cInterval}
                      placeholder={tr('例：10s', 'e.g. 10s')}
                      onChange={(e) => commit(setAttrExpr(document, chk.path, 'interval', JSON.stringify(e.target.value)))}
                      className="min-w-0 rounded-lg border border-[#dce3ee] bg-white px-2 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                    />
                    <input
                      aria-label={tr('超时时间', 'Timeout')}
                      disabled={readOnly}
                      value={cTimeout}
                      placeholder={tr('例：2s', 'e.g. 2s')}
                      onChange={(e) => commit(setAttrExpr(document, chk.path, 'timeout', JSON.stringify(e.target.value)))}
                      className="min-w-0 rounded-lg border border-[#dce3ee] bg-white px-2 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                    />
                    {!readOnly && (
                      <button
                        type="button"
                        aria-label={tr('删除健康检查', 'Delete check')}
                        onClick={() => commit(removeNodeAtPath(document, chk.path))}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );

}
