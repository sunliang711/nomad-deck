import { it } from 'node:test';
import assert from 'node:assert/strict';
import { formatOperationLogs } from '../src/lib/operationLogs.ts';

it('preserves node and step attribution across interleaved partial lines', () => {
  const chunks = [
    { step_id: 'a', node_id: '1', node_name: 'node-one', name: 'prepare', data: 'hel' },
    { step_id: 'b', node_id: '2', node_name: 'node-two', name: 'restart', data: 'failed\n' },
    { step_id: 'a', node_id: '1', node_name: 'node-one', name: 'prepare', data: 'lo\n' },
  ];
  assert.equal(formatOperationLogs(chunks), '[node-two / restart] failed\n[node-one / prepare] hello\n');
  assert.equal(formatOperationLogs(chunks, '1'), '[node-one / prepare] hello\n');
});
