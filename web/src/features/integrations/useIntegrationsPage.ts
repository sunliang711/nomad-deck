import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { listClusters } from '../../api/clusters.ts';
import * as integrationsApi from '../../api/integrations.ts';
import { listNamespaces } from '../../api/nomad.ts';
import { listKVMounts } from '../../api/vault.ts';
import { useConfirm } from '../../components/ConfirmDialog';
import { useToast } from '../../components/Toast';
import { isTaskActiveStatus } from '../../lib/actionLabels';
import { useAuth } from '../../lib/auth';
import { useI18n } from '../../lib/i18n';
import { useOpsDrawer } from '../../lib/opsDrawer';
import { buildCustomPolicyPreset, INTEGRATION_DRAFT_JOB_STORAGE_KEY, parseKVPath, type CustomPolicyPresetId } from '../../lib/vaultHelpers';
import { type ExampleKind } from './constants';

/**
 * State of the integrations page: integrations and clusters, the selected
 * integration, its plan and doctor results, the onboarding progress and the
 * state of the page's dialogs. It stays with the page so drafts survive
 * opening and closing dialogs.
 */
// vaultTargetOf returns the Vault cluster an integration targets, if any; KV
// mount hints only exist for Vault (a Consul target has no KV v2 mounts).
function vaultTargetOf(integration?: { integration_type?: string; target_cluster_id?: string }): string | undefined {
  return integration?.integration_type === 'nomad_consul' ? undefined : integration?.target_cluster_id;
}

