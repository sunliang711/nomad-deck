import React, { useEffect, useMemo, useState } from 'react';
import { api, apiUpload } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { workloadScopeType } from '../components/BundleSelection';
import type { WorkloadScopeType } from '../lib/bundleSelection';
import {
  emptyOriginState,
  getOriginStatus,
  hasOverwritingJobs,
  hasRestorableJobs,
  selectableConflictKeys,
  sortWorkloadOrigins,
  summarizeOriginProgress,
  workloadActionLabels,
  type OriginImportState,
  type WorkloadApplyResult,
  type WorkloadOrigin,
  type WorkloadPreview,
} from '../lib/workloadMigration';
import { Badge, Button, ErrorAlert, PasswordConfirmModal, Select } from '../components/UI';

type TargetLink = { id: string; name: string; type?: 'nomad' | 'vault' };

const LEGACY_KEY = '__legacy__';

function statusBadgeLabel(key: ReturnType<typeof getOriginStatus>['key'], tr: (zh: string, en: string) => string) {
  switch (key) {
    case 'imported':
      return tr('已导入 ✓', 'Imported ✓');
    case 'partial_failed':
      return tr('部分中断', 'Interrupted');
    case 'blocked':
      return tr('预检已拦截', 'Blocked');
    case 'ready_to_apply':
      return tr('可导入', 'Ready to Import');
    case 'ready_to_preview':
      return tr('待预检', 'Pending Preview');
    default:
      return tr('待选目标', 'Select Target');
  }
}

