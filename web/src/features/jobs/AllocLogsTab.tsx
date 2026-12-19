import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Copy, Filter, Search, X } from 'lucide-react';
import { copyText } from '../../lib/clipboard';
import { computeLogSearch, wrapMatchIndex } from '../../lib/logSearch';
import { Button } from '../../components/ui';
import { logModes } from './useJobRuntime';
import type { JobRuntimeState } from './useJobRuntime';

/** Live task logs of the selected allocation. */
export function AllocLogsTab({ r }: { r: JobRuntimeState }) {
  const { allocLogs, autoScrollLogs, setAutoScrollLogs, selectedAlloc, logTask, logType, allocTab, toast, updateRuntimeRoute, allocLogRef, tr } = r;
  const [searchQuery, setSearchQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [filterLines, setFilterLines] = useState(false);
  const [activeMatch, setActiveMatch] = useState(-1);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const activeMarkRef = useRef<HTMLElement | null>(null);
  const jumpSeqRef = useRef(0);

  useEffect(() => {
    jumpSeqRef.current = 0;
  }, [selectedAlloc?.ID, logTask, logType]);

  const searchResult = useMemo(
    () => computeLogSearch(allocLogs, searchQuery, { caseSensitive, filterLines }),
    [allocLogs, searchQuery, caseSensitive, filterLines],
  );

  const hasQuery = searchQuery.length > 0;
  const highlightableCount = Math.min(searchResult.totalMatches, 2000);

  useEffect(() => {
    if (!hasQuery || highlightableCount === 0) {
      setActiveMatch(-1);
      return;
    }
    setActiveMatch((cur) => (cur >= 0 && cur < highlightableCount ? cur : 0));
  }, [hasQuery, highlightableCount, searchQuery, caseSensitive, filterLines]);

  const jumpMatch = (delta: number) => {
    if (highlightableCount <= 0) return;
    jumpSeqRef.current += 1;
    setActiveMatch((cur) => wrapMatchIndex(cur, delta, highlightableCount));
  };

  useEffect(() => {
    if (allocTab !== 'logs' || !hasQuery || activeMatch < 0 || !activeMarkRef.current) return;
    if (jumpSeqRef.current === 0) return;
    activeMarkRef.current.scrollIntoView({ block: 'center' });
  }, [activeMatch, allocTab, hasQuery]);

  // Keep user's position steady while inspecting highlighted search matches across the full log.
  const effectiveAutoScroll = autoScrollLogs && (!hasQuery || filterLines);

  useEffect(() => {
    if (allocTab === 'logs' && effectiveAutoScroll && allocLogRef.current) {
      allocLogRef.current.scrollTop = allocLogRef.current.scrollHeight;
    }
  }, [allocLogs, effectiveAutoScroll, allocTab, allocLogRef]);

  return (
    <>
                {allocTab === 'logs' && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800 dark:text-slate-100">
                        {tr(`实时日志输出（${logTask || '-'}）`, `Live Log Stream (${logTask || '-'})`)}
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <div role="group" aria-label={tr('日志输出流', 'Log Stream')} className="flex items-center gap-1">
                          {logModes.map((mode) => (
                            <Button
                              key={mode}
                              size="sm"
                              variant={logType === mode ? 'primary' : 'secondary'}
                              className={logType === mode ? 'border border-transparent' : undefined}
                              aria-pressed={logType === mode}
                              onClick={() => updateRuntimeRoute({ log_type: mode })}
                            >
                              {mode}
                            </Button>
                          ))}
                        </div>
                        <label className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 cursor-pointer select-none mx-1">
                          <input
                            type="checkbox"
                            checked={autoScrollLogs}
                            onChange={(e) => setAutoScrollLogs(e.target.checked)}
                          />
                          <span>{tr('自动滚动', 'Auto-scroll')}</span>
                        </label>
                        <Button
                          size="sm"
                          disabled={!allocLogs}
                          onClick={() =>
                            void copyText(allocLogs)
                              .then(() => toast.success(tr('已复制当前日志', 'Logs copied')))
                              .catch((ex) => toast.error(ex.message))
                          }
                        >
                          <Copy className="h-3.5 w-3.5" />
                          <span>{tr('复制', 'Copy')}</span>
                        </Button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200/80 bg-slate-50/70 px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900/50">
                      <div className="relative flex min-w-[180px] flex-1 items-center">
                        <Search aria-hidden="true" className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-slate-400" />
                        <input
                          ref={searchInputRef}
                          type="text"
                          value={searchQuery}
                          onChange={(e) => {
                            jumpSeqRef.current = 0;
                            setSearchQuery(e.target.value);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              jumpMatch(e.shiftKey ? -1 : 1);
                            } else if (e.key === 'Escape' && searchQuery) {
                              e.preventDefault();
                              jumpSeqRef.current = 0;
                              setSearchQuery('');
                            }
                          }}
                          aria-label={tr('搜索实时日志', 'Search live logs')}
                          placeholder={tr('搜索日志内容…（Enter 下一个 / Shift+Enter 上一个）', 'Search logs... (Enter next / Shift+Enter prev)')}
                          className="h-7 w-full rounded-md border border-slate-200 bg-white pl-7 pr-7 text-xs text-slate-800 outline-none transition placeholder:text-slate-400 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                        />
                        {searchQuery && (
                          <button
                            type="button"
                            onClick={() => {
                              jumpSeqRef.current = 0;
                              setSearchQuery('');
                              searchInputRef.current?.focus();
                            }}
                            aria-label={tr('清除搜索', 'Clear search')}
                            className="absolute right-1.5 rounded p-0.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>

                      {hasQuery && (
                        <span
                          className="shrink-0 font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400"
                          title={
                            searchResult.totalMatches > highlightableCount
                              ? tr(
                                  `共 ${searchResult.totalMatches} 处匹配（${searchResult.matchedLines} 行），高亮前 ${highlightableCount} 处`,
                                  `${searchResult.totalMatches} matches (${searchResult.matchedLines} lines); highlighting first ${highlightableCount}`,
                                )
                              : tr(`${searchResult.matchedLines} 行匹配`, `${searchResult.matchedLines} line(s) matched`)
                          }
                        >
                          {searchResult.totalMatches === 0
                            ? tr('无匹配', '0 matches')
                            : `${activeMatch + 1}/${searchResult.totalMatches}`}
                        </span>
                      )}

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          disabled={highlightableCount === 0}
                          onClick={() => jumpMatch(-1)}
                          aria-label={tr('上一个匹配', 'Previous match')}
                          title={tr('上一个匹配 (Shift+Enter)', 'Previous match (Shift+Enter)')}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800"
                        >
                          <ChevronUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={highlightableCount === 0}
                          onClick={() => jumpMatch(1)}
                          aria-label={tr('下一个匹配', 'Next match')}
                          title={tr('下一个匹配 (Enter)', 'Next match (Enter)')}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800"
                        >
                          <ChevronDown className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-pressed={caseSensitive}
                          onClick={() => {
                            jumpSeqRef.current = 0;
                            setCaseSensitive((v) => !v);
                          }}
                          title={tr('区分大小写', 'Match case')}
                          className={`inline-flex h-7 items-center justify-center rounded-md border px-2 font-mono text-[11px] font-medium transition ${
                            caseSensitive
                              ? 'border-indigo-400 bg-indigo-50 text-indigo-700 dark:border-indigo-500/60 dark:bg-indigo-500/20 dark:text-indigo-200'
                              : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800'
                          }`}
                        >
                          Aa
                        </button>
                        <button
                          type="button"
                          aria-pressed={filterLines}
                          onClick={() => {
                            jumpSeqRef.current = 0;
                            setFilterLines((v) => !v);
                          }}
                          title={tr('仅显示匹配行', 'Show matching lines only')}
                          className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition ${
                            filterLines
                              ? 'border-indigo-400 bg-indigo-50 text-indigo-700 dark:border-indigo-500/60 dark:bg-indigo-500/20 dark:text-indigo-200'
                              : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800'
                          }`}
                        >
                          <Filter className="h-3 w-3" />
                          <span>{tr('仅匹配行', 'Filter')}</span>
                        </button>
                      </div>
                    </div>

                    <pre
                      ref={allocLogRef}
                      className="h-[clamp(440px,calc(100dvh-420px),78dvh)] overflow-auto rounded-xl bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-100 whitespace-pre-wrap"
                    >
                      {!allocLogs
                        ? tr('等待日志…', 'Waiting for logs...')
                        : !hasQuery
                          ? allocLogs
                          : searchResult.segments.length === 0
                            ? tr('没有匹配的日志行', 'No matching log lines')
                            : searchResult.segments.map((seg, i) =>
                                seg.matchIndex === null ? (
                                  seg.text
                                ) : (
                                  <mark
                                    key={i}
                                    ref={seg.matchIndex === activeMatch ? activeMarkRef : null}
                                    className={
                                      seg.matchIndex === activeMatch
                                        ? 'rounded bg-amber-400 px-0.5 text-slate-950'
                                        : 'rounded bg-yellow-300/35 px-0.5 text-yellow-100'
                                    }
                                  >
                                    {seg.text}
                                  </mark>
                                ),
                              )}
                    </pre>
                  </div>
                )}
    </>
  );
}
