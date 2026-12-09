import { lazy, createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Minus, X } from 'lucide-react';
import { useAuth } from './auth';
import { useI18n } from './i18n';
import { useToast } from '../components/Toast';
import { Modal } from '../components/ui';
import { DeferredContent } from '../components/DeferredContent';
import { DockSection, dockPanelClass } from '../components/MinimizedDock';
const JobComposerPanel = lazy(() => import('../features/jobs/JobComposerPanel').then((module) => ({ default: module.JobComposerPanel })));
import {
  composerDraftColor,
  composerJobName,
  composerStorageKey,
  emptyComposerWorkspace,
  openComposerDraft,
  removeComposerDraft,
  renameComposerCluster,
  restoreComposerWorkspace,
  serializeComposerWorkspace,
  type ComposerDraft,
  type ComposerWorkspace,
  type OpenComposer,
} from './jobComposerState';

interface ComposerContext {
  openComposer: (input: OpenComposer) => void;
  isEditingJob: (clusterId: string, namespace: string, jobId: string) => boolean;
  syncClusterName: (clusterId: string, clusterName: string) => void;
  changeVersion: number;
}

const Context = createContext<ComposerContext>({ openComposer: () => {}, isEditingJob: () => false, syncClusterName: () => {}, changeVersion: 0 });

export function useJobComposer() {
  return useContext(Context);
}

export type UpdateComposerDraft = (id: string, patch: Partial<ComposerDraft> | ((draft: ComposerDraft) => Partial<ComposerDraft>)) => void;

export function JobComposerProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  // 账号切换时重建工作区，草稿按账号隔离。
  return <ComposerWorkspaceProvider key={user?.id || 'anonymous'} userId={user?.id || 'anonymous'}>{children}</ComposerWorkspaceProvider>;
}

