import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { infraHostPath, infraListPath } from '../src/features/hosts/navigation.ts';

describe('Infra host navigation', () => {
  it('builds host detail paths with encoded ID and optional sub-tab', () => {
    assert.equal(infraHostPath('host / one'), '/infra/hosts/host%20%2F%20one');
    assert.equal(infraHostPath('host-a', 'overview'), '/infra/hosts/host-a');
    assert.equal(infraHostPath('host-a', 'preflight'), '/infra/hosts/host-a?tab=preflight');
    assert.equal(infraHostPath('host-a', 'identity'), '/infra/hosts/host-a?tab=identity');
    assert.equal(infraHostPath('host-a', 'proxy'), '/infra/hosts/host-a?tab=proxy');
    assert.equal(infraHostPath('host-a', 'firewall'), '/infra/hosts/host-a?tab=firewall');
  });

  it('builds top-level infra list paths', () => {
    assert.equal(infraListPath(), '/infra');
    assert.equal(infraListPath('nodes'), '/infra');
    assert.equal(infraListPath('keys'), '/infra?tab=keys');
  });
});
