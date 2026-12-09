import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { inspectDocker, pruneDocker } from '../../api/docker.ts';
import type { Node } from '../../api/nodes.ts';
import { getOperation, streamOperation } from '../../api/operations.ts';
import { useConfirm } from '../../components/ConfirmDialog';
import { useToast } from '../../components/Toast';
import { isTaskActiveStatus } from '../../lib/actionLabels';
import { useI18n } from '../../lib/i18n';
import { useOpsDrawer } from '../../lib/opsDrawer';
import {
  imageTargetRef,
  isContainerSelectable,
  isDanglingImage,
  isImageCleanupSelectable,
  isVolumeSelectable,
  summarizeImages,
  summarizeSelectedImages,
  summarizeVolumes,
  type InspectImage,
  type InspectResult,
} from './inspect';
import type { CleanupPlan, CleanupResult, DiskDetails, DockerTab } from './types';

export interface VolumeExportTarget {
  name: string;
  mountpoint?: string;
  size?: string;
  runningContainers: string[];
}

export interface VolumeImportTarget {
  name: string;
  allowEditName: boolean;
  mountpoint?: string;
  nonEmpty: boolean;
  runningContainers: string[];
}

/**
 * Inspect & prune tab state of one host: the live inspection, the cleanup
 * selection, running cleanup and volume import tasks. The state lives with
 * the page so an inspection survives switching to another host tab and back.
 */
