import type { HCLDocument } from './hclBuilder.ts';

export type ComposerMode = 'visual' | 'hcl' | 'json';

export interface ComposerDraft {
  id: string;
  colorIndex: number;
  clusterId: string;
  clusterName: string;
  namespace: string;
  selectedJobId: string;
  sourceLoaded: boolean;
  source: string;
  mode: ComposerMode;
  variables: Record<string, string>;
  blueprintId: string;
  customDescription: string;
  templateName: string;
  templateDescription: string;
  composeText: string;
  visualDocument?: HCLDocument;
  formatCache?: { hcl: string; variables: Record<string, string>; json: string };
}

export interface ComposerWorkspace {
  drafts: ComposerDraft[];
  activeId: string | null;
}

export type OpenComposer = Pick<ComposerDraft, 'clusterId' | 'clusterName' | 'namespace'> &
  Partial<Pick<ComposerDraft, 'selectedJobId' | 'source' | 'mode' | 'variables' | 'blueprintId' | 'customDescription'>>;

export const emptyComposerWorkspace = (): ComposerWorkspace => ({ drafts: [], activeId: null });

export function composerStorageKey(userId: string): string {
  return `nd_job_composer:v1:${userId}`;
}

export function createComposerDraft(input: OpenComposer, id: string, colorIndex = 0): ComposerDraft {
  return {
    id,
    colorIndex,
    clusterId: input.clusterId,
    clusterName: input.clusterName,
    namespace: input.namespace === '*' ? 'default' : input.namespace || 'default',
    selectedJobId: input.selectedJobId || '',
    sourceLoaded: !input.selectedJobId || input.source !== undefined,
    source: input.source || '',
    mode: input.mode || 'visual',
    variables: input.variables || {},
    blueprintId: input.blueprintId || '',
    customDescription: input.customDescription || '',
    templateName: '',
    templateDescription: '',
    composeText: '',
  };
}

function nextComposerColorIndex(drafts: ComposerDraft[]): number {
  const used = new Set(drafts.map((draft) => draft.colorIndex));
  let index = 0;
  while (used.has(index)) index++;
  return index;
}

export function composerDraftColor(draft: ComposerDraft): string {
  return `hsl(${(draft.colorIndex * 137.50776405003785) % 360} 72% 60%)`;
}

// 同一集群、命名空间中的已有 Job 复用草稿，避免再次打开时覆盖未提交的修改。
export function openComposerDraft(state: ComposerWorkspace, input: OpenComposer, id: string): ComposerWorkspace {
  const namespace = input.namespace === '*' ? 'default' : input.namespace || 'default';
  const existing = input.selectedJobId && state.drafts.find((draft) =>
    draft.clusterId === input.clusterId && draft.namespace === namespace && draft.selectedJobId === input.selectedJobId,
  );
  if (existing) return { ...state, activeId: existing.id };
  const draft = createComposerDraft(input, id, nextComposerColorIndex(state.drafts));
  return { drafts: [...state.drafts, draft], activeId: draft.id };
}

export function removeComposerDraft(state: ComposerWorkspace, id: string): ComposerWorkspace {
  return {
    drafts: state.drafts.filter((draft) => draft.id !== id),
    activeId: state.activeId === id ? null : state.activeId,
  };
}

// 集群改名后同步更新本地已打开或最小化的编排草稿展示名。
export function renameComposerCluster(state: ComposerWorkspace, clusterId: string, clusterName: string): ComposerWorkspace {
  if (!clusterId || !clusterName) return state;
  let changed = false;
  const drafts = state.drafts.map((draft) => {
    if (draft.clusterId !== clusterId || draft.clusterName === clusterName) return draft;
    changed = true;
    return { ...draft, clusterName };
  });
  return changed ? { ...state, drafts } : state;
}

