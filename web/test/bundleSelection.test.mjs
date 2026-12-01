import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyScopeDraft,
  hasMissingWorkloadSource,
  legacySelection,
  parseKVPaths,
  toggleBundleItem,
  workloadScopeField,
  workloadScopeType,
} from '../src/lib/bundleSelection.ts';

describe('bundleSelection helpers', () => {
  it('resolves workload scope type and source field', () => {
    assert.equal(workloadScopeType(['system_settings']), '');
    assert.equal(workloadScopeType(['nomad_jobs']), 'nomad');
    assert.equal(workloadScopeType(['vault_kv']), 'vault');
    assert.equal(workloadScopeType(['nomad_jobs', 'vault_kv']), 'integration');
    assert.equal(workloadScopeType(['vault_jwt_roles']), 'integration');

    assert.equal(workloadScopeField('nomad'), 'nomad_cluster_id');
    assert.equal(workloadScopeField('vault'), 'vault_cluster_id');
    assert.equal(workloadScopeField('integration'), 'integration_id');
    assert.equal(workloadScopeField(''), '');
    assert.ok(legacySelection(['audit_logs']).items.includes('audit_logs'));
  });

  it('resets selected source only when workload scope changes on toggle', () => {
    const start = {
      items: ['nomad_jobs'],
      nomad_cluster_id: 'nom-1',
      namespace: 'prod',
    };
    const sameScope = toggleBundleItem(start, 'system_settings', true);
    assert.equal(sameScope.nomad_cluster_id, 'nom-1');

    const changedScope = toggleBundleItem(sameScope, 'vault_kv', true);
    assert.equal(changedScope.nomad_cluster_id, '');
    assert.equal(changedScope.integration_id, '');
    assert.equal(changedScope.namespace, 'prod');
  });

  it('applies modal scope draft cleanly and detects missing source', () => {
    const base = { items: ['nomad_jobs', 'vault_kv'] };
    assert.equal(hasMissingWorkloadSource(base), true);
    assert.deepEqual(parseKVPaths('kv/app\n\n kv/db \r\n'), ['kv/app', 'kv/db']);

    const updated = applyScopeDraft(base, {
      sourceId: 'int-42',
      namespace: 'staging',
      pathText: 'kv/app\nkv/shared',
    });
    assert.equal(updated.integration_id, 'int-42');
    assert.equal(updated.nomad_cluster_id, '');
    assert.equal(updated.vault_cluster_id, '');
    assert.equal(updated.namespace, 'staging');
    assert.deepEqual(updated.paths, ['kv/app', 'kv/shared']);
    assert.equal(hasMissingWorkloadSource(updated), false);
  });
});
