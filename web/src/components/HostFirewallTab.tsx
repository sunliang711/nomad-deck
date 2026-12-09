import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Eye,
  Info,
  Pencil,
  Plus,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Trash2,
} from 'lucide-react';
import { apiGet, apiPost, apiPut, fmtTime } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { useToast } from './Toast';
import { useConfirm } from './ConfirmDialog';
import {
  Badge,
  Button,
  Card,
  ErrorAlert,
  Input,
  LoadingState,
  Modal,
  Select,
} from './UI';

export type FirewallChain = 'input' | 'forward';

export interface FirewallRule {
  id: string;
  chain: FirewallChain;
  src: string;
  proto?: string;
  dport?: string;
  family?: 'both' | 'v4only' | 'v6only';
  v6_prefix?: number;
  comment?: string;
  enabled: boolean;
}

export interface FirewallConfig {
  input_enabled: boolean;
  forward_enabled: boolean;
  forward_allow_container_outbound: boolean;
  forward_allow_same_bridge: boolean;
  backend: 'auto' | 'nft' | 'iptables';
  ipv6_mode: 'on' | 'off';
  icmpv6_accept_ra: boolean;
  icmpv6_accept_mld: boolean;
  icmpv6_accept_echo: boolean;
  icmpv6_accept_redirect: boolean;
  rules: FirewallRule[];
}

interface ResolvedDomainEntry {
  v4?: string[];
  v6?: string[];
  updated_at?: string;
}

interface DomainResolutionInfo {
  domain: string;
  v4?: string[];
  v6?: string[];
  used_cache?: boolean;
  error?: string;
  updated_at?: string;
}

interface ShadowWarning {
  chain: string;
  src: string;
  message: string;
}

interface CustomFirewallConflict {
  kind: string;
  source: string;
  summary: string;
}

interface InspectResult {
  supported_backends?: string[];
  recommended_backend?: string;
  has_nft?: boolean;
  has_iptables?: boolean;
  has_ip6tables?: boolean;
  has_ipset?: boolean;
  docker_present?: boolean;
  docker_only?: boolean;
  custom_detected?: boolean;
  conflicts?: CustomFirewallConflict[];
  runtime_backend?: string;
  runtime_input?: boolean;
  runtime_forward?: boolean;
  runtime_fingerprint?: string;
  ssh_client_ip?: string;
  ssh_server_port?: number;
  container_bridges?: Array<{ interface: string; subnets_v4?: string[]; subnets_v6?: string[] }>;
  egress_ifaces?: string[];
  inspected_at?: string;
}

interface AppliedSnapshot {
  backend: string;
  fingerprint: string;
  domains?: Record<string, DomainResolutionInfo>;
}

interface FirewallView {
  node_id: string;
  is_control_plane_host?: boolean;
  ssh_port?: number;
  control_plane_port?: number;
  client_ip?: string;
  config: FirewallConfig;
  active_backend: string;
  status: string;
  last_error: string;
  conflicts: CustomFirewallConflict[];
  resolve_cache: Record<string, ResolvedDomainEntry>;
  applied_snapshot?: AppliedSnapshot;
  warnings: ShadowWarning[];
  last_sync_at?: string;
  last_applied_at?: string;
  updated_at?: string;
  inspect?: InspectResult;
}

interface PreviewResult {
  backend: string;
  fingerprint: string;
  ruleset: string;
  domains: Record<string, DomainResolutionInfo>;
  degraded: boolean;
  warnings: ShadowWarning[];
  lockout_risk?: string;
}

const DEFAULT_CONFIG: FirewallConfig = {
  input_enabled: false,
  forward_enabled: false,
  forward_allow_container_outbound: true,
  forward_allow_same_bridge: true,
  backend: 'auto',
  ipv6_mode: 'on',
  icmpv6_accept_ra: true,
  icmpv6_accept_mld: true,
  icmpv6_accept_echo: false,
  icmpv6_accept_redirect: false,
  rules: [],
};

function isDomainLiteral(raw: string): boolean {
  const s = raw.trim().toLowerCase().replace(/\.$/, '');
  if (!s || s.includes('/') || s.includes(':')) return false;
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(s)) return false;
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(s);
}

function portSpecCovers(spec: string | undefined, targetPort: number): boolean {
  if (!spec || targetPort <= 0) return false;
  for (const part of spec.split(',')) {
    const token = part.trim();
    if (!token) continue;
    if (token.includes('-')) {
      const [a, b] = token.split('-', 2);
      const start = Number(a);
      const end = Number(b);
      if (Number.isInteger(start) && Number.isInteger(end) && targetPort >= start && targetPort <= end) {
        return true;
      }
    } else if (Number(token) === targetPort) {
      return true;
    }
  }
  return false;
}

function isLoopbackAddr(ip: string): boolean {
  const s = ip.trim().toLowerCase();
  return s === '127.0.0.1' || s === '::1' || s.startsWith('127.');
}

