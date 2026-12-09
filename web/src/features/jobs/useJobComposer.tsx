import { useCallback, useEffect, useId, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { applyDelayDeadline, applyDelayRemaining, applyDelaySeconds } from '../../lib/jobApplyDelay';
import { listClusters } from '../../api/clusters.ts';
import { applyJobPlan, getBuilderOptions, getJobEditSource, jobJSONToHCL, listJobRevisions, parseHCLTree, planJob, renderHCLTree } from '../../api/jobs.ts';
import * as jobsApi from '../../api/jobs.ts';
import { applyVaultToTask, type HCLDocument, type NodePath } from '../../lib/hclBuilder';
import { buildTemplateData, parseKVPath, type VaultIntegrationOption, type VaultRoleOption } from '../../lib/vaultHelpers';
import { useAuth } from '../../lib/auth';
import { useI18n } from '../../lib/i18n';
import type { ComposerDraft } from '../../lib/jobComposerState';
import type { UpdateComposerDraft } from '../../lib/jobComposer';
import { STARTER_SAMPLES } from '../../lib/jobBlueprints';
import { useToast } from '../../components/Toast';
import { type VisualJobBuilderHandle } from './builder/VisualJobBuilder';
import type { PreflightCheck, PreflightFixAction } from './preflightTypes';

export interface JobComposerPanelProps {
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

/**
 * State of one composer draft: cluster and namespace, the HCL / JSON /
 * visual editors, validation, preflight, plan and apply, revisions and the
 * Compose import and Vault secret wizard dialogs.
 */
export function useJobComposer(props: JobComposerPanelProps) {
  const { draft, active, updateDraft, onApplied, onViewRuntime, onChanged, onBusyChange } = props;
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
      const result = await listClusters({ type: 'nomad' });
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
      const res = await getBuilderOptions(clusterId);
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
    void Promise.all([
      draft.sourceLoaded ? Promise.resolve(null) : getJobEditSource(clusterId, namespace, selectedJobId),
      listJobRevisions(clusterId, namespace, selectedJobId),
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
        const parsed = await jobsApi.validateJob(clusterId, {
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
          const parsed = await jobJSONToHCL(clusterId, job);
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
      const res = await jobsApi.validateJob(clusterId, await jobInput());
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
      const res = await jobsApi.validateJob(clusterId, payload);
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
      const treeRes = await parseHCLTree(clusterId, current);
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
      const rendered = await renderHCLTree(clusterId, updated);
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
      const res = await planJob(clusterId, input);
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
      await applyJobPlan(clusterId, {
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


  return {
    namespace,
    setNamespace,
    clusters,
    setClusters,
    err,
    setErr,
    sourceError,
    setSourceError,
    sourceAttempt,
    setSourceAttempt,
    applying,
    setApplying,
    applyDelay,
    setApplyDelay,
    customApplyDelay,
    setCustomApplyDelay,
    applyDelayUnit,
    setApplyDelayUnit,
    applyAt,
    setApplyAt,
    applyRemaining,
    setApplyRemaining,
    editMode,
    setEditMode,
    hcl,
    setHcl,
    jobVariables,
    setJobVariables,
    visualReady,
    setVisualReady,
    modeBusy,
    setModeBusy,
    composeText,
    setComposeText,
    showCompose,
    setShowCompose,
    plan,
    setPlan,
    validationWarnings,
    setValidationWarnings,
    preflightErrors,
    setPreflightErrors,
    preflightChecks,
    setPreflightChecks,
    preflightLoading,
    setPreflightLoading,
    preflightCheckErr,
    setPreflightCheckErr,
    ignorePreflight,
    setIgnorePreflight,
    revisions,
    setRevisions,
    selectedJobId,
    setSelectedJobId,
    activeBlueprintId,
    setActiveBlueprintId,
    activeCustomTemplateDesc,
    setActiveCustomTemplateDesc,
    tplName,
    setTplName,
    tplDesc,
    setTplDesc,
    roleFixAction,
    setRoleFixAction,
    kvFixAction,
    setKvFixAction,
    clusterNamespaces,
    setClusterNamespaces,
    vaultRoles,
    setVaultRoles,
    vaultIntegrations,
    setVaultIntegrations,
    showVaultWizard,
    setShowVaultWizard,
    vaultWizardBusy,
    setVaultWizardBusy,
    vaultWizard,
    setVaultWizard,
    toast,
    vaultRoleListId,
    clusterId,
    applyingRef,
    pendingApplyRef,
    runApplyRef,
    visualRef,
    modeRequestRef,
    formatCacheRef,
    planRequestRef,
    preflightReqRef,
    selectedCluster,
    needsDeployment,
    effectiveBuilderNamespace,
    loadClusters,
    loadBuilderContext,
    cancelPendingApply,
    clearPlan,
    changeMode,
    jobInput,
    validateJob,
    runLivePreflight,
    handleFixAction,
    handleFixCompleted,
    insertVaultIntoJob,
    runPlan,
    runApply,
    confirmApply,
    namespaceOptions,
    activeSample,
    planBlockingReasons,
    loadDraftIntoComposer,
    draft,
    active,
    updateDraft,
    onApplied,
    onViewRuntime,
    onChanged,
    onBusyChange,
    isAdmin,
    sessionExpired,
    locale,
    tr,
  };
}

export type JobComposerState = ReturnType<typeof useJobComposer>;
