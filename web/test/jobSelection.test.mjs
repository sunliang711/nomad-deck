import { it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_JOB_STATUS_FILTER,
  isJobStopped,
  jobEffectiveStatus,
  jobSelectionKey,
  partitionSelectedJobs,
  pruneSelectedJobKeys,
  runBatchWithConcurrency,
  toggleAllVisibleJobs,
} from '../src/lib/jobSelection.ts';

it('defaults Job Center status filter to running and buckets job statuses accurately', () => {
  assert.equal(DEFAULT_JOB_STATUS_FILTER, 'running');
  assert.equal(isJobStopped({ status: 'running', stop: false }), false);
  assert.equal(isJobStopped({ status: 'running', stop: true }), true);
  assert.equal(isJobStopped({ status: 'dead', stop: false }), true);
  assert.equal(isJobStopped({ status: 'purged', stop: false }), true);
  assert.equal(jobEffectiveStatus({ status: 'running', stop: false }), 'running');
  assert.equal(jobEffectiveStatus({ status: 'running', stop: true }), 'stopped');
  assert.equal(jobEffectiveStatus({ status: 'dead', stop: false }), 'stopped');
  assert.equal(jobEffectiveStatus({ status: 'pending', stop: false }), 'pending');
});

it('uses namespace-qualified keys and keeps selections scoped to visible jobs', () => {
  const jobs = [
    { id: 'api', namespace: 'default', status: 'running', stop: false },
    { id: 'api', namespace: 'prod', status: 'dead', stop: true },
    { id: 'worker', status: 'pending', stop: false },
  ];
  assert.equal(jobSelectionKey(jobs[0], 'default'), 'default:api');
  assert.equal(jobSelectionKey(jobs[1], 'default'), 'prod:api');
  assert.equal(jobSelectionKey(jobs[2], 'team-a'), 'team-a:worker');

  const selectedAllVisible = toggleAllVisibleJobs(['hidden:old'], [jobs[0], jobs[1]], true, 'default');
  assert.deepEqual(selectedAllVisible, ['hidden:old', 'default:api', 'prod:api']);

  // Unselecting all visible leaves non-visible keys untouched until pruned.
  assert.deepEqual(toggleAllVisibleJobs(selectedAllVisible, [jobs[0]], false, 'default'), ['hidden:old', 'prod:api']);

  // Pruning removes keys that are no longer visible (filter/cluster/search change).
  assert.deepEqual(pruneSelectedJobKeys(selectedAllVisible, [jobs[0]], 'default'), ['default:api']);
});

it('partitions selected jobs into active vs stopped and handles partial batch failures', async () => {
  const jobs = [
    { id: 'web', namespace: 'default', status: 'running', stop: false },
    { id: 'migrator', namespace: 'default', status: 'pending', stop: false },
    { id: 'cron-1', namespace: 'default', status: 'dead', stop: true },
  ];
  const { selected, active, stopped } = partitionSelectedJobs(['default:web', 'default:cron-1'], jobs, 'default');
  assert.deepEqual(selected.map((j) => j.id), ['web', 'cron-1']);
  assert.deepEqual(active.map((j) => j.id), ['web']);
  assert.deepEqual(stopped.map((j) => j.id), ['cron-1']);

  const res = await runBatchWithConcurrency(jobs, 2, async (job) => {
    if (job.id === 'migrator') throw new Error('boom');
  });
  assert.deepEqual(res.succeeded.map((j) => j.id).sort(), ['cron-1', 'web']);
  assert.equal(res.failed.length, 1);
  assert.equal(res.failed[0].item.id, 'migrator');
  assert.equal(res.failed[0].error, 'boom');
});