function OriginRestoreCard({
  header,
  scope,
  links,
  state,
  onSelectTarget,
  onToggleOverwrite,
  onSetOverwrite,
  onToggleStopJobs,
  onClearError,
  onInspect,
  onRequestConfirm,
}: {
  header: React.ReactNode;
  scope: WorkloadScopeType;
  links: TargetLink[];
  state: OriginImportState;
  onSelectTarget: (target: string) => void;
  onToggleOverwrite: (key: string, checked: boolean) => void;
  onSetOverwrite: (keys: string[]) => void;
  onToggleStopJobs: (checked: boolean) => void;
  onClearError: () => void;
  onInspect: () => void;
  onRequestConfirm: () => void;
}) {
  const { tr } = useI18n();
  const labels = workloadActionLabels(scope, tr);
  const status = getOriginStatus(state);
  const conflictKeys = selectableConflictKeys(state.preview);
  const selectedConflictCount = conflictKeys.filter((k) => state.overwrite.includes(k)).length;
  const showJobStopOption = hasRestorableJobs(state.preview);
  const overwritingJobs = hasOverwritingJobs(state.preview, state.overwrite);

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/50 p-3 dark:border-slate-800 dark:bg-slate-950/40">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">{header}</div>
        <Badge tone={status.tone}>{statusBadgeLabel(status.key, tr)}</Badge>
      </div>
      <ErrorAlert message={state.error} onClose={onClearError} />
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[200px] flex-1">
          <Select
            label={labels.targetLabel}
            value={state.target}
            disabled={state.busy}
            onChange={(e) => onSelectTarget(e.target.value)}
          >
            <option value="">{tr('请选择目标', 'Select a target')}</option>
            {links.map((link) => (
              <option key={link.id} value={link.id}>
                {link.name}
              </option>
            ))}
          </Select>
        </div>
        <Button disabled={state.busy || !state.target} loading={state.busy} onClick={onInspect}>
          {labels.previewButton}
        </Button>
      </div>
      {state.preview && (
        <div className="space-y-2.5 border-t border-slate-200/80 pt-2.5 dark:border-slate-800">
          {state.preview.blocked.map((message) => (
            <ErrorAlert key={message} message={message} />
          ))}
          {state.preview.warnings.length > 0 && (
            <div className="space-y-1 rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/35 dark:text-amber-200">
              {state.preview.warnings.map((message) => (
                <p key={message}>{message}</p>
              ))}
            </div>
          )}
          {conflictKeys.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900/60">
              <span className="text-slate-600 dark:text-slate-300">
                {tr(
                  `冲突项覆盖：已选 ${selectedConflictCount} / ${conflictKeys.length}`,
                  `Overwrite conflicts: ${selectedConflictCount} / ${conflictKeys.length} selected`,
                )}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="sm"
                  disabled={state.busy || selectedConflictCount === conflictKeys.length}
                  onClick={() => onSetOverwrite(conflictKeys)}
                >
                  {tr('全选', 'Select All')}
                </Button>
                <Button
                  size="sm"
                  disabled={state.busy || selectedConflictCount === 0}
                  onClick={() => onSetOverwrite([])}
                >
                  {tr('全不选', 'Select None')}
                </Button>
              </div>
            </div>
          )}
          <ul className="max-h-56 divide-y divide-slate-200/80 overflow-auto rounded-lg border border-slate-200/80 bg-white px-2.5 dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900/60">
            {state.preview.items.map((item) => (
              <li key={item.key} className="flex flex-wrap justify-between gap-2 py-1.5">
                <span className="break-all">
                  {item.kind} · {item.name}
                  {item.kind === 'job' && (
                    <span className="ml-1.5 text-slate-500 dark:text-slate-400">
                      · {item.stopped ? tr('源状态：已停止', 'Source: Stopped') : tr('源状态：运行中', 'Source: Running')}
                      {!item.skip && state.stopJobs && !item.stopped ? ` → ${tr('导入后停止', 'Import stopped')}` : ''}
                    </span>
                  )}
                </span>
                {item.skip ? (
                  <span className="text-slate-500 dark:text-slate-400">{tr('跳过', 'Skip')}</span>
                ) : item.conflict ? (
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={state.overwrite.includes(item.key)}
                      onChange={(e) => onToggleOverwrite(item.key, e.target.checked)}
                    />
                    {tr('确认覆盖', 'Confirm overwrite')}
                  </label>
                ) : (
                  <span className="text-emerald-700 dark:text-emerald-300">{tr('新增', 'Create')}</span>
                )}
              </li>
            ))}
          </ul>
          {showJobStopOption && (
            <div className="space-y-1.5 rounded-lg border border-slate-200/80 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900/60">
              <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-800 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={state.stopJobs}
                  disabled={state.busy}
                  onChange={(e) => onToggleStopJobs(e.target.checked)}
                />
                <span>{tr('导入时将所有 Nomad Job 设为已停止状态（推荐）', 'Import all Nomad Jobs in stopped state (Recommended)')}</span>
              </label>
              <p className="text-[11px] leading-5 text-slate-500 dark:text-slate-400">
                {state.stopJobs
                  ? tr(
                      '导入后 Job 仅在目标集群注册定义，不会立即调度运行；请确认卷挂载、依赖和环境变量后在 Job 中心手动启动。',
                      'Jobs are registered without starting allocations; verify volumes, dependencies, and environment before starting them in Job Center.',
                    )
                  : tr(
                      '将按导出时的原始状态恢复：原处于运行中的 Job 在导入后会立即在目标集群调度启动。',
                      'Jobs will be restored with their exported state: jobs that were running will start scheduling immediately.',
                    )}
              </p>
              {state.stopJobs && overwritingJobs && (
                <p className="text-[11px] leading-5 text-amber-700 dark:text-amber-300">
                  {tr(
                    '注意：你勾选了覆盖目标集群中已存在的 Job，导入后这些同名 Job 也会被置为已停止状态。',
                    'Note: Selected conflicting target jobs will also be stopped when overwritten.',
                  )}
                </p>
              )}
            </div>
          )}
          <Button variant="primary" disabled={!state.preview.preview_token || state.busy} onClick={onRequestConfirm}>
            {labels.applyButton}
          </Button>
        </div>
      )}
      {state.result && (
        <div
          role="status"
          className="space-y-1.5 rounded-lg border border-emerald-200 bg-emerald-50/80 px-3 py-2 text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-950/35 dark:text-emerald-200"
        >
          <p className="font-medium">
            {tr('已导入', 'Imported')} {state.result.applied.length} · {tr('已跳过', 'Skipped')}{' '}
            {state.result.skipped.length}
          </p>
          {state.result.failed && (
            <ErrorAlert
              message={tr(
                `导入在 ${state.result.failed} 处中断，请重新预检后继续。`,
                `Import stopped at ${state.result.failed}. Run the preview again to continue.`,
              )}
            />
          )}
        </div>
      )}
    </div>
  );
}

