import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  disableFirewall,
  getFirewall,
  inspectFirewall,
  previewFirewall,
  saveFirewall,
  syncFirewall,
  type FirewallChain,
  type FirewallPreview,
  type FirewallRule,
  type FirewallView,
} from '../../../api/firewall.ts';
import { useAuth } from '../../../lib/auth';
import { useI18n } from '../../../lib/i18n';
import { useToast } from '../../../components/Toast';
import { useConfirm } from '../../../components/ConfirmDialog';
import {
  DEFAULT_CONFIG,
  cloneConfig,
  computeScheduleTimeline,
  isDomainLiteral,
  isLoopbackAddr,
  makeClientRuleId,
  makeClientSlotId,
  parseTimeMinutes,
  formatMinutesOfDay,
  portSpecCovers,
  type FirewallDraft,
} from './rules';

/** The host a firewall tab edits. */
export type FirewallHost = { id: string; name: string; status?: string; ssh_port?: number };

/**
 * State of the host firewall tab: the stored view, the edit draft, rule
 * editing, inspection, preview, save, sync and disable actions.
 */
export function useHostFirewall(node: FirewallHost, onStatusChange?: (status: string) => void) {
  const { isAdmin } = useAuth();
  const { locale, tr } = useI18n();
  const toast = useToast();
  const askConfirm = useConfirm();

  const [view, setView] = useState<FirewallView | null>(null);
  const [draft, setDraft] = useState<FirewallDraft>(DEFAULT_CONFIG);
  const [loading, setLoading] = useState(true);
  const [inspecting, setInspecting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [err, setErr] = useState('');
  const [inspectErr, setInspectErr] = useState('');

  const [activeChainTab, setActiveChainTab] = useState<FirewallChain>('input');
  const [scopeFilter, setScopeFilter] = useState<string>('all');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [previewResult, setPreviewResult] = useState<FirewallPreview | null>(null);

  // Rule add/edit modal state
  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [ruleForm, setRuleForm] = useState<{
    chain: FirewallChain;
    slot_id: string;
    src: string;
    proto: '' | 'tcp' | 'udp';
    dport: string;
    family: 'both' | 'v4only' | 'v6only';
    v6_prefix: string;
    comment: string;
    enabled: boolean;
  }>({
    chain: 'input',
    slot_id: '',
    src: '',
    proto: '',
    dport: '',
    family: 'both',
    v6_prefix: '',
    comment: '',
    enabled: true,
  });
  const [ruleFormErr, setRuleFormErr] = useState('');

  // Keep volatile context helpers / callbacks in refs so toast notifications or
  // parent re-renders never re-trigger initial load and wipe unsaved draft edits.
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const trRef = useRef(tr);
  trRef.current = tr;
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;
  const loadedNodeRef = useRef<string>('');
  const autoInspectedNodeRef = useRef<string>('');

  const applyView = useCallback((fw: FirewallView, resetDraft: boolean) => {
    setView(fw);
    onStatusChangeRef.current?.(fw.status || 'disabled');
    if (resetDraft) {
      setDraft(cloneConfig(fw.config));
    }
  }, []);

  const runInspect = useCallback(
    async (opts?: { silent?: boolean; resetDraft?: boolean }) => {
      if (!isAdmin) return;
      setInspecting(true);
      setInspectErr('');
      try {
        const res = await inspectFirewall(node.id);
        if (res.firewall) {
          applyView(res.firewall, Boolean(opts?.resetDraft));
        }
        if (!opts?.silent) {
          if (res.firewall?.inspect?.custom_detected) {
            toastRef.current.error(
              trRef.current('检测到该主机存在自定义防火墙，已拒绝接管', 'Custom firewall detected on host; management refused'),
              { position: 'top-right', durationMs: 5000 },
            );
          } else {
            toastRef.current.success(trRef.current('主机防火墙环境检测完成', 'Host firewall environment inspected'), { position: 'top-right' });
          }
        }
      } catch (ex: any) {
        const msg = ex?.message || trRef.current('防火墙环境检测失败', 'Firewall inspection failed');
        setInspectErr(msg);
        if (!opts?.silent) {
          toastRef.current.error(msg, { position: 'top-right', durationMs: 5000 });
        }
      } finally {
        setInspecting(false);
      }
    },
    [applyView, isAdmin, node.id],
  );

  const loadFirewall = useCallback(async () => {
    setLoading(true);
    setErr('');
    setInspectErr('');
    try {
      const res = await getFirewall(node.id);
      if (res.firewall) {
        applyView(res.firewall, true);
      }
    } catch (ex: any) {
      setErr(ex?.message || trRef.current('加载防火墙配置失败', 'Failed to load firewall settings'));
    } finally {
      setLoading(false);
    }
  }, [applyView, node.id]);

  useEffect(() => {
    let active = true;
    const needLoad = loadedNodeRef.current !== node.id;
    const needAutoInspect = isAdmin && node.status === 'online' && autoInspectedNodeRef.current !== node.id;
    if (!needLoad && !needAutoInspect) return;
    void (async () => {
      if (needLoad) {
        loadedNodeRef.current = node.id;
        await loadFirewall();
      }
      if (active && needAutoInspect) {
        autoInspectedNodeRef.current = node.id;
        await runInspect({ silent: true, resetDraft: false });
      }
    })();
    return () => {
      active = false;
    };
  }, [isAdmin, loadFirewall, node.id, node.status, runInspect]);

  const isDirty = useMemo(() => {
    if (!view) return false;
    return JSON.stringify(draft) !== JSON.stringify(cloneConfig(view.config));
  }, [draft, view]);

  const inputRules = useMemo(() => draft.rules.filter((r) => r.chain === 'input'), [draft.rules]);
  const forwardRules = useMemo(() => draft.rules.filter((r) => r.chain === 'forward'), [draft.rules]);
  const chainRules = activeChainTab === 'input' ? inputRules : forwardRules;
  const activeSlots = activeChainTab === 'input' ? draft.input_slots : draft.forward_slots;
  const activeTimeline = useMemo(() => computeScheduleTimeline(activeSlots, tr), [activeSlots, tr]);
  const inputTimeline = useMemo(() => computeScheduleTimeline(draft.input_slots, tr), [draft.input_slots, tr]);
  const forwardTimeline = useMemo(() => computeScheduleTimeline(draft.forward_slots, tr), [draft.forward_slots, tr]);

  const slotMap = useMemo(() => {
    const map: Record<string, { id: string; start: string; end: string; label?: string }> = {};
    for (const s of [...draft.input_slots, ...draft.forward_slots]) {
      map[s.id] = s;
    }
    return map;
  }, [draft.forward_slots, draft.input_slots]);

  const visibleRules = useMemo(() => {
    if (scopeFilter === 'all') return chainRules;
    if (scopeFilter === 'permanent') return chainRules.filter((r) => !r.slot_id);
    return chainRules.filter((r) => r.slot_id === scopeFilter);
  }, [chainRules, scopeFilter]);

  const selectChainTab = (chain: FirewallChain) => {
    setActiveChainTab(chain);
    setScopeFilter('all');
  };

  const conflicts = view?.inspect?.conflicts?.length
    ? view.inspect.conflicts
    : view?.conflicts || [];
  const hasConflict = Boolean(view?.inspect?.custom_detected || conflicts.length > 0);
  const isControlPlaneHost = Boolean(view?.is_control_plane_host);
  const sshClientIP = view?.inspect?.ssh_client_ip || view?.last_ssh_client_ip || '';
  const sshServerPort = view?.inspect?.ssh_server_port || view?.ssh_port || node.ssh_port || 22;
  const controlPlanePort = view?.control_plane_port || 0;
  const webClientIP = view?.client_ip || '';

  const isPortCovered = useCallback(
    (port: number, sourceIP: string): { permanent: boolean; anySlot: boolean } => {
      if (port <= 0) return { permanent: true, anySlot: true };
      const ruleMatches = (r: FirewallRule) => {
        if (!r.enabled) return false;
        const tcpMatch = !r.proto || (r.proto === 'tcp' && portSpecCovers(r.dport, port));
        if (!tcpMatch) return false;
        if (!r.src) return Boolean(r.proto === 'tcp' && portSpecCovers(r.dport, port));
        if (!sourceIP) return false;
        if (r.src === sourceIP) return true;
        if (isDomainLiteral(r.src)) {
          const key = r.src.trim().toLowerCase().replace(/\.$/, '');
          const snap = view?.applied_snapshot?.domains?.[key];
          const cached = view?.resolve_cache?.[key];
          const ips = [...(snap?.v4 || cached?.v4 || []), ...(snap?.v6 || cached?.v6 || [])];
          if (ips.includes(sourceIP)) return true;
        }
        return false;
      };
      const permanent = inputRules.some((r) => !r.slot_id && ruleMatches(r));
      const anySlot = permanent || inputRules.some((r) => Boolean(r.slot_id) && ruleMatches(r));
      return { permanent, anySlot };
    },
    [inputRules, view?.applied_snapshot?.domains, view?.resolve_cache],
  );

  const effectiveSSHGuardIP = isControlPlaneHost && (!sshClientIP || isLoopbackAddr(sshClientIP)) ? webClientIP : sshClientIP;
  const sshCoverage = useMemo(
    () => isPortCovered(sshServerPort, effectiveSSHGuardIP),
    [effectiveSSHGuardIP, isPortCovered, sshServerPort],
  );
  const webCoverage = useMemo(
    () => (isControlPlaneHost && controlPlanePort > 0 ? isPortCovered(controlPlanePort, webClientIP) : { permanent: true, anySlot: true }),
    [controlPlanePort, isControlPlaneHost, isPortCovered, webClientIP],
  );
  const sshPortCovered = sshCoverage.permanent;
  const sshPortSlotOnly = !sshCoverage.permanent && sshCoverage.anySlot;
  const webPortCovered = webCoverage.permanent;
  const webPortSlotOnly = !webCoverage.permanent && webCoverage.anySlot;

  const quickAddInputPortRule = (port: number, src: string, comment: string) => {
    const newRule: FirewallRule = {
      id: makeClientRuleId(),
      chain: 'input',
      slot_id: '',
      src,
      proto: 'tcp',
      dport: String(port),
      family: 'both',
      v6_prefix: 0,
      comment,
      enabled: true,
    };
    setDraft((prev) => ({ ...prev, rules: [newRule, ...prev.rules] }));
    setActiveChainTab('input');
    setScopeFilter('all');
    toast.info(
      src
        ? tr(
            `已加入 INPUT 常驻草稿：${src} → tcp/${port}（尚未保存生效，请点击底部按钮保存或下发）`,
            `Added permanent INPUT draft: ${src} → tcp/${port} (not saved yet — click Save/Apply below)`,
          )
        : tr(
            `已加入 INPUT 常驻草稿：公开端口 tcp/${port}（尚未保存生效，请点击底部按钮保存或下发）`,
            `Added permanent public port tcp/${port} to INPUT draft (not saved yet — click Save/Apply below)`,
          ),
      { position: 'top-right', recordHistory: false },
    );
  };

  const addTimeSlot = (chain: FirewallChain) => {
    const key = chain === 'input' ? 'input_slots' : 'forward_slots';
    const existing = draft[key];
    let start = '08:00';
    let end = '21:00';
    if (existing.length > 0) {
      const tl = computeScheduleTimeline(existing, tr);
      if (tl.gaps.length > 0) {
        const g = tl.gaps[0];
        const sMin = parseTimeMinutes(g.start, false) ?? 0;
        const eMin = parseTimeMinutes(g.end, true) ?? 1440;
        start = g.start;
        end = eMin - sMin > 120 ? formatMinutesOfDay(sMin + 120) : g.end;
      } else {
        start = '00:00';
        end = '01:00';
      }
    }
    const id = makeClientSlotId();
    setDraft((prev) => ({
      ...prev,
      [key]: [...prev[key], { id, start, end, label: '' }],
    }));
    setScopeFilter(id);
  };

  const updateTimeSlot = (chain: FirewallChain, slotId: string, patch: Partial<{ start: string; end: string; label: string }>) => {
    const key = chain === 'input' ? 'input_slots' : 'forward_slots';
    setDraft((prev) => ({
      ...prev,
      [key]: prev[key].map((s) => (s.id === slotId ? { ...s, ...patch } : s)),
    }));
  };

  const removeTimeSlot = async (chain: FirewallChain, slotId: string) => {
    const boundCount = draft.rules.filter((r) => r.chain === chain && r.slot_id === slotId).length;
    if (boundCount > 0) {
      const ok = await askConfirm(
        tr(
          `该时间段下有 ${boundCount} 条规则，删除时间段将一并移除这些规则。若需保留规则，请先取消并编辑规则将其设为常驻或移至其他时间段。`,
          `This slot has ${boundCount} rule(s). Deleting the slot will also remove those rules. Cancel to move them first.`,
        ),
        {
          title: tr('确认删除时间段', 'Delete Time Slot'),
          confirmText: tr('删除时间段与规则', 'Delete Slot & Rules'),
          danger: true,
        },
      );
      if (!ok) return;
    }
    const key = chain === 'input' ? 'input_slots' : 'forward_slots';
    setDraft((prev) => ({
      ...prev,
      [key]: prev[key].filter((s) => s.id !== slotId),
      rules: prev.rules.filter((r) => !(r.chain === chain && r.slot_id === slotId)),
    }));
    if (scopeFilter === slotId) {
      setScopeFilter('all');
    }
  };

  const openAddRule = (chain: FirewallChain, defaultSlotId?: string) => {
    const slots = chain === 'input' ? draft.input_slots : draft.forward_slots;
    let initSlot = '';
    if (typeof defaultSlotId === 'string') {
      initSlot = defaultSlotId;
    } else if (scopeFilter !== 'all' && scopeFilter !== 'permanent' && slots.some((s) => s.id === scopeFilter)) {
      initSlot = scopeFilter;
    }
    setEditingRuleId(null);
    setRuleForm({
      chain,
      slot_id: initSlot,
      src: '',
      proto: '',
      dport: '',
      family: 'both',
      v6_prefix: '',
      comment: '',
      enabled: true,
    });
    setRuleFormErr('');
    setRuleModalOpen(true);
  };

  const openEditRule = (rule: FirewallRule) => {
    setEditingRuleId(rule.id);
    setRuleForm({
      chain: rule.chain,
      slot_id: rule.slot_id || '',
      src: rule.src || '',
      proto: (rule.proto === 'tcp' || rule.proto === 'udp' ? rule.proto : '') as '' | 'tcp' | 'udp',
      dport: rule.dport || '',
      family: rule.family || 'both',
      v6_prefix: rule.v6_prefix ? String(rule.v6_prefix) : '',
      comment: rule.comment || '',
      enabled: rule.enabled,
    });
    setRuleFormErr('');
    setRuleModalOpen(true);
  };

  const submitRuleForm = (e: React.FormEvent) => {
    e.preventDefault();
    setRuleFormErr('');
    const src = ruleForm.src.trim();
    const proto = ruleForm.proto;
    const dport = ruleForm.dport.trim();

    if (!src && (!proto || !dport)) {
      setRuleFormErr(tr('来源留空（公开端口）时，必须选择协议并填写目的端口。', 'Protocol and destination port are required for public port rules.'));
      return;
    }
    if ((proto && !dport) || (!proto && dport)) {
      setRuleFormErr(tr('协议与目的端口必须成对填写。', 'Protocol and destination port must be specified together.'));
      return;
    }

    let v6PrefixNum = 0;
    if (ruleForm.v6_prefix.trim()) {
      const n = Number(ruleForm.v6_prefix.trim());
      if (!Number.isInteger(n) || n < 1 || n > 128) {
        setRuleFormErr(tr('IPv6 前缀长度需为 1～128 的整数。', 'IPv6 prefix length must be an integer between 1 and 128.'));
        return;
      }
      if (!isDomainLiteral(src)) {
        setRuleFormErr(tr('IPv6 前缀收敛仅适用于域名来源，静态网段请直接填写 CIDR。', 'IPv6 prefix masking only applies to domain sources.'));
        return;
      }
      if (ruleForm.family === 'v4only') {
        setRuleFormErr(tr('仅 IPv4（v4only）不能与 IPv6 前缀收敛同时设置。', 'v4only cannot be combined with IPv6 prefix masking.'));
        return;
      }
      v6PrefixNum = n;
    }

    const nextRule: FirewallRule = {
      id: editingRuleId || makeClientRuleId(),
      chain: ruleForm.chain,
      slot_id: ruleForm.slot_id || '',
      src,
      proto: proto || '',
      dport: proto ? dport : '',
      family: src ? ruleForm.family : 'both',
      v6_prefix: v6PrefixNum,
      comment: ruleForm.comment.trim(),
      enabled: ruleForm.enabled,
    };

    setDraft((prev) => {
      if (editingRuleId) {
        return {
          ...prev,
          rules: prev.rules.map((r) => (r.id === editingRuleId ? nextRule : r)),
        };
      }
      return {
        ...prev,
        rules: [...prev.rules, nextRule],
      };
    });
    setRuleModalOpen(false);
  };

  const toggleRuleEnabled = (id: string) => {
    setDraft((prev) => ({
      ...prev,
      rules: prev.rules.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r)),
    }));
  };

  const deleteRule = (id: string) => {
    setDraft((prev) => ({
      ...prev,
      rules: prev.rules.filter((r) => r.id !== id),
    }));
  };

  const doSave = async (confirmEmpty = false) => {
    setSaving(true);
    setErr('');
    try {
      const res = await saveFirewall(node.id, {
        config: draft,
        confirm_empty: confirmEmpty,
      });
      if (res.firewall) {
        applyView(res.firewall, true);
      }
      const enabledNow = draft.input_enabled || draft.forward_enabled;
      toast.success(
        enabledNow
          ? tr('防火墙配置已保存并下发至主机', 'Firewall rules saved and applied to host')
          : tr('防火墙配置草稿已保存', 'Firewall draft saved'),
        { position: 'top-right' },
      );
    } catch (ex: any) {
      if (ex?.code === 'empty_allowlist' && !confirmEmpty) {
        const ok = await askConfirm(
          tr(
            `${ex.message}\n\n确认仍要按空白名单下发吗？（将阻断对应链的所有新流量）`,
            `${ex.message}\n\nProceed with an empty allowlist anyway?`,
          ),
          {
            title: tr('确认应用空白名单', 'Confirm Empty Allowlist'),
            confirmText: tr('强制下发', 'Apply Anyway'),
            danger: true,
          },
        );
        if (ok) {
          await doSave(true);
          return;
        }
      }
      setErr(ex?.message || tr('保存防火墙配置失败', 'Failed to save firewall configuration'));
      if (ex?.code === 'custom_firewall_conflict') {
        void loadFirewall();
      }
    } finally {
      setSaving(false);
    }
  };

  const doPreview = async () => {
    setPreviewing(true);
    setErr('');
    try {
      const res = await previewFirewall(node.id, {
        config: draft,
        ssh_client_ip: sshClientIP,
        ssh_server_port: sshServerPort,
        backend_hint: view?.inspect?.recommended_backend || view?.active_backend || '',
        container_bridges: view?.inspect?.container_bridges || [],
        egress_ifaces: view?.inspect?.egress_ifaces || [],
      });
      setPreviewResult(res.preview || null);
    } catch (ex: any) {
      setErr(ex?.message || tr('预览防火墙规则失败', 'Failed to preview firewall rules'));
    } finally {
      setPreviewing(false);
    }
  };

  const doSync = async () => {
    setSyncing(true);
    setErr('');
    try {
      const res = await syncFirewall(node.id, false);
      if (res.firewall) {
        applyView(res.firewall, false);
      }
      toast.success(res.summary || tr('防火墙同步完成', 'Firewall sync completed'), { position: 'top-right' });
    } catch (ex: any) {
      setErr(ex?.message || tr('同步防火墙失败', 'Failed to sync firewall'));
      if (ex?.code === 'custom_firewall_conflict') {
        void loadFirewall();
      }
    } finally {
      setSyncing(false);
    }
  };

  const doDisable = async () => {
    const ok = await askConfirm(
      tr(
        `确定停用主机「${node.name}」上的 NomadDeck 防火墙并清理所有已下发的防火墙规则吗？（已编写的规则列表会保留在草稿中）`,
        `Disable NomadDeck firewall on "${node.name}" and remove all managed rules from the host? (Your rules will be kept as a draft.)`,
      ),
      {
        title: tr('停用并清理防火墙', 'Disable & Clean Up Firewall'),
        confirmText: tr('确认停用', 'Disable'),
        danger: true,
      },
    );
    if (!ok) return;
    setDisabling(true);
    setErr('');
    try {
      const res = await disableFirewall(node.id);
      if (res.firewall) {
        applyView(res.firewall, true);
      }
      toast.success(tr('已停用防火墙并清理远端规则', 'Firewall disabled and remote rules removed'), { position: 'top-right' });
    } catch (ex: any) {
      setErr(ex?.message || tr('停用防火墙失败', 'Failed to disable firewall'));
    } finally {
      setDisabling(false);
    }
  };


  const getDomainResolved = (src: string): { v4: string[]; v6: string[]; usedCache?: boolean; error?: string } | null => {
    if (!isDomainLiteral(src)) return null;
    const key = src.trim().toLowerCase().replace(/\.$/, '');
    const snap = view?.applied_snapshot?.domains?.[key];
    if (snap) {
      return {
        v4: snap.v4 || [],
        v6: snap.v6 || [],
        usedCache: snap.used_cache,
        error: snap.error,
      };
    }
    const cached = view?.resolve_cache?.[key];
    if (cached) {
      return {
        v4: cached.v4 || [],
        v6: cached.v6 || [],
      };
    }
    return null;
  };

  const anyEnabledInDraft = draft.input_enabled || draft.forward_enabled;
  const anyEnabledInSaved = Boolean(view?.config?.input_enabled || view?.config?.forward_enabled || view?.inspect?.runtime_backend);

  return {
    node,
    isAdmin,
    locale,
    tr,
    toast,
    askConfirm,
    view,
    setView,
    draft,
    setDraft,
    loading,
    setLoading,
    inspecting,
    setInspecting,
    saving,
    setSaving,
    syncing,
    setSyncing,
    disabling,
    setDisabling,
    previewing,
    setPreviewing,
    err,
    setErr,
    inspectErr,
    setInspectErr,
    activeChainTab,
    setActiveChainTab: selectChainTab,
    scopeFilter,
    setScopeFilter,
    showAdvanced,
    setShowAdvanced,
    previewResult,
    setPreviewResult,
    ruleModalOpen,
    setRuleModalOpen,
    editingRuleId,
    setEditingRuleId,
    ruleForm,
    setRuleForm,
    ruleFormErr,
    setRuleFormErr,
    applyView,
    runInspect,
    loadFirewall,
    isDirty,
    inputRules,
    forwardRules,
    chainRules,
    activeSlots,
    activeTimeline,
    inputTimeline,
    forwardTimeline,
    slotMap,
    visibleRules,
    conflicts,
    hasConflict,
    isControlPlaneHost,
    sshClientIP,
    sshServerPort,
    controlPlanePort,
    webClientIP,
    isPortCovered,
    effectiveSSHGuardIP,
    sshPortCovered,
    sshPortSlotOnly,
    webPortCovered,
    webPortSlotOnly,
    quickAddInputPortRule,
    addTimeSlot,
    updateTimeSlot,
    removeTimeSlot,
    openAddRule,
    openEditRule,
    submitRuleForm,
    toggleRuleEnabled,
    deleteRule,
    doSave,
    doPreview,
    doSync,
    doDisable,
    getDomainResolved,
    anyEnabledInDraft,
    anyEnabledInSaved,
  };
}

export type HostFirewallState = ReturnType<typeof useHostFirewall>;
