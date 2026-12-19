import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultBundleSelection,
  legacySelection,
  toggleBundleItem,
  workloadScopeType,
} from '../src/lib/bundleSelection.ts';

describe('bundleSelection helpers', () => {
  it('returns the same default workload selection as system migration', () => {
    const first = defaultBundleSelection();
    const second = defaultBundleSelection();
    assert.deepEqual(first, { items: ['nomad_jobs', 'vault_kv', 'consul_kv', 'vault_jwt_roles', 'safekeep_config', 'smtp_config'] });
    first.items.push('admins');
    assert.deepEqual(second, { items: ['nomad_jobs', 'vault_kv', 'consul_kv', 'vault_jwt_roles', 'safekeep_config', 'smtp_config'] });
  });

  it('resolves target types for legacy bundles', () => {
    assert.equal(workloadScopeType(['system_settings']), '');
    assert.equal(workloadScopeType(['nomad_jobs']), 'nomad');
    assert.equal(workloadScopeType(['vault_kv']), 'vault');
    assert.equal(workloadScopeType(['nomad_jobs', 'vault_kv']), 'integration');
    assert.equal(workloadScopeType(['vault_jwt_roles']), 'integration');
    assert.ok(legacySelection(['audit_logs']).items.includes('audit_logs'));
  });

  it('emits only data categories when editing a legacy selection', () => {
    const previous = { items: ['nomad_jobs'], nomad_cluster_id: 'old-nomad', namespace: 'prod', paths: ['secret/app'] };
    const selected = toggleBundleItem(previous, 'vault_kv', true);
    assert.deepEqual(selected, { items: ['nomad_jobs', 'vault_kv'] });
    assert.deepEqual(toggleBundleItem(selected, 'vault_kv', true), selected);
    assert.deepEqual(toggleBundleItem(selected, 'nomad_jobs', false), { items: ['vault_kv'] });
    assert.equal(workloadScopeType(['safekeep_config']), '');
    assert.deepEqual(toggleBundleItem({ items: [] }, 'safekeep_config', true), { items: ['safekeep_config'] });
  });
});