export function useIntegrationsPage() {
  const { isAdmin } = useAuth();
  const { locale, isEn, tr } = useI18n();
  const navigate = useNavigate();
  const { tasks, openTask } = useOpsDrawer();
  const [deleting, setDeleting] = useState(false);
  const deleteRef = useRef(false);
  const [deleteTaskId, setDeleteTaskId] = useState('');
  const [applyTaskId, setApplyTaskId] = useState('');
  const [applying, setApplying] = useState(false);
  const applyRef = useRef(false);
  const toast = useToast();
  const askConfirm = useConfirm();

  const [items, setItems] = useState<any[]>([]);
  const [clusters, setClusters] = useState<any[]>([]);
  const [selected, setSelected] = useState<any>(null);
  const [plan, setPlan] = useState<any>(null);
  const [doctor, setDoctor] = useState<any>(null);
  const [doctorOpen, setDoctorOpen] = useState(false);
  const [doctorRunning, setDoctorRunning] = useState(false);
  const [doctorWithLogin, setDoctorWithLogin] = useState(false);
  const [doctorLoginRole, setDoctorLoginRole] = useState('');
  const [doctorSecretPath, setDoctorSecretPath] = useState('');
  const [doctorDriver, setDoctorDriver] = useState<'raw_exec' | 'docker'>('docker');
  const [guideExpanded, setGuideExpanded] = useState(false);

  const [exampleModal, setExampleModal] = useState<{
    role: any;
    kind: ExampleKind;
    secretPath: string;
    hcl: string;
    loading: boolean;
  } | null>(null);
  const [err, setErr] = useState('');

  // Context candidates from source Nomad and target Vault clusters
  const [nomadNamespaces, setNomadNamespaces] = useState<string[]>(['default']);
  const [vaultMounts, setVaultMounts] = useState<string[]>([]);

  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState({
    integration_type: 'nomad_vault_jwt',
    name: '',
    source_cluster_id: '',
    target_cluster_id: '',
    auth_path: 'jwt-nomad',
    connect_mode: 'prefer_colocated' as 'prefer_colocated' | 'remote_only',
  });
  const [createTouched, setCreateTouched] = useState({ name: false, auth_path: false });
  const [createErr, setCreateErr] = useState('');
  const [showEditIntegration, setShowEditIntegration] = useState(false);
  const [savingIntegration, setSavingIntegration] = useState(false);
  const [editIntegrationForm, setEditIntegrationForm] = useState({
    name: '',
    aud: 'vault.io',
    jwks_mode: 'url',
    jwks_url: '',
    vault_address: '',
    consul_address: '',
    connect_mode: 'prefer_colocated' as 'prefer_colocated' | 'remote_only',
    default_role: '',
    identity_ttl: '1h',
  });
  const [showRole, setShowRole] = useState(false);
  const [editingRole, setEditingRole] = useState<any>(null);
  const [savingRole, setSavingRole] = useState(false);
  const [roleForm, setRoleForm] = useState({
    role_name: '',
    policy_mode: 'explicit',
    secret_paths: '',
    custom_policy_hcl: '',
    bound_namespace: 'default',
    token_period: '1h',
  });

  const loadClusterHints = useCallback(async (nomadId?: string, vaultId?: string) => {
    if (nomadId) {
      listNamespaces(nomadId)
        .then((res) => {
          const list = (res.namespaces || []).map((n: any) => n.Name || n.name || n).filter(Boolean);
          setNomadNamespaces(list.length > 0 ? list : ['default']);
        })
        .catch(() => setNomadNamespaces(['default']));
    } else {
      setNomadNamespaces(['default']);
    }
    if (vaultId) {
      listKVMounts(vaultId)
        .then((res) => {
          const list = (res.mounts || []).map((m: any) => String(m.path || m).replace(/^\/+|\/+$/g, '')).filter(Boolean);
          setVaultMounts(list);
        })
        .catch(() => setVaultMounts([]));
    } else {
      setVaultMounts([]);
    }
  }, []);

  const load = useCallback(async (focusId?: string) => {
    setErr('');
    try {
      const [iRes, cRes] = await Promise.all([integrationsApi.listIntegrations(), listClusters()]);
      const list = iRes.integrations || [];
      const clusterList = cRes.clusters || [];
      setItems(list);
      setClusters(clusterList);
      const targetId = focusId || list[0]?.id;
      if (targetId) {
        const fresh = await integrationsApi.getIntegration(targetId);
        setSelected(fresh.integration);
        void loadClusterHints(fresh.integration?.source_cluster_id, vaultTargetOf(fresh.integration));
      } else {
        setSelected(null);
        const readyNomad = clusterList.find((c: any) => c.type === 'nomad' && c.init_state === 'initialized')?.id;
        const readyVault = clusterList.find((c: any) => c.type === 'vault' && c.init_state === 'initialized')?.id;
        void loadClusterHints(readyNomad, readyVault);
      }
    } catch (ex: any) {
      setErr(ex?.message || tr('加载联动配置失败', 'Failed to load integrations'));
    }
  }, [loadClusterHints, tr]);

  useEffect(() => {
    void load();
  }, [load]);

  const deleteTask = tasks.find((task) => task.id === deleteTaskId);
  const deletePending = Boolean(deleteTaskId && (!deleteTask || isTaskActiveStatus(deleteTask.status)));

  useEffect(() => {
    if (!deleteTask || isTaskActiveStatus(deleteTask.status)) return;
    setDeleteTaskId('');
    setPlan(null);
    setDoctor(null);
    setDoctorOpen(false);
    setExampleModal(null);
    void load();
  }, [deleteTask?.id, deleteTask?.status, load]);

  const applyTask = tasks.find((task) => task.id === applyTaskId);
  const applyPending = Boolean(applyTaskId && (!applyTask || isTaskActiveStatus(applyTask.status)));

  useEffect(() => {
    if (!applyTask || isTaskActiveStatus(applyTask.status)) return;
    setApplyTaskId('');
    setPlan(null);
    void load(applyTask.target_id);
  }, [applyTask?.id, applyTask?.status, load]);

  const applyIntegration = async () => {
    if (!selected || applyRef.current || applyPending) return;
    applyRef.current = true;
    setApplying(true);
    setErr('');
    try {
      const preview = await integrationsApi.planIntegration(selected.id);
      if (preview.plan?.errors?.length) throw new Error(preview.plan.errors.join('\n'));
      const source = clusters.find((cluster) => cluster.id === selected.source_cluster_id);
      const confirmSingle = source?.mode === 'single' && preview.plan?.scope === 'vault_and_nomad';
      // 单节点配置下发需要重启服务，确认后才向后端传递维护授权。
      if (confirmSingle && !(await askConfirm(tr('启用联动需要重启这台 Nomad Server，期间调度与 API 会短暂中断。确认现在应用配置吗？', 'Applying this integration restarts the single-node Nomad Server, briefly interrupting scheduling and the API. Apply now?'), {
        title: tr('确认单节点维护', 'Confirm Single-Node Maintenance'), confirmText: tr('确认并应用', 'Apply Now'),
      }))) return;
      const result = await integrationsApi.applyIntegration(selected.id, { confirm_single_node: confirmSingle });
      if (result.task?.id) {
        setApplyTaskId(result.task.id);
        openTask(result.task.id, tr(`应用联动：${selected.name}`, `Apply Integration: ${selected.name}`));
      }
    } catch (ex: any) {
      setErr(ex?.message || tr('应用联动失败', 'Failed to apply integration'));
    } finally {
      applyRef.current = false;
      setApplying(false);
    }
  };

  const selectItem = async (id: string) => {
    setErr('');
    setPlan(null);
    setDoctor(null);
    setExampleModal(null);
    try {
      const res = await integrationsApi.getIntegration(id);
      setSelected(res.integration);
      void loadClusterHints(res.integration?.source_cluster_id, vaultTargetOf(res.integration));
    } catch (ex: any) {
      setErr(ex?.message || tr('加载联动详情失败', 'Failed to load integration details'));
    }
  };

  const slugify = (raw: string) =>
    raw
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^[-_]+|[-_]+$/g, '') || 'cluster';

  const suggestCreateDefaults = (nomadId: string, targetId: string, kind: 'nomad_vault_jwt' | 'nomad_consul' = 'nomad_vault_jwt') => {
    const nomad = clusters.find((c) => c.id === nomadId);
    const nomadSlug = slugify(nomad?.name || 'nomad');
    const usedNames = new Set(items.map((it) => it.name));
    const usedAuths = new Set(items.filter((it) => it.target_cluster_id === targetId).map((it) => it.auth_path));

    const baseName = kind === 'nomad_consul' ? 'nomad-consul' : 'nomad-vault';
    const suffix = kind === 'nomad_consul' ? 'consul' : 'vault';
    let name = usedNames.has(baseName) ? `${nomadSlug}-${suffix}` : baseName;
    if (usedNames.has(name)) {
      let n = 2;
      while (usedNames.has(`${nomadSlug}-${suffix}-${n}`)) n++;
      name = `${nomadSlug}-${suffix}-${n}`;
    }

    const baseAuth = kind === 'nomad_consul' ? 'nomad-consul' : 'jwt-nomad';
    let authPath = usedAuths.has(baseAuth) ? `${baseAuth}-${nomadSlug}` : baseAuth;
    if (authPath.length > 63) authPath = authPath.slice(0, 63).replace(/[-_]+$/, '');
    if (usedAuths.has(authPath)) {
      let n = 2;
      while (usedAuths.has(`${baseAuth}-${nomadSlug}-${n}`)) n++;
      authPath = `${baseAuth}-${nomadSlug}-${n}`.slice(0, 63).replace(/[-_]+$/, '');
    }

    return { name, authPath };
  };

  const openCreateModal = () => {
    const nomadClusters = clusters.filter((c) => c.type === 'nomad');
    const vaultClusters = clusters.filter((c) => c.type === 'vault');
    const consulClusters = clusters.filter((c) => c.type === 'consul');
    const kind: 'nomad_vault_jwt' | 'nomad_consul' =
      consulClusters.length > 0 && vaultClusters.length === 0 ? 'nomad_consul' : 'nomad_vault_jwt';
    const boundNomadIds = new Set(items.filter((it) => it.integration_type === kind).map((it) => it.source_cluster_id));
    const n = nomadClusters.find((c) => !boundNomadIds.has(c.id))?.id || nomadClusters[0]?.id || '';
    const targetList = kind === 'nomad_consul' ? consulClusters : vaultClusters;
    const t = targetList[0]?.id || '';
    const { name, authPath } = suggestCreateDefaults(n, t, kind);
    setCreateForm({ integration_type: kind, name, source_cluster_id: n, target_cluster_id: t, auth_path: authPath, connect_mode: 'prefer_colocated' });
    setCreateTouched({ name: false, auth_path: false });
    setCreateErr('');
    setShowCreate(true);
  };

  const createIntegration = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    setCreateErr('');
    try {
      const nomadDefault = clusters.find((c) => c.type === 'nomad')?.id || '';
      const targetKind = createForm.integration_type === 'nomad_consul' ? 'consul' : 'vault';
      const targetDefault = clusters.find((c) => c.type === targetKind)?.id || '';
      const res = await integrationsApi.createIntegration({
        ...createForm,
        source_cluster_id: createForm.source_cluster_id || nomadDefault,
        target_cluster_id: createForm.target_cluster_id || targetDefault,
      });
      setShowCreate(false);
      toast.success(
        createForm.integration_type === 'nomad_consul'
          ? tr(`已创建联动 ${createForm.name}，可直接点击「应用联动」或先添加 KV Role`, `Integration ${createForm.name} created. Apply directly or add KV roles first.`)
          : tr(`已创建联动 ${createForm.name}，接下来请添加 Role 并点击「应用联动」`, `Integration ${createForm.name} created. Next add a Role and click "Apply Integration".`),
      );
      await load(res.integration?.id);
    } catch (ex: any) {
      const msg = ex?.message || tr('创建联动失败', 'Failed to create integration');
      setCreateErr(msg);
      toast.error(msg);
    }
  };

  const openEditIntegration = () => {
    if (!selected) return;
    const isConsul = selected.integration_type === 'nomad_consul';
    setEditIntegrationForm({
      name: selected.name || '',
      aud: (selected.config?.aud || [isConsul ? 'consul.io' : 'vault.io']).join(', '),
      jwks_mode: selected.config?.jwks_mode || 'url',
      jwks_url: selected.config?.jwks_url || '',
      vault_address: selected.config?.vault_address || '',
      consul_address: selected.config?.consul_address || '',
      connect_mode: selected.config?.connect_mode || 'prefer_colocated',
      default_role: selected.config?.default_role || '',
      identity_ttl: selected.config?.identity_ttl || '1h',
    });
    setShowEditIntegration(true);
  };

  const updateIntegration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || savingIntegration) return;
    setSavingIntegration(true);
    setErr('');
    try {
      const isConsul = selected.integration_type === 'nomad_consul';
      const aud = editIntegrationForm.aud
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await integrationsApi.updateIntegration(selected.id, {
        name: editIntegrationForm.name.trim(),
        aud: aud.length > 0 ? aud : [isConsul ? 'consul.io' : 'vault.io'],
        jwks_mode: editIntegrationForm.jwks_mode,
        jwks_url: editIntegrationForm.jwks_url.trim(),
        vault_address: editIntegrationForm.vault_address.trim(),
        consul_address: editIntegrationForm.consul_address.trim(),
        connect_mode: isConsul ? editIntegrationForm.connect_mode : undefined,
        default_role: editIntegrationForm.default_role.trim(),
        identity_ttl: editIntegrationForm.identity_ttl.trim(),
      });
      setShowEditIntegration(false);
      setPlan(null);
      toast.success(tr('联动配置已更新，如需同步到集群请点击「应用联动」', 'Integration updated. Click "Apply Integration" to sync to clusters.'));
      await load(selected.id);
    } catch (ex: any) {
      toast.error(ex?.message || tr('更新联动配置失败', 'Failed to update integration'));
    } finally {
      setSavingIntegration(false);
    }
  };

  const openAddRole = () => {
    setEditingRole(null);
    const isConsul = selected?.integration_type === 'nomad_consul';
    const defaultMount = vaultMounts[0] || 'secret';
    setRoleForm({
      role_name: '',
      policy_mode: 'explicit',
      secret_paths: isConsul ? 'apps/app/' : `${defaultMount}/apps/app`,
      custom_policy_hcl: '',
      bound_namespace: nomadNamespaces[0] || 'default',
      token_period: '1h',
    });
    setShowRole(true);
  };

  const openEditRole = (r: any) => {
    setEditingRole(r);
    setRoleForm({
      role_name: r.role_name || '',
      policy_mode: r.policy_mode || 'explicit',
      secret_paths: (r.secret_paths || []).join(r.policy_mode === 'templated' ? ', ' : '\n'),
      custom_policy_hcl: r.custom_policy_hcl || '',
      bound_namespace: r.bound_claims?.nomad_namespace || 'default',
      token_period: r.token_period || '1h',
    });
    setShowRole(true);
  };

  const updateRoleSecretPath = (index: number, value: string | null) => {
    setRoleForm((prev) => {
      const paths = prev.secret_paths.split('\n');
      if (value === null) paths.splice(index, 1);
      else paths[index] = value;
      return { ...prev, secret_paths: paths.join('\n') };
    });
  };

  const applyCustomPolicyPreset = async (presetId: CustomPolicyPresetId) => {
    const { hcl, suggestedSecretPaths } = buildCustomPolicyPreset(presetId, {
      fallbackMount: vaultMounts[0] || 'secret',
      roleName: roleForm.role_name,
      secretPaths: roleForm.secret_paths,
      policyMode: roleForm.policy_mode === 'templated' ? 'templated' : 'explicit',
    });
    const current = roleForm.custom_policy_hcl.trim();
    if (current && current !== hcl.trim()) {
      const ok = await askConfirm(
        tr('当前自定义 Policy HCL 已有内容，确认用所选模板替换吗？', 'Custom Policy HCL already has content. Replace it with the selected template?'),
        {
          title: tr('替换自定义 Policy', 'Replace Custom Policy'),
          confirmText: tr('确认替换', 'Replace'),
        },
      );
      if (!ok) return;
    }
    setRoleForm((prev) => ({
      ...prev,
      ...(!prev.secret_paths.trim() && suggestedSecretPaths ? { secret_paths: suggestedSecretPaths.split(',').map((p) => p.trim()).join(prev.policy_mode === 'templated' ? ', ' : '\n') } : {}),
      custom_policy_hcl: hcl,
    }));
  };

  const saveRole = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || savingRole) return;
    setSavingRole(true);
    setErr('');
    try {
      const isConsul = selected.integration_type === 'nomad_consul';
      const rawPaths = roleForm.secret_paths
        .split(/[,\r\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const normalizedPaths = isConsul
        ? rawPaths.map((p) => p.replace(/^\/+/, ''))
        : roleForm.policy_mode === 'explicit'
          ? rawPaths.map((p) => parseKVPath(p, 'secret', locale).rolePath || p)
          : rawPaths.map((p) => p.replace(/^\/+|\/+$/g, ''));
      const payload: Record<string, any> = {
        role_name: editingRole ? editingRole.role_name : roleForm.role_name.trim(),
        policy_mode: roleForm.policy_mode,
        secret_paths: normalizedPaths,
        bound_claims: {
          ...(editingRole?.bound_claims || {}),
          nomad_namespace: roleForm.bound_namespace.trim(),
        },
        token_period: roleForm.token_period.trim(),
      };
      if (editingRole?.policy_name) payload.policy_name = editingRole.policy_name;
      if (roleForm.custom_policy_hcl.trim()) {
        payload.custom_policy_hcl = roleForm.custom_policy_hcl.trim();
      } else {
        payload.custom_policy_hcl = '';
      }

      if (editingRole) {
        await integrationsApi.putIntegrationRole(selected.id, editingRole.id, payload as integrationsApi.IntegrationRoleInput);
        toast.success(tr(`已更新工作负载 Role ${payload.role_name}，请点击「应用联动」使其生效`, `Updated role ${payload.role_name}. Click "Apply Integration" to take effect.`));
      } else {
        await integrationsApi.putIntegrationRole(selected.id, undefined, payload as integrationsApi.IntegrationRoleInput);
        toast.success(tr(`已保存工作负载 Role ${payload.role_name}，请点击「应用联动」使其生效`, `Saved role ${payload.role_name}. Click "Apply Integration" to take effect.`));
      }
      setShowRole(false);
      setEditingRole(null);
      setPlan(null);
      await selectItem(selected.id);
    } catch (ex: any) {
      toast.error(ex?.message || tr('保存 Role 失败', 'Failed to save role'));
    } finally {
      setSavingRole(false);
    }
  };

  const deleteIntegration = async () => {
    if (!selected || deleteRef.current || deletePending) return;
    if (
      !(await askConfirm(tr(`确定要删除联动配置「${selected.name}」吗？`, `Delete integration "${selected.name}"?`), {
        title: tr('删除集群联动', 'Delete Integration'),
        confirmText: tr('确认删除', 'Delete'),
        danger: true,
      }))
    ) {
      return;
    }
    if (deleteRef.current) return;
    deleteRef.current = true;
    setDeleting(true);
    try {
      const res = await integrationsApi.deleteIntegration(selected.id);
      if (res?.task?.id) {
        setDeleteTaskId(res.task.id);
        openTask(res.task.id, tr(`删除联动：${selected.name}`, `Delete Integration: ${selected.name}`));
      } else {
        setSelected(null);
        toast.success(tr('联动配置已删除', 'Integration deleted'));
        await load();
      }
    } catch (ex: any) {
      toast.error(ex?.message || tr('删除联动失败', 'Failed to delete integration'));
    } finally {
      deleteRef.current = false;
      setDeleting(false);
    }
  };

  const deleteRole = async (r: any) => {
    if (!selected) return;
    if (
      !(await askConfirm(tr(`确认删除工作负载 Role「${r.role_name}」吗？`, `Delete workload role "${r.role_name}"?`), {
        title: tr('删除 Role', 'Delete Role'),
        confirmText: tr('确认删除', 'Delete'),
        danger: true,
      }))
    ) {
      return;
    }
    try {
      await integrationsApi.deleteIntegrationRole(selected.id, r.id);
      toast.success(tr(`已删除 Role ${r.role_name}`, `Deleted role ${r.role_name}`));
      await selectItem(selected.id);
    } catch (ex: any) {
      toast.error(ex?.message || tr('删除 Role 失败', 'Failed to delete role'));
    }
  };

  const runDoctor = async (overrideLogin?: boolean) => {
    if (!selected || doctorRunning) return;
    setDoctorRunning(true);
    const useLogin = overrideLogin ?? doctorWithLogin;
    try {
      const payload: Record<string, string> = {};
      if (useLogin && doctorLoginRole) {
        payload.login_role = doctorLoginRole;
        payload.driver = doctorDriver;
        if (doctorSecretPath.trim()) {
          payload.secret_path = selected.integration_type === 'nomad_consul'
            ? doctorSecretPath.trim().replace(/^\/+/, '')
            : parseKVPath(doctorSecretPath, 'secret', locale).rolePath;
        }
      }
      const r = await integrationsApi.doctorIntegration(selected.id, payload);
      setDoctor(r.report);
      setDoctorOpen(true);
      await load(selected.id);
    } catch (ex: any) {
      toast.error(ex?.message || tr('联动体检失败', 'Integration doctor check failed'));
    } finally {
      setDoctorRunning(false);
    }
  };

  const openDoctorModal = () => {
    const firstRole = selected?.roles?.[0];
    if (firstRole && !doctorLoginRole) {
      setDoctorLoginRole(firstRole.role_name);
      const firstPath = (firstRole.secret_paths || [])[0] || '';
      if (firstPath && !firstPath.includes('*')) setDoctorSecretPath(firstPath);
    }
    setDoctorOpen(true);
    if (!doctor) {
      void runDoctor(false);
    }
  };

  const fetchExample = async (roleObj: any, kind: ExampleKind, secretPath: string) => {
    if (!selected) return;
    setExampleModal({
      role: roleObj,
      kind,
      secretPath,
      hcl: exampleModal?.hcl || '',
      loading: true,
    });
    try {
      const res = await integrationsApi.getIntegrationJobExample(selected.id, {
        role: roleObj.role_name,
        secret_path: secretPath,
        template_kind: kind,
      });
      setExampleModal({
        role: roleObj,
        kind,
        secretPath,
        hcl: res.hcl || '',
        loading: false,
      });
    } catch (ex: any) {
      setExampleModal((prev) => (prev ? { ...prev, loading: false } : null));
      toast.error(ex?.message || tr('生成示例 Job 失败', 'Failed to generate example job'));
    }
  };

  const openExampleForRole = (r: any) => {
    const isConsul = selected?.integration_type === 'nomad_consul';
    if (isConsul) {
      const firstPath = (r.secret_paths || [])[0] || 'apps/demo/config';
      void fetchExample(r, 'docker_env', firstPath);
      return;
    }
    const rawFirst = (r.secret_paths || [])[0] || 'secret/apps/demo';
    const concreteExplicit = rawFirst.includes('*') ? rawFirst.replace(/\*/g, 'demo') : rawFirst;
    const defaultPath = r.policy_mode === 'explicit'
      ? concreteExplicit
      : `${(r.secret_paths || [])[0] || 'secret'}/${r.bound_claims?.nomad_namespace || 'default'}/vault-app`;
    void fetchExample(r, 'docker_env', defaultPath);
  };

  const openConnectExample = () => {
    if (!selected) return;
    void fetchExample({ id: '_connect', role_name: '_connect', status: 'applied', bound_claims: { nomad_namespace: 'default' } }, 'connect', '');
  };

  const sendExampleToJobCenter = () => {
    if (!selected || !exampleModal?.hcl) return;
    const ns = exampleModal.role?.bound_claims?.nomad_namespace || 'default';
    try {
      window.sessionStorage.setItem(
        INTEGRATION_DRAFT_JOB_STORAGE_KEY,
        JSON.stringify({
          clusterId: selected.source_cluster_id,
          namespace: ns,
          hcl: exampleModal.hcl,
          roleName: exampleModal.role?.role_name,
          integrationName: selected.name,
        }),
      );
    } catch {
      // Ignore storage quota errors and fall back to URL parameters.
    }
    navigate(`/jobs?cluster_id=${encodeURIComponent(selected.source_cluster_id)}&namespace=${encodeURIComponent(ns)}&from=integration`);
  };

  // Compute progress steps for the onboarding pipeline
  const readyNomad = clusters.find((c) => c.type === 'nomad' && c.init_state === 'initialized');
  const readyVault = clusters.find((c) => c.type === 'vault' && c.init_state === 'initialized' && c.health_status === 'healthy');
  const anyVault = clusters.find((c) => c.type === 'vault');
  const targetVaultId = selected?.target_cluster_id || readyVault?.id || anyVault?.id || '';

  const hasBothClusters = Boolean(readyNomad && readyVault);
  const hasKVMounts = vaultMounts.length > 0;
  const hasIntegrationAndRole = Boolean(selected && (selected.roles || []).length > 0);
  const isDrifted = Boolean(selected?.config_drifted);
  const driftReasons: string[] = Array.isArray(selected?.drift_reasons) ? selected.drift_reasons : [];
  const needsApply = Boolean(
    selected && (selected.status !== 'applied' || isDrifted || (selected.roles || []).some((r: any) => r.status !== 'applied')),
  );
  const isApplied = Boolean(selected && !needsApply);
  const integrationDisplayStatus = (it: any) => (it?.status === 'applied' && it?.config_drifted ? 'needs_reapply' : it?.status);
  const lastDoc = doctor || selected?.last_doctor;
  const doctorPassed = Boolean(
    lastDoc && Array.isArray(lastDoc.checks) && lastDoc.checks.length > 0 && !lastDoc.checks.some((c: any) => c.status === 'FAIL'),
  );

  return {
    deleting,
    setDeleting,
    deleteTaskId,
    setDeleteTaskId,
    applyTaskId,
    setApplyTaskId,
    applying,
    setApplying,
    items,
    setItems,
    clusters,
    setClusters,
    selected,
    setSelected,
    plan,
    setPlan,
    doctor,
    setDoctor,
    doctorOpen,
    setDoctorOpen,
    doctorRunning,
    setDoctorRunning,
    doctorWithLogin,
    setDoctorWithLogin,
    doctorLoginRole,
    setDoctorLoginRole,
    doctorSecretPath,
    setDoctorSecretPath,
    doctorDriver,
    setDoctorDriver,
    guideExpanded,
    setGuideExpanded,
    exampleModal,
    setExampleModal,
    err,
    setErr,
    nomadNamespaces,
    setNomadNamespaces,
    vaultMounts,
    setVaultMounts,
    showCreate,
    setShowCreate,
    createForm,
    setCreateForm,
    createTouched,
    setCreateTouched,
    createErr,
    setCreateErr,
    showEditIntegration,
    setShowEditIntegration,
    savingIntegration,
    setSavingIntegration,
    editIntegrationForm,
    setEditIntegrationForm,
    showRole,
    setShowRole,
    editingRole,
    setEditingRole,
    savingRole,
    setSavingRole,
    roleForm,
    setRoleForm,
    navigate,
    deleteRef,
    applyRef,
    toast,
    askConfirm,
    loadClusterHints,
    load,
    deleteTask,
    deletePending,
    applyTask,
    applyPending,
    applyIntegration,
    selectItem,
    slugify,
    suggestCreateDefaults,
    openCreateModal,
    createIntegration,
    openEditIntegration,
    updateIntegration,
    openAddRole,
    openEditRole,
    updateRoleSecretPath,
    applyCustomPolicyPreset,
    saveRole,
    deleteIntegration,
    deleteRole,
    runDoctor,
    openDoctorModal,
    fetchExample,
    openExampleForRole,
    openConnectExample,
    sendExampleToJobCenter,
    readyNomad,
    readyVault,
    anyVault,
    targetVaultId,
    hasBothClusters,
    hasKVMounts,
    hasIntegrationAndRole,
    isDrifted,
    driftReasons,
    needsApply,
    isApplied,
    integrationDisplayStatus,
    lastDoc,
    doctorPassed,
    isAdmin,
    locale,
    isEn,
    tr,
    tasks,
    openTask,
  };
}

export type IntegrationsPageState = ReturnType<typeof useIntegrationsPage>;
