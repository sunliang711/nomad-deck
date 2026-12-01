import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildKVQuickFixPayload,
  findMissingRequiredKeys,
  isFlatKVObject,
  parseKVQuickFixJSON,
  serializeKVQuickFixToJSON,
} from '../src/lib/vaultKVQuickFix.ts';

describe('vaultKVQuickFix helpers', () => {
  it('serializes form state into pretty JSON with required skeleton and existing keys', () => {
    const json = serializeKVQuickFixToJSON({
      existingData: { legacy_key: 'keep-me' },
      requiredKeys: ['postgres_password', 'postgres_user'],
      optionalKeys: ['database'],
      values: { postgres_password: '', postgres_user: 'app', database: '' },
      extraRows: [{ id: '1', key: 'custom', value: 'v1' }],
    });

    assert.deepEqual(JSON.parse(json), {
      legacy_key: 'keep-me',
      postgres_password: '',
      postgres_user: 'app',
      custom: 'v1',
    });
  });

  it('includes optional keys in JSON skeleton when no other keys exist', () => {
    const json = serializeKVQuickFixToJSON({
      existingData: {},
      requiredKeys: [],
      optionalKeys: ['nomad_token', 'ali_key'],
      values: { nomad_token: '', ali_key: '' },
      extraRows: [],
    });

    assert.deepEqual(JSON.parse(json), {
      nomad_token: '',
      ali_key: '',
    });
  });

  it('parses flat JSON back into form values and extra rows', () => {
    const res = parseKVQuickFixJSON(
      JSON.stringify({
        postgres_password: 'secret',
        database: 'orders',
        port: 5432,
        tls: true,
      }),
      ['postgres_password'],
      ['database'],
      { requireFlatForForm: true },
    );

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.deepEqual(res.values, {
      postgres_password: 'secret',
      database: 'orders',
    });
    assert.equal(res.hasFilledOptional, true);
    assert.deepEqual(
      res.extraRows.map(({ key, value }) => ({ key, value })),
      [
        { key: 'port', value: '5432' },
        { key: 'tls', value: 'true' },
      ],
    );
  });

  it('rejects invalid JSON, non-object top-level values, and nested values when switching to form', () => {
    assert.deepEqual(parseKVQuickFixJSON('{bad', [], []), {
      ok: false,
      errorCode: 'invalid_json',
    });
    assert.deepEqual(parseKVQuickFixJSON('["a"]', [], []), {
      ok: false,
      errorCode: 'not_object',
    });
    assert.deepEqual(
      parseKVQuickFixJSON('{"nested":{"a":1}}', [], [], { requireFlatForForm: true }),
      {
        ok: false,
        errorCode: 'nested_value',
      },
    );

    const allowedForJsonSubmit = parseKVQuickFixJSON('{"nested":{"a":1}}', [], [], {
      requireFlatForForm: false,
    });
    assert.equal(allowedForJsonSubmit.ok, true);
    assert.equal(isFlatKVObject({ nested: { a: 1 } }), false);
  });

  it('detects missing or blank required keys and builds form payload safely', () => {
    assert.deepEqual(
      findMissingRequiredKeys({ a: 'ok', b: '   ', c: 0 }, ['a', 'b', 'c', 'd']),
      ['b', 'd'],
    );

    const payload = buildKVQuickFixPayload({
      existingData: { optional_old: 'x', untouched: 'y' },
      requiredKeys: ['req'],
      optionalKeys: ['optional_old', 'optional_blank'],
      values: { req: 'val', optional_old: '', optional_blank: '' },
      extraRows: [{ id: '1', key: ' added ', value: 'z' }],
    });
    assert.deepEqual(payload, {
      untouched: 'y',
      req: 'val',
      added: 'z',
    });
  });
});
