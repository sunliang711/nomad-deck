import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseHostBatch } from '../src/features/hosts/batch.ts';

describe('parseHostBatch', () => {
  it('parses names, ports, users and bare addresses', () => {
    const { items, errors } = parseHostBatch('n1 10.0.0.1\nn2, 10.0.0.2:2222, admin\n10.0.0.3\n# comment\n\n[fe80::1]:22\n');
    assert.deepEqual(errors, []);
    assert.deepEqual(items.map((i) => [i.name, i.host, i.ssh_port, i.ssh_user]), [
      ['n1', '10.0.0.1', 22, 'root'],
      ['n2', '10.0.0.2', 2222, 'admin'],
      ['10.0.0.3', '10.0.0.3', 22, 'root'],
      ['fe80--1', 'fe80::1', 22, 'root'],
    ]);
  });
  it('reports bad lines with their line numbers', () => {
    const { items, errors } = parseHostBatch('n1 10.0.0.1\nn1 10.0.0.9\nbad name! 10.0.0.2\nn3 10.0.0.4:99999\nn4 a b c d');
    assert.equal(items.length, 1);
    assert.deepEqual(errors.map((e) => [e.line, e.message]), [
      [2, 'duplicate'],
      [3, 'invalid_address'],
      [4, 'invalid_address'],
      [5, 'too_many_fields'],
    ]);
  });
});
