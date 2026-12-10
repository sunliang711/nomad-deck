import { type JobLike, jobEffectiveStatus } from './jobSelection.ts';
import { readStoredSelection, writeStoredSelection } from './selectionMemory.ts';

export type JobSortField = 'updated' | 'id' | 'status' | 'type' | 'driver' | 'namespace';
export type SortDirection = 'asc' | 'desc';

export interface JobSortState {
  field: JobSortField;
  direction: SortDirection;
}

export interface SortableJobLike extends JobLike {
  type?: string;
  drivers?: string[];
  submit_time?: number;
  job_modify_index?: number;
}

export const JOB_CENTER_SORT_KEY = 'nd_job_center_sort';
export const DEFAULT_JOB_SORT: JobSortState = { field: 'updated', direction: 'desc' };

const VALID_FIELDS = new Set<JobSortField>(['updated', 'id', 'status', 'type', 'driver', 'namespace']);
const naturalCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Returns the default sort direction when switching to a given field. */
export function defaultSortDirection(field: JobSortField): SortDirection {
  return field === 'updated' ? 'desc' : 'asc';
}

/** Toggles direction if `field` is active, otherwise activates `field` with its default direction. */
export function toggleJobSort(current: JobSortState, field: JobSortField): JobSortState {
  if (current.field === field) {
    return { field, direction: current.direction === 'asc' ? 'desc' : 'asc' };
  }
  return { field, direction: defaultSortDirection(field) };
}

/** Formats a sort state into a compact storage string. */
export function formatStoredJobSort(sort: JobSortState): string {
  return `${sort.field}:${sort.direction}`;
}

/** Parses a persisted sort string, falling back to `DEFAULT_JOB_SORT` when invalid. */
export function parseStoredJobSort(raw: string): JobSortState {
  const [rawField = '', rawDir = ''] = raw.trim().split(':');
  if (!VALID_FIELDS.has(rawField as JobSortField)) return DEFAULT_JOB_SORT;
  if (rawDir !== 'asc' && rawDir !== 'desc') return DEFAULT_JOB_SORT;
  return { field: rawField as JobSortField, direction: rawDir };
}

/** Reads the persisted Job Center sort preference from localStorage. */
export function readStoredJobSort(): JobSortState {
  return parseStoredJobSort(readStoredSelection(JOB_CENTER_SORT_KEY));
}

/** Saves the Job Center sort preference to localStorage. */
export function writeStoredJobSort(sort: JobSortState): void {
  writeStoredSelection(JOB_CENTER_SORT_KEY, formatStoredJobSort(sort));
}

/** Compares two strings in natural numeric, case-insensitive order with deterministic tie-breaking. */
export function compareNaturalText(a: string, b: string): number {
  const diff = naturalCollator.compare(a, b);
  if (diff !== 0) return diff;
  return a < b ? -1 : a > b ? 1 : 0;
}

function statusSortRank(job: Pick<JobLike, 'status' | 'stop'>): number {
  const bucket = jobEffectiveStatus(job);
  if (bucket === 'pending') return 0;
  if (bucket === 'running') return 1;
  return 2;
}

function compareNamespaceAndId(a: SortableJobLike, b: SortableJobLike): number {
  const nsDiff = compareNaturalText(a.namespace || 'default', b.namespace || 'default');
  if (nsDiff !== 0) return nsDiff;
  return compareNaturalText(a.id || '', b.id || '');
}

function compareUpdatedDesc(a: SortableJobLike, b: SortableJobLike): number {
  const timeDiff = (b.submit_time || 0) - (a.submit_time || 0);
  if (timeDiff !== 0) return timeDiff;
  const modDiff = (b.job_modify_index || 0) - (a.job_modify_index || 0);
  if (modDiff !== 0) return modDiff;
  return compareNamespaceAndId(a, b);
}

/** Returns a newly sorted copy of `jobs` according to `sort`. */
export function sortJobs<T extends SortableJobLike>(jobs: readonly T[], sort: JobSortState): T[] {
  const factor = sort.direction === 'asc' ? 1 : -1;
  return [...jobs].sort((a, b) => {
    switch (sort.field) {
      case 'updated': {
        const timeDiff = (a.submit_time || 0) - (b.submit_time || 0);
        if (timeDiff !== 0) return timeDiff * factor;
        const modDiff = (a.job_modify_index || 0) - (b.job_modify_index || 0);
        if (modDiff !== 0) return modDiff * factor;
        return compareNamespaceAndId(a, b);
      }
      case 'id': {
        const idDiff = compareNaturalText(a.id || '', b.id || '');
        if (idDiff !== 0) return idDiff * factor;
        return compareNaturalText(a.namespace || 'default', b.namespace || 'default');
      }
      case 'status': {
        const rankDiff = statusSortRank(a) - statusSortRank(b);
        if (rankDiff !== 0) return rankDiff * factor;
        return compareUpdatedDesc(a, b);
      }
      case 'type': {
        const typeDiff = compareNaturalText(a.type || 'service', b.type || 'service');
        if (typeDiff !== 0) return typeDiff * factor;
        return compareNamespaceAndId(a, b);
      }
      case 'driver': {
        const da = (Array.isArray(a.drivers) ? a.drivers : []).join(', ');
        const db = (Array.isArray(b.drivers) ? b.drivers : []).join(', ');
        if (!da && db) return 1;
        if (da && !db) return -1;
        const driverDiff = compareNaturalText(da, db);
        if (driverDiff !== 0) return driverDiff * factor;
        return compareNamespaceAndId(a, b);
      }
      case 'namespace': {
        const nsDiff = compareNaturalText(a.namespace || 'default', b.namespace || 'default');
        if (nsDiff !== 0) return nsDiff * factor;
        return compareNaturalText(a.id || '', b.id || '');
      }
    }
  });
}
