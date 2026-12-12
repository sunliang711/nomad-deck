import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, ExternalLink, Loader2, Search, ShieldCheck, Star, Tag } from 'lucide-react';
import {
  listDockerHubTags,
  searchDockerHubRepositories,
  type DockerHubRepo,
  type DockerHubTag,
} from '../../../api/docker';
import { Badge, Button, Modal } from '../../../components/ui';
import { useToast } from '../../../components/Toast';
import { fmtBytes, fmtTime } from '../../../lib/api';
import { copyText } from '../../../lib/clipboard';
import { parseDockerHubImageRef } from '../../../lib/hclVisualModel';
import { useI18n } from '../../../lib/i18n';

export type DockerHubImageTarget =
  | { kind: 'literal'; currentImage?: string }
  | { kind: 'variable'; variableName: string; variableDeclared: boolean; currentDefault?: string }
  | { kind: 'expression'; expression: string };

const REPO_PAGE_SIZE = 20;
const TAG_PAGE_SIZE = 25;

// In-memory cache for page 1 of official catalog and repo tags so clearing search inputs restores without extra requests.
let officialCatalogCache: { proxyKey: string; res: Awaited<ReturnType<typeof searchDockerHubRepositories>> } | null = null;
const tagPage1Cache = new Map<string, Awaited<ReturnType<typeof listDockerHubTags>>>();

function formatCompactCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function hubRepoURL(repoName: string): string {
  if (repoName.includes('/')) {
    return `https://hub.docker.com/r/${repoName}`;
  }
  return `https://hub.docker.com/_/${repoName}`;
}

