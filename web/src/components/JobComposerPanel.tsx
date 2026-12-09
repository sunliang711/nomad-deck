import { useCallback, useEffect, useId, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { flattenPlanDiff, planUpdateLabel } from '../lib/planDiff';
import { applyDelayDeadline, applyDelayRemaining, applyDelaySeconds } from '../lib/jobApplyDelay';
import { Activity, Copy, KeyRound, Play, RotateCcw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { apiGet, apiPost, fmtTime } from '../lib/api';
import { copyText } from '../lib/clipboard';
import { applyVaultToTask, type HCLDocument, type NodePath } from '../lib/hclBuilder';
import { buildTaskVaultSnippet, buildTemplateData, parseKVPath, type VaultIntegrationOption, type VaultRoleOption } from '../lib/vaultHelpers';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import type { ComposerDraft } from '../lib/jobComposerState';
import type { UpdateComposerDraft } from '../lib/jobComposer';
import { getBlueprintDesc, getBlueprintLabel, STARTER_SAMPLES } from '../lib/jobBlueprints';
import { useToast } from './Toast';
import { Badge, Button, Card, ErrorAlert, Input, LoadingState, Modal, SectionTabs, Select } from './UI';
import { CodeEditor } from './CodeEditor';
import { VisualJobBuilder, type VisualJobBuilderHandle } from './VisualJobBuilder';
import { JobPreflightPanel } from './JobPreflightPanel';
import { JobUsagePanel } from '../features/jobs/JobUsagePanel';
import { VaultKVQuickFixModal, VaultRoleQuickFixModal, type PreflightCheck, type PreflightFixAction } from './PreflightQuickFixModals';

interface Props {
  draft: ComposerDraft;
  active: boolean;
  updateDraft: UpdateComposerDraft;
  onApplied: (jobId: string, namespace: string) => void;
  onViewRuntime: () => void;
  onChanged: () => void;
  onBusyChange: (id: string, busy: boolean) => void;
}

function useDraftField<K extends keyof ComposerDraft>(draft: ComposerDraft, key: K, updateDraft: UpdateComposerDraft): [ComposerDraft[K], Dispatch<SetStateAction<ComposerDraft[K]>>] {
  const setter = useCallback((value: SetStateAction<ComposerDraft[K]>) => {
    updateDraft(draft.id, (current) => ({ [key]: typeof value === 'function' ? (value as (previous: ComposerDraft[K]) => ComposerDraft[K])(current[key]) : value }));
  }, [draft.id, key, updateDraft]);
  return [draft[key], setter];
}

export function JobComposerPanel({ draft, active, updateDraft, onApplied, onViewRuntime, onChanged, onBusyChange }: Props) {
  const { isAdmin, sessionExpired } = useAuth();
  const { locale, tr } = useI18n();
  const toast = useToast();
  const vaultRoleListId = useId();
  const clusterId = draft.clusterId;
  const [namespace, setNamespace] = useDraftField(draft, 'namespace', updateDraft);
  const [clusters, setClusters] = useState<any[]>([]);
  const [err, setErr] = useState('');
  const [sourceError, setSourceError] = useState('');
  const [sourceAttempt, setSourceAttempt] = useState(0);
  const [applying, setApplying] = useState(false);
  const applyingRef = useRef(false);
  const [applyDelay, setApplyDelay] = useState('0');
  const [customApplyDelay, setCustomApplyDelay] = useState('30');
  const [applyDelayUnit, setApplyDelayUnit] = useState<'seconds' | 'minutes'>('seconds');
  const [applyAt, setApplyAt] = useState<number | null>(null);
  const [applyRemaining, setApplyRemaining] = useState(0);
  const pendingApplyRef = useRef<{ deadline: number; planId: string } | null>(null);
  const runApplyRef = useRef<(planId?: string) => Promise<void>>(async () => {});
  // Composer state
  const [editMode, setEditMode] = useDraftField(draft, 'mode', updateDraft);
  const [hcl, setHcl] = useDraftField(draft, 'source', updateDraft);
  const [jobVariables, setJobVariables] = useDraftField(draft, 'variables', updateDraft);
  const visualRef = useRef<VisualJobBuilderHandle>(null);
  const [visualReady, setVisualReady] = useState(false);
  const [modeBusy, setModeBusy] = useState(false);
  const modeRequestRef = useRef(0);
  const formatCacheRef = useRef(draft.formatCache || null);
  const [composeText, setComposeText] = useDraftField(draft, 'composeText', updateDraft);
  const [showCompose, setShowCompose] = useState(false);
  const [plan, setPlan] = useState<any>(null);
  const planRequestRef = useRef(0);
  const [validationWarnings, setValidationWarnings] = useState<string[]>([]);
  const [preflightErrors, setPreflightErrors] = useState<string[]>([]);
  const [preflightChecks, setPreflightChecks] = useState<PreflightCheck[]>([]);
  const [preflightLoading, setPreflightLoading] = useState(false);
  const [preflightCheckErr, setPreflightCheckErr] = useState('');
  const preflightReqRef = useRef(0);
  const [ignorePreflight, setIgnorePreflight] = useState(false);
  const [revisions, setRevisions] = useState<any[]>([]);
  const [selectedJobId, setSelectedJobId] = useDraftField(draft, 'selectedJobId', updateDraft);
  const [activeBlueprintId, setActiveBlueprintId] = useDraftField(draft, 'blueprintId', updateDraft);
  const [activeCustomTemplateDesc, setActiveCustomTemplateDesc] = useDraftField(draft, 'customDescription', updateDraft);
  const [tplName, setTplName] = useDraftField(draft, 'templateName', updateDraft);
  const [tplDesc, setTplDesc] = useDraftField(draft, 'templateDescription', updateDraft);
  const [roleFixAction, setRoleFixAction] = useState<PreflightFixAction | null>(null);
  const [kvFixAction, setKvFixAction] = useState<PreflightFixAction | null>(null);
  const [clusterNamespaces, setClusterNamespaces] = useState<string[]>(['default']);
  const [vaultRoles, setVaultRoles] = useState<VaultRoleOption[]>([]);
  const [vaultIntegrations, setVaultIntegrations] = useState<VaultIntegrationOption[]>([]);
  const [showVaultWizard, setShowVaultWizard] = useState(false);
  const [vaultWizardBusy, setVaultWizardBusy] = useState(false);
  const [vaultWizard, setVaultWizard] = useState({
    role: '',
    secretPath: 'secret/apps/demo',
    mode: 'env' as 'env' | 'file',
    keys: '',
    fileName: 'app.secret',
    envVarName: 'APP_SECRET_FILE',
  });

  const selectedCluster = clusters.find((c) => c.id === clusterId);
  const needsDeployment = !selectedCluster || selectedCluster.init_state === 'uninitialized';
  const effectiveBuilderNamespace = namespace === '*' ? 'default' : namespace || 'default';

  const loadClusters = useCallback(async () => {
    try {
      const result = await apiGet('/api/v1/clusters?type=nomad');
      setClusters(result.clusters || []);
    } catch (ex: any) {
      setErr(ex?.message || tr('加载集群失败', 'Failed to load clusters'));
    }
  }, [tr]);

  const loadBuilderContext = useCallback(async () => {
    if (!clusterId || needsDeployment) {
      setClusterNamespaces(['default']);
      setVaultRoles([]);
      setVaultIntegrations([]);
      return;
    }
    try {
      const res = await apiGet(`/api/v1/nomad/${clusterId}/builder-options`);
      const nss = res.options?.namespaces || [];
      setClusterNamespaces(nss.length > 0 ? nss : ['default']);
      const roles: VaultRoleOption[] = res.vault_roles || [];
      setVaultRoles(roles);
      setVaultIntegrations(res.vault_integrations || []);
      if (roles.length > 0) {
        setVaultWizard((prev) =>
          prev.role
            ? prev
            : {
                ...prev,
                role: roles[0].role,
                secretPath: roles[0].secret_paths?.[0] || 'secret/apps/demo',
              },
        );
      }
    } catch {
      // Non-blocking
    }
  }, [clusterId, needsDeployment]);

  useEffect(() => {
    if (active) {
      void loadClusters();
      void loadBuilderContext();
    }
  }, [active, loadClusters, loadBuilderContext]);

  useEffect(() => {
    onBusyChange(draft.id, applying);
    return () => onBusyChange(draft.id, false);
  }, [draft.id, applying, onBusyChange]);

  useEffect(() => {
    if (!selectedJobId) return;
    let cancelled = false;
    setSourceError('');
    const base = `/api/v1/nomad/${clusterId}/namespaces/${encodeURIComponent(namespace)}/jobs/${encodeURIComponent(selectedJobId)}`;
    void Promise.all([
      draft.sourceLoaded ? Promise.resolve(null) : apiGet(`${base}/edit-source`),
      apiGet(`${base}/revisions`),
    ]).then(([src, rev]) => {
      if (cancelled) return;
      if (src) {
        const source = src.source;
        if (!source?.hcl && !source?.job) throw new Error(tr('该 Job 没有可用的编辑定义', 'No editable definition available for this Job'));
        updateDraft(draft.id, {
          source: source.hcl || JSON.stringify(source.job, null, 2),
          mode: source.hcl ? (isAdmin ? 'visual' : 'hcl') : 'json',
          variables: source.variables || {},
          sourceLoaded: true,
        });
        if (source.drifted && source.reason) toast.info(source.reason);
      }
      setRevisions(rev.revisions || []);
    }).catch((ex) => {
      if (!cancelled) setSourceError(ex?.message || tr('读取 Job 编辑源码失败', 'Failed to load Job edit source'));
    });
    return () => { cancelled = true; };
  }, [clusterId, draft.id, selectedJobId, namespace, sourceAttempt]);

  const cancelPendingApply = useCallback(() => {
    pendingApplyRef.current = null;
    setApplyAt(null);
    setApplyRemaining(0);
  }, []);

  useEffect(() => {
    // 配置、检查选项或登录状态变化后，等待中的运行必须重新确认。
    cancelPendingApply();
  }, [clusterId, plan?.plan_id, hcl, jobVariables, editMode, namespace, draft.visualDocument, ignorePreflight, sessionExpired, isAdmin, needsDeployment, cancelPendingApply]);

  useEffect(() => {
    if (applyAt === null) return;
    const tick = () => {
      const pending = pendingApplyRef.current;
      if (!pending || pending.deadline !== applyAt) return;
      const remaining = applyDelayRemaining(applyAt);
      setApplyRemaining(remaining);
      if (remaining === 0) {
        // 先取走待执行记录，避免计时器和页面恢复可见时重复提交。
        cancelPendingApply();
        void runApplyRef.current(pending.planId);
      }
    };
    tick();
    const timer = window.setInterval(tick, 250);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [applyAt, cancelPendingApply]);

  const clearPlan = () => {
    cancelPendingApply();
    planRequestRef.current++;
    setPlan(null);
    setValidationWarnings([]);
    setPreflightErrors([]);
    setIgnorePreflight(false);
  };

  const changeMode = async (next: 'hcl' | 'visual' | 'json') => {
    if (next === editMode) return;
    if (!isAdmin) {
      updateDraft(draft.id, { mode: next, visualDocument: undefined });
      return;
    }
    const request = ++modeRequestRef.current;
    setModeBusy(true);
    clearPlan();
    setErr('');
    try {
      let current = hcl;
      if (editMode === 'visual' && visualRef.current) current = (await visualRef.current.flush()).hcl;
      if (next === 'json') {
        const parsed = await apiPost(`/api/v1/nomad/${clusterId}/job-ops/validate`, {
          input_type: 'hcl',
          hcl: current,
          variables: jobVariables,
          namespace: effectiveBuilderNamespace,
        });
        if (request !== modeRequestRef.current) return;
        formatCacheRef.current = { hcl: current, variables: jobVariables, json: JSON.stringify(parsed.job) };
        updateDraft(draft.id, { formatCache: formatCacheRef.current });
        setHcl(JSON.stringify(parsed.job, null, 2));
      } else if (editMode === 'json') {
        const job = JSON.parse(hcl);
        const cached = formatCacheRef.current;
        if (cached && cached.json === JSON.stringify(job)) {
          setHcl(cached.hcl);
          setJobVariables(cached.variables);
        } else {
          const parsed = await apiPost(`/api/v1/nomad/${clusterId}/job-ops/json-to-visual`, { job_json: job });
          if (request !== modeRequestRef.current) return;
          if (!parsed.lossless || !parsed.hcl) {
            throw new Error(tr('该 JSON 含有无法完整转换的字段，请继续使用 JSON 编辑，避免丢失配置', 'This JSON contains fields that cannot convert cleanly; keep using JSON mode to avoid losing config'));
          }
          setHcl(parsed.hcl);
          setJobVariables({});
        }
      } else {
        if (request !== modeRequestRef.current) return;
        setHcl(current);
      }
      if (request !== modeRequestRef.current) return;
      if (next === 'visual') setVisualReady(false);
      updateDraft(draft.id, { mode: next, visualDocument: undefined });
    } catch (ex: any) {
      if (request === modeRequestRef.current) setErr(ex?.message || tr('无法切换编辑模式', 'Failed to switch editor mode'));
    } finally {
      if (request === modeRequestRef.current) setModeBusy(false);
    }
  };

  const jobInput = async () => {
    let current = hcl;
    if (editMode === 'visual' && visualRef.current) {
      const result = await visualRef.current.flush();
      if (!result.valid) {
        throw new Error(result.diagnostics.map((issue) => issue.message).join(tr('；', '; ')) || tr('请先完成积木配置', 'Please complete visual builder fields first'));
      }
      current = result.hcl;
    }
    return editMode === 'json'
      ? { input_type: 'json', job_json: JSON.parse(current), namespace: effectiveBuilderNamespace, edit_mode: 'json' }
      : { input_type: 'hcl', hcl: current, variables: jobVariables, namespace: effectiveBuilderNamespace, edit_mode: 'hcl' };
  };

  const validateJob = async () => {
    setErr('');
    setValidationWarnings([]);
    setPreflightErrors([]);
    try {
      const res = await apiPost(`/api/v1/nomad/${clusterId}/job-ops/validate`, await jobInput());
      const warns = String(res.warnings || '')
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      const preErrs = Array.isArray(res.preflight_errors) ? (res.preflight_errors as string[]).filter(Boolean) : [];
      const preChecks = Array.isArray(res.preflight_checks) ? (res.preflight_checks as PreflightCheck[]) : [];
      setValidationWarnings(warns);
      setPreflightErrors(preErrs);
      setPreflightChecks(preChecks);
      setPreflightCheckErr('');
      if (preErrs.length > 0) {
        toast.error(tr(`环境前置检查未通过：发现 ${preErrs.length} 项阻塞问题`, `Preflight checks failed: ${preErrs.length} blocker(s) found`));
      } else if (warns.length > 0) {
        toast.info(tr(`Job 语法校验通过，但有 ${warns.length} 条提醒请查看`, `Job syntax valid, with ${warns.length} warning(s)`));
      } else {
        toast.success(tr('Job 校验通过', 'Job validation passed'));
      }
    } catch (ex: any) {
      setErr(ex?.message || tr('校验失败', 'Validation failed'));
    }
  };

  const runLivePreflight = useCallback(async () => {
    if (!clusterId || needsDeployment || !hcl.trim()) {
      setPreflightChecks([]);
      setPreflightCheckErr('');
      return;
    }
    const req = ++preflightReqRef.current;
    setPreflightLoading(true);
    setPreflightCheckErr('');
    try {
      let payload: Record<string, any>;
      if (editMode === 'json') {
        payload = { input_type: 'json', job_json: JSON.parse(hcl), namespace: effectiveBuilderNamespace, edit_mode: 'json' };
      } else {
        payload = { input_type: 'hcl', hcl, variables: jobVariables, namespace: effectiveBuilderNamespace, edit_mode: 'hcl' };
      }
      const res = await apiPost(`/api/v1/nomad/${clusterId}/job-ops/validate`, payload);
      if (req !== preflightReqRef.current) return;
      setPreflightChecks(Array.isArray(res.preflight_checks) ? (res.preflight_checks as PreflightCheck[]) : []);
    } catch (ex: any) {
      if (req !== preflightReqRef.current) return;
      setPreflightChecks([]);
      setPreflightCheckErr(ex?.message || tr('前置体检暂不可用', 'Preflight check unavailable'));
    } finally {
      if (req === preflightReqRef.current) setPreflightLoading(false);
    }
  }, [clusterId, needsDeployment, hcl, editMode, jobVariables, effectiveBuilderNamespace, tr]);

  useEffect(() => {
    if (!active || !draft.sourceLoaded || !clusterId || needsDeployment || !hcl.trim()) {
      return;
    }
    const timer = window.setTimeout(() => {
      void runLivePreflight();
    }, 450);
    return () => window.clearTimeout(timer);
  }, [active, draft.sourceLoaded, clusterId, needsDeployment, hcl, editMode, effectiveBuilderNamespace, runLivePreflight]);

  const handleFixAction = (action: PreflightFixAction) => {
    if (action.type === 'vault_role') {
      setRoleFixAction(action);
    } else if (action.type === 'vault_kv') {
      setKvFixAction(action);
    }
  };

  const handleFixCompleted = async () => {
    await loadBuilderContext();
    await runLivePreflight();
  };

  const insertVaultIntoJob = async () => {
    if (!clusterId || vaultWizardBusy) return;
    setVaultWizardBusy(true);
    setErr('');
    try {
      let current = hcl;
      if (editMode === 'visual' && visualRef.current) {
        current = (await visualRef.current.flush()).hcl;
      }
      if (editMode === 'json') {
        throw new Error(tr('JSON 模式下请先切换回可视化编排或原生 HCL 后再插入', 'Switch from JSON mode to Visual or HCL mode before inserting'));
      }
      const treeRes = await apiPost<{ document: HCLDocument }>(`/api/v1/nomad/${clusterId}/job-ops/hcl-tree`, { hcl: current });
      const doc = treeRes.document;
      let firstTaskPath: NodePath | null = null;
      const walk = (nodes: HCLDocument['nodes'], path: NodePath) => {
        for (let i = 0; i < nodes.length; i++) {
          const n = nodes[i];
          const here = [...path, i];
          if (n.kind === 'block' && n.name === 'task') {
            firstTaskPath = here;
            return;
          }
          if (n.body) {
            walk(n.body.nodes, here);
            if (firstTaskPath) return;
          }
        }
      };
      walk(doc.nodes, []);
      if (!firstTaskPath) {
        throw new Error(tr('当前 HCL 中未找到 task 块，请先添加 task 块或复制下方片段手动粘贴', 'No task block found in current HCL; add a task block first or copy the snippet below'));
      }
      const parsed = parseKVPath(vaultWizard.secretPath, 'secret', locale);
      const keys = vaultWizard.keys
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const templateData = buildTemplateData(parsed.templatePath, keys, vaultWizard.mode);
      const updated = applyVaultToTask(doc, firstTaskPath, {
        role: vaultWizard.role.trim() || 'default',
        templateData,
        mode: vaultWizard.mode,
        fileName: vaultWizard.fileName,
        envVarName: vaultWizard.envVarName,
      });
      const rendered = await apiPost<{ hcl: string }>(`/api/v1/nomad/${clusterId}/job-ops/hcl-tree-render`, updated);
      updateDraft(draft.id, { source: rendered.hcl, visualDocument: undefined });
      clearPlan();
      setShowVaultWizard(false);
      toast.success(tr('已将 vault 与 template 配置插入第一个 Task，可点击「1. 校验配置」核对', 'Inserted vault and template config into first Task; click "1. Validate" to verify'));
    } catch (ex: any) {
      toast.error(ex?.message || tr('插入 Vault 密钥配置失败', 'Failed to insert Vault secret config'));
    } finally {
      setVaultWizardBusy(false);
    }
  };

  const runPlan = async () => {
    if (!clusterId) return;
    clearPlan();
    setErr('');
    setPreflightErrors([]);
    setIgnorePreflight(false);
    try {
      const input = await jobInput();
      const request = ++planRequestRef.current;
      const res = await apiPost(`/api/v1/nomad/${clusterId}/job-ops/plan`, input);
      if (request === planRequestRef.current) {
        setPlan(res.plan);
        if (Array.isArray(res.plan?.preflight_checks)) {
          setPreflightChecks(res.plan.preflight_checks as PreflightCheck[]);
          setPreflightCheckErr('');
        }
        const pre = Array.isArray(res.plan?.preflight_errors) ? res.plan.preflight_errors : [];
        const sched = Array.isArray(res.plan?.scheduling_errors) ? res.plan.scheduling_errors : [];
        if (pre.length > 0 || sched.length > 0) {
          toast.error(tr('当前集群环境或调度条件不满足，请查看预览中的阻塞原因', 'Cluster environment or scheduling constraints not met; check blockers in plan'));
        }
      }
    } catch (ex: any) {
      setErr(ex?.message || tr('Plan 失败', 'Plan failed'));
    }
  };

  const runApply = async (expectedPlanId?: string) => {
    if (!clusterId || !plan?.plan_id || applyingRef.current || !isAdmin || sessionExpired || needsDeployment || modeBusy) return;
    if (expectedPlanId && expectedPlanId !== plan.plan_id) return;
    if (planBlockingReasons.length > 0 && !ignorePreflight) return;
    if (applyDelayDeadline(0, plan.expires_at) === null) {
      clearPlan();
      setErr(tr('执行计划已过期，请重新预览计划后确认运行', 'Execution plan expired; preview the plan again before applying'));
      return;
    }
    applyingRef.current = true;
    setApplying(true);
    setErr('');
    const targetJobId = plan.job_id || selectedJobId;
    const targetNs = plan.namespace || effectiveBuilderNamespace;
    try {
      await apiPost(`/api/v1/nomad/${clusterId}/job-ops/apply`, {
        plan_id: plan.plan_id,
        ignore_preflight: ignorePreflight,
      });
      clearPlan();
      toast.success(tr(`Job「${targetJobId || '任务'}」已提交运行`, `Job "${targetJobId || 'job'}" submitted`));
      onApplied(targetJobId, targetNs);
    } catch (ex: any) {
      setErr(ex?.message || tr('Apply 失败', 'Apply failed'));
    } finally {
      applyingRef.current = false;
      setApplying(false);
    }
  };
  runApplyRef.current = runApply;

  const confirmApply = () => {
    if (!plan?.plan_id || applyingRef.current || pendingApplyRef.current) return;
    const seconds = applyDelaySeconds(applyDelay, customApplyDelay, applyDelayUnit);
    if (!Number.isFinite(seconds)) {
      setErr(tr('请输入大于 0 的整数延迟时间', 'Enter a positive whole number for the delay'));
      return;
    }
    if (seconds === 0) {
      void runApply();
      return;
    }
    const deadline = applyDelayDeadline(seconds, plan.expires_at);
    if (deadline === null) {
      setErr(tr('延迟时间超出执行计划剩余有效期，请缩短延迟或重新预览计划', 'Delay exceeds the remaining plan validity; shorten it or preview the plan again'));
      return;
    }
    setErr('');
    pendingApplyRef.current = { deadline, planId: plan.plan_id };
    setApplyRemaining(seconds);
    setApplyAt(deadline);
  };

  const namespaceOptions = useMemo(() => {
    const set = new Set<string>(clusterNamespaces.length > 0 ? clusterNamespaces : ['default']);
    if (namespace && namespace !== '*') set.add(namespace);
    return Array.from(set);
  }, [clusterNamespaces, namespace]);

  // Track active starter blueprint (either exact match or the blueprint currently being customized)
  const activeSample = useMemo(
    () =>
      selectedJobId
        ? null
        : STARTER_SAMPLES.find((sample) => sample.hcl === hcl) ||
          (activeBlueprintId ? STARTER_SAMPLES.find((sample) => sample.id === activeBlueprintId) || null : null),
    [hcl, selectedJobId, activeBlueprintId],
  );

  const planBlockingReasons = useMemo(() => {
    if (!plan) return [] as string[];
    const list = [
      ...(Array.isArray(plan.preflight_errors) ? (plan.preflight_errors as string[]) : []),
      ...(Array.isArray(plan.scheduling_errors) ? (plan.scheduling_errors as string[]) : []),
    ].filter(Boolean);
    return Array.from(new Set(list));
  }, [plan]);

  const loadDraftIntoComposer = (
    nextHcl: string,
    mode?: 'visual' | 'hcl',
    meta?: { blueprintId?: string; customDescription?: string },
  ) => {
    setSelectedJobId('');
    setRevisions([]);
    setHcl(nextHcl);
    setJobVariables({});
    setActiveBlueprintId(meta?.blueprintId || STARTER_SAMPLES.find((s) => s.hcl === nextHcl)?.id || '');
    setActiveCustomTemplateDesc(meta?.customDescription || '');
    clearPlan();
    if (mode) {
      setEditMode(mode);
    } else if (editMode === 'json') {
      setEditMode(isAdmin ? 'visual' : 'hcl');
    }
    updateDraft(draft.id, { visualDocument: undefined, formatCache: undefined });
    formatCacheRef.current = null;
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex min-w-0 items-center gap-2 text-slate-600 dark:text-slate-300"><span className="truncate font-semibold">{selectedCluster?.name || draft.clusterName}</span><Badge tone={selectedJobId ? 'blue' : 'neutral'}>{selectedJobId ? tr('编辑已有 Job', 'Edit existing Job') : tr('新建任务草稿', 'New job draft')}</Badge></div>
        <div className="w-52"><Select label={tr('命名空间', 'Namespace')} size="sm" value={namespace} disabled={applying || modeBusy} onChange={(event) => { setNamespace(event.target.value); clearPlan(); }}>{namespaceOptions.map((ns) => <option key={ns} value={ns}>{ns}</option>)}</Select></div>
      </div>
      <ErrorAlert message={err} onClose={() => setErr('')} />
      <ErrorAlert message={sourceError} />
      {!draft.sourceLoaded ? (
        sourceError ? <Button onClick={() => setSourceAttempt((previous) => previous + 1)}>{tr('重新加载 Job', 'Retry loading Job')}</Button> : <LoadingState label={tr('正在读取 Job 配置…', 'Loading Job definition...')} />
      ) : (
        <Card
          className="min-w-0"
          title={
            <div className="flex flex-wrap items-center gap-2">
              <span>{tr('编排工作台', 'Job Composer')}</span>
              <Badge tone={selectedJobId ? 'blue' : 'neutral'}>
                {selectedJobId ? tr(`编辑运行中任务：${selectedJobId}`, `Editing job: ${selectedJobId}`) : tr('新建任务草稿', 'New job draft')}
              </Badge>
            </div>
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {selectedJobId && !needsDeployment && (
                <Button
                  size="sm"
                  onClick={() => {
                    onViewRuntime();
                  }}
                >
                  <Activity className="h-3.5 w-3.5" />
                  <span>{tr(`查看 ${selectedJobId} 运行态`, `View ${selectedJobId} Runtime`)}</span>
                </Button>
              )}
              {isAdmin && (
                <>
                  <Button size="sm" disabled={needsDeployment} onClick={() => setShowVaultWizard(true)}>
                    <KeyRound className="h-3.5 w-3.5" />
                    <span>{tr('插入 Vault 密钥', 'Insert Vault Secret')}</span>
                  </Button>
                  <Button size="sm" onClick={() => setShowCompose(true)}>
                    {tr('Compose 导入', 'Import Compose')}
                  </Button>
                </>
              )}
            </div>
          }
        >
          <div className="space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <SectionTabs
                variant="underline"
                tabs={[
                  ...(isAdmin ? [{ id: 'visual', label: tr('可视化编排', 'Visual Builder'), title: tr('所见即所得的卡片式表单 + 高级结构树 + 实时 HCL 分栏预览', 'WYSIWYG card forms + advanced AST tree + live HCL preview') }] : []),
                  { id: 'hcl', label: tr('原生 HCL', 'Native HCL'), title: tr('Nomad 原生 HashiCorp Configuration Language 声明式任务定义', 'Native Nomad HashiCorp Configuration Language job spec') },
                  { id: 'json', label: tr('JSON 定义', 'JSON Spec') },
                ]}
                active={editMode}
                onChange={(m) => {
                  void changeMode(m as 'hcl' | 'visual' | 'json');
                }}
              />
              {isAdmin && (
                <div className="flex items-center gap-2">
                  <span className="text-slate-400 dark:text-slate-500 shrink-0">{tr('快速载入蓝图', 'Load Blueprint')}</span>
                  <div className="w-48">
                    <Select
                      aria-label={tr('选择入门示例', 'Select starter blueprint')}
                      size="sm"
                      value={activeSample?.id || ''}
                      onChange={(e) => {
                        const found = STARTER_SAMPLES.find((s) => s.id === e.target.value);
                        if (!found) return;
                        loadDraftIntoComposer(found.hcl, undefined, { blueprintId: found.id });
                      }}
                    >
                      <option value="">{tr('选择场景示例…', 'Select a blueprint...')}</option>
                      {STARTER_SAMPLES.map((s) => (
                        <option key={s.id} value={s.id}>
                          {getBlueprintLabel(s, locale)}
                        </option>
                      ))}
                    </Select>
                  </div>
                </div>
              )}
            </div>

            {activeSample && (
              <p className="rounded-lg bg-slate-50 px-3 py-1.5 text-[11px] text-slate-600 dark:bg-slate-950/50 dark:text-slate-400">
                {tr('当前蓝图：', 'Current blueprint: ')}{getBlueprintDesc(activeSample, locale)}
              </p>
            )}

            <JobPreflightPanel
              checks={preflightChecks}
              loading={preflightLoading}
              error={preflightCheckErr}
              blueprint={activeSample}
              customDescription={activeCustomTemplateDesc}
              clusterName={selectedCluster?.name}
              needsDeployment={needsDeployment}
              isAdmin={isAdmin}
              onRefresh={() => void runLivePreflight()}
              onFixAction={handleFixAction}
            />

            <JobUsagePanel
              source={hcl}
              clusterId={clusterId}
              namespace={effectiveBuilderNamespace}
              inputType={editMode === 'json' ? 'json' : 'hcl'}
              isAdmin={isAdmin}
            />

            {editMode === 'visual' ? (
              <VisualJobBuilder
                ref={visualRef}
                clusterId={clusterId}
                source={hcl}
                initialDocument={draft.visualDocument}
                onDocumentChange={(document) => updateDraft(draft.id, { visualDocument: document })}
                readOnly={!isAdmin}
                onSourceChange={(value) => {
                  setHcl(value);
                  clearPlan();
                }}
                onValidityChange={(valid) => {
                  setVisualReady(valid);
                  if (!valid) clearPlan();
                }}
              />
            ) : (
              <CodeEditor
                label={editMode === 'hcl' ? tr('原生 HCL 编辑器', 'Native HCL editor') : tr('JSON 编辑器', 'JSON editor')}
                value={hcl}
                onChange={(value) => {
                  updateDraft(draft.id, { source: value, visualDocument: undefined });
                  clearPlan();
                }}
                readOnly={!isAdmin}
                height="480px"
                allowVim
                onVimSave={() => {
                  if (isAdmin && !needsDeployment && !modeBusy) {
                    void validateJob();
                  }
                }}
              />
            )}

            {/* 3-Step Validate -> Plan -> Apply Action Bar */}
            {isAdmin && (
              <div className="z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 shadow-sm dark:border-slate-800 dark:bg-slate-950 sm:sticky sm:bottom-0">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    placeholder={tr('输入名称保存为模板…', 'Template name...')}
                    value={tplName}
                    onChange={(e) => setTplName(e.target.value)}
                    className="w-40 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                  <input
                    placeholder={tr('前置/用途说明（可选）', 'Prerequisites / note (optional)')}
                    value={tplDesc}
                    onChange={(e) => setTplDesc(e.target.value)}
                    className="w-48 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                  <Button
                    size="sm"
                    disabled={!tplName.trim() || modeBusy || editMode === 'json' || (editMode === 'visual' && !visualReady)}
                    onClick={() =>
                      tplName.trim() &&
                      void apiPost('/api/v1/job-templates', {
                        name: tplName.trim(),
                        description: tplDesc.trim(),
                        edit_mode: 'hcl',
                        hcl,
                      })
                        .then(() => {
                          setTplName('');
                          setTplDesc('');
                          toast.success(tr('模板已保存至模板库', 'Saved to template library'));
                          onChanged();
                          return loadClusters();
                        })
                        .catch((ex) => setErr(ex.message))
                    }
                  >
                    {tr('存为模板', 'Save Template')}
                  </Button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {plan?.plan_id && <Badge tone="blue">{tr('计划已生成', 'Plan Generated')}</Badge>}
                  <Button
                    size="sm"
                    disabled={needsDeployment || modeBusy || (editMode === 'visual' && !visualReady)}
                    onClick={() => void validateJob()}
                  >
                    {tr('1. 校验配置', '1. Validate')}
                  </Button>
                  <Button
                    size="sm"
                    variant={plan ? 'secondary' : 'primary'}
                    disabled={applying || needsDeployment || modeBusy || (editMode === 'visual' && !visualReady)}
                    onClick={() => void runPlan()}
                  >
                    {tr('2. 预览计划', '2. Plan')}
                  </Button>
                  <div className="w-32">
                    <Select aria-label={tr('运行延迟', 'Apply delay')} size="sm" value={applyDelay} disabled={applying || applyAt !== null} onChange={(event) => setApplyDelay(event.target.value)}>
                      <option value="0">{tr('立即运行', 'Immediately')}</option>
                      <option value="10">{tr('10秒', '10 seconds')}</option>
                      <option value="30">{tr('30秒', '30 seconds')}</option>
                      <option value="60">{tr('1分钟', '1 minute')}</option>
                      <option value="120">{tr('2分钟', '2 minutes')}</option>
                      <option value="180">{tr('3分钟', '3 minutes')}</option>
                      <option value="300">{tr('5分钟', '5 minutes')}</option>
                      <option value="600">{tr('10分钟', '10 minutes')}</option>
                      <option value="custom">{tr('自定义', 'Custom')}</option>
                    </Select>
                  </div>
                  {applyDelay === 'custom' && (
                    <>
                      <div className="w-24"><Input aria-label={tr('自定义延迟时间', 'Custom delay')} type="number" min="1" step="1" value={customApplyDelay} disabled={applying || applyAt !== null} onChange={(event) => setCustomApplyDelay(event.target.value)} className="py-1.5 text-xs" /></div>
                      <div className="w-20"><Select aria-label={tr('延迟时间单位', 'Delay unit')} size="sm" value={applyDelayUnit} disabled={applying || applyAt !== null} onChange={(event) => setApplyDelayUnit(event.target.value as 'seconds' | 'minutes')}><option value="seconds">{tr('秒', 'Seconds')}</option><option value="minutes">{tr('分钟', 'Minutes')}</option></Select></div>
                    </>
                  )}
                  <Button
                    size="sm"
                    variant={
                      plan?.plan_id && (planBlockingReasons.length === 0 || ignorePreflight) ? 'primary' : 'secondary'
                    }
                    disabled={
                      applying ||
                      applyAt !== null ||
                      !plan?.plan_id ||
                      needsDeployment ||
                      modeBusy ||
                      (planBlockingReasons.length > 0 && !ignorePreflight)
                    }
                    title={
                      !plan?.plan_id
                        ? tr('请先点击「2. 预览计划」生成执行计划', 'Click "2. Plan" first to generate an execution plan')
                        : planBlockingReasons.length > 0 && !ignorePreflight
                          ? tr('当前集群环境或调度条件未满足，请先处理问题或勾选忽略检查', 'Cluster environment or scheduling checks failed; resolve blockers or check ignore')
                          : tr('确认将任务提交至 Nomad 集群运行并跳转查看运行态', 'Submit job to Nomad cluster and open runtime view')
                    }
                    loading={applying}
                    onClick={confirmApply}
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>{tr('3. 确认运行', '3. Apply')}</span>
                  </Button>
                </div>
                {applyDelay !== '0' && (
                  <div className="flex w-full flex-wrap items-center gap-2 border-t border-slate-200/80 pt-2 text-xs dark:border-slate-800">
                    {applyAt !== null ? (
                      <>
                        <span role="timer" className="font-semibold text-indigo-700 dark:text-indigo-300">{tr('距离自动运行', 'Applying in')} <span className="font-mono tabular-nums">{Math.floor(applyRemaining / 60)}:{String(applyRemaining % 60).padStart(2, '0')}</span></span>
                        <span className="text-slate-500">{tr('预计运行时间：', 'Scheduled for: ')}{fmtTime(new Date(applyAt).toISOString())}</span>
                        <Button size="sm" onClick={cancelPendingApply}>{tr('取消延迟运行', 'Cancel delayed apply')}</Button>
                      </>
                    ) : <span className="text-slate-500">{tr('点击「3. 确认运行」后开始倒计时，到点自动运行。', 'Click "3. Apply" to start the countdown and apply automatically.')}</span>}
                    <span className="text-slate-500">{tr('请保持此页面打开；最小化编排窗口可继续，刷新或关闭将取消。', 'Keep this page open; minimizing the composer continues the countdown, while refreshing or closing cancels it.')}</span>
                  </div>
                )}
              </div>
            )}

            {preflightErrors.length > 0 && (
              <div
                role="alert"
                className="rounded-xl border border-rose-300 bg-rose-50/90 p-3 text-xs text-rose-950 space-y-1 dark:border-rose-500/40 dark:bg-rose-950/35 dark:text-rose-100"
              >
                <div className="font-semibold">{tr('环境前置检查未通过（当前无法在该集群调度运行）：', 'Preflight checks failed (cannot schedule on this cluster):')}</div>
                {preflightErrors.map((msg, idx) => (
                  <p key={idx} className="leading-5">
                    • {msg}
                  </p>
                ))}
              </div>
            )}

            {validationWarnings.length > 0 && (
              <div
                role="alert"
                className="rounded-xl border border-amber-300 bg-amber-50/90 p-3 text-xs text-amber-950 space-y-1 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-100"
              >
                <div className="font-semibold">{tr('校验提醒（含 Nomad-Vault 联动核对）：', 'Validation warnings (including Nomad-Vault checks):')}</div>
                {validationWarnings.map((w, idx) => (
                  <p key={idx} className="leading-5">
                    • {w}
                  </p>
                ))}
              </div>
            )}

            {plan && (
              <div className="space-y-2.5 rounded-xl border border-indigo-200/90 bg-indigo-50/40 p-4 dark:border-indigo-500/40 dark:bg-indigo-950/30">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-indigo-950 dark:text-indigo-100">
                      {tr('调度变更预览 · 请核对后点击上方「3. 确认运行」', 'Plan Preview · Review and click "3. Apply" above')}
                    </span>
                    <Badge tone="blue">
                      {({
                        Added: tr('创建任务', 'Create Job'),
                        Edited: tr('更新任务', 'Update Job'),
                        None: tr('配置无变化', 'No Changes'),
                        Deleted: tr('删除任务', 'Delete Job'),
                      } as Record<string, string>)[plan.diff?.Type] || tr('配置变更', 'Config Diff')}
                    </Badge>
                  </div>
                  <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400" title={plan.plan_id}>
                    Plan #{String(plan.plan_id || '').slice(0, 8)}
                  </span>
                </div>
                <p className="leading-5 text-slate-700 dark:text-slate-200">
                  {tr('任务', 'Job')} <code className="font-mono font-semibold">{plan.job_id}</code> · {tr('命名空间', 'Namespace')}{' '}
                  <code className="font-mono">{plan.namespace}</code>
                </p>
                {(plan.warnings || plan.validation_warnings) && (() => {
                  const lines = Array.from(
                    new Set(
                      [plan.validation_warnings, plan.warnings]
                        .filter(Boolean)
                        .flatMap((block) => String(block).split('\n').map((s) => s.trim()))
                        .filter(Boolean),
                    ),
                  );
                  return lines.length > 0 ? (
                    <p role="alert" className="whitespace-pre-wrap text-amber-700 dark:text-amber-300">
                      {lines.join('\n')}
                    </p>
                  ) : null;
                })()}
                {planBlockingReasons.length > 0 && (
                  <div
                    role="alert"
                    className="rounded-xl border border-rose-300 bg-rose-50/90 p-3 text-xs text-rose-950 space-y-2 dark:border-rose-500/40 dark:bg-rose-950/35 dark:text-rose-100"
                  >
                    <div className="font-semibold">{tr('环境或调度检查未通过（已阻止直接提交）：', 'Environment or scheduling checks failed (submission blocked):')}</div>
                    <div className="space-y-1">
                      {planBlockingReasons.map((msg, idx) => (
                        <p key={idx} className="leading-5">
                          • {msg}
                        </p>
                      ))}
                    </div>
                    <label className="flex items-center gap-2 pt-1 border-t border-rose-200/80 dark:border-rose-500/30 cursor-pointer text-rose-900 dark:text-rose-200">
                      <input
                        type="checkbox"
                        checked={ignorePreflight}
                        onChange={(e) => setIgnorePreflight(e.target.checked)}
                      />
                      <span>{tr('忽略环境与调度检查，仍强行提交为待调度状态（pending）', 'Ignore environment & scheduling checks and force submit as pending')}</span>
                    </label>
                  </div>
                )}
                {(() => {
                  const flat = flattenPlanDiff(plan.diff);
                  return (
                    <>
                      {flat.groups.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {flat.groups.map((g) =>
                            Object.entries(g.updates)
                              .filter(([, n]) => Number(n) > 0)
                              .map(([kind, n]) => (
                                <Badge key={`${g.group}:${kind}`} tone={kind === 'destroy' || kind === 'stop' ? 'red' : kind === 'ignore' ? 'neutral' : 'blue'}>
                                  {g.group} · {planUpdateLabel(kind, tr)} × {n}
                                </Badge>
                              )),
                          )}
                        </div>
                      )}
                      <details>
                        <summary className="cursor-pointer py-1 font-medium text-indigo-700 dark:text-indigo-300">
                          {flat.jobType === 'Added'
                            ? tr(`查看新建 Job 的完整定义（${flat.rows.length} 个字段）`, `View the new job definition (${flat.rows.length} fields)`)
                            : flat.rows.length > 0
                              ? tr(`查看调度变更详情（${flat.rows.length} 处字段变化）`, `View plan diff (${flat.rows.length} field changes)`)
                              : tr('查看调度变更详情', 'View plan diff details')}
                        </summary>
                        {flat.rows.length > 0 && (
                          <div className="mt-2 max-h-64 overflow-auto rounded-lg border border-slate-200 dark:border-slate-700">
                            <table className="w-full text-left text-[11px]">
                              <thead className="sticky top-0 bg-slate-50 text-slate-500 dark:bg-slate-900">
                                <tr>
                                  <th className="px-2 py-1.5">{tr('字段', 'Field')}</th>
                                  <th className="px-2 py-1.5">{tr('变化', 'Change')}</th>
                                  <th className="px-2 py-1.5">{tr('原值', 'Old')}</th>
                                  <th className="px-2 py-1.5">{tr('新值', 'New')}</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                {flat.rows.map((r, i) => (
                                  <tr key={`${r.path}:${i}`}>
                                    <td className="px-2 py-1 font-mono">{r.path}</td>
                                    <td className="px-2 py-1">
                                      {r.type === 'Added' ? tr('新增', 'Added') : r.type === 'Deleted' ? tr('删除', 'Deleted') : tr('修改', 'Edited')}
                                    </td>
                                    <td className="max-w-[180px] break-all px-2 py-1 font-mono text-slate-500">{r.old}</td>
                                    <td className="max-w-[180px] break-all px-2 py-1 font-mono text-slate-800 dark:text-slate-100">{r.new}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                        <details className="mt-1.5">
                          <summary className="cursor-pointer text-[11px] text-slate-500">{tr('原始 JSON', 'Raw JSON')}</summary>
                          <pre className="mt-1 max-h-56 overflow-auto rounded-lg bg-slate-950 p-2.5 font-mono text-[11px] text-slate-100">
                            {JSON.stringify({ plan_id: plan.plan_id, diff: plan.diff, failed_tg_allocs: plan.failed_tg_allocs }, null, 2)}
                          </pre>
                        </details>
                      </details>
                    </>
                  );
                })()}
              </div>
            )}

            {revisions.length > 0 && selectedJobId && (
              <details className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3 dark:border-slate-800 dark:bg-slate-950/40">
                <summary className="cursor-pointer font-semibold text-slate-700 dark:text-slate-200">
                  {tr(`历史修订记录：${selectedJobId}（${revisions.length} 条）`, `Revision History: ${selectedJobId} (${revisions.length})`)}
                </summary>
                <div className="mt-2.5 space-y-1.5">
                  {revisions.slice(0, 8).map((rv) => (
                    <div
                      key={rv.id}
                      className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900"
                    >
                      <span>
                        v{rv.revision_no} · {rv.source} · {rv.submit_status} · {fmtTime(rv.created_at, locale)}
                      </span>
                      {isAdmin && rv.remote_job_version != null && (
                        <Button
                          size="sm"
                          onClick={() =>
                            void apiPost(
                              `/api/v1/nomad/${clusterId}/namespaces/${encodeURIComponent(effectiveBuilderNamespace)}/jobs/${encodeURIComponent(selectedJobId)}/revert`,
                              { version: rv.remote_job_version },
                            )
                              .then(() => toast.success(tr('已回滚 Job 版本', 'Job version reverted')))
                              .catch((ex) => setErr(ex.message))
                          }
                        >
                          <RotateCcw className="h-3 w-3" /> {tr('回滚', 'Revert')}
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        </Card>
      )}
      {/* Docker Compose Import Modal */}
      <Modal open={showCompose} title={tr('导入 Docker Compose 转 HCL', 'Import Docker Compose to HCL')} onClose={() => setShowCompose(false)} wide>
        <div className="space-y-3 text-xs">
          <CodeEditor value={composeText} onChange={setComposeText} height="260px" />
          <div className="flex justify-end gap-2">
            <Button onClick={() => setShowCompose(false)}>{tr('取消', 'Cancel')}</Button>
            <Button
              variant="primary"
              onClick={() =>
                void apiPost(`/api/v1/nomad/${clusterId}/job-ops/compose-convert`, { compose: composeText })
                  .then((r) => {
                    if (r.hcl) loadDraftIntoComposer(r.hcl, isAdmin ? 'visual' : 'hcl');
                    setShowCompose(false);
                    toast.success(tr('已转换为 Nomad HCL 并载入编排工作台', 'Converted to Nomad HCL and loaded into composer'));
                  })
                  .catch((ex) => setErr(ex.message))
              }
            >
              {tr('转换并载入工作台', 'Convert & Load')}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Vault Secret Wizard Modal */}
      <Modal open={showVaultWizard} title={tr('插入 Vault 密钥读取模板', 'Insert Vault Secret Template')} onClose={() => setShowVaultWizard(false)} wide>
        {(() => {
          const parsed = parseKVPath(vaultWizard.secretPath, 'secret', locale);
          const keys = vaultWizard.keys
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          const snippet = buildTaskVaultSnippet({
            role: vaultWizard.role,
            secretPath: vaultWizard.secretPath,
            keys,
            mode: vaultWizard.mode,
            fileName: vaultWizard.fileName,
            envVarName: vaultWizard.envVarName,
          });
          const pickedRole = vaultRoles.find((r) => r.role === vaultWizard.role);
          return (
            <div className="space-y-3 text-xs">
              {vaultIntegrations.length === 0 ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
                  {tr('当前 Nomad 集群尚未创建 Nomad-Vault 联动。可先前往 ', 'No Nomad-Vault integration configured for this cluster yet. Visit ')}
                  <Link to="/integrations" className="font-semibold underline">
                    {tr('集群联动', 'Integrations')}
                  </Link>
                  {tr(' 创建并应用。', ' to create and apply one.')}
                </div>
              ) : vaultIntegrations.some((ig) => ig.status !== 'applied') ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
                  {tr('检测到联动尚未应用生效，请记得在 ', 'Integration is not applied yet. Remember to click "Apply" in ')}
                  <Link to="/integrations" className="font-semibold underline">
                    {tr('集群联动', 'Integrations')}
                  </Link>
                  {tr(' 点击「应用联动」后再运行 Job。', ' before running this Job.')}
                </div>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Input
                    label={tr('Vault Role 名称', 'Vault Role Name')}
                    list={vaultRoleListId}
                    value={vaultWizard.role}
                    onChange={(e) => {
                      const val = e.target.value;
                      const matched = vaultRoles.find((r) => r.role === val);
                      setVaultWizard((prev) => ({
                        ...prev,
                        role: val,
                        secretPath: matched?.secret_paths?.[0] || prev.secretPath,
                      }));
                    }}
                    placeholder={tr('例：postgres', 'e.g. postgres')}
                  />
                  <datalist id={vaultRoleListId}>
                    {vaultRoles.map((r) => (
                      <option key={r.role} value={r.role} />
                    ))}
                  </datalist>
                  {pickedRole && (
                    <p className="text-[11px] text-slate-500">
                      {tr('状态：', 'Status: ')}
                      {pickedRole.status === 'applied' ? tr('已应用', 'Applied') : tr('草稿（待应用）', 'Draft (Pending)')}
                      {tr(' · 允许 Namespace：', ' · Allowed Namespace: ')}
                      <code className="font-mono">{pickedRole.namespace || 'default'}</code>
                    </p>
                  )}
                </div>
                <Input
                  label={tr('Secret 路径（自动补全 /data/）', 'Secret Path (auto /data/)')}
                  value={vaultWizard.secretPath}
                  onChange={(e) => setVaultWizard((prev) => ({ ...prev, secretPath: e.target.value }))}
                  placeholder={tr('例：secret/apps/postgres', 'e.g. secret/apps/postgres')}
                  hint={tr(`模板读取路径：${parsed.templatePath || 'secret/data/apps/demo'}`, `Template path: ${parsed.templatePath || 'secret/data/apps/demo'}`)}
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <Select
                  label={tr('密钥注入方式', 'Secret Injection Mode')}
                  value={vaultWizard.mode}
                  onChange={(e) => setVaultWizard((prev) => ({ ...prev, mode: e.target.value as 'env' | 'file' }))}
                >
                  <option value="env">{tr('注入为容器环境变量（env = true）', 'Container environment variables (env = true)')}</option>
                  <option value="file">{tr('挂载为 0600 密码文件（/secrets/xxx）', 'Mount as 0600 secret file (/secrets/xxx)')}</option>
                </Select>
                <Input
                  label={
                    vaultWizard.mode === 'file'
                      ? tr('提取字段名（留空则写入完整 JSON）', 'Secret key (leave blank for full JSON)')
                      : tr('提取字段名（逗号分隔，留空则注入全部字段）', 'Secret keys (comma-separated, blank for all)')
                  }
                  value={vaultWizard.keys}
                  onChange={(e) => setVaultWizard((prev) => ({ ...prev, keys: e.target.value }))}
                  placeholder={vaultWizard.mode === 'file' ? tr('例：password', 'e.g. password') : tr('例：username, password', 'e.g. username, password')}
                />
              </div>

              {vaultWizard.mode === 'file' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Input
                    label={tr('容器内密码文件名（/secrets/ 下）', 'Secret filename in container (/secrets/)')}
                    value={vaultWizard.fileName}
                    onChange={(e) => setVaultWizard((prev) => ({ ...prev, fileName: e.target.value }))}
                  />
                  <Input
                    label={tr('指向该文件的环境变量名', 'Env var pointing to file')}
                    value={vaultWizard.envVarName}
                    onChange={(e) => setVaultWizard((prev) => ({ ...prev, envVarName: e.target.value }))}
                  />
                </div>
              )}

              <div>
                <div className="mb-1 font-semibold text-slate-700 dark:text-slate-200">{tr('生成代码预览（放入 task 块内）', 'Generated HCL Preview (inside task block)')}</div>
                <CodeEditor value={snippet} readOnly height="200px" />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  size="sm"
                  onClick={() =>
                    void copyText(snippet)
                      .then(() => toast.success(tr('已复制代码片段', 'Snippet copied')))
                      .catch((ex) => toast.error(ex.message))
                  }
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>{tr('仅复制片段', 'Copy Snippet')}</span>
                </Button>
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => setShowVaultWizard(false)}>
                    {tr('取消', 'Cancel')}
                  </Button>
                  <Button size="sm" variant="primary" loading={vaultWizardBusy} onClick={() => void insertVaultIntoJob()}>
                    {tr('插入当前 Job 第一个 Task', 'Insert into First Task')}
                  </Button>
                </div>
              </div>
            </div>
          );
        })()}
      </Modal>
      <VaultRoleQuickFixModal
        open={Boolean(roleFixAction)}
        action={roleFixAction}
        clusterMode={selectedCluster?.mode}
        onClose={() => setRoleFixAction(null)}
        onFixed={handleFixCompleted}
      />

      <VaultKVQuickFixModal
        open={Boolean(kvFixAction)}
        action={kvFixAction}
        secretHints={activeSample?.secretHints}
        onClose={() => setKvFixAction(null)}
        onFixed={handleFixCompleted}
      />
    </div>
  );
}
