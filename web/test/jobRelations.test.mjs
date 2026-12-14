import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildJobTopologyLayout,
  collectConnectedChainKeys,
  collectDependentImpact,
  jobRefKey,
} from '../src/lib/jobRelations.ts';

const jobsFixture = [
  {
    id: 'gateway',
    namespace: 'default',
    status: 'running',
    stop: false,
    calls: [
      { namespace: 'default', job_id: 'job1', service: 'api', sources: ['nomad_template'] },
    ],
    called_by: [],
  },
  {
    id: 'job1',
    namespace: 'default',
    status: 'running',
    stop: false,
    services: ['api'],
    calls: [
      { namespace: 'default', job_id: 'redis', service: 'redis', sources: ['nomad_template', 'manual'], manual_id: 'm1', note: 'session' },
    ],
    called_by: [
      { namespace: 'default', job_id: 'gateway', service: 'api', sources: ['nomad_template'] },
    ],
  },
  {
    id: 'redis',
    namespace: 'default',
    status: 'running',
    stop: false,
    services: ['redis'],
    calls: [],
    called_by: [
      { namespace: 'default', job_id: 'job1', service: 'redis', sources: ['nomad_template', 'manual'], manual_id: 'm1', note: 'session' },
    ],
  },
  {
    id: 'stopped-caller',
    namespace: 'default',
    status: 'dead',
    stop: true,
    calls: [
      { namespace: 'default', job_id: 'redis', service: 'redis', sources: ['manual'], manual_id: 'm2' },
    ],
    called_by: [],
  },
  {
    id: 'cron-worker',
    namespace: 'default',
    status: 'running',
    stop: false,
    calls: [],
    called_by: [],
  },
];

test('collectDependentImpact returns only active callers outside target set', () => {
  const redisOnly = collectDependentImpact([jobsFixture[2]], jobsFixture);
  assert.equal(redisOnly.length, 1);
  assert.equal(redisOnly[0].callerId, 'job1');
  assert.deepEqual(redisOnly[0].targets[0].services, ['redis']);

  // Batch deleting both redis and job1 should not warn that job1 depends on redis.
  const batchBoth = collectDependentImpact([jobsFixture[1], jobsFixture[2]], jobsFixture);
  assert.equal(batchBoth.length, 1);
  assert.equal(batchBoth[0].callerId, 'gateway');
});

test('collectConnectedChainKeys finds full upstream and downstream chain', () => {
  const chain = collectConnectedChainKeys(jobRefKey('default', 'job1'), jobsFixture);
  assert.equal(chain.has(jobRefKey('default', 'gateway')), true);
  assert.equal(chain.has(jobRefKey('default', 'job1')), true);
  assert.equal(chain.has(jobRefKey('default', 'redis')), true);
  assert.equal(chain.has(jobRefKey('default', 'stopped-caller')), true);
  assert.equal(chain.has(jobRefKey('default', 'cron-worker')), false);
});

test('buildJobTopologyLayout separates isolated jobs and orders callers left-to-right', () => {
  const layout = buildJobTopologyLayout(jobsFixture);
  assert.deepEqual(layout.isolatedKeys, [jobRefKey('default', 'cron-worker')]);

  const byId = new Map(layout.nodes.map((n) => [n.id, n]));
  assert.equal(byId.get('gateway')?.layer, 0);
  assert.equal(byId.get('job1')?.layer, 1);
  assert.equal(byId.get('redis')?.layer, 2);
  assert.ok(byId.get('gateway').x < byId.get('job1').x);
  assert.ok(byId.get('job1').x < byId.get('redis').x);

  const gatewayEdge = layout.edges.find((e) => e.id.includes('gateway') && e.id.includes('job1'));
  assert.ok(gatewayEdge);
  assert.deepEqual(gatewayEdge.labels, ['api']);
  assert.deepEqual(gatewayEdge.services, ['api']);

  const edge = layout.edges.find((e) => e.id.includes('job1') && e.id.includes('redis'));
  assert.ok(edge);
  assert.equal(edge.manualOnly, false);
  assert.equal(edge.alert, false);
  assert.deepEqual(edge.services, ['redis']);
  assert.deepEqual(edge.notes, ['session']);
  // Target job ID ("redis") is omitted from visible edge labels; only the extra note remains.
  assert.deepEqual(edge.labels, ['session']);
});