function ComposerWorkspaceProvider({ children, userId }: { children: ReactNode; userId: string }) {
  const { tr } = useI18n();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const storageKey = composerStorageKey(userId);
  const [workspace, setWorkspace] = useState<ComposerWorkspace>(() => {
    try {
      return restoreComposerWorkspace(window.localStorage.getItem(storageKey));
    } catch {
      return emptyComposerWorkspace();
    }
  });
  const current = useRef(workspace);
  const warned = useRef(false);
  const [changeVersion, setChangeVersion] = useState(0);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());

  const commit = useCallback((next: ComposerWorkspace) => {
    current.current = next;
    setWorkspace(next);
    try {
      if (next.drafts.length) window.localStorage.setItem(storageKey, serializeComposerWorkspace(next));
      else window.localStorage.removeItem(storageKey);
      warned.current = false;
    } catch {
      if (!warned.current) toast.error(tr('浏览器无法保存编排草稿，刷新前请复制配置备份', 'Unable to save composer drafts in this browser; copy your config before refreshing'));
      warned.current = true;
    }
  }, [storageKey, toast, tr]);

  const openComposer = useCallback((input: OpenComposer) => {
    // 通过 HTTP 访问时也能生成独立会话 ID。
    const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(16).padStart(8, '0')).join('');
    commit(openComposerDraft(current.current, input, id));
  }, [commit]);

  const updateDraft = useCallback<UpdateComposerDraft>((id, patch) => {
    const state = current.current;
    const index = state.drafts.findIndex((draft) => draft.id === id);
    if (index < 0) return;
    const drafts = [...state.drafts];
    const draft = drafts[index];
    drafts[index] = { ...draft, ...(typeof patch === 'function' ? patch(draft) : patch) };
    commit({ ...state, drafts });
  }, [commit]);

  const closeDraft = useCallback((id: string) => commit(removeComposerDraft(current.current, id)), [commit]);
  const syncClusterName = useCallback((clusterId: string, clusterName: string) => {
    const next = renameComposerCluster(current.current, clusterId, clusterName);
    if (next !== current.current) commit(next);
  }, [commit]);
  const minimize = useCallback(() => commit({ ...current.current, activeId: null }), [commit]);
  const onBusyChange = useCallback((id: string, busy: boolean) => {
    setBusyIds((previous) => {
      const next = new Set(previous);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const onChanged = useCallback(() => setChangeVersion((previous) => previous + 1), []);
  const minimized = workspace.drafts.filter((draft) => draft.id !== workspace.activeId);

  return (
    <Context.Provider value={{ openComposer, syncClusterName, changeVersion, isEditingJob: (clusterId, namespace, jobId) => workspace.drafts.some((draft) => draft.clusterId === clusterId && draft.namespace === namespace && draft.selectedJobId === jobId) }}>
      {children}
      {workspace.drafts.map((draft) => {
        const name = composerJobName(draft) || tr('未命名任务', 'Untitled Job');
        return (
          <Modal
            key={draft.id}
            open={workspace.activeId === draft.id}
            keepMounted
            size="workspace"
            title={tr(`${name} · 编排`, `${name} · Composer`)}
            onClose={() => closeDraft(draft.id)}
            onEscape={minimize}
            busy={busyIds.has(draft.id)}
            closeOnBackdropDoubleClick={false}
            headerActions={
              <button type="button" data-autofocus onClick={minimize} aria-label={tr('最小化编排窗口', 'Minimize composer')} title={tr('最小化并保留草稿', 'Minimize and keep draft')} className="modal-close shrink-0">
                <Minus className="h-4 w-4" />
              </button>
            }
          >
            <DeferredContent>
            <JobComposerPanel
              draft={draft}
              active={workspace.activeId === draft.id}
              updateDraft={updateDraft}
              onBusyChange={onBusyChange}
              onChanged={onChanged}
              onApplied={(jobId, namespace) => {
                const wasActive = current.current.activeId === draft.id;
                closeDraft(draft.id);
                onChanged();
                // 仅当前正在查看的提交窗口跳转运行态，后台提交不打断其它编辑会话。
                if (wasActive && location.pathname === '/jobs') {
                  navigate(`/jobs?cluster_id=${encodeURIComponent(draft.clusterId)}&namespace=${encodeURIComponent(namespace)}&job=${encodeURIComponent(jobId)}&tab=runtime`);
                }
              }}
              onViewRuntime={() => {
                minimize();
                navigate(`/jobs?cluster_id=${encodeURIComponent(draft.clusterId)}&namespace=${encodeURIComponent(draft.namespace)}&job=${encodeURIComponent(draft.selectedJobId)}&tab=runtime`);
              }}
            />
            </DeferredContent>
          </Modal>
        );
      })}
      {minimized.length > 0 && (
        <DockSection id="job-composer">
        <aside aria-label={tr('最小化的编排窗口', 'Minimized composers')} className={dockPanelClass}>
          <div className="flex items-center justify-between px-2 py-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400"><span>{tr('编排草稿', 'Composer drafts')}</span><span>{minimized.length}</span></div>
          {minimized.map((draft) => {
            const name = composerJobName(draft) || tr('未命名任务', 'Untitled Job');
            return (
              <div key={draft.id} className="flex items-center rounded-xl border border-slate-200 bg-slate-50 transition hover:border-indigo-300 dark:border-slate-700 dark:bg-slate-800">
                <button type="button" onClick={() => commit({ ...current.current, activeId: draft.id })} aria-label={tr(`恢复编排：${name}`, `Restore composer: ${name}`)} title={name} className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2.5 text-left">
                  <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-black/10 dark:ring-white/20" style={{ backgroundColor: composerDraftColor(draft) }} />
                  <span className="min-w-0"><span className="block truncate text-xs font-semibold text-slate-800 dark:text-slate-100">{name}</span><span className="block truncate text-[10px] text-slate-500">{draft.clusterName} · {draft.namespace}</span></span>
                </button>
                <button type="button" disabled={busyIds.has(draft.id)} onClick={() => closeDraft(draft.id)} aria-label={tr(`关闭编排：${name}`, `Close composer: ${name}`)} title={tr('关闭并删除草稿', 'Close and delete draft')} className="mr-1 rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40 dark:hover:bg-rose-500/10"><X className="h-3.5 w-3.5" /></button>
              </div>
            );
          })}
        </aside>
        </DockSection>
      )}
    </Context.Provider>
  );
}
