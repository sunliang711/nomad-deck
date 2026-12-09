import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import * as nodesApi from '../../api/nodes.ts';
import { generateSSHKey, importSSHKey, listSSHKeys } from '../../api/sshKeys.ts';
import { useAuth } from '../../lib/auth';
import { copyText as copyToClipboard } from '../../lib/clipboard';
import { useI18n } from '../../lib/i18n';
import { dockerHostPath } from '../docker/navigation';
import { infraHostPath, infraListPath } from './navigation';
import type { InfraHostTab, InfraTab } from './navigation';
import { resolveTabParam } from '../../lib/selectionMemory';
import { useToast } from '../../components/Toast';
import { useConfirm } from '../../components/ConfirmDialog';
import { useHostTerminals } from '../../lib/hostTerminals';
import { hostTerminalAddress } from '../../lib/hostTerminalState';

/**
 * State of the infrastructure page: host and SSH key lists, the host detail
 * profile, host and key modals, probing, key push, machine-id reset and
 * metrics collection.
 */
export function useInfraPage(nodeId: string) {
  const { isAdmin } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { locale, isEn, tr } = useI18n();
  const toast = useToast();
  const askConfirm = useConfirm();

  const topTab: InfraTab = resolveTabParam(searchParams, ['nodes', 'keys'] as const, 'nodes');
  const hostTab: InfraHostTab = resolveTabParam(searchParams, ['overview', 'preflight', 'identity', 'proxy', 'firewall'] as const, 'overview');

  const [keys, setKeys] = useState<any[]>([]);
  const [nodes, setNodes] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [nodeModalErr, setNodeModalErr] = useState('');
  const [pushModalErr, setPushModalErr] = useState('');
  const [metricsBusy, setMetricsBusy] = useState(false);
  const [formBusy, setFormBusy] = useState(false);

  // Key modals
  const [showGenKey, setShowGenKey] = useState(false);
  const [showImportKey, setShowImportKey] = useState(false);
  const [keyName, setKeyName] = useState('');
  const [privPEM, setPrivPEM] = useState('');

  // Node modals
  const [showNodeModal, setShowNodeModal] = useState(false);
  const [editingNode, setEditingNode] = useState<any>(null);
  const [nodeForm, setNodeForm] = useState({
    name: '',
    host: '',
    ssh_port: 22,
    ssh_user: 'root',
    ssh_key_id: '',
    use_sudo: true,
    notes: '',
  });
  const [oneTimePassword, setOneTimePassword] = useState('');
  const [showBatchAdd, setShowBatchAdd] = useState(false);
  const [pushNode, setPushNode] = useState<any>(null);
  const [pushPassword, setPushPassword] = useState('');
  const [pushAndTest, setPushAndTest] = useState(true);
  const [pwResetNode, setPwResetNode] = useState<any>(null);
  const { openHostTerminal } = useHostTerminals();

  // Host detail state (for /infra/hosts/:nodeId)
  const [detailNode, setDetailNode] = useState<any>(null);
  const [detailProbe, setDetailProbe] = useState<any>(null);
  const [detailWarnings, setDetailWarnings] = useState<string[]>([]);
  const [detailClonePeers, setDetailClonePeers] = useState<string[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailErr, setDetailErr] = useState('');
  const [detailNotFound, setDetailNotFound] = useState(false);
  const [detailTesting, setDetailTesting] = useState(false);
  const [resettingMidId, setResettingMidId] = useState<string | null>(null);
  const [openMenu, setOpenMenu] = useState<{ id: string; top: number; right: number } | null>(null);
  const [saveAndTest, setSaveAndTest] = useState(true);
  const activeNodeRef = useRef(nodeId);
  activeNodeRef.current = nodeId;

  const selectedHost = useMemo(() => {
    if (!nodeId || detailNotFound) return null;
    return detailNode || nodes.find((n) => n.id === nodeId) || null;
  }, [detailNode, detailNotFound, nodeId, nodes]);

  const switchTopTab = (next: InfraTab) => {
    navigate(infraListPath(next));
  };

  const switchHostTab = (next: InfraHostTab) => {
    if (nodeId) navigate(infraHostPath(nodeId, next));
  };

  const loadNodeDetail = useCallback(async (targetId: string) => {
    if (!targetId) return;
    setDetailLoading(true);
    setDetailErr('');
    setDetailNotFound(false);
    try {
      const res = await nodesApi.getNode(targetId);
      if (activeNodeRef.current !== targetId) return;
      if (res.node) setDetailNode(res.node);
      setDetailProbe(res.probe || null);
      setDetailWarnings(Array.isArray(res.warnings) ? res.warnings : []);
      setDetailClonePeers(Array.isArray(res.clone_peers) ? res.clone_peers : []);
    } catch (ex: any) {
      if (activeNodeRef.current !== targetId) return;
      if (ex?.status === 404) {
        setDetailNode(null);
        setDetailNotFound(true);
      }
      setDetailErr(ex?.message || tr('加载主机详情失败', 'Failed to load host details'));
    } finally {
      if (activeNodeRef.current === targetId) setDetailLoading(false);
    }
  }, [tr]);

  const load = useCallback(async () => {
    setErr('');
    try {
      const [kRes, nRes] = await Promise.all([
        listSSHKeys(),
        nodesApi.listNodes(),
        nodeId ? loadNodeDetail(nodeId) : Promise.resolve(),
      ]);
      setKeys(kRes.ssh_keys || []);
      setNodes(nRes.nodes || []);
    } catch (ex: any) {
      setErr(ex?.message || tr('加载基础设施信息失败', 'Failed to load infrastructure data'));
    } finally {
      setLoading(false);
    }
  }, [loadNodeDetail, nodeId, tr]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!openMenu) return;
    const close = () => setOpenMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('click', close);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [openMenu]);

  const generateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormBusy(true);
    setErr('');
    try {
      await generateSSHKey(keyName.trim());
      setKeyName('');
      setShowGenKey(false);
      await load();
    } catch (ex: any) {
      setErr(ex?.message || tr('生成密钥失败', 'Failed to generate key'));
    } finally {
      setFormBusy(false);
    }
  };

  const importKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!privPEM) {
      setErr(tr('请输入私钥原文', 'Enter the private key'));
      return;
    }
    setFormBusy(true);
    setErr('');
    try {
      await importSSHKey({ name: keyName.trim(), private_key: privPEM });
      setKeyName('');
      setPrivPEM('');
      setShowImportKey(false);
      await load();
    } catch (ex: any) {
      setErr(ex?.message || tr('导入密钥失败', 'Failed to import key'));
    } finally {
      setFormBusy(false);
    }
  };

  const openAddNode = () => {
    setErr('');
    setNodeModalErr('');
    if (keys.length === 0) {
      navigate(infraListPath('keys'));
      toast.info(tr('请先生成或导入 SSH 密钥，再添加主机', 'Generate or import an SSH key before adding hosts'));
      return;
    }
    setEditingNode(null);
    const defKey = keys.find((k) => k.is_default)?.id || keys[0]?.id || '';
    setNodeForm({
      name: '',
      host: '',
      ssh_port: 22,
      ssh_user: 'root',
      ssh_key_id: defKey,
      use_sudo: true,
      notes: '',
    });
    setOneTimePassword('');
    setSaveAndTest(true);
    setShowNodeModal(true);
  };

  const openEditNode = (n: any) => {
    setErr('');
    setNodeModalErr('');
    setEditingNode(n);
    setNodeForm({
      name: n.name,
      host: n.host,
      ssh_port: n.ssh_port || 22,
      ssh_user: n.ssh_user || 'root',
      ssh_key_id: n.ssh_key_id || '',
      use_sudo: Boolean(n.use_sudo),
      notes: n.notes || '',
    });
    setOneTimePassword('');
    setSaveAndTest(true);
    setShowNodeModal(true);
  };

  const closeNodeModal = () => {
    setShowNodeModal(false);
    setOneTimePassword('');
    setNodeModalErr('');
  };

  const openPushModal = (n: any) => {
    setErr('');
    setPushModalErr('');
    setPushPassword('');
    setPushAndTest(true);
    setPushNode(n);
  };

  const closePushModal = () => {
    setPushNode(null);
    setPushPassword('');
    setPushModalErr('');
  };

  const notifyProbeResult = (node: any, warnings: string[], options?: { prefix?: string }) => {
    const list = Array.isArray(warnings) ? warnings : [];
    const name = node?.name || '';
    const viewAction = node?.id
      ? {
          label: tr('查看详情', 'View Details'),
          onClick: () => {
            navigate(infraHostPath(node.id, list.length > 0 ? 'preflight' : 'overview'));
          },
        }
      : undefined;

    if (list.length === 0) {
      const title = options?.prefix
        ? tr(`${options.prefix}，所有环境预检均通过`, `${options.prefix}, all preflight checks passed`)
        : tr(`主机 ${name} 连接成功，所有环境预检均通过`, `Host ${name} connected, all preflight checks passed`);
      toast.success(title, {
        position: 'top-right',
        durationMs: 4500,
        action: viewAction,
      });
      return;
    }

    const preview = list.slice(0, 3);
    if (list.length > 3) {
      preview.push(tr(`另有 ${list.length - 3} 项提醒，点击「查看详情」查看完整列表`, `${list.length - 3} more warnings — click "View Details" to inspect all`));
    }
    const title = options?.prefix
      ? tr(`${options.prefix}（发现 ${list.length} 项环境提醒）`, `${options.prefix} (${list.length} preflight warnings)`)
      : tr(`主机 ${name} 连接成功，发现 ${list.length} 项环境提醒`, `Host ${name} connected with ${list.length} preflight warnings`);
    toast.info(title, {
      position: 'top-right',
      durationMs: 8000,
      details: preview,
      action: viewAction,
    });
  };

  const resetNodeMachineID = async (node: any, clonePeers?: string[]) => {
    if (!node?.id) return;
    if (node.is_control_plane_host) {
      toast.error(tr('当前主机与 NomadDeck 控制面同机，不支持通过页面重置 /etc/machine-id', 'Cannot reset /etc/machine-id from UI on the control-plane host'), { position: 'top-right' });
      return;
    }
    const peers = Array.isArray(clonePeers) ? clonePeers : [];
    const msg =
      peers.length > 0
        ? tr(
            `检测到主机「${node.name}」与「${peers.join('、')}」共用相同的 /etc/machine-id（疑似克隆虚拟机）。\n\n是否立即通过 SSH 在目标主机上重新生成新的 /etc/machine-id 并重新探测？\n（提示：可能影响基于 machine-id 的 DHCP 租约与 journald 日志目录）`,
            `Host "${node.name}" shares the same /etc/machine-id as "${peers.join(', ')}" (likely cloned VMs).\n\nRegenerate /etc/machine-id over SSH and re-probe now?\n(Note: this may affect machine-id based DHCP leases and journald directories.)`,
          )
        : tr(
            `确定要在主机「${node.name}」(${node.host}) 上重新生成 /etc/machine-id 并重新探测吗？\n（提示：可能影响基于 machine-id 的 DHCP 租约与 journald 日志目录，建议在加入集群前操作）`,
            `Regenerate /etc/machine-id on host "${node.name}" (${node.host}) and re-probe?\n(Note: this may affect machine-id based DHCP leases and journald directories.)`,
          );
    const ok = await askConfirm(msg, {
      title: tr('重新生成节点 ID', 'Regenerate Node Machine ID'),
      confirmText: tr('立即重新生成', 'Regenerate'),
    });
    if (!ok) return;

    setResettingMidId(node.id);
    if (nodeId === node.id) setDetailTesting(true);
    try {
      const res = await nodesApi.resetNodeMachineID(node.id);
      const updated = res.node || node;
      const warnings = Array.isArray(res.warnings) ? res.warnings : [];
      const nextPeers = Array.isArray(res.clone_peers) ? res.clone_peers : [];
      setNodes((prev) => prev.map((x) => (x.id === node.id ? updated : x)));
      if (activeNodeRef.current === node.id) {
        setDetailNode(updated);
        setDetailProbe(res.probe || null);
        setDetailWarnings(warnings);
        setDetailClonePeers(nextPeers);
      }
      notifyProbeResult(updated, warnings, {
        prefix: tr(`已为主机 ${updated.name} 重新生成节点 ID 并完成探测`, `Regenerated machine-id and re-probed host ${updated.name}`),
      });
      await load();
    } catch (ex: any) {
      toast.error(ex?.message || tr(`重新生成 ${node.name} 节点 ID 失败`, `Failed to regenerate machine-id for ${node.name}`), {
        position: 'top-right',
        durationMs: 6000,
      });
    } finally {
      setResettingMidId(null);
      setDetailTesting(false);
    }
  };

  const saveNode = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormBusy(true);
    setNodeModalErr('');
    try {
      const nodePayload: nodesApi.NodeInput = {
        name: nodeForm.name,
        host: nodeForm.host,
        ssh_port: nodeForm.ssh_port,
        ssh_user: nodeForm.ssh_user,
        ssh_key_id: nodeForm.ssh_key_id,
        use_sudo: nodeForm.use_sudo,
        notes: nodeForm.notes,
      };
      let savedNode: any = editingNode;
      if (editingNode) {
        const res = await nodesApi.updateNode(editingNode.id, nodePayload);
        savedNode = res.node || editingNode;
      } else {
        const res = await nodesApi.createNode(nodePayload);
        savedNode = res.node;
        if (savedNode) {
          setEditingNode(savedNode);
        }
      }

      let pushed = false;
      if (oneTimePassword !== '' && savedNode?.id) {
        try {
          await nodesApi.pushNodeKey(savedNode.id, oneTimePassword);
          setOneTimePassword('');
          pushed = true;
        } catch (pushEx: any) {
          await load();
          setNodeModalErr(
            tr(
              `主机「${savedNode.name || nodeForm.name}」已保存，但${pushEx?.message || '推送公钥失败'}。请核对一次性密码重试，或留空密码改用手动配置公钥。`,
              `Host "${savedNode.name || nodeForm.name}" saved, but key push failed: ${pushEx?.message || 'unknown error'}. Check the one-time password or authorize manually.`,
            ),
          );
          return;
        }
      }

      closeNodeModal();

      let detectedClonePeers: string[] = [];
      let detectedCloneNode: any = null;
      if (saveAndTest && savedNode?.id) {
        try {
          const testRes = await nodesApi.testNode(savedNode.id);
          const testedNode = testRes.node || savedNode;
          const warnings = testRes.warnings || [];
          const clonePeers: string[] = Array.isArray(testRes.clone_peers) ? testRes.clone_peers : [];
          notifyProbeResult(testedNode, warnings, {
            prefix: pushed
              ? tr(`主机 ${testedNode.name || nodeForm.name} 已保存、推送公钥并连接成功`, `Host ${testedNode.name || nodeForm.name} saved, key pushed, and connected`)
              : tr(`主机 ${testedNode.name || nodeForm.name} 已保存并连接成功`, `Host ${testedNode.name || nodeForm.name} saved and connected`),
          });
          if (clonePeers.length > 0 && !testedNode.is_control_plane_host && isAdmin) {
            detectedClonePeers = clonePeers;
            detectedCloneNode = testedNode;
          }
        } catch (testEx: any) {
          toast.info(
            pushed
              ? tr(`主机已保存并完成公钥推送，但探测未通过：${testEx?.message || '请检查主机网络或 SSH 配置'}`, `Host saved and key pushed, but probe failed: ${testEx?.message || 'check network or SSH config'}`)
              : tr(`主机已保存，暂未连通：${testEx?.message || '请手动配置公钥或点击「推送公钥」后再测试连接'}`, `Host saved but unreachable yet: ${testEx?.message || 'authorize key manually or push key and retry'}`),
            { position: 'top-right', durationMs: 6000 },
          );
        }
      } else {
        toast.success(
          pushed
            ? tr(`主机 ${savedNode?.name || nodeForm.name} 已保存并推送公钥`, `Host ${savedNode?.name || nodeForm.name} saved and key pushed`)
            : tr(`主机 ${savedNode?.name || nodeForm.name} 已保存`, `Host ${savedNode?.name || nodeForm.name} saved`),
          { position: 'top-right' },
        );
      }
      await load();
      if (detectedCloneNode && detectedClonePeers.length > 0) {
        void resetNodeMachineID(detectedCloneNode, detectedClonePeers);
      }
    } catch (ex: any) {
      setNodeModalErr(ex?.message || tr('保存主机失败', 'Failed to save host'));
    } finally {
      setFormBusy(false);
    }
  };

  const testNode = async (n: any) => {
    setErr('');
    if (nodeId === n.id) setDetailTesting(true);
    try {
      const res = await nodesApi.testNode(n.id);
      const testedNode = res.node || n;
      const warnings = res.warnings || [];
      const clonePeers: string[] = Array.isArray(res.clone_peers) ? res.clone_peers : [];
      notifyProbeResult(testedNode, warnings);
      if (activeNodeRef.current === n.id) {
        setDetailNode(testedNode);
        setDetailProbe(res.probe || null);
        setDetailWarnings(warnings);
        setDetailClonePeers(clonePeers);
      }
      await load();
      if (clonePeers.length > 0 && !testedNode.is_control_plane_host && isAdmin) {
        void resetNodeMachineID(testedNode, clonePeers);
      }
    } catch (ex: any) {
      toast.error(tr(`探测主机 ${n.name} 失败：${ex?.message || '连接异常'}`, `Probe host ${n.name} failed: ${ex?.message || 'connection error'}`), {
        position: 'top-right',
        durationMs: 6000,
      });
      await load();
    } finally {
      setDetailTesting(false);
    }
  };

  const doPushKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pushNode) return;
    const targetNode = pushNode;
    setFormBusy(true);
    setPushModalErr('');
    try {
      await nodesApi.pushNodeKey(targetNode.id, pushPassword);
      closePushModal();
      let detectedClonePeers: string[] = [];
      let detectedCloneNode: any = null;
      if (pushAndTest) {
        try {
          const testRes = await nodesApi.testNode(targetNode.id);
          const testedNode = testRes.node || targetNode;
          const warnings = testRes.warnings || [];
          const clonePeers: string[] = Array.isArray(testRes.clone_peers) ? testRes.clone_peers : [];
          notifyProbeResult(testedNode, warnings, {
            prefix: tr(`已向 ${testedNode.name} 推送公钥并连接成功`, `Key pushed to ${testedNode.name} and connected`),
          });
          if (clonePeers.length > 0 && !testedNode.is_control_plane_host && isAdmin) {
            detectedClonePeers = clonePeers;
            detectedCloneNode = testedNode;
          }
        } catch (testEx: any) {
          toast.info(
            tr(`已成功推送公钥到主机 ${targetNode.name}，但探测未通过：${testEx?.message || '请稍后重试测试连接'}`, `Key pushed to ${targetNode.name}, but probe failed: ${testEx?.message || 'retry later'}`),
            { position: 'top-right', durationMs: 6000 },
          );
        }
      } else {
        toast.success(tr(`已成功推送公钥到主机 ${targetNode.name}`, `Key pushed to host ${targetNode.name}`), { position: 'top-right' });
      }
      await load();
      if (detectedCloneNode && detectedClonePeers.length > 0) {
        void resetNodeMachineID(detectedCloneNode, detectedClonePeers);
      }
    } catch (ex: any) {
      setPushModalErr(ex?.message || tr('推送公钥失败', 'Failed to push public key'));
    } finally {
      setFormBusy(false);
    }
  };

  const openDocker = (n: any) => {
    navigate(dockerHostPath(n.id, 'config'));
  };

  const openTerminalFor = (n: any) => {
    openHostTerminal({ id: n.id, name: n.name, address: hostTerminalAddress(n) });
  };

  const handleDeleteNode = async (n: any, options?: { redirectToList?: boolean }) => {
    if (
      !(await askConfirm(tr(`确定要删除主机「${n.name}」(${n.host}) 吗？`, `Delete host "${n.name}" (${n.host})?`), {
        title: tr('删除主机节点', 'Delete Host'),
        confirmText: tr('确认删除', 'Delete'),
        danger: true,
      }))
    ) {
      return;
    }
    try {
      await nodesApi.deleteNode(n.id);
      toast.success(tr(`已删除主机 ${n.name}`, `Deleted host ${n.name}`));
      if (options?.redirectToList || nodeId === n.id) {
        navigate(infraListPath('nodes'), { replace: true });
      } else {
        await load();
      }
    } catch (ex: any) {
      toast.error(ex?.message || tr('删除主机失败', 'Failed to delete host'));
    }
  };

  const copyText = (text: string, msg: string) => {
    void copyToClipboard(text)
      .then(() => toast.success(msg, { recordHistory: false }))
      .catch((ex) => toast.error(ex?.message || tr('复制失败', 'Copy failed')));
  };

  const refreshAllMetrics = async () => {
    setMetricsBusy(true);
    setErr('');
    try {
      const res = await nodesApi.refreshAllNodeMetrics();
      if (Array.isArray(res.nodes)) setNodes(res.nodes);
      toast.success(tr(`主机实时负载采集完成：成功 ${res.ok ?? 0}，失败 ${res.failed ?? 0}`, `Host metrics refreshed: ${res.ok ?? 0} ok, ${res.failed ?? 0} failed`));
    } catch (ex: any) {
      setErr(ex?.message || tr('采集主机负载失败', 'Failed to refresh host metrics'));
    } finally {
      setMetricsBusy(false);
    }
  };

  const refreshNodeMetrics = async (node: any) => {
    setErr('');
    try {
      const res = await nodesApi.refreshNodeMetrics(node.id);
      if (res.node) {
        setNodes((prev) => prev.map((x) => (x.id === node.id ? res.node : x)));
        if (activeNodeRef.current === node.id) {
          setDetailNode(res.node);
        }
      }
      toast.success(tr(`已刷新 ${node.name} CPU/内存利用率`, `Refreshed CPU/memory utilization for ${node.name}`), { position: 'top-right' });
    } catch (ex: any) {
      toast.error(ex?.message || tr(`采集 ${node.name} 负载失败`, `Failed to fetch metrics for ${node.name}`), { position: 'top-right' });
    }
  };

  return {
    nodeId,
    isAdmin,
    navigate,
    searchParams,
    locale,
    isEn,
    tr,
    toast,
    askConfirm,
    topTab,
    hostTab,
    keys,
    setKeys,
    nodes,
    setNodes,
    loading,
    setLoading,
    err,
    setErr,
    nodeModalErr,
    setNodeModalErr,
    pushModalErr,
    setPushModalErr,
    metricsBusy,
    setMetricsBusy,
    formBusy,
    setFormBusy,
    showGenKey,
    setShowGenKey,
    showImportKey,
    setShowImportKey,
    keyName,
    setKeyName,
    privPEM,
    setPrivPEM,
    showNodeModal,
    setShowNodeModal,
    editingNode,
    setEditingNode,
    nodeForm,
    setNodeForm,
    oneTimePassword,
    setOneTimePassword,
    showBatchAdd,
    setShowBatchAdd,
    pushNode,
    setPushNode,
    pushPassword,
    setPushPassword,
    pushAndTest,
    setPushAndTest,
    pwResetNode,
    setPwResetNode,
    openHostTerminal,
    detailNode,
    setDetailNode,
    detailProbe,
    setDetailProbe,
    detailWarnings,
    setDetailWarnings,
    detailClonePeers,
    setDetailClonePeers,
    detailLoading,
    setDetailLoading,
    detailErr,
    setDetailErr,
    detailNotFound,
    setDetailNotFound,
    detailTesting,
    setDetailTesting,
    resettingMidId,
    setResettingMidId,
    openMenu,
    setOpenMenu,
    saveAndTest,
    setSaveAndTest,
    selectedHost,
    switchTopTab,
    switchHostTab,
    loadNodeDetail,
    load,
    generateKey,
    importKey,
    openAddNode,
    openEditNode,
    closeNodeModal,
    openPushModal,
    closePushModal,
    notifyProbeResult,
    resetNodeMachineID,
    saveNode,
    testNode,
    doPushKey,
    openDocker,
    openTerminalFor,
    handleDeleteNode,
    copyText,
    refreshAllMetrics,
    refreshNodeMetrics,
  };
}

export type InfraPageState = ReturnType<typeof useInfraPage>;
/** A managed host record as the page reads it. */
export type HostRecord = InfraPageState['nodes'][number];
