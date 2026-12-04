import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  hasCustomHCLClientNetworkOverride,
  normalizeClusterPreferredFamily,
  normalizeNodePreferredFamily,
} from '../src/lib/nomadClientNetwork.ts';

describe('nomadClientNetwork helpers', () => {
  it('defaults cluster preferred_address_family to ipv4 when unset or invalid', () => {
    assert.equal(normalizeClusterPreferredFamily(''), 'ipv4');
    assert.equal(normalizeClusterPreferredFamily(undefined), 'ipv4');
    assert.equal(normalizeClusterPreferredFamily('unknown'), 'ipv4');
    assert.equal(normalizeClusterPreferredFamily('ipv6'), 'ipv6');
    assert.equal(normalizeClusterPreferredFamily('auto'), 'auto');
  });

  it('keeps node preferred_address_family empty for cluster inheritance', () => {
    assert.equal(normalizeNodePreferredFamily(''), '');
    assert.equal(normalizeNodePreferredFamily(undefined), '');
    assert.equal(normalizeNodePreferredFamily('ipv4'), 'ipv4');
    assert.equal(normalizeNodePreferredFamily('ipv6'), 'ipv6');
    assert.equal(normalizeNodePreferredFamily('auto'), 'auto');
  });

  it('detects active preferred_address_family and network_interface overrides in custom HCL', () => {
    assert.equal(hasCustomHCLClientNetworkOverride(''), false);
    assert.equal(hasCustomHCLClientNetworkOverride('# preferred_address_family = "ipv4"\nlimits { http_max_conns_per_client = 200 }'), false);
    assert.equal(hasCustomHCLClientNetworkOverride('// network_interface = "lo"'), false);
    assert.equal(hasCustomHCLClientNetworkOverride('client {\n  preferred_address_family = "ipv4"\n}'), true);
    assert.equal(hasCustomHCLClientNetworkOverride('client {\n  network_interface = "ens18"\n}'), true);
  });
});
