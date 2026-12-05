import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { composeDraft, countOverrides, formManagedKeysInHCL, normalizeOverrides, toggleOverride } from '../src/lib/clientInheritance.ts';

const tr = (zh) => zh;

describe('client inheritance helpers', () => {
  const defaults = { cni: true, raw_exec: true, node_pool: 'pool-a', docker: { volumes: true }, driver_denylist: [], extra_denylist: '', cpu_total_compute: '', meta: [{ key: 'env', value: 'prod' }] };
  const own = { cni: false, raw_exec: false, node_pool: 'edge', docker: { volumes: false }, driver_denylist: ['java'], extra_denylist: '', cpu_total_compute: '', meta: [{ key: 'zone', value: 'z1' }] };

  it('shows defaults for inherited groups and own values for overridden ones', () => {
    const d = composeDraft(defaults, own, ['node_pool']);
    assert.equal(d.cni, true);
    assert.equal(d.raw_exec, true);
    assert.equal(d.node_pool, 'edge');
    assert.deepEqual(d.driver_denylist, []);
    assert.deepEqual(d.meta, [{ key: 'zone', value: 'z1' }]);
  });

  it('starts an override from the cluster value and reverts to it', () => {
    const on = toggleOverride(composeDraft(defaults, own, []), defaults, [], 'raw_exec', true);
    assert.deepEqual(on.overrides, ['raw_exec']);
    assert.equal(on.draft.raw_exec, true);
    const off = toggleOverride({ ...on.draft, raw_exec: false }, defaults, on.overrides, 'raw_exec', false);
    assert.deepEqual(off.overrides, []);
    assert.equal(off.draft.raw_exec, true);
  });

  it('counts overrides of client members only and normalizes input', () => {
    assert.deepEqual(normalizeOverrides(['bogus', 'cni', 'raw_exec']), ['cni', 'raw_exec']);
    assert.deepEqual(
      countOverrides([
        { role: 'client', config: { overrides: ['cni'] } },
        { role: 'server_client', config: { overrides: ['cni', 'docker'] } },
        { role: 'server', config: { overrides: ['cni'] } },
      ]),
      { cni: 2, docker: 1 },
    );
  });

  it('detects form-managed keys in custom HCL', () => {
    assert.deepEqual(formManagedKeysInHCL('client {\n  meta {\n    env = "x"\n  }\n}', tr), ['Client Meta']);
    assert.deepEqual(formManagedKeysInHCL('plugin "raw_exec" {\n  config { enabled = true }\n}', tr), ['raw_exec 驱动']);
    assert.deepEqual(formManagedKeysInHCL('client {\n  reserved {\n    memory = 256\n  }\n}', tr), []);
    assert.deepEqual(formManagedKeysInHCL('limits {\n  http_max_conns_per_client = 200\n}', tr), []);
  });
});
