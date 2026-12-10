export type JobStatusFilter = 'all' | 'running' | 'pending' | 'stopped';

export const DEFAULT_JOB_STATUS_FILTER: JobStatusFilter = 'running';

export interface JobLike {
  id: string;
  namespace?: string;
  status?: string;
  stop?: boolean;
}

/**
 * Returns true when a job is already stopped or finished (`stop` flag, `dead`, or `purged`).
 */
export function isJobStopped(job: Pick<JobLike, 'status' | 'stop'>): boolean {
  return Boolean(job.stop || job.status === 'dead' || job.status === 'purged');
}

/**
 * Returns the normalized lifecycle status bucket used by Job Center filters.
 */
export function jobEffectiveStatus(job: Pick<JobLike, 'status' | 'stop'>): Exclude<JobStatusFilter, 'all'> {
  if (isJobStopped(job)) return 'stopped';
  if (job.status === 'running') return 'running';
  return 'pending';
}

/**
 * Builds a namespace-qualified key so identically named jobs across namespaces
 * remain distinct when the user views all namespaces (`*`).
 */
export function jobSelectionKey(job: Pick<JobLike, 'id' | 'namespace'>, fallbackNamespace: string): string {
  return `${job.namespace || fallbackNamespace}:${job.id}`;
}

/**
 * Keeps only selection keys that still exist in the current visible list so
 * hidden or removed jobs are never carried over across filter/cluster changes.
 */
export function pruneSelectedJobKeys<T extends JobLike>(
  selectedKeys: string[],
  visibleJobs: T[],
  fallbackNamespace: string,
): string[] {
  if (selectedKeys.length === 0 || visibleJobs.length === 0) return [];
  const visibleSet = new Set(visibleJobs.map((job) => jobSelectionKey(job, fallbackNamespace)));
  return selectedKeys.filter((key) => visibleSet.has(key));
}

/**
 * Toggles selection for all currently visible jobs without affecting anything hidden.
 */
export function toggleAllVisibleJobs<T extends JobLike>(
  selectedKeys: string[],
  visibleJobs: T[],
  checked: boolean,
  fallbackNamespace: string,
): string[] {
  const visibleKeys = visibleJobs.map((job) => jobSelectionKey(job, fallbackNamespace));
  const visibleSet = new Set(visibleKeys);
  const preserved = selectedKeys.filter((key) => !visibleSet.has(key));
  return checked ? [...preserved, ...visibleKeys] : preserved;
}

/**
 * Splits currently selected jobs into active (`running`/`pending`) and `stopped`
 * buckets so batch purge confirmations can highlight active-service impact.
 */
export function partitionSelectedJobs<T extends JobLike>(
  selectedKeys: string[],
  jobs: T[],
  fallbackNamespace: string,
): { selected: T[]; active: T[]; stopped: T[] } {
  if (selectedKeys.length === 0 || jobs.length === 0) {
    return { selected: [], active: [], stopped: [] };
  }
  const keySet = new Set(selectedKeys);
  const selected: T[] = [];
  const active: T[] = [];
  const stopped: T[] = [];
  for (const job of jobs) {
    if (!keySet.has(jobSelectionKey(job, fallbackNamespace))) continue;
    selected.push(job);
    if (jobEffectiveStatus(job) === 'stopped') {
      stopped.push(job);
    } else {
      active.push(job);
    }
  }
  return { selected, active, stopped };
}

/**
 * Runs an async task across items with bounded concurrency and collects all
 * successes and errors without aborting on the first failure.
 */
export async function runBatchWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<{ succeeded: T[]; failed: Array<{ item: T; error: string }> }> {
  if (items.length === 0) return { succeeded: [], failed: [] };
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const succeeded: T[] = [];
  const failed: Array<{ item: T; error: string }> = [];
  let cursor = 0;

  const runWorker = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      const item = items[idx];
      try {
        await worker(item);
        succeeded.push(item);
      } catch (ex: any) {
        failed.push({ item, error: ex?.message || String(ex) });
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return { succeeded, failed };
}
