import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { HardDrive, RefreshCw, Trash2 } from 'lucide-react';
import { fmtBytes, fmtTime } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useI18n } from '../../lib/i18n';
import { cleanupEligibleAt, groupCacheEntries, keepReasonText, type CacheEntry, type CacheReport } from '../../lib/releaseCache';
import { useConfirm } from '../../components/ConfirmDialog';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, EmptyState, ErrorAlert, LoadingState } from '../../components/UI';
import { cleanReleaseCache, deleteReleaseCacheEntry, getReleaseCache } from '../../api/releaseCache.ts';

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 px-4 py-3 dark:border-slate-700">
      <div className="text-[11px] text-slate-500 dark:text-slate-400">{label}</div>
      <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">{value}</div>
      {hint && <div className="mt-0.5 text-[11px] text-slate-400">{hint}</div>}
    </div>
  );
}

/**
 * Release cache viewer: what the control plane keeps under
 * data/cache/releases, why each package is kept, and manual cleanup.
 */
export function ReleaseCacheTab() {
  const { isAdmin } = useAuth();
  const { tr, locale } = useI18n();
  const toast = useToast();
  const askConfirm = useConfirm();
  const [report, setReport] = useState<CacheReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [cleaning, setCleaning] = useState(false);
  const [deleting, setDeleting] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setReport(await getReleaseCache());
      setErr('');
    } catch (ex: any) {
      setErr(ex?.message || tr('加载安装包缓存失败', 'Failed to load release cache'));
    } finally {
      setLoading(false);
    }
  }, [tr]);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => groupCacheEntries(report?.entries || [], tr), [report, tr]);

  const cleanNow = async () => {
    if (!report) return;
    const ok = await askConfirm(
      tr(
        `将删除 ${report.stale_count} 个安装包缓存，释放 ${fmtBytes(report.stale_bytes)}。只删除超过 ${report.retention_days} 天未使用、且没有集群或主机在用的安装包；以后需要时会重新下载。`,
        `Delete ${report.stale_count} cached packages and free ${fmtBytes(report.stale_bytes)}. Only packages unused for over ${report.retention_days} days and not in use by any cluster or host are removed; they are downloaded again when needed.`,
      ),
      { title: tr('立即清理安装包缓存', 'Clean Release Cache Now'), confirmText: tr('清理', 'Clean'), danger: true },
    );
    if (!ok) return;
    setCleaning(true);
    try {
      const res = await cleanReleaseCache();
      toast.success(tr(`已删除 ${res.removed.length} 个安装包，释放 ${fmtBytes(res.freed_bytes)}`, `Removed ${res.removed.length} packages, freed ${fmtBytes(res.freed_bytes)}`));
    } catch (ex: any) {
      setErr(ex?.message || tr('清理失败', 'Cleanup failed'));
    } finally {
      setCleaning(false);
      await load();
    }
  };

  const deleteEntry = async (e: CacheEntry) => {
    const ok = await askConfirm(
      tr(
        `删除缓存的 ${e.product} ${e.version}（${e.platform}，${fmtBytes(e.size_bytes)}）？以后需要时会重新下载。`,
        `Delete cached ${e.product} ${e.version} (${e.platform}, ${fmtBytes(e.size_bytes)})? It is downloaded again when needed.`,
      ),
      { title: tr('删除安装包缓存', 'Delete Cached Package'), confirmText: tr('删除', 'Delete'), danger: true },
    );
    if (!ok) return;
    setDeleting(e.id);
    try {
      await deleteReleaseCacheEntry(e.id);
      toast.success(tr(`已删除 ${e.product} ${e.version}`, `Deleted ${e.product} ${e.version}`));
    } catch (ex: any) {
      setErr(ex?.message || tr('删除失败', 'Delete failed'));
    } finally {
      setDeleting('');
      await load();
    }
  };

  const statusCell = (e: CacheEntry) => {
    if (e.keep.length > 0) {
      return (
        <div className="flex flex-wrap gap-1">
          {e.keep.map((r, i) => (
            <Badge key={`${r.type}-${r.name || ''}-${i}`} tone={r.type === 'recent' ? 'blue' : 'green'}>
              {keepReasonText(r, tr)}
            </Badge>
          ))}
        </div>
      );
    }
    if (!e.complete) return <Badge tone="red">{e.stale ? tr('下载未完成，下次清理删除', 'Incomplete; removed next cleanup') : tr('下载未完成', 'Incomplete download')}</Badge>;
    if (e.stale) return <Badge tone="amber">{tr('未使用，下次清理删除', 'Unused; removed next cleanup')}</Badge>;
    const at = report ? cleanupEligibleAt(e, report.retention_days) : null;
    return (
      <span className="text-[11px] text-slate-500 dark:text-slate-400">
        {at ? tr(`未使用，${at.toLocaleDateString('zh-CN')} 后可清理`, `Unused; eligible after ${at.toLocaleDateString('en-US')}`) : tr('未使用', 'Unused')}
      </span>
    );
  };

  if (loading && !report) return <LoadingState label={tr('正在读取安装包缓存...', 'Loading release cache...')} />;

  return (
    <div className="space-y-4">
      <ErrorAlert message={err} onClose={() => setErr('')} />
      <div data-setting-focus="cache-overview">
      <Card
        title={tr('安装包缓存', 'Release Cache')}
        description={tr(
          '控制面下载并校验过的 Nomad、Vault、CNI 插件与 Docker 安装包。扩容、补装和回退会直接使用缓存，不再从外网下载。',
          'Nomad, Vault, CNI plugin, and Docker packages the control plane downloaded and verified. Scale-out, re-installs, and rollbacks use the cache instead of downloading again.',
        )}
        actions={
          <>
            <Button size="sm" onClick={() => void load()} loading={loading}>
              {!loading && <RefreshCw className="h-3.5 w-3.5" />}
              <span>{tr('刷新', 'Refresh')}</span>
            </Button>
            {isAdmin && (
              <Button size="sm" variant="danger-outline" loading={cleaning} disabled={!report || report.stale_count === 0} onClick={() => void cleanNow()}>
                {!cleaning && <Trash2 className="h-3.5 w-3.5" />}
                <span>{tr('立即清理', 'Clean Now')}</span>
              </Button>
            )}
          </>
        }
      >
        {report && (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Stat label={tr('缓存总大小', 'Total Size')} value={fmtBytes(report.total_bytes)} hint={tr(`${report.entries.length} 个安装包`, `${report.entries.length} packages`)} />
              <Stat
                label={tr('下次清理可释放', 'Next Cleanup Frees')}
                value={fmtBytes(report.stale_bytes)}
                hint={tr(`${report.stale_count} 个安装包`, `${report.stale_count} packages`)}
              />
              <Stat
                label={tr('数据盘剩余空间', 'Data Disk Free')}
                value={report.disk_total_bytes > 0 ? fmtBytes(report.disk_free_bytes) : '-'}
                hint={report.disk_total_bytes > 0 ? tr(`共 ${fmtBytes(report.disk_total_bytes)}`, `of ${fmtBytes(report.disk_total_bytes)}`) : undefined}
              />
              <Stat
                label={tr('未使用保留天数', 'Unused Retention')}
                value={tr(`${report.retention_days} 天`, `${report.retention_days} days`)}
                hint={tr('在「版本与分发源」中修改', 'Change under Releases')}
              />
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-[11px] leading-5 text-slate-600 dark:border-slate-700 dark:bg-slate-900/40 dark:text-slate-300">
              {tr(
                '清理规则：集群正在使用和回退保留的版本、集群选择的 CNI 版本、主机已安装的 Docker 版本及其配套包、系统设置的默认版本、24 小时内用过的安装包一律保留；其余超过保留天数未使用的会被删除。内置定时任务「安装包缓存清理」默认每月 1 日 04:00 执行，',
                'Kept: versions installed or kept for rollback by clusters, the CNI version each cluster selects, Docker versions installed on hosts with their companion packages, default versions in settings, and anything used in the last 24 hours. Everything else unused past the retention is deleted. The built-in "Release Cache Cleanup" job runs on the 1st of each month at 04:00 by default; ',
              )}
              <Link to="/cron" className="text-indigo-600 hover:underline dark:text-indigo-400">
                {tr('可在定时任务中修改', 'change it in Cron Jobs')}
              </Link>
              {tr('。', '.')}
            </div>
          </div>
        )}
      </Card>
      </div>

      {report && groups.length === 0 && (
        <Card>
          <EmptyState
            icon={<HardDrive className="h-6 w-6" />}
            title={tr('暂无缓存的安装包', 'No cached packages')}
            description={tr('部署或升级集群、安装 Docker 时会自动下载并缓存安装包。', 'Packages are downloaded and cached when deploying or upgrading clusters and installing Docker.')}
          />
        </Card>
      )}

      {groups.map((g) => (
        <Card
          key={g.key}
          title={g.title}
          actions={<span className="text-xs text-slate-500 dark:text-slate-400">{tr(`${g.entries.length} 个，${fmtBytes(g.totalBytes)}`, `${g.entries.length} · ${fmtBytes(g.totalBytes)}`)}</span>}
        >
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                  {g.key.startsWith('docker/') && <th className="py-2.5 pr-3">{tr('软件包', 'Package')}</th>}
                  <th className="py-2.5 pr-3">{tr('版本', 'Version')}</th>
                  <th className="py-2.5 pr-3">{tr('平台', 'Platform')}</th>
                  <th className="py-2.5 pr-3">{tr('大小', 'Size')}</th>
                  <th className="py-2.5 pr-3">{tr('下载时间', 'Cached')}</th>
                  <th className="py-2.5 pr-3">{tr('最近使用', 'Last Used')}</th>
                  <th className="py-2.5 pr-3">{tr('状态', 'Status')}</th>
                  {isAdmin && <th className="py-2.5 text-right">{tr('操作', 'Actions')}</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {g.entries.map((e) => (
                  <tr key={e.id}>
                    {g.key.startsWith('docker/') && <td className="py-2.5 pr-3 font-mono text-slate-700 dark:text-slate-200">{e.product}</td>}
                    <td className="py-2.5 pr-3 font-mono font-medium text-slate-900 dark:text-slate-100" title={e.version}>
                      {e.kind === 'docker' ? e.upstream || e.version : e.version}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-slate-600 dark:text-slate-300">{e.platform}</td>
                    <td className="py-2.5 pr-3 text-slate-600 dark:text-slate-300">{fmtBytes(e.size_bytes)}</td>
                    <td className="py-2.5 pr-3 text-slate-500 dark:text-slate-400">{fmtTime(e.cached_at, locale)}</td>
                    <td className="py-2.5 pr-3 text-slate-500 dark:text-slate-400">{fmtTime(e.last_used_at, locale)}</td>
                    <td className="py-2.5 pr-3">{statusCell(e)}</td>
                    {isAdmin && (
                      <td className="py-2.5 text-right">
                        <Button
                          size="sm"
                          variant="ghost"
                          loading={deleting === e.id}
                          disabled={e.keep.length > 0 || Boolean(deleting)}
                          title={e.keep.length > 0 ? tr('仍在使用，不能删除', 'In use; cannot be deleted') : undefined}
                          onClick={() => void deleteEntry(e)}
                        >
                          {deleting !== e.id && <Trash2 className="h-3.5 w-3.5" />}
                          <span>{tr('删除', 'Delete')}</span>
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ))}
    </div>
  );
}
