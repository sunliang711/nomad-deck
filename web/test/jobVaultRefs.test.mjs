import assert from 'node:assert/strict';
import test from 'node:test';
import { formatJobVaultTooltip, matchesJobVaultSearch } from '../src/lib/jobVaultRefs.ts';

test('formatJobVaultTooltip lists roles, policies, and secret paths with keys', () => {
  assert.equal(formatJobVaultTooltip(undefined), '');

  const tip = formatJobVaultTooltip({
    roles: ['app-web'],
    policies: ['legacy-ro'],
    secrets: [
      { path: 'kv/prod/db', raw_path: 'kv/data/prod/db', keys: ['password', 'username'] },
      { path: '<dynamic>', dynamic: true },
    ],
  });
  assert.match(tip, /Role: app-web/);
  assert.match(tip, /Policy: legacy-ro/);
  assert.match(tip, /• kv\/prod\/db \(password, username\)/);
  assert.match(tip, /• <动态路径表达式>/);

  const tokenOnly = formatJobVaultTooltip({ roles: ['worker'], has_token: true }, true);
  assert.match(tip ? tokenOnly : '', /VAULT_TOKEN only/);
});

test('matchesJobVaultSearch matches roles, policies, paths, raw paths, and keys', () => {
  const vault = {
    roles: ['app-web'],
    policies: ['legacy-ro'],
    secrets: [{ path: 'kv/prod/db', raw_path: 'kv/data/prod/db', keys: ['db_password'] }],
  };
  assert.equal(matchesJobVaultSearch(vault, 'app-web'), true);
  assert.equal(matchesJobVaultSearch(vault, 'legacy-ro'), true);
  assert.equal(matchesJobVaultSearch(vault, 'kv/prod/db'), true);
  assert.equal(matchesJobVaultSearch(vault, 'kv/data/prod'), true);
  assert.equal(matchesJobVaultSearch(vault, 'db_password'), true);
  assert.equal(matchesJobVaultSearch(vault, 'nonexistent'), false);
  assert.equal(matchesJobVaultSearch(undefined, 'app-web'), false);
});
