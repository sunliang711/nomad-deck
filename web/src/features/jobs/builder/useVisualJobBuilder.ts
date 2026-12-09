import { useCallback, useEffect, useImperativeHandle, useId, useMemo, useRef, useState } from 'react';
import { type BuilderOptions, getBuilderOptions, parseHCLTree, renderHCLTree } from '../../../api/jobs.ts';
import { useI18n } from '../../../lib/i18n';
import { nodeAt, type BuilderDiagnostic, type BuilderResult, type BuilderSchema, type HCLDocument, type NodePath } from '../../../lib/hclBuilder';
import { findJobPath, listChildBlocks, listTopLevelVariables } from '../../../lib/hclVisualModel';
import { type VaultIntegrationOption, type VaultRoleOption } from '../../../lib/vaultHelpers';
import { useToast } from '../../../components/Toast';
import { useConfirm } from '../../../components/ConfirmDialog';
import { type QuickAddForm } from './BuilderQuickAddDialog';
import { type VisualJobBuilderHandle, type VisualJobBuilderProps, type FormSection } from './builderConstants';
import type { ForwardedRef } from 'react';

/**
 * State of the visual job builder: the parsed HCL document and schema,
 * selection, undo/redo, builder options from the cluster, Vault helpers,
 * live HCL rendering and the imperative flush handle.
 */
