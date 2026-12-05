import { it } from 'node:test';
import assert from 'node:assert/strict';
import { jobMaintenanceRisks } from '../src/lib/jobMaintenance.ts';

it('explains single replica, ephemeral state and migration constraints', () => {
  const detail = { job: { summary: { id: 'redis', namespace: 'default', type: 'service', groups: [{ name: 'cache', count: 1, tasks: [{ image: 'redis:7-alpine' }] }] }, job: { TaskGroups: [{ Name: 'cache', Networks: [{ ReservedPorts: [{ Value: 6379 }] }] }] } } };
  const result = jobMaintenanceRisks(detail).join('\n');
  for (const value of ['单副本', '不保证跨节点', '静态端口']) assert.ok(result.includes(value));
  detail.job.summary.groups[0].volumes = [{ type: 'host' }];
  assert.ok(jobMaintenanceRisks(detail).join('').includes('否则可能无法调度'));
  detail.job.stop = true;
  assert.deepEqual(jobMaintenanceRisks(detail), []);
});