test('buildJobTopologyLayout hides edge labels when service matches target job id without note', () => {
  const sameName = [
    {
      id: 'gateway',
      namespace: 'default',
      status: 'running',
      stop: false,
      calls: [{ namespace: 'default', job_id: 'aliddns', service: 'aliddns', sources: ['nomad_template'] }],
      called_by: [],
    },
    {
      id: 'aliddns',
      namespace: 'default',
      status: 'running',
      stop: false,
      services: ['aliddns'],
      calls: [],
      called_by: [{ namespace: 'default', job_id: 'gateway', service: 'aliddns', sources: ['nomad_template'] }],
    },
  ];
  const layout = buildJobTopologyLayout(sameName);
  assert.equal(layout.edges.length, 1);
  assert.deepEqual(layout.edges[0].services, ['aliddns']);
  assert.deepEqual(layout.edges[0].labels, []);
});

test('buildJobTopologyLayout handles cycles and missing cross-namespace targets without hanging', () => {
  const cyclic = [
    {
      id: 'a',
      namespace: 'default',
      status: 'running',
      stop: false,
      calls: [
        { namespace: 'default', job_id: 'b', service: 'svc-b', sources: ['manual'], manual_id: 'm1' },
        { namespace: 'infra', job_id: 'redis', service: 'cache', sources: ['manual'], manual_id: 'm2' },
      ],
      called_by: [{ namespace: 'default', job_id: 'b', service: 'svc-a', sources: ['nomad_template'] }],
    },
    {
      id: 'b',
      namespace: 'default',
      status: 'dead',
      stop: true,
      calls: [{ namespace: 'default', job_id: 'a', service: 'svc-a', sources: ['nomad_template'] }],
      called_by: [{ namespace: 'default', job_id: 'a', service: 'svc-b', sources: ['manual'], manual_id: 'm1' }],
    },
  ];

  const layout = buildJobTopologyLayout(cyclic);
  assert.equal(layout.nodes.length, 3);
  const ext = layout.nodes.find((n) => n.external);
  assert.ok(ext);
  assert.equal(ext.namespace, 'infra');
  assert.equal(ext.id, 'redis');
  assert.equal(ext.health, 'missing');
  const manualEdge = layout.edges.find((e) => e.targetKey === ext.key);
  assert.ok(manualEdge);
  assert.equal(manualEdge.manualOnly, true);
  assert.equal(manualEdge.alert, true);
});

test('buildJobTopologyLayout renders traefik_nomad edges as auto-discovered solid links', () => {
  const traefikCluster = [
    {
      id: 'traefik-http',
      namespace: 'default',
      status: 'running',
      stop: false,
      calls: [{ namespace: 'default', job_id: 'navbox', service: 'navbox', sources: ['traefik_nomad'] }],
      called_by: [],
    },
    {
      id: 'navbox',
      namespace: 'default',
      status: 'running',
      stop: false,
      services: ['navbox'],
      calls: [],
      called_by: [{ namespace: 'default', job_id: 'traefik-http', service: 'navbox', sources: ['traefik_nomad'] }],
    },
  ];
  const layout = buildJobTopologyLayout(traefikCluster);
  assert.equal(layout.edges.length, 1);
  assert.equal(layout.edges[0].manualOnly, false);
  assert.equal(layout.edges[0].alert, false);
  assert.deepEqual(layout.edges[0].sources, ['traefik_nomad']);
});