export function useVisualJobBuilder(props: VisualJobBuilderProps, ref: ForwardedRef<VisualJobBuilderHandle>) {
  const { clusterId, source, initialDocument, onDocumentChange, readOnly, onSourceChange, onValidityChange } = props;
  const { locale, isEn, tr } = useI18n();
  const toast = useToast();
  const askConfirm = useConfirm();
  const [document, setDocument] = useState<HCLDocument | null>(null);
  const [schema, setSchema] = useState<BuilderSchema | null>(null);
  const [viewMode, setViewMode] = useState<'form' | 'tree'>('form');
  const [showPreview, setShowPreview] = useState(false);
  const [widePreview, setWidePreview] = useState(() => window.matchMedia('(min-width: 1440px)').matches);
  const [groupSection, setGroupSection] = useState<FormSection>('base');
  const [taskSection, setTaskSection] = useState<FormSection>('base');
  const [quickAdd, setQuickAdd] = useState<{ form: QuickAddForm; path: NodePath; groupPath: NodePath; bindTaskPath?: NodePath } | null>(null);
  const [selected, setSelected] = useState<NodePath>([]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [diagnostics, setDiagnostics] = useState<BuilderDiagnostic[]>([]);
  const [error, setError] = useState('');
  const [rendering, setRendering] = useState(false);
  const [liveHcl, setLiveHcl] = useState(source);
  const [filter, setFilter] = useState('');
  const [adding, setAdding] = useState('');
  const [customName, setCustomName] = useState('');
  const [customKind, setCustomKind] = useState<'attribute' | 'block'>('attribute');
  const [customDcInput, setCustomDcInput] = useState('');
  const [showDockerAdv, setShowDockerAdv] = useState(false);
  const [showVaultWizardInline, setShowVaultWizardInline] = useState(false);
  const [undo, setUndo] = useState<HCLDocument[]>([]);
  const [redo, setRedo] = useState<HCLDocument[]>([]);
  const [options, setOptions] = useState<BuilderOptions>({
    namespaces: [],
    node_pools: [],
    datacenters: [],
    drivers: [],
    host_volumes: {},
    host_networks: {},
  });
  const updateHostVolumes = useCallback((hostVolumes: Record<string, string[]>) => {
    setOptions((previous) => ({ ...previous, host_volumes: hostVolumes }));
  }, []);
  const [vaultRoles, setVaultRoles] = useState<VaultRoleOption[]>([]);
  const [vaultIntegrations, setVaultIntegrations] = useState<VaultIntegrationOption[]>([]);
  const [createHostVol, setCreateHostVol] = useState<{ name: string; readOnly: boolean } | null>(null);
  const [traefikTagDraft, setTraefikTagDraft] = useState<{ key: string; host: string; resolver: 'none' | 'alidns' | 'cloudflare' } | null>(null);
  const [vaultHelper, setVaultHelper] = useState({
    role: '',
    secretPath: 'secret/apps/demo',
    mode: 'env' as 'env' | 'file',
    keys: '',
    fileName: 'app.secret',
    envVarName: 'APP_SECRET_FILE',
  });

  const builderId = useId();
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const emittedSourcesRef = useRef<Set<string>>(new Set());
  const lastClusterRef = useRef<string>(clusterId);
  const docRef = useRef<HCLDocument | null>(null);
  const formPanelRef = useRef<HTMLDivElement>(null);
  const treePanelRef = useRef<HTMLDivElement>(null);
  const vaultRoleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const query = window.matchMedia('(min-width: 1440px)');
    const update = () => setWidePreview(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const requestRef = useRef(0);
  const mountedRef = useRef(true);
  const callbacks = useRef({ onSourceChange, onValidityChange, onDocumentChange });
  callbacks.current = { onSourceChange, onValidityChange, onDocumentChange };
  const restoredDocument = useRef(initialDocument);

  const pickInitialSelection = (doc: HCLDocument): NodePath => {
    const jobIdx = doc.nodes.findIndex((n) => n.kind === 'block' && n.name === 'job');
    if (jobIdx < 0) return [];
    return [jobIdx];
  };

  const renderLatest = async (doc: HCLDocument): Promise<BuilderResult> => {
    const request = ++requestRef.current;
    setRendering(true);
    callbacks.current.onValidityChange(false);
    try {
      const result = await renderHCLTree(clusterId, doc);
      if (mountedRef.current && request === requestRef.current) {
        if (emittedSourcesRef.current.size > 16) emittedSourcesRef.current.clear();
        emittedSourcesRef.current.add(result.hcl);
        setLiveHcl(result.hcl);
        callbacks.current.onSourceChange(result.hcl);
        callbacks.current.onValidityChange(result.valid);
        setDiagnostics(result.diagnostics || []);
        setError('');
      }
      return result;
    } catch (ex: any) {
      if (mountedRef.current && request === requestRef.current) setError(ex.message || tr('生成 HCL 失败', 'Failed to render HCL'));
      throw ex;
    } finally {
      if (mountedRef.current && request === requestRef.current) setRendering(false);
    }
  };

  useImperativeHandle(ref, () => ({
    flush: async () => {
      while (mountedRef.current && docRef.current) {
        const current = docRef.current;
        const result = await renderLatest(current);
        if (mountedRef.current && current === docRef.current) return result;
      }
      return { hcl: sourceRef.current, valid: false, diagnostics };
    },
  }));

  const refreshBuilderOptions = async () => {
    try {
      const res = await getBuilderOptions(clusterId);
      setOptions(res.options || { namespaces: [], node_pools: [], datacenters: [], drivers: [], host_volumes: {}, host_networks: {} });
      const roles = res.vault_roles || [];
      setVaultRoles(roles);
      setVaultIntegrations(res.vault_integrations || []);
      if (roles.length > 0) {
        const first = roles[0];
        const firstPath = (first.secret_paths || [])[0] || 'secret/apps/demo';
        setVaultHelper((prev) => (prev.role ? prev : { ...prev, role: first.role, secretPath: firstPath }));
      }
    } catch {
      // Non-blocking
    }
  };

  // Load cluster builder options once per clusterId
  useEffect(() => {
    let active = true;
    void getBuilderOptions(clusterId)
      .then((res) => {
        if (!active) return;
        setOptions(res.options || { namespaces: [], node_pools: [], datacenters: [], drivers: [], host_volumes: {}, host_networks: {} });
        const roles = res.vault_roles || [];
        setVaultRoles(roles);
        setVaultIntegrations(res.vault_integrations || []);
        if (roles.length > 0) {
          const first = roles[0];
          const firstPath = (first.secret_paths || [])[0] || 'secret/apps/demo';
          setVaultHelper((prev) => (prev.role ? prev : { ...prev, role: first.role, secretPath: firstPath }));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [clusterId]);

  // Parse HCL into AST on mount, cluster change, or external source change (e.g. picking a starter template)
  useEffect(() => {
    const sameCluster = lastClusterRef.current === clusterId;
    if (sameCluster && docRef.current && emittedSourcesRef.current.has(source)) {
      return;
    }
    lastClusterRef.current = clusterId;
    // 刷新后优先恢复表单的最新结构，包括尚未完成 HCL 渲染的输入。
    const savedDocument = restoredDocument.current;
    mountedRef.current = true;
    let active = true;
    docRef.current = null;
    emittedSourcesRef.current.clear();
    emittedSourcesRef.current.add(source);
    setDocument(null);
    setLiveHcl(source);
    setUndo([]);
    setRedo([]);
    setGroupSection('base');
    setTaskSection('base');
    setQuickAdd(null);
    setError('');
    callbacks.current.onValidityChange(false);
    void parseHCLTree(clusterId, source)
      .then((res) => {
        if (!active) return;
        const nextDocument = savedDocument || res.document;
        restoredDocument.current = undefined;
        docRef.current = nextDocument;
        callbacks.current.onDocumentChange?.(nextDocument);
        setRendering(true);
        setDocument(nextDocument);
        setSchema(res.schema);
        setSelected(pickInitialSelection(nextDocument));
      })
      .catch((ex) => {
        if (active) setError(ex.message || tr('HCL 无法载入，请返回原生编辑器修正语法', 'Failed to parse HCL; fix syntax in Native HCL editor'));
      });
    return () => {
      active = false;
      requestRef.current++;
    };
  }, [clusterId, source]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!document) return;
    const timer = window.setTimeout(() => {
      void renderLatest(document).catch(() => {});
    }, 300);
    return () => window.clearTimeout(timer);
  }, [document, clusterId]);

  useEffect(() => {
    setAdding('');
    setFilter('');
    setCustomName('');
    setCustomKind('attribute');
    setShowVaultWizardInline(false);
  }, [JSON.stringify(selected)]);

  const commit = (next: HCLDocument, path = selected) => {
    const previous = docRef.current;
    if (readOnly || !previous || previous === next) return;
    requestRef.current++;
    callbacks.current.onValidityChange(false);
    setRendering(true);
    setUndo((history) => [...history.slice(-29), previous]);
    setRedo([]);
    docRef.current = next;
    callbacks.current.onDocumentChange?.(next);
    setDocument(next);
    setSelected(path);
  };

  const navigateHistory = (back: boolean) => {
    const history = back ? undo : redo;
    const previous = docRef.current;
    if (!history.length || !previous || readOnly) return;
    const next = history[history.length - 1];
    if (back) {
      setUndo(history.slice(0, -1));
      setRedo((items) => [...items, previous]);
    } else {
      setRedo(history.slice(0, -1));
      setUndo((items) => [...items, previous]);
    }
    requestRef.current++;
    callbacks.current.onValidityChange(false);
    setRendering(true);
    const currentNode = nodeAt(previous, selected);
    const restoredNode = nodeAt(next, selected);
    docRef.current = next;
    callbacks.current.onDocumentChange?.(next);
    setDocument(next);
    const sameNode = currentNode && restoredNode && currentNode.name === restoredNode.name
      && JSON.stringify(currentNode.labels) === JSON.stringify(restoredNode.labels);
    setSelected(sameNode ? selected : pickInitialSelection(next));
  };

  // Resolve current selection context for Form mode vs Tree mode
  const jobPath = useMemo(() => (document ? findJobPath(document) : null), [document]);
  const variables = useMemo(() => (document ? listTopLevelVariables(document) : []), [document]);
  const groups = useMemo(
    () => (document && jobPath ? listChildBlocks(document, jobPath, 'group') : []),
    [document, jobPath],
  );


  return {
    document,
    setDocument,
    schema,
    setSchema,
    viewMode,
    setViewMode,
    showPreview,
    setShowPreview,
    widePreview,
    setWidePreview,
    groupSection,
    setGroupSection,
    taskSection,
    setTaskSection,
    quickAdd,
    setQuickAdd,
    selected,
    setSelected,
    collapsed,
    setCollapsed,
    diagnostics,
    setDiagnostics,
    error,
    setError,
    rendering,
    setRendering,
    liveHcl,
    setLiveHcl,
    filter,
    setFilter,
    adding,
    setAdding,
    customName,
    setCustomName,
    customKind,
    setCustomKind,
    customDcInput,
    setCustomDcInput,
    showDockerAdv,
    setShowDockerAdv,
    showVaultWizardInline,
    setShowVaultWizardInline,
    undo,
    setUndo,
    redo,
    setRedo,
    options,
    setOptions,
    vaultRoles,
    setVaultRoles,
    vaultIntegrations,
    setVaultIntegrations,
    createHostVol,
    setCreateHostVol,
    traefikTagDraft,
    setTraefikTagDraft,
    vaultHelper,
    setVaultHelper,
    toast,
    askConfirm,
    updateHostVolumes,
    builderId,
    sourceRef,
    emittedSourcesRef,
    lastClusterRef,
    docRef,
    formPanelRef,
    treePanelRef,
    vaultRoleInputRef,
    requestRef,
    mountedRef,
    callbacks,
    restoredDocument,
    pickInitialSelection,
    renderLatest,
    refreshBuilderOptions,
    commit,
    navigateHistory,
    jobPath,
    variables,
    groups,
    clusterId,
    source,
    initialDocument,
    onDocumentChange,
    readOnly,
    onSourceChange,
    onValidityChange,
    locale,
    isEn,
    tr,
  };
}

export type BuilderState = ReturnType<typeof useVisualJobBuilder>;
