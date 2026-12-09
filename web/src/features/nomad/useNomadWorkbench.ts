import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { openSSE } from '../../lib/api';
import { getNomadView, listNamespaces, nomadWatchPath } from '../../api/nomad.ts';
import { useAuth } from '../../lib/auth';
import { useI18n } from '../../lib/i18n';
import { useToast } from '../../components/Toast';
import { useConfirm } from '../../components/ConfirmDialog';

export const VALID_SUB_TABS = new Set(['clients', 'servers', 'topology', 'storage', 'variables', 'evaluations']);
export const NAMESPACE_SCOPED_TABS = new Set(['storage', 'variables', 'evaluations']);

export interface NomadWorkbenchProps {
  clusterId: string;
  initialNamespace?: string;
  initialSubTab?: string;
}

/**
 * State of the Nomad workbench: the selected sub-view, its data (clients,
 * servers, topology, storage, variables, evaluations), search and the
 * variable editor.
 */
export function useNomadWorkbench(props: NomadWorkbenchProps) {
  const { clusterId, initialNamespace, initialSubTab } = props;
  const { isAdmin } = useAuth();
  const { tr } = useI18n();
  const navigate = useNavigate();
  const toast = useToast();
  const askConfirm = useConfirm();

  const [subTab, setSubTab] = useState(() =>
    initialSubTab && VALID_SUB_TABS.has(initialSubTab) ? initialSubTab : 'clients',
  );
  const [namespace, setNamespace] = useState(initialNamespace || 'default');
  const [namespaces, setNamespaces] = useState<any[]>([]);
  const [searchQ, setSearchQ] = useState('');
  const [searchRes, setSearchRes] = useState<any>(null);

  const [clients, setClients] = useState<any[]>([]);
  const [clientDetailId, setClientDetailId] = useState('');
  const [servers, setServers] = useState<any[]>([]);
  const [topology, setTopology] = useState<any>(null);
  const [volumes, setVolumes] = useState<any[]>([]);
  const [plugins, setPlugins] = useState<any[]>([]);
  const [variables, setVariables] = useState<any[]>([]);
  const [varEdit, setVarEdit] = useState<{ namespace: string; path: string; items: string; modifyIndex?: number } | null>(null);
  const [evaluations, setEvaluations] = useState<any[]>([]);
  const [err, setErr] = useState('');

  const loadNamespaces = useCallback(async () => {
    try {
      const res = await listNamespaces(clusterId);
      setNamespaces(res.namespaces || []);
    } catch {
      // Cluster might not be initialized yet.
    }
  }, [clusterId]);

  const loadInfraViews = useCallback(
    async (view: string) => {
      setErr('');
      try {
        if (view === 'clients') {
          const res = await getNomadView(clusterId, 'clients');
          setClients(res.clients || []);
        } else if (view === 'servers') {
          const res = await getNomadView(clusterId, 'servers');
          setServers(res.servers || res || []);
        } else if (view === 'topology') {
          const res = await getNomadView(clusterId, 'topology');
          setTopology(res.topology || res);
        } else if (view === 'storage') {
          const [vRes, pRes] = await Promise.all([
            getNomadView(clusterId, 'volumes'),
            getNomadView(clusterId, 'plugins'),
          ]);
          setVolumes(vRes.csi || []);
          setPlugins(pRes.plugins || []);
        } else if (view === 'variables') {
          const res = await getNomadView(clusterId, 'variables');
          setVariables(res.variables || []);
        } else if (view === 'evaluations') {
          const res = await getNomadView(clusterId, 'evaluations');
          setEvaluations(res.evaluations || []);
        }
      } catch (ex: any) {
        setErr(ex?.message || tr('加载视图失败', 'Failed to load view'));
      }
    },
    [clusterId, tr],
  );

  useEffect(() => {
    void loadNamespaces();
  }, [loadNamespaces]);

  useEffect(() => {
    if (initialSubTab && VALID_SUB_TABS.has(initialSubTab)) {
      setSubTab(initialSubTab);
    }
  }, [initialSubTab]);

  useEffect(() => {
    void loadInfraViews(subTab);
  }, [subTab, loadInfraViews]);

  useEffect(() => {
    const stop = openSSE(nomadWatchPath(clusterId, ['evaluations', 'nodes']), {
      onEvent: (ev) => {
        if (ev === 'change' || ev === 'watch' || ev === 'update') {
          if (subTab === 'clients' || subTab === 'evaluations' || subTab === 'topology') {
            void loadInfraViews(subTab);
          }
        }
      },
    });
    return stop;
  }, [clusterId, subTab, loadInfraViews]);

  const openJobRuntime = (jobId: string, jobNs?: string) => {
    const ns = jobNs || (namespace === '*' ? 'default' : namespace) || 'default';
    navigate(`/jobs?cluster_id=${encodeURIComponent(clusterId)}&namespace=${encodeURIComponent(ns)}&job=${encodeURIComponent(jobId)}&tab=runtime`);
  };

  const filteredVolumes = namespace === '*'
    ? volumes
    : volumes.filter((v) => (v.Namespace || v.namespace || 'default') === namespace);
  const filteredVariables = namespace === '*'
    ? variables
    : variables.filter((v) => (v.namespace || 'default') === namespace);
  const filteredEvaluations = namespace === '*'
    ? evaluations
    : evaluations.filter((ev) => (ev.Namespace || 'default') === namespace);


  return {
    subTab,
    setSubTab,
    namespace,
    setNamespace,
    namespaces,
    setNamespaces,
    searchQ,
    setSearchQ,
    searchRes,
    setSearchRes,
    clients,
    setClients,
    clientDetailId,
    setClientDetailId,
    servers,
    setServers,
    topology,
    setTopology,
    volumes,
    setVolumes,
    plugins,
    setPlugins,
    variables,
    setVariables,
    varEdit,
    setVarEdit,
    evaluations,
    setEvaluations,
    err,
    setErr,
    navigate,
    toast,
    askConfirm,
    loadNamespaces,
    loadInfraViews,
    openJobRuntime,
    filteredVolumes,
    filteredVariables,
    filteredEvaluations,
    clusterId,
    initialNamespace,
    initialSubTab,
    isAdmin,
    tr,
  };
}

export type NomadWorkbenchState = ReturnType<typeof useNomadWorkbench>;
