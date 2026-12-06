import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanupEligibleAt, compareVersions, groupCacheEntries, keepReasonText } from '../src/lib/releaseCache.ts';

const tr = (zh) => zh;
const entry = (over) => ({
  id: over.id,
  kind: 'hashicorp',
  product: 'nomad',
  version: '1.9.0',
  upstream: '1.9.0',
  platform: 'linux/amd64',
  size_bytes: 100,
  cached_at: '2026-01-01T00:00:00Z',
  last_used_at: '2026-01-01T00:00:00Z',
  complete: true,
  keep: [],
  stale: false,
  ...over,
});

describe('releaseCache helpers', () => {
  it('compares versions numerically', () => {
    assert.ok(compareVersions('1.10.0', '1.9.3') > 0);
    assert.ok(compareVersions('v1.8.0', 'v1.9.1') < 0);
    assert.equal(compareVersions('27.3.1', '27.3.1'), 0);
  });

  it('groups by product and Docker target, newest first', () => {
    const groups = groupCacheEntries(
      [
        entry({ id: 'd1', kind: 'docker', product: 'docker-ce', version: '5:26.1.0-1', upstream: '26.1.0', platform: 'ubuntu-jammy/amd64' }),
        entry({ id: 'v1', product: 'vault', version: '1.18.0', upstream: '1.18.0' }),
        entry({ id: 'n1', version: '1.9.3', upstream: '1.9.3', size_bytes: 50 }),
        entry({ id: 'n2', version: '1.10.0', upstream: '1.10.0' }),
        entry({ id: 'c1', kind: 'cni', product: 'cni', version: 'v1.9.0', upstream: 'v1.9.0' }),
        entry({ id: 'd2', kind: 'docker', product: 'docker-ce', version: '5:27.3.1-1', upstream: '27.3.1', platform: 'ubuntu-jammy/amd64' }),
      ],
      tr,
    );
    assert.deepEqual(
      groups.map((g) => g.title),
      ['Nomad', 'Vault', 'CNI 插件', 'Docker · ubuntu-jammy/amd64'],
    );
    assert.deepEqual(groups[0].entries.map((e) => e.id), ['n2', 'n1']);
    assert.equal(groups[0].totalBytes, 150);
    assert.deepEqual(groups[3].entries.map((e) => e.id), ['d2', 'd1']);
  });

  it('describes keep reasons and the cleanup date', () => {
    assert.equal(keepReasonText({ type: 'cluster_current', name: 'prod' }, tr), '集群 prod 正在使用');
    assert.equal(keepReasonText({ type: 'host_docker', name: 'h1' }, tr), '主机 h1 已安装');
    const at = cleanupEligibleAt(entry({ id: 'x', last_used_at: '2026-01-01T00:00:00Z' }), 90);
    assert.equal(at.toISOString(), '2026-04-01T00:00:00.000Z');
  });
});