export function composerJobName(draft: ComposerDraft): string {
  if (draft.mode === 'visual' && draft.visualDocument) {
    const job = draft.visualDocument.nodes.find((node) => node.kind === 'block' && node.name === 'job');
    if (job?.labels?.[0]) return job.labels[0];
  }
  if (draft.mode === 'json') {
    try {
      const value = JSON.parse(draft.source);
      const job = value?.Job || value;
      const name = job?.ID || job?.Name;
      if (typeof name === 'string' && name) return name;
    } catch {
      // 编辑过程中的不完整 JSON 沿用已有 Job 名称。
    }
  } else {
    const match = draft.source.match(/^\s*job\s+("(?:[^"\\]|\\.)*"|[\w-]+)\s*\{/m);
    if (match) {
      try {
        return match[1].startsWith('"') ? JSON.parse(match[1]) : match[1];
      } catch {
        // 尚未输入完整的名称时使用已有 Job 名称。
      }
    }
  }
  return draft.selectedJobId;
}

function stringMap(value: unknown): value is Record<string, string> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && Object.values(value).every((item) => typeof item === 'string'));
}

function isDocument(value: any, depth = 0): value is HCLDocument {
  return depth < 64 && Boolean(value && Array.isArray(value.nodes) && typeof value.trailing === 'string'
    && value.nodes.every((node: any) => node && (node.kind === 'block' || node.kind === 'attribute')
      && typeof node.name === 'string' && typeof node.leading === 'string'
      && (node.labels === undefined || (Array.isArray(node.labels) && node.labels.every((label: any) => typeof label === 'string')))
      && (node.expression === undefined || typeof node.expression === 'string')
      && (node.body === undefined || isDocument(node.body, depth + 1))));
}

// 只恢复可编辑的草稿；执行计划和忽略检查的授权必须重新生成。
export function restoreComposerWorkspace(raw: string | null): ComposerWorkspace {
  try {
    const value = JSON.parse(raw || 'null');
    if (value?.version !== 1 || !Array.isArray(value.drafts)) return emptyComposerWorkspace();
    const ids = new Set<string>();
    const drafts: ComposerDraft[] = [];
    for (const item of value.drafts) {
      if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id)
        || typeof item.clusterId !== 'string' || !item.clusterId
        || typeof item.source !== 'string' || !['visual', 'hcl', 'json'].includes(item.mode)) continue;
      ids.add(item.id);
      const draft = createComposerDraft({
        clusterId: item.clusterId,
        clusterName: typeof item.clusterName === 'string' ? item.clusterName : '',
        namespace: typeof item.namespace === 'string' ? item.namespace : 'default',
        selectedJobId: typeof item.selectedJobId === 'string' ? item.selectedJobId : '',
        source: item.source,
        mode: item.mode,
        variables: stringMap(item.variables) ? item.variables : {},
        blueprintId: typeof item.blueprintId === 'string' ? item.blueprintId : '',
        customDescription: typeof item.customDescription === 'string' ? item.customDescription : '',
      }, item.id, Number.isSafeInteger(item.colorIndex) && item.colorIndex >= 0 && !drafts.some((draft) => draft.colorIndex === item.colorIndex)
        ? item.colorIndex : nextComposerColorIndex(drafts));
      draft.sourceLoaded = item.sourceLoaded !== false;
      draft.templateName = typeof item.templateName === 'string' ? item.templateName : '';
      draft.templateDescription = typeof item.templateDescription === 'string' ? item.templateDescription : '';
      draft.composeText = typeof item.composeText === 'string' ? item.composeText : '';
      if (isDocument(item.visualDocument)) draft.visualDocument = item.visualDocument;
      if (typeof item.formatCache?.hcl === 'string' && typeof item.formatCache?.json === 'string'
        && stringMap(item.formatCache.variables)) draft.formatCache = item.formatCache;
      drafts.push(draft);
    }
    return { drafts, activeId: drafts.some((draft) => draft.id === value.activeId) ? value.activeId : null };
  } catch {
    return emptyComposerWorkspace();
  }
}

export function serializeComposerWorkspace(state: ComposerWorkspace): string {
  return JSON.stringify({ version: 1, ...state });
}
