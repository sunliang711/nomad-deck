import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { desiredGroupCounts } from '../src/lib/jobRuntimeCounts.ts';

describe('desired replica counts', () => {
  it('uses the safe definition summary including zero before allocations exist', () => {
    for (const count of [0, 2, 3]) {
      assert.deepEqual(desiredGroupCounts({ job: { summary: { groups: [{ name: 'app', count }] } } }), { app: count });
    }
  });
  it('reads the nested admin definition and never infers a target from runtime state', () => {
    assert.deepEqual(desiredGroupCounts({ job: { job: { TaskGroups: [{ Name: 'app', Count: 3 }] } } }), { app: 3 });
    assert.deepEqual(desiredGroupCounts({ job: { Summary: { app: { Running: 1, Failed: 2 } } } }), {});
    assert.deepEqual(desiredGroupCounts(null), {});
  });
});
