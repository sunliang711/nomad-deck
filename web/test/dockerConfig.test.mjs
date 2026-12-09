import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDaemonJSONPreview,
  buildDockerConfigPayload,
  DOCKER_IPV6_SNIPPET,
  dockerConfigDraftFrom,
  emptyDockerConfigDraft,
  mergeExtraDaemonJSONSnippet,
  parseExtraDaemonJSON,
} from '../src/features/docker/config.ts';

describe('dockerConfig helpers', () => {
  it('hydrates draft from cluster/host config with encrypted password flag and extra_daemon_json', () => {
    const draft = dockerConfigDraftFrom({
      registry_mirrors: ['https://m1.example.com', 'https://m2.example.com'],
      data_root: '/data/docker',
      log_max_size: '100m',
      log_max_file: 5,
      pull_proxy: {
        mode: 'custom',
        url: 'http://10.0.0.2:3128',
        username: 'alice',
        password_set: true,
        no_proxy: ['registry.internal', '10.0.0.0/8'],
      },
      extra_daemon_json: {
        ipv6: true,
        'fixed-cidr-v6': 'fd00::/80',
        ip6tables: true,
      },
    });
    assert.equal(draft.registry_mirrors, 'https://m1.example.com, https://m2.example.com');
    assert.equal(draft.data_root, '/data/docker');
    assert.equal(draft.log_max_size, '100m');
    assert.equal(draft.log_max_file, '5');
    assert.equal(draft.pull_proxy_mode, 'custom');
    assert.equal(draft.pull_proxy_password_set, true);
    assert.equal(draft.pull_proxy_no_proxy, 'registry.internal, 10.0.0.0/8');
    assert.deepEqual(JSON.parse(draft.extra_daemon_json), {
      'fixed-cidr-v6': 'fd00::/80',
      ip6tables: true,
      ipv6: true,
    });
  });

  it('builds external-mode payload with pull_proxy only and respects includeDataRoot', () => {
    const draft = {
      ...emptyDockerConfigDraft(),
      registry_mirrors: 'https://m1.example.com',
      data_root: '/mnt/docker',
      log_max_size: '80m',
      log_max_file: '4',
      pull_proxy_mode: 'custom',
      pull_proxy_url: 'http://proxy.internal:3128',
      pull_proxy_username: 'ops',
      pull_proxy_password: 'secret',
      pull_proxy_no_proxy: '127.0.0.1, localhost',
      extra_daemon_json: JSON.stringify(DOCKER_IPV6_SNIPPET),
    };

    const ext = buildDockerConfigPayload(draft, { externalOnly: true });
    assert.equal('registry_mirrors' in ext, false);
    assert.equal('data_root' in ext, false);
    assert.equal('log_max_size' in ext, false);
    assert.equal('extra_daemon_json' in ext, false);
    assert.equal(ext.pull_proxy.mode, 'custom');
    assert.equal(ext.pull_proxy_password, 'secret');
    assert.deepEqual(ext.pull_proxy.no_proxy, ['127.0.0.1', 'localhost']);

    const full = buildDockerConfigPayload(draft, { includeDataRoot: true });
    assert.deepEqual(full.registry_mirrors, ['https://m1.example.com']);
    assert.equal(full.data_root, '/mnt/docker');
    assert.equal(full.log_max_size, '80m');
    assert.equal(full.log_max_file, 4);
    assert.deepEqual(full.extra_daemon_json, DOCKER_IPV6_SNIPPET);
  });

  it('validates extra_daemon_json and rejects reserved keys, non-objects, and null values', () => {
    assert.deepEqual(parseExtraDaemonJSON('   '), { ok: true, value: {} });
    assert.equal(parseExtraDaemonJSON('{bad').ok, false);
    assert.deepEqual(parseExtraDaemonJSON('[]'), { ok: false, error: { code: 'not_object' } });
    assert.deepEqual(parseExtraDaemonJSON('{"live-restore": false}'), {
      ok: false,
      error: { code: 'reserved_key', key: 'live-restore' },
    });
    assert.deepEqual(parseExtraDaemonJSON('{"ipv6": null}'), {
      ok: false,
      error: { code: 'null_value', key: 'ipv6' },
    });
    assert.deepEqual(parseExtraDaemonJSON('{" ": true}'), {
      ok: false,
      error: { code: 'empty_key', key: ' ' },
    });
  });

  it('merges preset snippets without overwriting existing custom keys and builds live preview', () => {
    const merged = mergeExtraDaemonJSONSnippet('{"fixed-cidr-v6": "fd01::/80", "mtu": 1450}', DOCKER_IPV6_SNIPPET);
    assert.equal(merged.ok, true);
    if (!merged.ok) return;
    assert.deepEqual(JSON.parse(merged.text), {
      'fixed-cidr-v6': 'fd01::/80',
      ip6tables: true,
      ipv6: true,
      mtu: 1450,
    });

    const preview = buildDaemonJSONPreview(
      {
        ...emptyDockerConfigDraft(),
        extra_daemon_json: merged.text,
        pull_proxy_mode: 'custom',
        pull_proxy_url: 'http://10.0.0.5:3128',
        pull_proxy_username: 'alice',
        pull_proxy_password_set: true,
      },
      {
        clusterDefaults: {
          log_max_size: '100m',
          extra_daemon_json: { ipv6: false, 'max-concurrent-downloads': 6 },
        },
        effectiveDataRoot: '/data/docker',
      },
    );
    assert.equal(preview.parseError, null);
    const parsed = JSON.parse(preview.json);
    assert.equal(parsed['live-restore'], true);
    assert.equal(parsed['data-root'], '/data/docker');
    assert.equal(parsed['log-opts']['max-size'], '100m');
    assert.equal(parsed['log-opts']['max-file'], '3');
    assert.equal(parsed.ipv6, true);
    assert.equal(parsed['fixed-cidr-v6'], 'fd01::/80');
    assert.equal(parsed['max-concurrent-downloads'], 6);
    assert.equal(parsed.proxies['http-proxy'], 'http://alice:***@10.0.0.5:3128');

    // Without its own pull proxy the host uses what it inherits (host default, then cluster proxy).
    const direct = buildDaemonJSONPreview(emptyDockerConfigDraft(), { inheritedPullProxy: { mode: 'none' } });
    assert.equal(JSON.parse(direct.json).proxies, undefined);

    const inheritedCustom = buildDaemonJSONPreview(emptyDockerConfigDraft(), {
      inheritedPullProxy: { mode: 'custom', url: 'http://10.7.0.1:3128' },
    });
    assert.deepEqual(JSON.parse(inheritedCustom.json).proxies, {
      'http-proxy': 'http://10.7.0.1:3128',
      'https-proxy': 'http://10.7.0.1:3128',
      'no-proxy': '127.0.0.1,::1,localhost',
    });

    const inheritedSystem = buildDaemonJSONPreview(emptyDockerConfigDraft(), { inheritedPullProxy: { mode: 'system', url: 'http://10.0.0.2:3128' } });
    assert.equal(JSON.parse(inheritedSystem.json).proxies['http-proxy'], '<system-proxy>');

    // The host's own setting wins over what it inherits.
    const ownNone = buildDaemonJSONPreview({ ...emptyDockerConfigDraft(), pull_proxy_mode: 'none' }, {
      inheritedPullProxy: { mode: 'custom', url: 'http://10.7.0.1:3128' },
    });
    assert.equal(JSON.parse(ownNone.json).proxies, undefined);

    // Cluster templates carry no pull proxy.
    const template = buildDaemonJSONPreview({ ...emptyDockerConfigDraft(), pull_proxy_mode: 'system' }, { showPullProxy: false });
    assert.equal(JSON.parse(template.json).proxies, undefined);

    // Host daemon config tab hides pull proxy inputs but still previews the effective pull proxy.
    const hostPreview = buildDaemonJSONPreview(
      { ...emptyDockerConfigDraft(), pull_proxy_mode: 'system' },
      { showPullProxy: false, includePullProxy: true },
    );
    assert.equal(JSON.parse(hostPreview.json).proxies['http-proxy'], '<system-proxy>');
  });
});
