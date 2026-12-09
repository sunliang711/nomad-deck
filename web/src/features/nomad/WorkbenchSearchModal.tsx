import { ArrowUpRight, Search } from 'lucide-react';
import { Modal } from '../../components/UI';
import type { NomadWorkbenchState } from './useNomadWorkbench';

/** Global search results. */
export function WorkbenchSearchModal({ w }: { w: NomadWorkbenchState }) {
  const { namespace, searchQ, searchRes, setSearchRes, openJobRuntime, tr } = w;
  return (
    <Modal
      open={Boolean(searchRes)}
      title={tr(`全局搜索结果${searchQ.trim() ? `：${searchQ.trim()}` : ''}`, `Global Search Results${searchQ.trim() ? `: ${searchQ.trim()}` : ''}`)}
      onClose={() => setSearchRes(null)}
      wide
    >
      {searchRes && (() => {
        const matches = searchRes?.Matches || searchRes?.matches || {};
        const entries = Object.entries<any>(matches).filter(([, list]) => Array.isArray(list) && list.length > 0);
        if (entries.length === 0) {
          return (
            <div className="space-y-2 text-xs text-slate-500">
              <div>{tr('未找到匹配项。', 'No matching items found.')}</div>
              <details>
                <summary className="cursor-pointer hover:text-indigo-600">{tr('查看原始响应', 'View Raw Response')}</summary>
                <pre className="mt-2 max-h-48 overflow-auto rounded bg-slate-950 p-2 font-mono text-xs text-slate-100">
                  {JSON.stringify(searchRes, null, 2)}
                </pre>
              </details>
            </div>
          );
        }
        return (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 text-xs">
            {entries.map(([kind, list]) => (
              <div key={kind} className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-1.5">
                <div className="font-semibold text-slate-800 dark:text-slate-100">
                  {kind} ({list.length})
                </div>
                <ul className="space-y-1 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                  {list.slice(0, 8).map((item: any, idx: number) => {
                    const label = typeof item === 'string' ? item : item.ID || item.Name || JSON.stringify(item);
                    const isJobMatch = kind.toLowerCase() === 'jobs';
                    const jobId = typeof item === 'string' ? item : item.ID || item.Name;
                    const jobNs = (typeof item === 'object' && item?.Namespace) || (namespace === '*' ? 'default' : namespace);
                    return (
                      <li key={idx} className="truncate">
                        {isJobMatch && jobId ? (
                          <button
                            type="button"
                            onClick={() => {
                              setSearchRes(null);
                              openJobRuntime(jobId, jobNs);
                            }}
                            className="inline-flex items-center gap-1 text-left text-indigo-600 hover:underline dark:text-indigo-400"
                          >
                            <span>{label}</span>
                            <ArrowUpRight className="h-3 w-3" />
                          </button>
                        ) : (
                          label
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        );
      })()}
    </Modal>
  );
}