export function useHostInspect({ nodeId, tab, selectedHost }: { nodeId: string; tab: DockerTab; selectedHost: Node | null }) {
  const { tr } = useI18n();
  const { openTask, tasks, refreshTasks } = useOpsDrawer();
  const askConfirm = useConfirm();
  const toast = useToast();

  const [inspectData, setInspectData] = useState<InspectResult | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectErr, setInspectErr] = useState('');
  // 四类磁盘详情共用一个展开项，切换时保留各类资源的清理选择。
  const [diskDetail, setDiskDetail] = useState<DiskDetails | null>(null);
  const [pruneOpts, setPruneOpts] = useState({
    build_cache: false,
  });
  const [selectedImageRefs, setSelectedImageRefs] = useState<Set<string>>(() => new Set());
  const [imageFilter, setImageFilter] = useState<'all' | 'cleanable' | 'dangling'>('all');
  const [imageQuery, setImageQuery] = useState('');
  const [pruneBusy, setPruneBusy] = useState(false);
  const lastInspectNodeRef = useRef<string>('');
  const [selectedContainerIDs, setSelectedContainerIDs] = useState<Set<string>>(() => new Set());
  const [selectedVolumeNames, setSelectedVolumeNames] = useState<Set<string>>(() => new Set());
  const [pendingPrune, setPendingPrune] = useState<CleanupPlan | null>(null);
  const [pruneTask, setPruneTask] = useState<{ id: string; nodeId: string } | null>(null);
  const [lastCleanup, setLastCleanup] = useState<{ id: string; nodeId: string; status: string; results: CleanupResult[]; error?: string } | null>(null);
  const [exportVolumeTarget, setExportVolumeTarget] = useState<VolumeExportTarget | null>(null);
  const [importVolumeTarget, setImportVolumeTarget] = useState<VolumeImportTarget | null>(null);
  const [volumeImportTask, setVolumeImportTask] = useState<{ id: string; nodeId: string } | null>(null);
  const activeNodeRef = useRef(nodeId);
  activeNodeRef.current = nodeId;

  const runInspect = useCallback(
    async (targetNodeId: string) => {
      if (!targetNodeId) return;
      setInspectErr('');
      setInspectLoading(true);
      try {
        const res = await inspectDocker(targetNodeId);
        const next: InspectResult | null = res.inspect || null;
        const imgs = next?.images || [];
        const isSameNodeRefresh = lastInspectNodeRef.current === targetNodeId;
        if (activeNodeRef.current !== targetNodeId) return;

        lastInspectNodeRef.current = next?.node_id || targetNodeId;
        setInspectData(next);
        setSelectedImageRefs((cur) => {
          if (!isSameNodeRefresh) return new Set();
          const validRefs = new Set(imgs.map(imageTargetRef));
          return new Set(Array.from(cur).filter((ref) => validRefs.has(ref)));
        });
        setSelectedContainerIDs((cur) => new Set(isSameNodeRefresh
          ? (next?.containers || []).filter((c) => cur.has(c.id) && isContainerSelectable(c)).map((c) => c.id)
          : []));
        setSelectedVolumeNames((cur) => new Set(isSameNodeRefresh
          ? (next?.volumes || []).filter((v) => cur.has(v.name) && isVolumeSelectable(v)).map((v) => v.name)
          : []));
        if (!isSameNodeRefresh) {
          setDiskDetail(null);
          setImageFilter('all');
          setPruneOpts({ build_cache: false });
          setPendingPrune(null);
          setLastCleanup(null);
          setImageQuery('');
        }
      } catch (ex: any) {
        if (activeNodeRef.current !== targetNodeId) return;
        setInspectErr(ex?.message || tr('采集宿主机 Docker 运行时状态失败', 'Failed to inspect host Docker runtime'));
        setInspectData(null);
      } finally {
        if (activeNodeRef.current === targetNodeId) setInspectLoading(false);
      }
    },
    [tr],
  );

  // Auto-inspect when switching into inspect tab for an installed node
  useEffect(() => {
    if (tab !== 'inspect' || !selectedHost || !selectedHost.docker_mode || selectedHost.docker_mode === 'absent') return;
    if (inspectData?.node_id === nodeId) return;
    void runInspect(nodeId);
  }, [tab, nodeId, selectedHost, inspectData?.node_id, runInspect]);

  useEffect(() => {
    if (!volumeImportTask) return;
    let active = true;
    const { id: taskId, nodeId: targetNodeId } = volumeImportTask;
    const finish = () => {
      if (!active) return;
      setVolumeImportTask(null);
      if (activeNodeRef.current === targetNodeId) {
        void runInspect(targetNodeId);
      }
    };
    const stop = streamOperation(taskId, {
      onEvent: (ev, data) => {
        if (!active) return;
        if (ev === 'done' && data) {
          stop();
          finish();
        }
      },
    });
    const timer = window.setInterval(() => {
      void getOperation(taskId)
        .then((res) => {
          const st = res.operation?.status || '';
          if (st && !isTaskActiveStatus(st)) {
            window.clearInterval(timer);
            stop();
            finish();
          }
        })
        .catch(() => {});
    }, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
      stop();
    };
  }, [volumeImportTask, runInspect]);

  const runningVolumeContainers = useCallback(
    (volContainers?: string[]) => {
      if (!volContainers || volContainers.length === 0) return [];
      const runningNames = new Set(
        (inspectData?.containers || [])
          .filter((c) => {
            const st = String(c.state || '').toLowerCase();
            return st === 'running' || st === 'restarting' || st === 'paused';
          })
          .map((c) => c.name || c.id),
      );
      return volContainers.filter((name) => runningNames.has(name));
    },
    [inspectData?.containers],
  );

  const inspectImages = inspectData?.images || [];
  const inspectVolumes = inspectData?.volumes || [];

  const selectedContainers = useMemo(
    () => (inspectData?.containers || []).filter((c) => selectedContainerIDs.has(c.id) && isContainerSelectable(c)),
    [inspectData?.containers, selectedContainerIDs],
  );
  const selectedVolumes = useMemo(
    () => inspectVolumes.filter((v) => selectedVolumeNames.has(v.name) && isVolumeSelectable(v)),
    [inspectVolumes, selectedVolumeNames],
  );
  const cleanupLocked = pruneBusy || !!pruneTask || !!pendingPrune || inspectLoading || !!inspectData?.inspect_error;
  const imageSelectable = (img: InspectImage) => isImageCleanupSelectable(img, selectedContainers);

  // 取消容器选择后，同时取消依赖这些容器的镜像选择。
  useEffect(() => {
    const refs = new Set(inspectImages.filter((img) => isImageCleanupSelectable(img, selectedContainers)).map(imageTargetRef));
    setSelectedImageRefs((cur) => {
      const next = new Set([...cur].filter((ref) => refs.has(ref)));
      return next.size === cur.size ? cur : next;
    });
  }, [inspectData?.images, selectedContainers]);

  useEffect(() => {
    if (!pruneTask) return;
    const task = tasks.find((t) => t.id === pruneTask.id);
    if (!task || ['pending', 'running', 'scheduled'].includes(task.status)) return;
    setPruneTask(null);
    if (activeNodeRef.current === pruneTask.nodeId) {
      setSelectedImageRefs(new Set());
      setSelectedContainerIDs(new Set());
      setSelectedVolumeNames(new Set());
      setPruneOpts({ build_cache: false });
      void runInspect(pruneTask.nodeId);
      setLastCleanup({ ...pruneTask, status: task.status, results: [], error: task.error_message });
      void getOperation(pruneTask.id).then((res) => {
        if (activeNodeRef.current === pruneTask.nodeId) setLastCleanup({ ...pruneTask, status: task.status, results: (res.operation?.intent as { cleanup_results?: CleanupResult[] } | undefined)?.cleanup_results || [], error: res.operation?.error_message });
      }).catch(() => {});
    }
  }, [tasks, pruneTask, runInspect]);

  const allImagesSummary = useMemo(() => summarizeImages(inspectImages), [inspectImages]);
  const selectedImagesSummary = useMemo(
    () => summarizeSelectedImages(inspectImages, selectedImageRefs),
    [inspectImages, selectedImageRefs],
  );
  const danglingImages = useMemo(
    () => inspectImages.filter((img) => isDanglingImage(img) && isImageCleanupSelectable(img, selectedContainers)),
    [inspectImages, selectedContainers],
  );
  const cleanableImages = useMemo(
    () => inspectImages.filter((img) => isImageCleanupSelectable(img, selectedContainers)),
    [inspectImages, selectedContainers],
  );
  const volumeSummary = useMemo(() => summarizeVolumes(inspectVolumes), [inspectVolumes]);

  const dfBuildCacheRow = useMemo(
    () => (inspectData?.disk_usage || []).find((r) => r.type.toLowerCase() === 'build cache'),
    [inspectData?.disk_usage],
  );
  const dfLocalVolumesRow = useMemo(
    () => (inspectData?.disk_usage || []).find((r) => r.type.toLowerCase() === 'local volumes'),
    [inspectData?.disk_usage],
  );

  const visibleImages = useMemo(() => {
    const q = imageQuery.trim().toLowerCase();
    return inspectImages.filter((img) => {
      if (imageFilter === 'cleanable' && !isImageCleanupSelectable(img, selectedContainers)) return false;
      if (imageFilter === 'dangling' && !isDanglingImage(img)) return false;
      if (!q) return true;
      return (
        img.repository.toLowerCase().includes(q) ||
        img.tag.toLowerCase().includes(q) ||
        img.id.toLowerCase().includes(q)
      );
    });
  }, [inspectImages, imageFilter, imageQuery, selectedContainers]);

  const visibleSelectableRefs = useMemo(
    () =>
      visibleImages
        .filter((img) => isImageCleanupSelectable(img, selectedContainers))
        .map((img) => imageTargetRef(img))
        .filter(Boolean),
    [visibleImages, selectedContainers],
  );

  const allVisibleSelectableChecked =
    visibleSelectableRefs.length > 0 && visibleSelectableRefs.every((ref) => selectedImageRefs.has(ref));

  const toggleImageRef = (ref: string, checked: boolean) => {
    if (!ref) return;
    setSelectedImageRefs((prev) => {
      const next = new Set(prev);
      if (checked) next.add(ref);
      else next.delete(ref);
      return next;
    });
  };

  const toggleAllVisibleImages = (checked: boolean) => {
    setSelectedImageRefs((prev) => {
      const next = new Set(prev);
      for (const ref of visibleSelectableRefs) {
        if (checked) next.add(ref);
        else next.delete(ref);
      }
      return next;
    });
  };

  const clearSelection = () => {
    setSelectedImageRefs(new Set());
    setSelectedContainerIDs(new Set());
    setSelectedVolumeNames(new Set());
    setPruneOpts({ build_cache: false });
  };

  const submitPrune = async (plan: CleanupPlan, password?: string) => {
    if (activeNodeRef.current !== plan.nodeId) throw new Error(tr('宿主机已切换，请重新选择资源', 'Host changed; select resources again'));
    setPruneBusy(true);
    try {
      const res = await pruneDocker(plan.nodeId, {
        images: plan.images,
        containers: plan.containers,
        volumes: plan.volumes,
        build_cache: plan.buildCache,
        ...(plan.volumes.length > 0 ? { current_password: password } : {}),
      });
      if (res?.task?.id) {
        setPruneTask({ id: res.task.id, nodeId: plan.nodeId });
        openTask(res.task.id, tr(`清理 Docker 资源：${plan.nodeName}`, `Prune Docker: ${plan.nodeName}`));
        void refreshTasks();
        toast.info(tr('已提交清理任务，任务日志分别记录成功、跳过和失败，完成后自动刷新。', 'Cleanup submitted. Logs report removed, skipped and failed items; usage refreshes on completion.'));
      }
    } finally {
      setPruneBusy(false);
    }
  };

  const handlePrune = async () => {
    if (!selectedHost || inspectData?.node_id !== nodeId || cleanupLocked) return;
    const images = selectedImagesSummary.targets.filter((ref) => inspectImages.some((img) => imageTargetRef(img) === ref && imageSelectable(img)));
    if (!images.length && !selectedContainers.length && !selectedVolumes.length && !pruneOpts.build_cache) return;
    const parts = [
      images.length ? tr(`${images.length} 个镜像`, `${images.length} image(s)`) : '',
      selectedContainers.length ? tr(`${selectedContainers.length} 个已停止容器`, `${selectedContainers.length} stopped container(s)`) : '',
      selectedVolumes.length ? tr(`${selectedVolumes.length} 个数据卷`, `${selectedVolumes.length} volume(s)`) : '',
      pruneOpts.build_cache ? tr('未使用的构建缓存', 'unused build cache') : '',
    ].filter(Boolean);
    const nomadContainers = selectedContainers.filter((c) => c.is_nomad_managed);
    const description = tr(`主机「${selectedHost.name}」：`, `Host "${selectedHost.name}": `) + parts.join('、')
      + (nomadContainers.length ? tr(`。包含 Nomad 容器 ${nomadContainers.map((c) => c.name).join('、')}，删除后其日志和可写层将丢失。`, `. Includes Nomad containers ${nomadContainers.map((c) => c.name).join(', ')}; their logs and writable layers will be lost.`) : '')
      + (selectedVolumes.length ? tr(`。删除以下数据卷后数据不可恢复，未关联容器不代表数据已无用：${selectedVolumes.map((v) => `${v.name} (${v.size})`).join('、')}。请输入当前登录 nomad-deck 账号的密码确认。`, `. Volume data cannot be recovered. Unlinked volumes may still contain useful data: ${selectedVolumes.map((v) => `${v.name} (${v.size})`).join(', ')}. Confirm with your current nomad-deck account password.`) : tr('。容器清理不删除关联数据卷。', '. Container cleanup preserves associated volumes.'));
    const plan: CleanupPlan = { nodeId, nodeName: selectedHost.name, images, containers: selectedContainers.map((c) => c.id), volumes: selectedVolumes.map((v) => v.name), buildCache: pruneOpts.build_cache, description };
    if (plan.volumes.length) {
      setPendingPrune(plan);
      return;
    }
    const confirmed = await askConfirm(description, { title: tr('确认清理 Docker 资源', 'Confirm Docker Cleanup'), confirmText: tr('开始清理', 'Start Cleanup'), danger: true });
    if (!confirmed) return;
    try {
      await submitPrune(plan);
    } catch (ex: any) {
      toast.error(ex?.message || tr('发起 Docker 清理失败', 'Failed to start Docker cleanup'));
    }
  };

  const normalizeText = (s?: string) => (s || '').trim();
  const configInSync =
    inspectData &&
    inspectData.mode !== 'absent' &&
    normalizeText(inspectData.actual_config) !== '' &&
    normalizeText(inspectData.actual_config) === normalizeText(inspectData.expected_config);

  const orphanContainers = useMemo(
    () => (inspectData?.containers || []).filter((c) => !c.is_nomad_managed),
    [inspectData?.containers],
  );

  return {
    inspectData,
    inspectLoading,
    inspectErr,
    setInspectErr,
    runInspect,
    diskDetail,
    setDiskDetail,
    pruneOpts,
    setPruneOpts,
    selectedImageRefs,
    imageFilter,
    setImageFilter,
    imageQuery,
    setImageQuery,
    pruneBusy,
    selectedContainerIDs,
    setSelectedContainerIDs,
    selectedVolumeNames,
    setSelectedVolumeNames,
    pendingPrune,
    setPendingPrune,
    pruneTask,
    lastCleanup,
    exportVolumeTarget,
    setExportVolumeTarget,
    importVolumeTarget,
    setImportVolumeTarget,
    setVolumeImportTask,
    runningVolumeContainers,
    inspectImages,
    inspectVolumes,
    selectedContainers,
    selectedVolumes,
    cleanupLocked,
    imageSelectable,
    allImagesSummary,
    selectedImagesSummary,
    danglingImages,
    cleanableImages,
    volumeSummary,
    dfBuildCacheRow,
    dfLocalVolumesRow,
    visibleImages,
    visibleSelectableRefs,
    allVisibleSelectableChecked,
    toggleImageRef,
    toggleAllVisibleImages,
    clearSelection,
    submitPrune,
    handlePrune,
    configInSync,
    normalizeText,
    orphanContainers,
  };
}

export type HostInspectState = ReturnType<typeof useHostInspect>;
