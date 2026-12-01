import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyOriginState,
  getOriginStatus,
  selectableConflictKeys,
  sortWorkloadOrigins,
  summarizeOriginProgress,
  workloadActionLabels,
} from '../src/lib/workloadMigration.ts';

const zh = (z) => z;

describe('workloadMigration helpers', () => {
  it('orders Vault origins before Nomad origins while preserving order within each type', () => {
    const sorted = sortWorkloadOrigins([
      { id: 'n1', name: 'nomad-a', type: 'nomad' },
      { id: 'v1', name: 'vault-a', type: 'vault' },
      { id: 'n2', name: 'nomad-b', type: 'nomad' },
      { id: 'v2', name: 'vault-b', type: 'vault' },
    ]);
    assert.deepEqual(sorted.map((o) => o.id), ['v1', 'v2', 'n1', 'n2']);
  });

  it('derives independent per-origin status and progress summary', () => {
    const origins = [
      { id: 'v1', name: 'vault-a', type: 'vault' },
      { id: 'n1', name: 'nomad-a', type: 'nomad' },
    ];
    const states = {
      v1: { ...emptyOriginState(), target: 'vault:t1', result: { applied: ['kv:secret/a'], skipped: [] } },
      n1: {
        ...emptyOriginState(),
        target: 'nomad:t2',
        preview: { items: [], blocked: ['目标 Nomad 缺少命名空间 prod'], warnings: [] },
      },
    };
    assert.equal(getOriginStatus(states.v1).key, 'imported');
    assert.equal(getOriginStatus(states.n1).key, 'blocked');
    assert.deepEqual(summarizeOriginProgress(origins, states), {
      total: 2,
      completed: 1,
      ready: 0,
      blocked: 1,
    });
  });

  it('returns cluster-specific labels for vault, nomad, and legacy integration scopes', () => {
    assert.equal(workloadActionLabels('vault', zh).applyButton, '恢复该 Vault 数据');
    assert.equal(workloadActionLabels('nomad', zh).applyButton, '恢复该 Nomad Job');
    assert.equal(workloadActionLabels('integration', zh).applyButton, '恢复联动资源');
  });

  it('extracts only non-skipped conflict item keys for select-all overwrite actions', () => {
    assert.deepEqual(selectableConflictKeys(null), []);
    assert.deepEqual(
      selectableConflictKeys({
        blocked: [],
        warnings: [],
        items: [
          { key: 'kv:secret/new', name: 'secret/new', kind: 'kv' },
          { key: 'policy:default', name: 'default', kind: 'policy', conflict: true, skip: true },
          { key: 'policy:demo', name: 'demo', kind: 'policy', conflict: true },
          { key: 'role:jwt-nomad/web', name: 'jwt-nomad/web', kind: 'role', conflict: true },
        ],
      }),
      ['policy:demo', 'role:jwt-nomad/web'],
    );
  });
});
