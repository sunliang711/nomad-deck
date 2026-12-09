import { it } from 'node:test';
import assert from 'node:assert/strict';
import { dockerBatchCounts } from '../src/features/docker/batch.ts';

it('keeps a mixed batch active until every task has a terminal status', () => {
  const items = [{ node_id: 'a', task_id: '1' }, { node_id: 'b', task_id: '2' }, { node_id: 'c', task_id: '3' }];
  assert.deepEqual(dockerBatchCounts(items, { 1: 'success', 2: 'failed', 3: 'running' }), { total: 3, active: 1, success: 1, failed: 1 });
  assert.equal(dockerBatchCounts(items, { 1: 'success', 2: 'failed' }).active, 1);
  assert.equal(dockerBatchCounts([{ node_id: 'a', error: 'offline' }], {}).failed, 1);
});