export function DockerHubImageModal({
  open,
  target,
  onClose,
  onUseLiteral,
  onUpdateVariableDefault,
}: {
  open: boolean;
  target: DockerHubImageTarget;
  onClose: () => void;
  onUseLiteral: (image: string) => void;
  onUpdateVariableDefault?: (variableName: string, image: string) => void;
}) {
  const { tr, locale } = useI18n();
  const toast = useToast();

  const [searchInput, setSearchInput] = useState('');
  // null = idle (do not send search request); '' = official catalog; non-empty = keyword search.
  const [submittedQuery, setSubmittedQuery] = useState<string | null>(null);
  const [officialOnly, setOfficialOnly] = useState(false);
  const [repoPage, setRepoPage] = useState(1);
  const [repoItems, setRepoItems] = useState<DockerHubRepo[]>([]);
  const [repoTotal, setRepoTotal] = useState(0);
  const [repoHasMore, setRepoHasMore] = useState(false);
  const [repoLoading, setRepoLoading] = useState(false);
  const [repoError, setRepoError] = useState('');

  const [selectedRepo, setSelectedRepo] = useState('');
  const [tagFilterInput, setTagFilterInput] = useState('');
  const [submittedTagFilter, setSubmittedTagFilter] = useState('');
  const [tagPage, setTagPage] = useState(1);
  const [tagItems, setTagItems] = useState<DockerHubTag[]>([]);
  const [tagTotal, setTagTotal] = useState(0);
  const [tagHasMore, setTagHasMore] = useState(false);
  const [tagLoading, setTagLoading] = useState(false);
  const [tagError, setTagError] = useState('');
  const [selectedTag, setSelectedTag] = useState('');

  const [useProxyOverride, setUseProxyOverride] = useState<boolean | undefined>(undefined);
  const [proxyConfigured, setProxyConfigured] = useState(false);
  const [usedProxy, setUsedProxy] = useState(false);

  const repoReqSeq = useRef(0);
  const tagReqSeq = useRef(0);

  // Initialize from current image/variable default each time the modal opens.
  useEffect(() => {
    if (!open) return;
    const rawRef =
      target.kind === 'literal'
        ? target.currentImage
        : target.kind === 'variable'
          ? target.currentDefault
          : undefined;
    const parsed = parseDockerHubImageRef(rawRef);
    const repo = parsed?.repository || '';
    const tag = parsed?.tag || '';
    setSearchInput(repo);
    setSubmittedQuery(repo);
    setOfficialOnly(false);
    setRepoPage(1);
    setRepoItems([]);
    setRepoTotal(0);
    setRepoHasMore(false);
    setRepoLoading(false);
    setRepoError('');
    setSelectedRepo(repo);
    setSelectedTag(tag);
    setTagFilterInput('');
    setSubmittedTagFilter('');
    setTagPage(1);
    setTagItems([]);
    setTagError('');
  }, [open, target]);

  // Debounced repository search:
  // - clearing input to '' NEVER sends a network request (restores cached official list if available, else goes idle)
  // - 1 char waits for more input or Enter
  // - >= 2 chars auto-searches after 400ms
  useEffect(() => {
    if (!open) return;
    const trimmed = searchInput.trim();
    const proxyKey = String(useProxyOverride ?? 'auto');
    if (trimmed === '') {
      if (submittedQuery === null || submittedQuery === '') return;
      repoReqSeq.current++;
      setRepoLoading(false);
      setRepoError('');
      if (officialCatalogCache && officialCatalogCache.proxyKey === proxyKey) {
        const res = officialCatalogCache.res;
        setSubmittedQuery('');
        setRepoPage(1);
        setRepoItems(res.items || []);
        setRepoTotal(res.total_count || 0);
        setRepoHasMore(Boolean(res.has_more));
        setProxyConfigured(Boolean(res.proxy_configured));
        setUsedProxy(Boolean(res.used_proxy));
      } else {
        setSubmittedQuery(null);
        setRepoPage(1);
        setRepoItems([]);
        setRepoTotal(0);
        setRepoHasMore(false);
      }
      return;
    }
    if (trimmed.length === 1) return;
    const delay = trimmed === submittedQuery ? 0 : 400;
    const timer = window.setTimeout(() => {
      if (trimmed !== submittedQuery) {
        setSubmittedQuery(trimmed);
        setRepoPage(1);
      }
    }, delay);
    return () => window.clearTimeout(timer);
  }, [open, searchInput, submittedQuery, useProxyOverride]);

  // Fetch repositories whenever submittedQuery (non-null) / officialOnly / repoPage / useProxyOverride changes.
  useEffect(() => {
    if (!open || submittedQuery === null) return;
    const proxyKey = String(useProxyOverride ?? 'auto');
    if (submittedQuery === '' && repoPage === 1 && officialCatalogCache && officialCatalogCache.proxyKey === proxyKey) {
      const res = officialCatalogCache.res;
      setRepoItems(res.items || []);
      setRepoTotal(res.total_count || 0);
      setRepoHasMore(Boolean(res.has_more));
      setProxyConfigured(Boolean(res.proxy_configured));
      setUsedProxy(Boolean(res.used_proxy));
      setRepoLoading(false);
      setRepoError('');
      return;
    }

    const seq = ++repoReqSeq.current;
    const ctrl = new AbortController();
    setRepoLoading(true);
    setRepoError('');

    searchDockerHubRepositories(
      {
        query: submittedQuery,
        officialOnly: submittedQuery ? officialOnly : false,
        page: repoPage,
        pageSize: REPO_PAGE_SIZE,
        useProxy: useProxyOverride,
      },
      ctrl.signal,
    )
      .then((res) => {
        if (seq !== repoReqSeq.current) return;
        if (submittedQuery === '' && repoPage === 1) {
          officialCatalogCache = { proxyKey, res };
        }
        setRepoItems(res.items || []);
        setRepoTotal(res.total_count || 0);
        setRepoHasMore(Boolean(res.has_more));
        setProxyConfigured(Boolean(res.proxy_configured));
        setUsedProxy(Boolean(res.used_proxy));
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || seq !== repoReqSeq.current) return;
        setRepoItems([]);
        setRepoTotal(0);
        setRepoHasMore(false);
        setRepoError(err instanceof Error ? err.message : tr('搜索 Docker Hub 失败', 'Failed to query Docker Hub'));
      })
      .finally(() => {
        if (seq === repoReqSeq.current) setRepoLoading(false);
      });

    return () => ctrl.abort();
  }, [open, submittedQuery, officialOnly, repoPage, useProxyOverride, tr]);

  // Debounced tag filter.
  useEffect(() => {
    if (!open || !selectedRepo) return;
    const trimmed = tagFilterInput.trim();
    const delay = trimmed === submittedTagFilter ? 0 : 350;
    const timer = window.setTimeout(() => {
      if (trimmed !== submittedTagFilter) {
        setSubmittedTagFilter(trimmed);
        setTagPage(1);
      }
    }, delay);
    return () => window.clearTimeout(timer);
  }, [open, selectedRepo, tagFilterInput, submittedTagFilter]);

  // Fetch tags for selected repository.
  useEffect(() => {
    if (!open || !selectedRepo) {
      setTagItems([]);
      setTagTotal(0);
      setTagHasMore(false);
      setTagError('');
      return;
    }
    const cacheKey = `${selectedRepo}|${String(useProxyOverride ?? 'auto')}`;
    if (submittedTagFilter === '' && tagPage === 1) {
      const cached = tagPage1Cache.get(cacheKey);
      if (cached) {
        setTagItems(cached.items || []);
        setTagTotal(cached.total_count || 0);
        setTagHasMore(Boolean(cached.has_more));
        setProxyConfigured(Boolean(cached.proxy_configured));
        setUsedProxy(Boolean(cached.used_proxy));
        setTagLoading(false);
        setTagError('');
        return;
      }
    }
    const seq = ++tagReqSeq.current;
    const ctrl = new AbortController();
    setTagLoading(true);
    setTagError('');

    listDockerHubTags(
      {
        repo: selectedRepo,
        filter: submittedTagFilter,
        page: tagPage,
        pageSize: TAG_PAGE_SIZE,
        useProxy: useProxyOverride,
      },
      ctrl.signal,
    )
      .then((res) => {
        if (seq !== tagReqSeq.current) return;
        if (submittedTagFilter === '' && tagPage === 1) {
          if (tagPage1Cache.size >= 32) {
            const firstKey = tagPage1Cache.keys().next().value;
            if (firstKey !== undefined) tagPage1Cache.delete(firstKey);
          }
          tagPage1Cache.set(cacheKey, res);
        }
        setTagItems(res.items || []);
        setTagTotal(res.total_count || 0);
        setTagHasMore(Boolean(res.has_more));
        setProxyConfigured(Boolean(res.proxy_configured));
        setUsedProxy(Boolean(res.used_proxy));
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || seq !== tagReqSeq.current) return;
        setTagItems([]);
        setTagTotal(0);
        setTagHasMore(false);
        setTagError(err instanceof Error ? err.message : tr('加载镜像 Tag 失败', 'Failed to load tags'));
      })
      .finally(() => {
        if (seq === tagReqSeq.current) setTagLoading(false);
      });

    return () => ctrl.abort();
  }, [open, selectedRepo, submittedTagFilter, tagPage, useProxyOverride, tr]);

  const selectedFullImage = selectedRepo && selectedTag ? `${selectedRepo}:${selectedTag}` : '';
  const trimmedSearch = searchInput.trim();
  const singleCharHint = trimmedSearch.length === 1 && trimmedSearch !== submittedQuery;

  const pickRepo = (repoName: string) => {
    if (repoName === selectedRepo) return;
    setSelectedRepo(repoName);
    setSelectedTag('');
    setTagFilterInput('');
    setSubmittedTagFilter('');
    setTagPage(1);
  };

  const applyLiteral = (image = selectedFullImage) => {
    if (!image) return;
    onUseLiteral(image);
    onClose();
  };

  const applyVariableDefault = () => {
    if (!selectedFullImage || target.kind !== 'variable' || !onUpdateVariableDefault) return;
    onUpdateVariableDefault(target.variableName, selectedFullImage);
    onClose();
  };

  const copySelected = async () => {
    if (!selectedFullImage) return;
    try {
      await copyText(selectedFullImage);
      toast.success(tr(`已复制镜像地址：${selectedFullImage}`, `Copied image: ${selectedFullImage}`), { recordHistory: false });
    } catch (ex: unknown) {
      toast.error(ex instanceof Error ? ex.message : tr('复制失败', 'Copy failed'));
    }
  };

  const headerActions = proxyConfigured ? (
    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300">
      <input
        type="checkbox"
        checked={useProxyOverride ?? usedProxy}
        onChange={(e) => setUseProxyOverride(e.target.checked)}
        className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
      />
      <span>{tr('使用系统代理', 'Use system proxy')}</span>
    </label>
  ) : undefined;

  const footer = (
    <div className="space-y-2.5">
      {target.kind === 'variable' && (
        <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-2 text-xs text-indigo-900 dark:border-indigo-500/30 dark:bg-indigo-950/30 dark:text-indigo-200">
          {target.variableDeclared ? (
            <span>
              {tr(
                `当前任务通过变量 var.${target.variableName} 引用镜像${target.currentDefault ? `（当前默认值：${target.currentDefault}）` : '（当前未设置默认值）'}。建议更新变量默认值以保留引用。`,
                `Task image references var.${target.variableName}${target.currentDefault ? ` (current default: ${target.currentDefault})` : ' (no default set)'}. Updating the variable default preserves the reference.`,
              )}
            </span>
          ) : (
            <span>
              {tr(
                `当前任务引用了 var.${target.variableName}，但文档中尚未声明该变量。可自动创建变量并写入默认值，或直接替换为固定镜像。`,
                `Task references var.${target.variableName}, which is not declared yet. Create it with this default or replace with a literal image.`,
              )}
            </span>
          )}
        </div>
      )}

      {target.kind === 'expression' && (
        <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
          {tr(
            `当前任务使用动态 HCL 表达式（${target.expression}），可复制选中的镜像地址或确认替换为固定镜像。`,
            `Task uses an HCL expression (${target.expression}). Copy the selected image or replace the expression with a literal string.`,
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 text-xs">
          {selectedFullImage ? (
            <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
              <span className="text-slate-500 dark:text-slate-400">{tr('已选镜像：', 'Selected:')}</span>
              <code className="rounded bg-slate-100 px-2 py-0.5 font-mono font-semibold text-indigo-700 dark:bg-slate-800 dark:text-indigo-300">
                {selectedFullImage}
              </code>
            </span>
          ) : selectedRepo ? (
            <span className="text-slate-500 dark:text-slate-400">
              {tr(`已选仓库 ${selectedRepo}，请在右侧选择一个 Tag`, `Selected ${selectedRepo}; pick a tag on the right`)}
            </span>
          ) : (
            <span className="text-slate-400 dark:text-slate-500">
              {tr('请先在左侧选择仓库，再在右侧选择版本 Tag', 'Select a repository on the left, then pick a tag')}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onClose}>
            {tr('取消', 'Cancel')}
          </Button>
          {target.kind === 'expression' && (
            <Button size="sm" disabled={!selectedFullImage} onClick={copySelected}>
              <Copy className="h-3.5 w-3.5" />
              <span>{tr('复制镜像地址', 'Copy image')}</span>
            </Button>
          )}
          {target.kind === 'variable' && onUpdateVariableDefault && (
            <Button size="sm" disabled={!selectedFullImage} onClick={() => applyLiteral()}>
              <span>{tr('替换为固定镜像', 'Replace with literal')}</span>
            </Button>
          )}
          {target.kind === 'variable' && onUpdateVariableDefault ? (
            <Button size="sm" variant="primary" disabled={!selectedFullImage} onClick={applyVariableDefault}>
              <Check className="h-3.5 w-3.5" />
              <span>
                {target.variableDeclared
                  ? tr(`更新 var.${target.variableName} 默认值`, `Update var.${target.variableName} default`)
                  : tr(`创建 var.${target.variableName} 并设为默认值`, `Create var.${target.variableName} default`)}
              </span>
            </Button>
          ) : (
            <Button size="sm" variant="primary" disabled={!selectedFullImage} onClick={() => applyLiteral()}>
              <Check className="h-3.5 w-3.5" />
              <span>{target.kind === 'expression' ? tr('替换为固定镜像', 'Replace with literal') : tr('使用该镜像', 'Use image')}</span>
            </Button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="xl"
      title={tr('浏览 Docker Hub 公开镜像', 'Browse Public Docker Hub Images')}
      headerActions={headerActions}
      footer={footer}
    >
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left: Repository Search & Official Catalog */}
        <div className="flex flex-col gap-2.5 lg:col-span-6">
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setSubmittedQuery(searchInput.trim());
              setRepoPage(1);
            }}
          >
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                data-autofocus
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={tr('搜索 Docker Hub 镜像（例如 nginx、postgres）…', 'Search Docker Hub images (e.g. nginx, postgres)…')}
                className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
            <Button type="submit" size="sm">
              {tr('搜索', 'Search')}
            </Button>
          </form>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            <span>
              {submittedQuery === null
                ? tr('输入关键词搜索，或浏览官方热门镜像', 'Enter a keyword or load the official catalog')
                : submittedQuery
                  ? tr(`搜索“${submittedQuery}” · 共 ${repoTotal} 个仓库`, `Results for "${submittedQuery}" (${repoTotal})`)
                  : tr(`Docker Hub 官方库热门镜像 · 共 ${repoTotal} 个`, `Docker Hub Official Library (${repoTotal})`)}
            </span>
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={submittedQuery === '' || officialOnly}
                disabled={submittedQuery === ''}
                onChange={(e) => {
                  setOfficialOnly(e.target.checked);
                  setRepoPage(1);
                }}
                className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 disabled:opacity-50"
              />
              <span>{tr('仅看官方镜像', 'Official only')}</span>
            </label>
          </div>

          {singleCharHint && (
            <div className="text-[11px] text-slate-400">
              {tr('输入至少 2 个字符自动搜索，或按回车立即搜索。', 'Type at least 2 characters for live search, or press Enter.')}
            </div>
          )}

          {repoError ? (
            <div className="rounded-lg border border-rose-200 bg-rose-50/70 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200 space-y-2">
              <div>{repoError}</div>
              {proxyConfigured && !usedProxy && (
                <Button size="sm" onClick={() => setUseProxyOverride(true)}>
                  {tr('改用系统代理重试', 'Retry with system proxy')}
                </Button>
              )}
            </div>
          ) : (
            <div className="h-[360px] overflow-y-auto rounded-xl border border-slate-200/90 bg-slate-50/40 p-1.5 space-y-1.5 dark:border-slate-800 dark:bg-slate-950/40">
              {submittedQuery === null ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  <span>{tr('输入框已清空，未自动发送搜索请求。请输入至少 2 个字符，或手动加载官方热门镜像：', 'Search cleared; no request was sent. Type at least 2 characters or load the official library:')}</span>
                  <Button
                    size="sm"
                    onClick={() => {
                      setSubmittedQuery('');
                      setRepoPage(1);
                    }}
                  >
                    {tr('浏览官方热门镜像', 'Browse official catalog')}
                  </Button>
                </div>
              ) : repoLoading && repoItems.length === 0 ? (
                <div className="flex h-full items-center justify-center gap-2 text-xs text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>{tr('正在查询 Docker Hub…', 'Querying Docker Hub…')}</span>
                </div>
              ) : repoItems.length === 0 ? (
                <div className="flex h-full items-center justify-center text-xs text-slate-400">
                  {tr('未找到匹配的公开镜像', 'No matching public repositories')}
                </div>
              ) : (
                repoItems.map((repo) => {
                  const active = repo.name === selectedRepo;
                  return (
                    <button
                      key={repo.name}
                      type="button"
                      onClick={() => pickRepo(repo.name)}
                      className={`w-full rounded-lg border px-3 py-2 text-left transition ${
                        active
                          ? 'border-indigo-500 bg-indigo-50/80 dark:border-indigo-400 dark:bg-indigo-500/15'
                          : 'border-transparent bg-white hover:border-slate-200 dark:bg-slate-900/70 dark:hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {repo.name}
                          </span>
                          {repo.is_official && (
                            <Badge tone="blue">
                              <ShieldCheck className="mr-0.5 inline h-3 w-3" />
                              {tr('官方', 'Official')}
                            </Badge>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                          <span className="inline-flex items-center gap-0.5" title={tr('Star 数', 'Stars')}>
                            <Star className="h-3 w-3" />
                            {formatCompactCount(repo.star_count)}
                          </span>
                          <span className="inline-flex items-center gap-0.5" title={tr('拉取次数', 'Pulls')}>
                            <Download className="h-3 w-3" />
                            {formatCompactCount(repo.pull_count)}
                          </span>
                        </div>
                      </div>
                      {repo.description && (
                        <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-slate-500 dark:text-slate-400">
                          {repo.description}
                        </p>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          )}

          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
            <span>{tr(`第 ${repoPage} 页`, `Page ${repoPage}`)}</span>
            <div className="flex items-center gap-1.5">
              <Button size="sm" disabled={repoPage <= 1 || repoLoading} onClick={() => setRepoPage((p) => Math.max(1, p - 1))}>
                {tr('上一页', 'Prev')}
              </Button>
              <Button size="sm" disabled={!repoHasMore || repoLoading} onClick={() => setRepoPage((p) => p + 1)}>
                {tr('下一页', 'Next')}
              </Button>
            </div>
          </div>
        </div>

        {/* Right: Tag Picker */}
        <div className="flex flex-col gap-2.5 lg:col-span-6">
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setSubmittedTagFilter(tagFilterInput.trim());
              setTagPage(1);
            }}
          >
            <div className="relative min-w-0 flex-1">
              <Tag className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                disabled={!selectedRepo}
                value={tagFilterInput}
                onChange={(e) => setTagFilterInput(e.target.value)}
                placeholder={selectedRepo ? tr('按 Tag 筛选（例如 alpine、bookworm）…', 'Filter tags (e.g. alpine, bookworm)…') : tr('请先在左侧选择仓库', 'Select a repository first')}
                className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none disabled:bg-slate-50 disabled:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:disabled:bg-slate-900"
              />
            </div>
            <Button type="submit" size="sm" disabled={!selectedRepo}>
              {tr('筛选', 'Filter')}
            </Button>
          </form>

          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            <span className="truncate">
              {selectedRepo
                ? tr(`${selectedRepo} 的版本 Tag · 共 ${tagTotal} 个`, `Tags for ${selectedRepo} (${tagTotal})`)
                : tr('未选择仓库', 'No repository selected')}
            </span>
            {selectedRepo && (
              <a
                href={hubRepoURL(selectedRepo)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex shrink-0 items-center gap-1 text-indigo-600 hover:underline dark:text-indigo-400"
              >
                <span>Docker Hub</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>

          {tagError ? (
            <div className="rounded-lg border border-rose-200 bg-rose-50/70 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200">
              {tagError}
            </div>
          ) : (
            <div className="h-[360px] overflow-y-auto rounded-xl border border-slate-200/90 bg-slate-50/40 p-1.5 space-y-1.5 dark:border-slate-800 dark:bg-slate-950/40">
              {!selectedRepo ? (
                <div className="flex h-full items-center justify-center px-6 text-center text-xs text-slate-400">
                  {tr('点击左侧任意镜像仓库，查看可用版本 Tag 与支持架构', 'Click a repository on the left to browse its tags and architectures')}
                </div>
              ) : tagLoading && tagItems.length === 0 ? (
                <div className="flex h-full items-center justify-center gap-2 text-xs text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>{tr('正在加载 Tag 列表…', 'Loading tags…')}</span>
                </div>
              ) : tagItems.length === 0 ? (
                <div className="flex h-full items-center justify-center text-xs text-slate-400">
                  {tr('没有匹配的 Tag', 'No matching tags')}
                </div>
              ) : (
                tagItems.map((tag) => {
                  const active = tag.name === selectedTag;
                  const archList = (tag.images || []).map((img) =>
                    img.variant ? `${img.os}/${img.architecture}/${img.variant}` : `${img.os}/${img.architecture}`,
                  );
                  return (
                    <button
                      key={tag.name}
                      type="button"
                      onClick={() => setSelectedTag(tag.name)}
                      onDoubleClick={() => {
                        setSelectedTag(tag.name);
                        if (target.kind === 'literal') {
                          applyLiteral(`${selectedRepo}:${tag.name}`);
                        }
                      }}
                      className={`w-full rounded-lg border px-3 py-2 text-left transition ${
                        active
                          ? 'border-indigo-500 bg-indigo-50/80 dark:border-indigo-400 dark:bg-indigo-500/15'
                          : 'border-transparent bg-white hover:border-slate-200 dark:bg-slate-900/70 dark:hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {tag.name}
                        </span>
                        <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
                          {tag.full_size > 0 ? fmtBytes(tag.full_size) : '-'}
                          {tag.last_updated ? ` · ${fmtTime(tag.last_updated, locale)}` : ''}
                        </span>
                      </div>
                      {archList.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {archList.slice(0, 4).map((arch) => (
                            <span
                              key={arch}
                              className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                            >
                              {arch}
                            </span>
                          ))}
                          {archList.length > 4 && (
                            <span className="text-[10px] text-slate-400">+{archList.length - 4}</span>
                          )}
                        </div>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          )}

          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
            <span>{tr(`第 ${tagPage} 页`, `Page ${tagPage}`)}</span>
            <div className="flex items-center gap-1.5">
              <Button size="sm" disabled={!selectedRepo || tagPage <= 1 || tagLoading} onClick={() => setTagPage((p) => Math.max(1, p - 1))}>
                {tr('上一页', 'Prev')}
              </Button>
              <Button size="sm" disabled={!selectedRepo || !tagHasMore || tagLoading} onClick={() => setTagPage((p) => p + 1)}>
                {tr('下一页', 'Next')}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
