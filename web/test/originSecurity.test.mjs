import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildOriginConfigSnap,
  collectConfiguredOrigins,
  hydrateOriginConfig,
  normalizeOriginComparison,
  parseAllowedOriginsText,
} from '../src/features/settings/originSecurity.ts';
import { filterSettingsCatalog } from '../src/lib/settingsCatalog.ts';

test('parseAllowedOriginsText splits lines and commas cleanly', () => {
  assert.deepEqual(
    parseAllowedOriginsText('https://a.example.com, https://b.example.com\n\n  https://c.example.com  '),
    ['https://a.example.com', 'https://b.example.com', 'https://c.example.com'],
  );
});

test('hydrateOriginConfig and collectConfiguredOrigins normalize and dedupe', () => {
  const cfg = hydrateOriginConfig({
    'server.public_url': 'HTTPS://NDECK.LAN.RUSTEZ.CC/',
    'security.origin_mode': 'strict',
    'security.allowed_origins': ['https://alt.lan.rustez.cc', 'https://ndeck.lan.rustez.cc/'],
  });
  assert.equal(cfg.origin_mode, 'strict');
  assert.deepEqual(collectConfiguredOrigins(cfg), [
    'https://ndeck.lan.rustez.cc',
    'https://alt.lan.rustez.cc',
  ]);
  assert.equal(normalizeOriginComparison('https://10.1.1.29:8555/'), 'https://10.1.1.29:8555');
  assert.notEqual(buildOriginConfigSnap(cfg), '');
});

test('settings catalog search surfaces origin security items only to admins', () => {
  const adminRes = filterSettingsCatalog('public_url', 'zh', true);
  assert.equal(adminRes.active, true);
  assert.ok(adminRes.matchedTabs.includes('security'));
  assert.ok(adminRes.matchedFocusIds.has('security-public-url'));

  const viewerRes = filterSettingsCatalog('public_url', 'zh', false);
  assert.equal(viewerRes.totalMatches, 0);
});
