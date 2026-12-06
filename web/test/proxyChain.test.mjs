import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProxyPayload,
  controlPlaneProxyWarning,
  effectiveProxyText,
  emptyProxyDraft,
  isProxyDraftEqual,
  proxyDraftFrom,
} from '../src/lib/proxyChain.ts';

const tr = (zh) => zh;

test('proxyChain drafts hydrate, compare, and build payloads', () => {
  const empty = emptyProxyDraft();
  assert.deepEqual(buildProxyPayload(empty, 'artifact_proxy'), { artifact_proxy: { mode: '' } });

  const custom = proxyDraftFrom({
    mode: 'custom',
    url: 'http://10.2.1.115:9605',
    username: 'user',
    password_set: true,
    no_proxy: ['10.2.0.0/16', 'internal.local'],
  });
  assert.equal(custom.no_proxy, '10.2.0.0/16, internal.local');
  assert.equal(isProxyDraftEqual(custom, { ...custom }), true);
  const value = { mode: 'custom', url: 'http://10.2.1.115:9605', username: 'user', no_proxy: ['10.2.0.0/16', 'internal.local'] };
  // A blank password keeps the stored one; a new one is sent; clearing sends ''.
  assert.deepEqual(buildProxyPayload(custom, 'proxy'), { proxy: value });
  assert.deepEqual(buildProxyPayload({ ...custom, password: 'newpw' }, 'proxy'), { proxy: value, proxy_password: 'newpw' });
  assert.deepEqual(buildProxyPayload({ ...custom, clear_password: true }, 'proxy'), { proxy: value, proxy_password: '' });
  assert.equal(isProxyDraftEqual(custom, { ...custom, clear_password: true }), false);

  assert.deepEqual(buildProxyPayload({ ...empty, mode: 'none', no_proxy: 'ignored' }, 'pkg_proxy'), { pkg_proxy: { mode: 'none' } });
  assert.deepEqual(buildProxyPayload({ ...empty, mode: 'system', no_proxy: '10.1.0.0/16' }, 'pkg_proxy'), {
    pkg_proxy: { mode: 'system', no_proxy: ['10.1.0.0/16'] },
  });
  // A cluster proxy of "none" is shown as unset (direct).
  assert.equal(proxyDraftFrom({ mode: 'none' }, 'cluster').mode, '');
  assert.equal(proxyDraftFrom({ mode: 'none' }, 'host').mode, 'none');
});

test('proxyChain describes effective proxies and control-plane references', () => {
  assert.equal(effectiveProxyText({ source: 'default', mode: 'none' }, tr), '直连（各级均未设置代理）');
  assert.equal(effectiveProxyText({ source: 'self', mode: 'none' }, tr), '直连（来自本项设置）');
  assert.equal(
    effectiveProxyText({ source: 'cluster', mode: 'custom', url: 'http://10.9.0.1:3128' }, tr, 'prod'),
    'http://10.9.0.1:3128（来自集群代理（prod））',
  );
  assert.match(effectiveProxyText({ source: 'host', mode: 'system', error: 'SOCKS5' }, tr), /^不可用：SOCKS5/);
  assert.equal(controlPlaneProxyWarning({ configured: false }, tr).level, 'error');
  assert.equal(controlPlaneProxyWarning({ configured: true, type: 'socks5' }, tr).level, 'error');
  assert.equal(controlPlaneProxyWarning({ configured: true, type: 'http', address: '10.0.0.2:3128' }, tr).level, 'info');
});
