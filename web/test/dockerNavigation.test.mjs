import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dockerHostPath, dockerMatrixPath, legacyDockerHostPath } from '../src/features/docker/navigation.ts';

describe('Docker host navigation', () => {
  it('opens a specific host overview and encodes the host ID', () => {
    assert.equal(dockerHostPath('host / one'), '/docker/hosts/host%20%2F%20one');
    assert.equal(dockerHostPath('host-b', 'inspect'), '/docker/hosts/host-b?tab=inspect');
    assert.equal(dockerHostPath('host-b', 'proxy'), '/docker/hosts/host-b?tab=proxy');
  });

  it('preserves matrix filters without leaking another host or cluster', () => {
    const current = new URLSearchParams('q=worker&mode=managed&node=host-a&cluster=cluster-a&tab=clusters');
    assert.equal(dockerHostPath('host-b', 'config', current), '/docker/hosts/host-b?q=worker&mode=managed&tab=config');
    assert.equal(dockerMatrixPath(current), '/docker?q=worker&mode=managed');
    assert.equal(current.get('node'), 'host-a');
  });

  it('migrates legacy configuration and inspection links to the same host', () => {
    for (const tab of ['config', 'proxy', 'inspect']) {
      assert.equal(
        legacyDockerHostPath(new URLSearchParams(`node=host-b&tab=${tab}`)),
        `/docker/hosts/host-b?tab=${tab}`,
      );
    }
    assert.equal(legacyDockerHostPath(new URLSearchParams('node=host-b')), '/docker/hosts/host-b');
  });

  it('keeps cluster links and links without an explicit host at the top level', () => {
    assert.equal(legacyDockerHostPath(new URLSearchParams('node=host-b&tab=clusters')), null);
    assert.equal(legacyDockerHostPath(new URLSearchParams('tab=config')), null);
    assert.equal(dockerMatrixPath(), '/docker');
  });
});
