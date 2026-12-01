import test from 'node:test';
import assert from 'node:assert/strict';
import {
  artifactProxyDraftFrom,
  buildArtifactProxyPayload,
  emptyArtifactProxyDraft,
  isArtifactProxyDraftEqual,
} from '../src/lib/artifactProxy.ts';

test('artifactProxy helpers hydrate, compare, and build payloads cleanly', () => {
  const empty = emptyArtifactProxyDraft();
  assert.equal(empty.mode, '');
  assert.deepEqual(buildArtifactProxyPayload(empty), { artifact_proxy: { mode: '' } });

  const fromCustom = artifactProxyDraftFrom({
    mode: 'custom',
    url: 'http://10.2.1.115:9605',
    username: 'user',
    password_set: true,
    no_proxy: ['10.2.0.0/16', 'internal.local'],
  });
  assert.equal(fromCustom.mode, 'custom');
  assert.equal(fromCustom.password_set, true);
  assert.equal(fromCustom.no_proxy, '10.2.0.0/16, internal.local');
  assert.equal(isArtifactProxyDraftEqual(fromCustom, artifactProxyDraftFrom({
    mode: 'custom',
    url: 'http://10.2.1.115:9605',
    username: 'user',
    password_set: true,
    no_proxy: ['10.2.0.0/16', 'internal.local'],
  })), true);

  // Blank password on custom mode keeps stored encrypted password by omitting artifact_proxy_password.
  assert.deepEqual(buildArtifactProxyPayload(fromCustom), {
    artifact_proxy: {
      mode: 'custom',
      url: 'http://10.2.1.115:9605',
      username: 'user',
      no_proxy: ['10.2.0.0/16', 'internal.local'],
    },
  });

  // Explicit new password is included.
  assert.deepEqual(buildArtifactProxyPayload({ ...fromCustom, password: 'newpw' }), {
    artifact_proxy: {
      mode: 'custom',
      url: 'http://10.2.1.115:9605',
      username: 'user',
      no_proxy: ['10.2.0.0/16', 'internal.local'],
    },
    artifact_proxy_password: 'newpw',
  });

  // Clearing password emits explicit empty artifact_proxy_password.
  assert.deepEqual(buildArtifactProxyPayload({ ...fromCustom, clear_password: true }), {
    artifact_proxy: {
      mode: 'custom',
      url: 'http://10.2.1.115:9605',
      username: 'user',
      no_proxy: ['10.2.0.0/16', 'internal.local'],
    },
    artifact_proxy_password: '',
  });
  assert.deepEqual(buildArtifactProxyPayload(fromCustom, { clearPassword: true }), {
    artifact_proxy: {
      mode: 'custom',
      url: 'http://10.2.1.115:9605',
      username: 'user',
      no_proxy: ['10.2.0.0/16', 'internal.local'],
    },
    artifact_proxy_password: '',
  });
  assert.equal(isArtifactProxyDraftEqual(fromCustom, { ...fromCustom, clear_password: true }), false);

  // Explicit none & system modes.
  assert.deepEqual(buildArtifactProxyPayload({ ...empty, mode: 'none', no_proxy: 'ignored' }), {
    artifact_proxy: { mode: 'none' },
  });
  assert.deepEqual(buildArtifactProxyPayload({ ...empty, mode: 'system', no_proxy: '10.1.0.0/16' }), {
    artifact_proxy: { mode: 'system', no_proxy: ['10.1.0.0/16'] },
  });
});