function makeClientRuleId(): string {
  return `rule_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function cloneConfig(cfg?: FirewallConfig | null): FirewallConfig {
  const src = cfg || DEFAULT_CONFIG;
  return {
    input_enabled: Boolean(src.input_enabled),
    forward_enabled: Boolean(src.forward_enabled),
    forward_allow_container_outbound:
      typeof src.forward_allow_container_outbound === 'boolean'
        ? src.forward_allow_container_outbound
        : DEFAULT_CONFIG.forward_allow_container_outbound,
    forward_allow_same_bridge:
      typeof src.forward_allow_same_bridge === 'boolean'
        ? src.forward_allow_same_bridge
        : DEFAULT_CONFIG.forward_allow_same_bridge,
    backend: src.backend || 'auto',
    ipv6_mode: src.ipv6_mode || 'on',
    icmpv6_accept_ra: src.icmpv6_accept_ra !== false,
    icmpv6_accept_mld: src.icmpv6_accept_mld !== false,
    icmpv6_accept_echo: Boolean(src.icmpv6_accept_echo),
    icmpv6_accept_redirect: Boolean(src.icmpv6_accept_redirect),
    rules: Array.isArray(src.rules)
      ? src.rules.map((r) => ({
          id: r.id || makeClientRuleId(),
          chain: r.chain === 'forward' ? 'forward' : 'input',
          src: r.src || '',
          proto: r.proto || '',
          dport: r.dport || '',
          family: r.family || 'both',
          v6_prefix: r.v6_prefix || 0,
          comment: r.comment || '',
          enabled: r.enabled !== false,
        }))
      : [],
  };
}

function backendLabel(backend: string | undefined, tr: (zh: string, en: string) => string): string {
  switch (backend) {
    case 'nft':
      return 'nftables';
    case 'iptables':
      return 'iptables + ipset';
    case 'auto':
      return tr('自动（优先 nftables）', 'Auto (prefer nftables)');
    default:
      return '-';
  }
}

export function HostFirewallTab({
  node,
  onStatusChange,
}: {
  node: { id: string; name: string; status?: string; ssh_port?: number };
  onStatusChange?: (status: string) => void;
}) {
  const { isAdmin } = useAuth();
  const { locale, tr } = useI18n();
  const toast = useToast();
  const askConfirm = useConfirm();

  const [view, setView] = useState<FirewallView | null>(null);
  const [draft, setDraft] = useState<FirewallConfig>(DEFAULT_CONFIG);
  const [loading, setLoading] = useState(true);
  const [inspecting, setInspecting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [err, setErr] = useState('');
  const [inspectErr, setInspectErr] = useState('');

  const [activeChainTab, setActiveChainTab] = useState<FirewallChain>('input');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [previewResult, setPreviewResult] = useState<PreviewResult | null>(null);

  // Rule add/edit modal state
  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [ruleForm, setRuleForm] = useState<{
    chain: FirewallChain;
    src: string;
    proto: '' | 'tcp' | 'udp';
    dport: string;
    family: 'both' | 'v4only' | 'v6only';
    v6_prefix: string;
    comment: string;
    enabled: boolean;
  }>({
    chain: 'input',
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
        const res = await apiPost(`/api/v1/nodes/${encodeURIComponent(node.id)}/firewall/inspect`, {});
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
      const res = await apiGet(`/api/v1/nodes/${encodeURIComponent(node.id)}/firewall`);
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
  const visibleRules = activeChainTab === 'input' ? inputRules : forwardRules;

  const conflicts = view?.inspect?.conflicts?.length
    ? view.inspect.conflicts
    : view?.conflicts || [];
  const hasConflict = Boolean(view?.inspect?.custom_detected || conflicts.length > 0);
  const isControlPlaneHost = Boolean(view?.is_control_plane_host);
  const sshClientIP = view?.inspect?.ssh_client_ip || '';
  const sshServerPort = view?.inspect?.ssh_server_port || view?.ssh_port || node.ssh_port || 22;
  const controlPlanePort = view?.control_plane_port || 0;
  const webClientIP = view?.client_ip || '';

  const isPortCovered = useCallback(
    (port: number, sourceIP: string): boolean => {
      if (port <= 0) return true;
      return inputRules.some((r) => {
        if (!r.enabled) return false;
        const tcpMatch = !r.proto || (r.proto === 'tcp' && portSpecCovers(r.dport, port));
        if (!tcpMatch) return false;
        // Public port (src empty) covers all sources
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
      });
    },
    [inputRules, view?.applied_snapshot?.domains, view?.resolve_cache],
  );

  const effectiveSSHGuardIP = isControlPlaneHost && (!sshClientIP || isLoopbackAddr(sshClientIP)) ? webClientIP : sshClientIP;
  const sshPortCovered = useMemo(
    () => isPortCovered(sshServerPort, effectiveSSHGuardIP),
    [effectiveSSHGuardIP, isPortCovered, sshServerPort],
  );
  const webPortCovered = useMemo(
    () => (isControlPlaneHost && controlPlanePort > 0 ? isPortCovered(controlPlanePort, webClientIP) : true),
    [controlPlanePort, isControlPlaneHost, isPortCovered, webClientIP],
  );

  const quickAddInputPortRule = (port: number, src: string, comment: string) => {
    const newRule: FirewallRule = {
      id: makeClientRuleId(),
      chain: 'input',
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
    toast.info(
      src
        ? tr(
            `已加入 INPUT 草稿：${src} → tcp/${port}（尚未保存生效，请点击底部按钮保存或下发）`,
            `Added ${src} → tcp/${port} to INPUT draft (not saved yet — click Save/Apply below)`,
          )
        : tr(
            `已加入 INPUT 草稿：公开端口 tcp/${port}（尚未保存生效，请点击底部按钮保存或下发）`,
            `Added public port tcp/${port} to INPUT draft (not saved yet — click Save/Apply below)`,
          ),
      { position: 'top-right', recordHistory: false },
    );
  };

  const openAddRule = (chain: FirewallChain) => {
    setEditingRuleId(null);
    setRuleForm({
      chain,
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
      const res = await apiPut(`/api/v1/nodes/${encodeURIComponent(node.id)}/firewall`, {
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
      const res = await apiPost(`/api/v1/nodes/${encodeURIComponent(node.id)}/firewall/preview`, {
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
      const res = await apiPost(`/api/v1/nodes/${encodeURIComponent(node.id)}/firewall/sync`, { force: false });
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
      const res = await apiPost(`/api/v1/nodes/${encodeURIComponent(node.id)}/firewall/disable`, {});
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

  const statusBadge = () => {
    const st = view?.status || 'disabled';
    if (st === 'active') {
      return (
        <Badge tone="green">
          <ShieldCheck className="h-3.5 w-3.5" />
          {tr('已生效', 'Active')}
        </Badge>
      );
    }
    if (st === 'degraded') {
      return (
        <Badge tone="amber">
          <AlertTriangle className="h-3.5 w-3.5" />
          {tr('已生效（DNS 降级缓存）', 'Active (DNS Fallback)')}
        </Badge>
      );
    }
    if (st === 'blocked_custom_firewall') {
      return (
        <Badge tone="red">
          <ShieldAlert className="h-3.5 w-3.5" />
          {tr('已有自定义防火墙（已拒绝）', 'Custom Firewall Blocked')}
        </Badge>
      );
    }
    if (st === 'error') {
      return (
        <Badge tone="red">
          <ShieldAlert className="h-3.5 w-3.5" />
          {tr('同步异常', 'Sync Error')}
        </Badge>
      );
    }
    return (
      <Badge tone="neutral">
        <ShieldOff className="h-3.5 w-3.5" />
        {tr('未启用', 'Disabled')}
      </Badge>
    );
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

  if (loading) {
    return <LoadingState label={tr('正在加载主机防火墙设置...', 'Loading host firewall settings...')} />;
  }

  const anyEnabledInDraft = draft.input_enabled || draft.forward_enabled;
  const anyEnabledInSaved = Boolean(view?.config?.input_enabled || view?.config?.forward_enabled || view?.inspect?.runtime_backend);

  return (
    <div className="space-y-4">
      <ErrorAlert message={err} onClose={() => setErr('')} />
      {inspectErr && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          {tr(`环境探测提示：${inspectErr}`, `Inspection notice: ${inspectErr}`)}
        </div>
      )}

      {/* Card 1: Status & Environment */}
      <Card
        title={
          <div className="flex flex-wrap items-center gap-2">
            <Shield className="h-4 w-4 text-indigo-500" />
            <span>{tr('防火墙状态与主机环境', 'Firewall Status & Host Environment')}</span>
            {statusBadge()}
            {view?.active_backend && (
              <Badge tone="blue">{backendLabel(view.active_backend, tr)}</Badge>
            )}
            {view?.inspect?.docker_only && !hasConflict && (
              <Badge tone="green">{tr('仅含 Docker / Nomad CNI 规则（允许接管）', 'Docker / Nomad CNI Rules Only (Eligible)')}</Badge>
            )}
          </div>
        }
        actions={
          isAdmin && (
            <>
              <Button size="sm" loading={inspecting} onClick={() => void runInspect({ silent: false, resetDraft: false })}>
                <RefreshCw className="h-3.5 w-3.5" />
                <span>{tr('环境检测', 'Inspect Host')}</span>
              </Button>
              <Button size="sm" loading={previewing} onClick={() => void doPreview()}>
                <Eye className="h-3.5 w-3.5" />
                <span>{tr('预览规则', 'Preview Rules')}</span>
              </Button>
              {Boolean(view?.config?.input_enabled || view?.config?.forward_enabled) && !hasConflict && (
                <Button size="sm" loading={syncing} onClick={() => void doSync()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>{tr('立即同步', 'Sync Now')}</span>
                </Button>
              )}
              {anyEnabledInSaved && (
                <Button size="sm" variant="danger-outline" loading={disabling} onClick={() => void doDisable()}>
                  <ShieldOff className="h-3.5 w-3.5" />
                  <span>{tr('停用并清理', 'Disable & Clean')}</span>
                </Button>
              )}
            </>
          )
        }
      >
        <div className="space-y-3.5 text-xs">
          {/* Custom Firewall Conflict Refusal Banner */}
          {hasConflict && (
            <div className="rounded-xl border border-rose-200 bg-rose-50/90 p-3.5 space-y-2 dark:border-rose-500/35 dark:bg-rose-500/10">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-rose-800 dark:text-rose-200">
                  <ShieldAlert className="h-4 w-4 shrink-0" />
                  <span>
                    {tr(
                      '检测到目标主机已有非 Docker / Nomad CNI 自定义防火墙，已拒绝配置和下发规则',
                      'Existing non-Docker / non-CNI custom firewall detected; configuration and rollout refused',
                    )}
                  </span>
                </div>
                {isAdmin && (
                  <Button size="sm" loading={inspecting} onClick={() => void runInspect({ silent: false, resetDraft: false })}>
                    {tr('清理后重新检测', 'Re-check Host')}
                  </Button>
                )}
              </div>
              <p className="text-rose-700 dark:text-rose-300 leading-5">
                {tr(
                  '为避免与主机原有防火墙策略冲突，NomadDeck 仅接管空白防火墙或仅包含 Docker / Nomad CNI 自动生成规则的主机。请先在目标主机停用/清理以下冲突项后再重新检测：',
                  'To avoid conflicting with existing firewall policies, NomadDeck only manages hosts with no custom firewall (Docker and Nomad CNI auto-generated rules are excluded). Remove or disable the following items first:',
                )}
              </p>
              <ul className="list-disc pl-5 space-y-1 font-mono text-[11px] text-rose-900 dark:text-rose-200">
                {conflicts.map((c, idx) => (
                  <li key={idx}>
                    <span className="font-semibold">[{c.source}]</span> {c.summary}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {view?.last_error && !hasConflict && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              {view.last_error}
            </div>
          )}

          {/* Control-plane SSH & Web lockout guard bar */}
          <div className="space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-900/50">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-slate-700 dark:text-slate-300">
                <Info className="h-4 w-4 shrink-0 text-indigo-500" />
                <span>
                  {tr('SSH 管理端口保护：', 'SSH Port Guard: ')}
                  <code className="rounded bg-white px-1.5 py-0.5 font-mono text-slate-900 border border-slate-200 dark:bg-slate-800 dark:text-slate-100 dark:border-slate-700">
                    {effectiveSSHGuardIP ? `${effectiveSSHGuardIP} → tcp/${sshServerPort}` : `tcp/${sshServerPort}`}
                  </code>
                  {sshPortCovered ? (
                    <span className="ml-2 inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {tr('已在 INPUT 规则中放行', 'Covered in INPUT rules')}
                    </span>
                  ) : (
                    <span className="ml-2 text-amber-600 dark:text-amber-400">
                      {tr('（启用 INPUT 时必须放行，可不填源 IP 直接放行端口，或限定来源）', '(Required when INPUT is enabled — public port or source rule)')}
                    </span>
                  )}
                </span>
              </div>
              {isAdmin && !sshPortCovered && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    onClick={() =>
                      quickAddInputPortRule(
                        sshServerPort,
                        '',
                        tr('主机 SSH 端口', 'Host SSH Port'),
                      )
                    }
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{tr(`公开端口 ${sshServerPort}`, `Allow Port ${sshServerPort}`)}</span>
                  </Button>
                  {effectiveSSHGuardIP && !isLoopbackAddr(effectiveSSHGuardIP) && (
                    <Button
                      size="sm"
                      onClick={() =>
                        quickAddInputPortRule(
                          sshServerPort,
                          effectiveSSHGuardIP,
                          tr('控制面/管理员 SSH 来源', 'Control Plane / Admin SSH'),
                        )
                      }
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{tr(`仅放行 ${effectiveSSHGuardIP}`, `Allow ${effectiveSSHGuardIP} Only`)}</span>
                    </Button>
                  )}
                </div>
              )}
            </div>

            {isControlPlaneHost && controlPlanePort > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-2 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-2 text-slate-700 dark:text-slate-300">
                  <Shield className="h-4 w-4 shrink-0 text-amber-500" />
                  <span>
                    {tr('控制面同机 Web 端口保护：', 'Control Plane Web Port Guard: ')}
                    <code className="rounded bg-white px-1.5 py-0.5 font-mono text-slate-900 border border-slate-200 dark:bg-slate-800 dark:text-slate-100 dark:border-slate-700">
                      {webClientIP ? `${webClientIP} → tcp/${controlPlanePort}` : `tcp/${controlPlanePort}`}
                    </code>
                    {webPortCovered ? (
                      <span className="ml-2 inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {tr('已在 INPUT 规则中放行', 'Covered in INPUT rules')}
                      </span>
                    ) : (
                      <span className="ml-2 text-rose-600 dark:text-rose-400">
                        {tr(`（启用 INPUT 时必须放行 tcp/${controlPlanePort}，否则会断开控制面访问）`, `(Must allow tcp/${controlPlanePort} when INPUT is enabled to avoid UI lockout)`)}
                      </span>
                    )}
                  </span>
                </div>
                {isAdmin && !webPortCovered && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="sm"
                      onClick={() =>
                        quickAddInputPortRule(
                          controlPlanePort,
                          '',
                          tr('NomadDeck 控制面端口', 'NomadDeck Control Plane Port'),
                        )
                      }
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{tr(`公开端口 ${controlPlanePort}`, `Allow Port ${controlPlanePort}`)}</span>
                    </Button>
                    {webClientIP && !isLoopbackAddr(webClientIP) && (
                      <Button
                        size="sm"
                        onClick={() =>
                          quickAddInputPortRule(
                            controlPlanePort,
                            webClientIP,
                            tr('当前浏览器控制面访问', 'Current Browser Control Plane Access'),
                          )
                        }
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>{tr(`仅放行 ${webClientIP}`, `Allow ${webClientIP} Only`)}</span>
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Summary metadata grid */}
          <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-1">
            <div>
              <dt className="text-slate-500 dark:text-slate-400">{tr('主机可用后端', 'Available Backends')}</dt>
              <dd className="mt-0.5 font-mono text-slate-900 dark:text-slate-100">
                {view?.inspect
                  ? (view.inspect.supported_backends || []).length > 0
                    ? (view.inspect.supported_backends || []).map((b) => backendLabel(b, tr)).join(' / ')
                    : tr('未检测到可用后端', 'None detected')
                  : tr('待检测', 'Pending inspect')}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">{tr('远端托管运行态', 'Remote Runtime')}</dt>
              <dd className="mt-0.5 text-slate-900 dark:text-slate-100">
                {view?.inspect?.runtime_backend ? (
                  <span className="font-mono">
                    {backendLabel(view.inspect.runtime_backend, tr)} ·{' '}
                    {[
                      view.inspect.runtime_input ? 'INPUT' : '',
                      view.inspect.runtime_forward ? 'FORWARD' : '',
                    ]
                      .filter(Boolean)
                      .join(' + ') || '-'}
                  </span>
                ) : (
                  <span className="text-slate-500">{tr('未挂载规则', 'No active rules')}</span>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">{tr('最近检测 / 生效', 'Last Sync / Applied')}</dt>
              <dd className="mt-0.5 text-slate-900 dark:text-slate-100">
                {view?.last_sync_at ? fmtTime(view.last_sync_at, locale) : '-'}
                {view?.last_applied_at ? ` / ${fmtTime(view.last_applied_at, locale)}` : ''}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">{tr('域名定期同步与重启恢复', 'Domain Sync & Recovery')}</dt>
              <dd className="mt-0.5 text-slate-700 dark:text-slate-300">
                {tr('由全局内置任务驱动 · ', 'Driven by global cron · ')}
                <Link to="/cron" className="text-indigo-600 hover:underline dark:text-indigo-400">
                  {tr('查看定时任务 →', 'Open Cron →')}
                </Link>
              </dd>
            </div>
          </dl>
        </div>
      </Card>

      {/* Card 2: Chain Toggles & Peer INPUT / FORWARD Rules */}
      <Card
        title={tr('白名单规则配置（INPUT / FORWARD 平级）', 'Allowlist Rules (Peer INPUT & FORWARD)')}
        description={tr(
          '两条链相互独立、各自启停；域名由控制面定期解析，仅在地址变动或主机重启规则丢失时通过 SSH 原子刷新。',
          'Both chains are peers with independent toggles. Domains are resolved periodically by the control plane and pushed via SSH on change or host reboot.',
        )}
      >
        <div className="space-y-4">
          {/* Independent chain toggles */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div
              className={`flex items-center justify-between gap-3 rounded-xl border p-3.5 transition ${
                draft.input_enabled
                  ? 'border-indigo-200 bg-indigo-50/50 dark:border-indigo-500/35 dark:bg-indigo-500/10'
                  : 'border-slate-200 bg-slate-50/50 dark:border-slate-800 dark:bg-slate-900/40'
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  <span>INPUT {tr('链（宿主机入站）', 'Chain (Host Inbound)')}</span>
                  <Badge tone={draft.input_enabled ? 'green' : 'neutral'}>
                    {draft.input_enabled ? tr('已开启', 'Enabled') : tr('已关闭', 'Disabled')}
                  </Badge>
                </div>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  {tr(`已配置 ${inputRules.length} 条规则（启用 ${inputRules.filter((r) => r.enabled).length} 条）`, `${inputRules.length} rules (${inputRules.filter((r) => r.enabled).length} enabled)`)}
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  disabled={!isAdmin}
                  checked={draft.input_enabled}
                  onChange={(e) => setDraft((prev) => ({ ...prev, input_enabled: e.target.checked }))}
                  className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span>{tr('启用', 'Enable')}</span>
              </label>
            </div>

            <div
              className={`rounded-xl border p-3.5 transition space-y-2.5 ${
                draft.forward_enabled
                  ? 'border-indigo-200 bg-indigo-50/50 dark:border-indigo-500/35 dark:bg-indigo-500/10'
                  : 'border-slate-200 bg-slate-50/50 dark:border-slate-800 dark:bg-slate-900/40'
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                    <span>FORWARD {tr('链（转发流量）', 'Chain (Forwarded Traffic)')}</span>
                    <Badge tone={draft.forward_enabled ? 'green' : 'neutral'}>
                      {draft.forward_enabled ? tr('已开启', 'Enabled') : tr('已关闭', 'Disabled')}
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    {tr(`已配置 ${forwardRules.length} 条规则（启用 ${forwardRules.filter((r) => r.enabled).length} 条）`, `${forwardRules.length} rules (${forwardRules.filter((r) => r.enabled).length} enabled)`)}
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    disabled={!isAdmin}
                    checked={draft.forward_enabled}
                    onChange={(e) => setDraft((prev) => ({ ...prev, forward_enabled: e.target.checked }))}
                    className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>{tr('启用', 'Enable')}</span>
                </label>
              </div>
              <div className="border-t border-slate-200/70 pt-2 space-y-2 dark:border-slate-800">
                <label
                  className={`flex items-start gap-2 text-xs ${
                    draft.forward_enabled
                      ? 'text-slate-700 dark:text-slate-200 cursor-pointer'
                      : 'text-slate-400 dark:text-slate-500 cursor-not-allowed'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={!isAdmin || !draft.forward_enabled}
                    checked={draft.forward_allow_container_outbound}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, forward_allow_container_outbound: e.target.checked }))
                    }
                    className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>
                    {tr(
                      '允许容器主动访问公网（仅放行已确认容器网桥经默认出口网卡访问公网，拦截内网与跨网桥及外部入站转发）',
                      'Allow container public outbound (only permit confirmed container bridges out via default egress interface to public destinations)',
                    )}
                  </span>
                </label>
                <label
                  className={`flex items-start gap-2 text-xs ${
                    draft.forward_enabled
                      ? 'text-slate-700 dark:text-slate-200 cursor-pointer'
                      : 'text-slate-400 dark:text-slate-500 cursor-not-allowed'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={!isAdmin || !draft.forward_enabled}
                    checked={draft.forward_allow_same_bridge}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, forward_allow_same_bridge: e.target.checked }))
                    }
                    className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>
                    {tr(
                      '允许同网桥容器互访（放行同一已确认容器网桥及同子网内的容器通信，如 docker0 内服务访问 Redis；跨网桥与外部入站仍拦截）',
                      'Allow same-bridge container traffic (permit container-to-container traffic within the same confirmed bridge and subnet, e.g. services accessing Redis on docker0; cross-bridge and unsolicited inbound remain blocked)',
                    )}
                  </span>
                </label>
              </div>
            </div>
          </div>

          {/* Sub-tabs for INPUT vs FORWARD rules */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setActiveChainTab('input')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition ${
                  activeChainTab === 'input'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                {tr('INPUT 规则', 'INPUT Rules')} ({inputRules.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveChainTab('forward')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition ${
                  activeChainTab === 'forward'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                {tr('FORWARD 规则', 'FORWARD Rules')} ({forwardRules.length})
              </button>
            </div>
            {isAdmin && (
              <Button size="sm" variant="primary" onClick={() => openAddRule(activeChainTab)}>
                <Plus className="h-3.5 w-3.5" />
                <span>
                  {activeChainTab === 'input'
                    ? tr('添加 INPUT 规则', 'Add INPUT Rule')
                    : tr('添加 FORWARD 规则', 'Add FORWARD Rule')}
                </span>
              </Button>
            )}
          </div>

          {/* Chain-specific guidance */}
          {activeChainTab === 'input' ? (
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900/40 dark:text-slate-300 leading-5">
              {tr(
                'INPUT 链管控发往宿主机本机服务（如 SSH、Nomad、Vault）的新入站流量，自动放行回环 lo 与已建立连接（established,related），未命中白名单的新连接将被丢弃。',
                'INPUT gates new inbound connections to host services (SSH, Nomad, Vault). Loopback and established/related traffic are always allowed; unmatched new connections are dropped.',
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-sky-200/90 bg-sky-50/70 px-3.5 py-2.5 text-xs text-sky-900 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-200 leading-5">
              <div className="font-semibold mb-0.5">{tr('Docker 与容器转发流量提示', 'Docker & Container Forwarding Notice')}</div>
              {draft.forward_allow_container_outbound && draft.forward_allow_same_bridge
                ? tr(
                    '已开启「允许容器主动访问公网」与「允许同网桥容器互访」：放行已确认容器网桥（Docker bridge / Nomad CNI）经默认出口网卡访问公网，以及同一网桥内同子网容器互访；跨网桥流量、发往其他内网/链路本地/元数据的流量及外部入站流量仍默认拦截。如需放行外部访问或特定内网目标，请在下方添加规则（目的端口填容器内实际监听端口）。',
                    'Both container public outbound and same-bridge traffic are enabled: confirmed container bridges (Docker bridge / Nomad CNI) may reach public destinations via default-route interfaces and communicate within the same bridge/subnet. Cross-bridge traffic, other private/link-local/metadata destinations, and unsolicited inbound forwarding remain dropped.',
                  )
                : draft.forward_allow_container_outbound
                  ? tr(
                      '已开启「允许容器主动访问公网」（未开启同网桥容器互访）：仅放行主机已确认的容器网桥经默认出口网卡访问公网；同网桥容器互访、发往私有内网/链路本地/元数据的流量、跨网桥流量及外部入站流量均默认拦截。如需同网桥容器互相访问（如连同网桥 Redis），请勾选上方「允许同网桥容器互访」或在下方添加白名单规则。',
                      'Container public outbound is enabled (same-bridge traffic is disabled): only confirmed container bridges exiting via default-route interfaces to public destinations are permitted. Same-bridge container traffic, private/link-local/metadata destinations, cross-bridge traffic, and unsolicited inbound forwarding remain dropped.',
                    )
                  : draft.forward_allow_same_bridge
                    ? tr(
                        '已开启「允许同网桥容器互访」（未开启容器访问公网）：仅放行同一已确认容器网桥内同子网容器互相通信；容器访问公网及外部入站转发仍受 FORWARD 链拦截。如需容器访问公网，请勾选上方「允许容器主动访问公网」或在下方添加规则。',
                        'Same-bridge container traffic is enabled (public outbound is disabled): containers on the same confirmed bridge and subnet may communicate, while internet egress and unsolicited inbound forwarding remain blocked by FORWARD.',
                      )
                    : tr(
                        '未开启容器公网出站与同网桥互访：外部进入容器、容器主动出网及同网桥容器互访均受 FORWARD 链拦截。可按需勾选上方开关或手动添加容器网段规则；如需放行外部访问容器映射端口，请填写容器内实际监听端口（例如 -p 8080:80 应填 80）。',
                        'Neither container public outbound nor same-bridge traffic is exempted: inbound, container-initiated outbound, and same-bridge container traffic are all gated by FORWARD. Enable the options above or add container subnet rules as needed.',
                      )}
            </div>
          )}

          {/* Shadow warnings */}
          {view?.warnings && view.warnings.filter((w) => w.chain === activeChainTab).length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200 space-y-1">
              {view.warnings
                .filter((w) => w.chain === activeChainTab)
                .map((w, i) => (
                  <div key={i} className="flex items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>{w.message}</span>
                  </div>
                ))}
            </div>
          )}

          {/* Rules table */}
          {visibleRules.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
              {activeChainTab === 'input'
                ? tr('暂未配置 INPUT 白名单规则。可点击右上角添加域名、IP/CIDR 或公开端口。', 'No INPUT rules yet. Add a domain, IP/CIDR, or public port.')
                : draft.forward_enabled
                  ? draft.forward_allow_container_outbound && draft.forward_allow_same_bridge
                    ? tr('当前 FORWARD 白名单规则为空：已默认拦截所有外部入站与跨网桥转发流量，并自动放行容器公网出站及同网桥容器互访。', 'FORWARD allowlist is empty: unsolicited inbound and cross-bridge forwarding are blocked while container public outbound and same-bridge traffic remain allowed.')
                    : draft.forward_allow_container_outbound
                      ? tr('当前 FORWARD 白名单规则为空：已默认拦截所有外部入站与同网桥/内网转发流量，并自动放行容器主动访问公网。', 'FORWARD allowlist is empty: unsolicited inbound and internal/same-bridge forwarding are blocked while container public outbound remains allowed.')
                      : draft.forward_allow_same_bridge
                        ? tr('当前 FORWARD 白名单规则为空：已默认拦截所有外部入站与容器公网出站流量，仅放行同网桥容器互访。', 'FORWARD allowlist is empty: unsolicited inbound and container internet egress are blocked while same-bridge container traffic remains allowed.')
                        : tr('当前 FORWARD 白名单规则为空：已默认拦截所有转发流量（含容器出站与容器互访）。', 'FORWARD allowlist is empty: all forwarded traffic is blocked (including container outbound and container-to-container traffic).')
                  : tr('暂未配置 FORWARD 白名单规则。开启 FORWARD 链后即使规则为空也会生效，默认拦截未授权转发流量。', 'No FORWARD rules yet. Enabling FORWARD works even with an empty list to drop unsolicited forwarded traffic.')}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                <thead className="bg-slate-50/80 dark:bg-slate-900/60 text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="px-3 py-2.5 text-left font-medium w-14">{tr('启用', 'On')}</th>
                    <th className="px-3 py-2.5 text-left font-medium">{tr('来源（域名 / IP / CIDR）', 'Source (Domain / IP / CIDR)')}</th>
                    <th className="px-3 py-2.5 text-left font-medium">{tr('协议 / 目的端口', 'Proto / Dest Port')}</th>
                    <th className="px-3 py-2.5 text-left font-medium">{tr('地址家族 / 前缀', 'Family / Prefix')}</th>
                    <th className="px-3 py-2.5 text-left font-medium">{tr('备注', 'Comment')}</th>
                    {isAdmin && <th className="px-3 py-2.5 text-right font-medium w-24">{tr('操作', 'Actions')}</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 bg-white dark:bg-slate-950/30">
                  {visibleRules.map((r) => {
                    const domInfo = getDomainResolved(r.src);
                    return (
                      <tr key={r.id} className={!r.enabled ? 'opacity-55' : undefined}>
                        <td className="px-3 py-2.5 align-top">
                          <input
                            type="checkbox"
                            disabled={!isAdmin}
                            checked={r.enabled}
                            onChange={() => toggleRuleEnabled(r.id)}
                            className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                          />
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <div className="font-mono text-slate-900 dark:text-slate-100">
                            {r.src ? r.src : <Badge tone="blue">{tr('任意来源（公开端口）', 'Any Source (Public Port)')}</Badge>}
                          </div>
                          {domInfo && (
                            <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px]">
                              {domInfo.v4.map((ip) => (
                                <span
                                  key={`v4-${ip}`}
                                  className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                                >
                                  {ip}
                                </span>
                              ))}
                              {domInfo.v6.map((ip) => (
                                <span
                                  key={`v6-${ip}`}
                                  className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                                >
                                  {ip}
                                </span>
                              ))}
                              {domInfo.usedCache && (
                                <Badge tone="amber">{tr('缓存回退', 'Cached Fallback')}</Badge>
                              )}
                              {domInfo.v4.length === 0 && domInfo.v6.length === 0 && (
                                <span className="text-amber-600 dark:text-amber-400">
                                  {domInfo.error || tr('待解析', 'Pending DNS')}
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5 align-top font-mono text-slate-800 dark:text-slate-200">
                          {r.proto && r.dport ? `${r.proto.toUpperCase()} ${r.dport}` : <span className="font-sans text-slate-500">{tr('全部端口', 'All Ports')}</span>}
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <div className="flex flex-wrap items-center gap-1">
                            <Badge tone="neutral">
                              {r.family === 'v4only'
                                ? 'IPv4'
                                : r.family === 'v6only'
                                  ? 'IPv6'
                                  : tr('双栈', 'Dual')}
                            </Badge>
                            {r.v6_prefix ? <Badge tone="blue">v6 /{r.v6_prefix}</Badge> : null}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 align-top text-slate-600 dark:text-slate-400 max-w-[220px] truncate" title={r.comment || ''}>
                          {r.comment || '-'}
                        </td>
                        {isAdmin && (
                          <td className="px-3 py-2.5 align-top text-right">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openEditRule(r)}
                                className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800"
                                title={tr('编辑规则', 'Edit Rule')}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => deleteRule(r.id)}
                                className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                                title={tr('删除规则', 'Delete Rule')}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Card>

      {/* Card 3: Advanced Settings (Collapsible) */}
      <Card bodyClassName="p-0">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="flex w-full items-center justify-between px-5 py-3.5 text-left text-sm font-semibold text-slate-900 dark:text-slate-100 hover:bg-slate-50/70 dark:hover:bg-slate-900/40 rounded-2xl transition"
        >
          <span>{tr('高级参数（防火墙后端、IPv6 与 ICMPv6）', 'Advanced Settings (Backend, IPv6 & ICMPv6)')}</span>
          {showAdvanced ? <ChevronDown className="h-4 w-4 text-slate-400" /> : <ChevronRight className="h-4 w-4 text-slate-400" />}
        </button>
        {showAdvanced && (
          <div className="border-t border-slate-100 dark:border-slate-800/90 p-5 space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {tr('防火墙后端', 'Firewall Backend')}
                </label>
                <Select
                  disabled={!isAdmin}
                  value={draft.backend}
                  onChange={(e) => setDraft((prev) => ({ ...prev, backend: e.target.value as FirewallConfig['backend'] }))}
                >
                  <option value="auto">{tr('自动选择（优先 nftables，回退 iptables + ipset）', 'Auto (prefer nftables, fallback iptables + ipset)')}</option>
                  <option value="nft">nftables</option>
                  <option value="iptables">iptables + ipset</option>
                </Select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {tr('IPv6 处理模式', 'IPv6 Mode')}
                </label>
                <Select
                  disabled={!isAdmin}
                  value={draft.ipv6_mode}
                  onChange={(e) => setDraft((prev) => ({ ...prev, ipv6_mode: e.target.value as 'on' | 'off' }))}
                >
                  <option value="on">{tr('开启（放行必要 ICMPv6 及 IPv6 白名单）', 'On (allow essential ICMPv6 & IPv6 allowlist)')}</option>
                  <option value="off">{tr('关闭（在防火墙层丢弃全部入站 IPv6）', 'Off (drop all IPv6 traffic in firewall)')}</option>
                </Select>
              </div>
            </div>

            {draft.ipv6_mode === 'on' && (
              <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="font-medium text-slate-700 dark:text-slate-300">
                  {tr('ICMPv6 附加放行项（差错报文与邻居发现 NS/NA 默认放行）', 'Additional ICMPv6 Allowances (Errors & NS/NA always allowed)')}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      disabled={!isAdmin}
                      checked={draft.icmpv6_accept_ra}
                      onChange={(e) => setDraft((prev) => ({ ...prev, icmpv6_accept_ra: e.target.checked }))}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                    />
                    <span>{tr('放行路由通告 RS/RA（SLAAC 自动配置依赖）', 'Accept Router Advertisements (RS/RA)')}</span>
                  </label>
                  <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      disabled={!isAdmin}
                      checked={draft.icmpv6_accept_mld}
                      onChange={(e) => setDraft((prev) => ({ ...prev, icmpv6_accept_mld: e.target.checked }))}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                    />
                    <span>{tr('放行组播监听发现 MLD', 'Accept MLD')}</span>
                  </label>
                  <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      disabled={!isAdmin}
                      checked={draft.icmpv6_accept_echo}
                      onChange={(e) => setDraft((prev) => ({ ...prev, icmpv6_accept_echo: e.target.checked }))}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                    />
                    <span>{tr('放行 ICMPv6 Echo（ping6）', 'Accept ICMPv6 Echo (ping6)')}</span>
                  </label>
                  <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      disabled={!isAdmin}
                      checked={draft.icmpv6_accept_redirect}
                      onChange={(e) => setDraft((prev) => ({ ...prev, icmpv6_accept_redirect: e.target.checked }))}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                    />
                    <span>{tr('放行 ICMPv6 重定向（默认关闭）', 'Accept ICMPv6 Redirect (off by default)')}</span>
                  </label>
                </div>
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Bottom Save Bar */}
      {isAdmin && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#e3e8f1] bg-white px-5 py-3.5 dark:border-slate-800/90 dark:bg-[#0f172a]/95">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {hasConflict && anyEnabledInDraft
              ? tr('检测到已有自定义防火墙，已禁止下发启用；清理冲突项并重新检测后可应用。', 'Custom firewall conflict detected; rollout blocked until cleared and re-inspected.')
              : isDirty
                ? tr('配置有未保存的改动。', 'You have unsaved changes.')
                : tr('当前草稿与已保存配置一致。', 'Draft matches saved configuration.')}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isDirty && (
              <Button size="sm" onClick={() => view && setDraft(cloneConfig(view.config))}>
                {tr('放弃改动', 'Discard')}
              </Button>
            )}
            <Button size="sm" loading={previewing} onClick={() => void doPreview()}>
              <Eye className="h-3.5 w-3.5" />
              <span>{tr('预览生成规则', 'Preview Ruleset')}</span>
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              disabled={hasConflict && anyEnabledInDraft}
              onClick={() => void doSave(false)}
            >
              <span>
                {anyEnabledInDraft
                  ? tr('保存并下发规则', 'Save & Apply Rules')
                  : anyEnabledInSaved
                    ? tr('保存并停用防火墙', 'Save & Disable Firewall')
                    : tr('保存草稿', 'Save Draft')}
              </span>
            </Button>
          </div>
        </div>
      )}

      {/* Add / Edit Rule Modal */}
      <Modal
        open={ruleModalOpen}
        onClose={() => setRuleModalOpen(false)}
        title={
          editingRuleId
            ? tr(`编辑 ${ruleForm.chain.toUpperCase()} 规则`, `Edit ${ruleForm.chain.toUpperCase()} Rule`)
            : tr(`添加 ${ruleForm.chain.toUpperCase()} 规则`, `Add ${ruleForm.chain.toUpperCase()} Rule`)
        }
      >
        <form onSubmit={submitRuleForm} className="space-y-4 text-xs">
          <ErrorAlert message={ruleFormErr} onClose={() => setRuleFormErr('')} />
          <div>
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
              {tr('来源（域名 / IPv4 / IPv6 / CIDR，留空表示任意来源的公开端口）', 'Source (Domain / IP / CIDR; leave blank for public port)')}
            </label>
            <Input
              value={ruleForm.src}
              onChange={(e) => setRuleForm((prev) => ({ ...prev, src: e.target.value }))}
              placeholder={tr('例：office.example.com / 203.0.113.10 / 172.17.0.0/16', 'e.g. office.example.com / 203.0.113.10 / 172.17.0.0/16')}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                {tr('协议（留空表示全部端口）', 'Protocol (blank = all ports)')}
              </label>
              <Select
                value={ruleForm.proto}
                onChange={(e) =>
                  setRuleForm((prev) => ({
                    ...prev,
                    proto: e.target.value as '' | 'tcp' | 'udp',
                    dport: e.target.value ? prev.dport : '',
                  }))
                }
              >
                <option value="">{tr('全部端口（不限协议）', 'All Ports (Any Protocol)')}</option>
                <option value="tcp">TCP</option>
                <option value="udp">UDP</option>
              </Select>
            </div>
            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                {ruleForm.chain === 'forward'
                  ? tr('目的端口（Docker 场景填容器内端口）', 'Dest Port (Container port for Docker)')
                  : tr('目的端口（支持逗号和区间）', 'Dest Port (comma / range supported)')}
              </label>
              <Input
                disabled={!ruleForm.proto}
                value={ruleForm.dport}
                onChange={(e) => setRuleForm((prev) => ({ ...prev, dport: e.target.value }))}
                placeholder={tr('例：22,443 或 8000-8100', 'e.g. 22,443 or 8000-8100')}
              />
            </div>
          </div>

          {ruleForm.src.trim() !== '' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {tr('地址家族限定', 'Address Family')}
                </label>
                <Select
                  value={ruleForm.family}
                  onChange={(e) =>
                    setRuleForm((prev) => ({
                      ...prev,
                      family: e.target.value as 'both' | 'v4only' | 'v6only',
                      v6_prefix: e.target.value === 'v4only' ? '' : prev.v6_prefix,
                    }))
                  }
                >
                  <option value="both">{tr('双栈（IPv4 + IPv6）', 'Dual Stack (IPv4 + IPv6)')}</option>
                  <option value="v4only">{tr('仅 IPv4（v4only）', 'IPv4 Only (v4only)')}</option>
                  <option value="v6only">{tr('仅 IPv6（v6only）', 'IPv6 Only (v6only)')}</option>
                </Select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {tr('动态 IPv6 前缀收敛（仅域名，如 64）', 'Dynamic IPv6 Prefix (domain only, e.g. 64)')}
                </label>
                <Input
                  disabled={!isDomainLiteral(ruleForm.src) || ruleForm.family === 'v4only'}
                  value={ruleForm.v6_prefix}
                  onChange={(e) => setRuleForm((prev) => ({ ...prev, v6_prefix: e.target.value }))}
                  placeholder={tr('默认：/128 精确匹配', 'Default: /128 exact match')}
                />
              </div>
            </div>
          )}

          <div>
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
              {tr('备注（可选）', 'Comment (optional)')}
            </label>
            <Input
              value={ruleForm.comment}
              onChange={(e) => setRuleForm((prev) => ({ ...prev, comment: e.target.value }))}
              placeholder={tr('例：办公网出口 / Docker 容器出网', 'e.g. Office egress / Docker bridge')}
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button size="sm" onClick={() => setRuleModalOpen(false)}>
              {tr('取消', 'Cancel')}
            </Button>
            <Button size="sm" variant="primary" type="submit">
              {editingRuleId ? tr('更新规则', 'Update Rule') : tr('添加到列表', 'Add Rule')}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Dry-run Preview Modal */}
      <Modal
        open={Boolean(previewResult)}
        onClose={() => setPreviewResult(null)}
        title={tr('防火墙规则预览（Dry-run，未修改目标主机）', 'Firewall Ruleset Preview (Dry-run)')}
        size="lg"
      >
        {previewResult && (
          <div className="space-y-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="blue">{backendLabel(previewResult.backend, tr)}</Badge>
              <Badge tone="neutral">ndfw:{previewResult.fingerprint}</Badge>
              {previewResult.degraded && (
                <Badge tone="amber">{tr('存在 DNS 降级（已使用缓存）', 'DNS degraded (cached fallback)')}</Badge>
              )}
            </div>

            {previewResult.lockout_risk && (
              <div className="rounded-xl border border-rose-200 bg-rose-50/90 px-3.5 py-2.5 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
                {previewResult.lockout_risk}
              </div>
            )}

            {Object.keys(previewResult.domains || {}).length > 0 && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-1.5">
                <div className="font-semibold text-slate-700 dark:text-slate-200">
                  {tr('控制面域名解析结果', 'Control-Plane DNS Resolution')}
                </div>
                {Object.values(previewResult.domains).map((d) => (
                  <div key={d.domain} className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">{d.domain}</span>
                    <span className="text-slate-400">→</span>
                    {[...(d.v4 || []), ...(d.v6 || [])].length > 0 ? (
                      [...(d.v4 || []), ...(d.v6 || [])].map((ip) => (
                        <span key={ip} className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-slate-800">
                          {ip}
                        </span>
                      ))
                    ) : (
                      <span className="text-rose-600 dark:text-rose-400">{d.error || tr('无记录', 'No records')}</span>
                    )}
                    {d.used_cache && <Badge tone="amber">{tr('缓存', 'Cached')}</Badge>}
                  </div>
                ))}
              </div>
            )}

            <pre className="max-h-[420px] overflow-auto rounded-xl border border-slate-200 bg-slate-950 p-3.5 font-mono text-[11px] leading-5 text-slate-100 dark:border-slate-800">
              {previewResult.ruleset}
            </pre>
          </div>
        )}
      </Modal>
    </div>
  );
}
