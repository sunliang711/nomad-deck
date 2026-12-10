import { it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_JOB_SORT,
  compareNaturalText,
  defaultSortDirection,
  formatStoredJobSort,
  parseStoredJobSort,
  readStoredJobSort,
  sortJobs,
  toggleJobSort,
  writeStoredJobSort,
} from '../src/lib/jobSorting.ts';
import { fmtUnixNanoTime } from '../src/lib/api.ts';

function withMemoryStorage(run) {
  const store = new Map();
  const prev = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
    },
  };
  try {
    run();
  } finally {
    if (prev === undefined) delete globalThis.window;
    else globalThis.window = prev;
  }
}

it('defaults to updated descending and sorts by submit_time, modify index, then namespace/id', () => {
  assert.deepEqual(DEFAULT_JOB_SORT, { field: 'updated', direction: 'desc' });
  const jobs = [
    { id: 'job-2', namespace: 'default', status: 'running', stop: false, submit_time: 100, job_modify_index: 5 },
    { id: 'job-10', namespace: 'default', status: 'running', stop: false, submit_time: 300, job_modify_index: 2 },
    { id: 'alpha', namespace: 'prod', status: 'running', stop: false, submit_time: 200, job_modify_index: 9 },
    { id: 'beta', namespace: 'default', status: 'running', stop: false, submit_time: 200, job_modify_index: 12 },
    { id: 'same-a', namespace: 'default', status: 'running', stop: false, submit_time: 200, job_modify_index: 9 },
  ];

  const sorted = sortJobs(jobs, DEFAULT_JOB_SORT);
  assert.deepEqual(
    sorted.map((j) => `${j.namespace}:${j.id}`),
    ['default:job-10', 'default:beta', 'default:same-a', 'prod:alpha', 'default:job-2'],
  );
  // Original array must not be mutated.
  assert.equal(jobs[0].id, 'job-2');
});

it('uses natural numeric, case-insensitive ordering for ids and namespaces', () => {
  assert.ok(compareNaturalText('job-2', 'job-10') < 0);
  const jobs = [
    { id: 'job-10', namespace: 'team-b' },
    { id: 'Job-2', namespace: 'team-a' },
    { id: 'job-1', namespace: 'team-a' },
  ];
  assert.deepEqual(
    sortJobs(jobs, { field: 'id', direction: 'asc' }).map((j) => j.id),
    ['job-1', 'Job-2', 'job-10'],
  );
  assert.deepEqual(
    sortJobs(jobs, { field: 'namespace', direction: 'desc' }).map((j) => `${j.namespace}:${j.id}`),
    ['team-b:job-10', 'team-a:job-1', 'team-a:Job-2'],
  );
});

it('sorts status, type, and driver columns with empty drivers last', () => {
  const jobs = [
    { id: 'stopped-svc', namespace: 'default', status: 'dead', stop: true, type: 'service', drivers: [], submit_time: 500 },
    { id: 'running-batch', namespace: 'default', status: 'running', stop: false, type: 'batch', drivers: ['raw_exec'], submit_time: 300 },
    { id: 'pending-sys', namespace: 'default', status: 'pending', stop: false, type: 'system', drivers: ['docker'], submit_time: 400 },
  ];

  assert.deepEqual(
    sortJobs(jobs, { field: 'status', direction: 'asc' }).map((j) => j.id),
    ['pending-sys', 'running-batch', 'stopped-svc'],
  );
  assert.deepEqual(
    sortJobs(jobs, { field: 'type', direction: 'asc' }).map((j) => j.id),
    ['running-batch', 'stopped-svc', 'pending-sys'],
  );
  assert.deepEqual(
    sortJobs(jobs, { field: 'driver', direction: 'asc' }).map((j) => j.id),
    ['pending-sys', 'running-batch', 'stopped-svc'],
  );
  assert.deepEqual(
    sortJobs(jobs, { field: 'driver', direction: 'desc' }).map((j) => j.id),
    ['running-batch', 'pending-sys', 'stopped-svc'],
  );
});

it('toggles directions per column defaults and persists valid preferences', () => {
  assert.equal(defaultSortDirection('updated'), 'desc');
  assert.equal(defaultSortDirection('id'), 'asc');

  const toggledId = toggleJobSort(DEFAULT_JOB_SORT, 'id');
  assert.deepEqual(toggledId, { field: 'id', direction: 'asc' });
  assert.deepEqual(toggleJobSort(toggledId, 'id'), { field: 'id', direction: 'desc' });
  assert.deepEqual(toggleJobSort(toggledId, 'updated'), { field: 'updated', direction: 'desc' });

  assert.deepEqual(parseStoredJobSort(''), DEFAULT_JOB_SORT);
  assert.deepEqual(parseStoredJobSort('bogus:asc'), DEFAULT_JOB_SORT);
  assert.deepEqual(parseStoredJobSort('id:sideways'), DEFAULT_JOB_SORT);
  assert.deepEqual(parseStoredJobSort('driver:desc'), { field: 'driver', direction: 'desc' });

  withMemoryStorage(() => {
    assert.deepEqual(readStoredJobSort(), DEFAULT_JOB_SORT);
    writeStoredJobSort({ field: 'status', direction: 'asc' });
    assert.equal(formatStoredJobSort({ field: 'status', direction: 'asc' }), 'status:asc');
    assert.deepEqual(readStoredJobSort(), { field: 'status', direction: 'asc' });
  });
});

it('formats Nomad nanosecond submit timestamps safely', () => {
  assert.equal(fmtUnixNanoTime(0, 'zh'), '-');
  assert.equal(fmtUnixNanoTime(null, 'zh'), '-');
  assert.equal(fmtUnixNanoTime(undefined, 'en'), '-');
  const formatted = fmtUnixNanoTime(1_700_000_000_000_000_000, 'en');
  assert.notEqual(formatted, '-');
  assert.ok(formatted.includes('2023'));
});