// WorkloadMigrationPanel restores each source cluster independently from a grouped bundle, or a single legacy scope.
export function WorkloadMigrationPanel({
  file,
  passphrase,
  items,
  origins,
}: {
  file: File;
  passphrase: string;
  items: string[];
  origins?: WorkloadOrigin[];
}) {
  const { tr } = useI18n();
  const isGrouped = origins !== undefined;
  const sortedOrigins = useMemo(() => (origins ? sortWorkloadOrigins(origins) : []), [origins]);
  const legacyScope = useMemo(() => workloadScopeType(items), [items]);

  const [clusters, setClusters] = useState<TargetLink[]>([]);
  const [integrations, setIntegrations] = useState<TargetLink[]>([]);
  const [loadError, setLoadError] = useState('');
  const [states, setStates] = useState<Record<string, OriginImportState>>({});
  const [confirmCtx, setConfirmCtx] = useState<{ key: string; sourceId?: string; title: string } | null>(null);

  useEffect(() => {
    const needClusters = isGrouped ? sortedOrigins.length > 0 : legacyScope === 'nomad' || legacyScope === 'vault';
    const needIntegrations = !isGrouped && legacyScope === 'integration';
    if (!needClusters && !needIntegrations) return;

    const controller = new AbortController();
    const options = { signal: controller.signal };
    const req = needIntegrations
      ? api<{ integrations: Array<{ id: string; name: string }> }>('/api/v1/integrations', options).then((data) =>
          setIntegrations(data.integrations || []),
        )
      : api<{ clusters: Array<{ id: string; name: string; type: 'nomad' | 'vault' }> }>('/api/v1/clusters', options).then(
          (data) =>
            setClusters(
              (data.clusters || []).map((cluster) => ({
                id: `${cluster.type}:${cluster.id}`,
                name: cluster.name,
                type: cluster.type,
              })),
            ),
        );
    req.catch((err: Error) => {
      if (!controller.signal.aborted) setLoadError(err.message);
    });
    return () => controller.abort();
  }, [isGrouped, sortedOrigins.length, legacyScope]);

  const getState = (key: string): OriginImportState => states[key] || emptyOriginState();
  const patchState = (key: string, updater: (prev: OriginImportState) => OriginImportState) => {
    setStates((prev) => ({ ...prev, [key]: updater(prev[key] || emptyOriginState()) }));
  };

  const inspectOrigin = async (key: string, sourceId?: string) => {
    const current = getState(key);
    patchState(key, (prev) => ({ ...prev, busy: true, preview: null, overwrite: [], result: null, error: '' }));
    const fields: Array<[string, string]> = [
      ['integration_id', current.target],
      ['passphrase', passphrase],
    ];
    if (sourceId) fields.push(['source_cluster_id', sourceId]);
    try {
      const preview = await apiUpload<WorkloadPreview>('/api/v1/workload-migration/import/preview', fields, file);
      patchState(key, (prev) => ({ ...prev, busy: false, preview }));
    } catch (err: any) {
      patchState(key, (prev) => ({ ...prev, busy: false, error: err?.message || tr('预检失败', 'Preview failed') }));
    }
  };

  const applyOrigin = async (key: string, sourceId: string | undefined, password: string) => {
    const current = getState(key);
    const token = current.preview?.preview_token;
    if (!token) return;
    const fields: Array<[string, string]> = [
      ['integration_id', current.target],
      ['passphrase', passphrase],
      ['preview_token', token],
      ['overwrite', JSON.stringify(current.overwrite)],
      ['stop_jobs', current.stopJobs ? 'true' : 'false'],
      ['current_password', password],
    ];
    if (sourceId) fields.push(['source_cluster_id', sourceId]);
    const result = await apiUpload<WorkloadApplyResult>('/api/v1/workload-migration/import/apply', fields, file);
    patchState(key, (prev) => ({ ...prev, preview: null, result, error: '' }));
  };

  const progress = useMemo(
    () => (isGrouped ? summarizeOriginProgress(sortedOrigins, states) : null),
    [isGrouped, sortedOrigins, states],
  );

  return (
    <section className="space-y-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">
          {isGrouped
            ? sortedOrigins.length > 1
              ? tr(`按集群恢复工作负载（共 ${sortedOrigins.length} 个独立集群）`, `Restore Workloads by Cluster (${sortedOrigins.length} independent clusters)`)
              : tr('按集群恢复工作负载', 'Restore Workloads by Cluster')
            : workloadActionLabels(legacyScope, tr).title}
        </h3>
        {progress && progress.total > 0 && (
          <Badge tone={progress.completed === progress.total ? 'green' : 'blue'}>
            {tr(`已导入 ${progress.completed} / ${progress.total}`, `Imported ${progress.completed} / ${progress.total}`)}
          </Badge>
        )}
      </div>

      <ErrorAlert message={loadError} onClose={() => setLoadError('')} />

      {isGrouped && sortedOrigins.length === 0 && (
        <p className="text-slate-500 dark:text-slate-400">{tr('包内没有工作负载来源。', 'This bundle contains no workload sources.')}</p>
      )}

      {isGrouped && sortedOrigins.length > 1 && (
        <div className="rounded-lg border border-indigo-200/80 bg-indigo-50/70 px-3 py-2 text-indigo-900 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-200">
          {tr(
            '每个源集群需分别选择目标、预检并恢复，彼此互不影响；若某一个集群预检未通过，可先导入已通过的集群。（若 Job 依赖 Vault 密钥或角色，建议先导 Vault 再导 Nomad。）',
            'Each source cluster is previewed and restored independently. Blocked clusters do not prevent already-passing clusters from being imported first. (Restore Vault before Nomad if jobs depend on Vault secrets or roles.)',
          )}
        </div>
      )}

      {isGrouped &&
        sortedOrigins.map((origin) => {
          const state = getState(origin.id);
          const matchingLinks = clusters.filter((cluster) => cluster.type === origin.type);
          const labels = workloadActionLabels(origin.type, tr);
          return (
            <OriginRestoreCard
              key={origin.id}
              header={
                <>
                  <Badge tone={origin.type === 'vault' ? 'blue' : 'neutral'}>
                    {origin.type === 'vault' ? 'Vault' : 'Nomad'}
                  </Badge>
                  <span className="font-medium text-slate-900 dark:text-slate-100 break-all">{origin.name}</span>
                </>
              }
              scope={origin.type}
              links={matchingLinks}
              state={state}
              onSelectTarget={(target) =>
                patchState(origin.id, (prev) => ({ ...prev, target, preview: null, overwrite: [], result: null, error: '' }))
              }
              onToggleOverwrite={(itemKey, checked) =>
                patchState(origin.id, (prev) => ({
                  ...prev,
                  overwrite: checked
                    ? prev.overwrite.includes(itemKey)
                      ? prev.overwrite
                      : [...prev.overwrite, itemKey]
                    : prev.overwrite.filter((k) => k !== itemKey),
                }))
              }
              onSetOverwrite={(overwrite) => patchState(origin.id, (prev) => ({ ...prev, overwrite }))}
              onToggleStopJobs={(stopJobs) => patchState(origin.id, (prev) => ({ ...prev, stopJobs }))}
              onClearError={() => patchState(origin.id, (prev) => ({ ...prev, error: '' }))}
              onInspect={() => void inspectOrigin(origin.id, origin.id)}
              onRequestConfirm={() => setConfirmCtx({ key: origin.id, sourceId: origin.id, title: `${labels.confirmTitle} · ${origin.name}` })}
            />
          );
        })}

      {!isGrouped && legacyScope && (
        <OriginRestoreCard
          header={
            <span className="font-medium text-slate-900 dark:text-slate-100">
              {workloadActionLabels(legacyScope, tr).title}
            </span>
          }
          scope={legacyScope}
          links={
            legacyScope === 'integration'
              ? integrations
              : clusters.filter((cluster) => cluster.type === legacyScope)
          }
          state={getState(LEGACY_KEY)}
          onSelectTarget={(target) =>
            patchState(LEGACY_KEY, (prev) => ({ ...prev, target, preview: null, overwrite: [], result: null, error: '' }))
          }
          onToggleOverwrite={(itemKey, checked) =>
            patchState(LEGACY_KEY, (prev) => ({
              ...prev,
              overwrite: checked
                ? prev.overwrite.includes(itemKey)
                  ? prev.overwrite
                  : [...prev.overwrite, itemKey]
                : prev.overwrite.filter((k) => k !== itemKey),
            }))
          }
          onSetOverwrite={(overwrite) => patchState(LEGACY_KEY, (prev) => ({ ...prev, overwrite }))}
          onToggleStopJobs={(stopJobs) => patchState(LEGACY_KEY, (prev) => ({ ...prev, stopJobs }))}
          onClearError={() => patchState(LEGACY_KEY, (prev) => ({ ...prev, error: '' }))}
          onInspect={() => void inspectOrigin(LEGACY_KEY)}
          onRequestConfirm={() =>
            setConfirmCtx({ key: LEGACY_KEY, title: workloadActionLabels(legacyScope, tr).confirmTitle })
          }
        />
      )}

      <PasswordConfirmModal
        open={Boolean(confirmCtx)}
        title={confirmCtx?.title || ''}
        onClose={() => setConfirmCtx(null)}
        onConfirm={async (password) => {
          if (!confirmCtx) return;
          await applyOrigin(confirmCtx.key, confirmCtx.sourceId, password);
        }}
      />
    </section>
  );
}
