import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dashboardAttention, dashboardClusterPath, dashboardClusterStatus } from '../src/lib/dashboard.ts';

const cluster = (overrides = {}) => ({
  id: 'cluster / one', name: 'nomad-prod', type: 'nomad', mode: 'ha',
  init_state: 'initialized', health_status: 'healthy', ...overrides,
});

describe('Dashboard attention queue', () => {
  it('accepts empty and null collections without inventing alerts', () => {
    assert.deepEqual(dashboardAttention({}, 'zh'), []);
    assert.deepEqual(dashboardAttention({ clusters: { items: null }, cert_alerts: null, vault_alerts: null, pending_reconcile_tasks: null }, 'zh'), []);
    assert.deepEqual(dashboardAttention({ backup_alerts: { missing_offsite_target: true } }, 'zh'), []);
  });

  it('preserves control-plane, backup, clock, cron, reconciliation and update actions in severity order', () => {
    const items = dashboardAttention({
      control_plane: { activated: false, maintenance_barrier: 'upgrade', update_available: true, latest_version: 'v1.5.9' },
      clusters: { total: 1 },
      nodes: { offline: 2, clock_skew_alerts: [{ node_id: 'n1', node_name: 'node-1', host: '10.0.0.1', time_sync: 'unsynced', clock_skew_ms: -9000 }] },
      backup_alerts: { consecutive_failures: 2, missing_offsite_target: true },
      cron_summary: { total: 3, enabled: 2, failed: 1 },
      pending_reconcile_tasks: [{ id: 't1', action: 'nomad.upgrade', status: 'needs_reconcile', triggered_by: 'eagle', target_type: 'cluster', target_id: 'c1' }],
    }, 'zh');
    assert.equal(items.length, 9);
    assert.deepEqual(items.map(x => x.severity), ['critical', 'critical', 'warning', 'warning', 'warning', 'warning', 'warning', 'info', 'info']);
    assert.equal(items.find(x => x.id === 'control:activation').href, '/migration-backup');
    assert.equal(items.find(x => x.id === 'control:barrier').href, undefined);
    assert.equal(items.find(x => x.id === 'backup:failed').href, '/cron');
    assert.equal(items.find(x => x.id === 'clock:n1').description, '10.0.0.1 · unsynced · -9000 ms');
    assert.equal(items.find(x => x.taskId === 't1').clusterId, 'c1');
    assert.equal(items.find(x => x.id === 'control:update').href, '/version');
  });

  it('keeps Vault health once while retaining independent token and unseal warnings', () => {
    const items = dashboardAttention({
      clusters: { items: [cluster({ id: 'v1', type: 'vault', health_status: 'sealed' })] },
      vault_alerts: [
        { cluster_id: 'v1', cluster_name: 'vault-prod', kind: 'health', message: 'sealed' },
        { cluster_id: 'v1', cluster_name: 'vault-prod', kind: 'token_expiring', message: 'token expiring' },
        { cluster_id: 'v1', cluster_name: 'vault-prod', kind: 'unseal_suppressed', message: 'suppressed' },
      ],
    }, 'en');
    assert.equal(items.length, 3);
    assert.equal(items[0].severity, 'critical');
    assert.equal(items[0].href, '/vault?id=v1&tab=ops');
    assert.equal(items.filter(x => x.kind === 'cluster').length, 0);
    assert.equal(items[1].severity, 'warning');
  });

  it('flags initialized unhealthy clusters but does not treat first deployment as a failure', () => {
    const pending = cluster({ init_state: 'uninitialized', health_status: 'unreachable' });
    assert.equal(dashboardClusterStatus(pending), 'uninitialized');
    assert.deepEqual(dashboardAttention({ clusters: { items: [pending] } }, 'zh'), []);
    const items = dashboardAttention({ clusters: { items: [cluster({ health_status: 'unreachable' })] } }, 'zh');
    assert.equal(items[0].severity, 'critical');
    assert.equal(items[0].href, '/nomad?id=cluster%20%2F%20one');
  });

  it('uses exact expiry time when days-left truncates a still-valid certificate to zero', () => {
    const now = Date.parse('2026-12-03T10:00:00Z');
    const data = {
      clusters: { items: [cluster()] },
      cert_alerts: [
        { cluster_id: 'cluster / one', cluster_name: 'prod', kind: 'ca', days_left: 0, expires_at: '2026-12-03T12:00:00Z' },
        { cluster_id: 'cluster / one', cluster_name: 'prod', kind: 'client', days_left: 0, expires_at: '2026-12-03T09:00:00Z' },
      ],
    };
    const items = dashboardAttention(data, 'zh', now);
    assert.equal(items[0].severity, 'critical');
    assert.match(items[0].title, /已过期/);
    assert.equal(items[1].severity, 'warning');
    assert.match(items[1].description, /剩余 0 天/);
    assert.equal(items[1].href, '/nomad?id=cluster%20%2F%20one&tab=ops');
  });

  it('routes Vault certificates to their own operations and handles removed clusters safely', () => {
    const cert = { cluster_id: 'v / one', cluster_name: 'vault', kind: 'node', node: 'worker', days_left: 7 };
    const data = { clusters: { items: [cluster({ id: 'v / one', type: 'vault' })] }, cert_alerts: [cert] };
    assert.equal(dashboardAttention(data, 'en')[0].href, '/vault?id=v%20%2F%20one&tab=ops');
    assert.equal(dashboardAttention({ cert_alerts: [cert] }, 'zh')[0].href, '/nomad');
    assert.equal(dashboardClusterPath(cluster(), true), '/nomad?id=cluster%20%2F%20one&tab=ops');
  });

  it('surfaces unhealthy Nomad job alerts with deep links into Job Center runtime view', () => {
    const items = dashboardAttention({
      job_alerts: [
        {
          cluster_id: 'c1',
          cluster_name: 'prod-nomad',
          namespace: 'default',
          job_id: 'gateway',
          job_type: 'service',
          status: 'running',
          severity: 'critical',
          summary: '服务 gateway 健康检查失败',
          reasons: ['服务 gateway 健康检查 http 失败'],
        },
        {
          cluster_id: 'c1',
          cluster_name: 'prod-nomad',
          namespace: 'ops',
          job_id: 'nightly/sync',
          job_type: 'periodic',
          status: 'dead',
          severity: 'warning',
          summary: '最近一次周期实例失败',
          reasons: ['最近一次周期实例失败'],
        },
      ],
    }, 'zh');
    assert.equal(items.length, 2);
    assert.equal(items[0].kind, 'job');
    assert.equal(items[0].severity, 'critical');
    assert.equal(items[0].title, 'prod-nomad · Job gateway 异常');
    assert.equal(items[0].href, '/jobs?cluster_id=c1&namespace=default&job=gateway&tab=runtime');
    assert.equal(items[1].severity, 'warning');
    assert.equal(items[1].title, 'prod-nomad · Job ops/nightly/sync 异常');
    assert.equal(items[1].href, '/jobs?cluster_id=c1&namespace=ops&job=nightly%2Fsync&tab=runtime');
  });

  it('surfaces per-node offline errors and links straight to the affected host', () => {
    const items = dashboardAttention({
      nodes: {
        offline: 1,
        offline_nodes: [
          { id: 'n1', name: 'n1', host: '10.1.1.29', last_error: 'context deadline exceeded' },
        ],
      },
    }, 'zh');
    assert.equal(items.length, 1);
    assert.equal(items[0].title, '主机 n1（10.1.1.29）离线');
    assert.equal(items[0].description, 'context deadline exceeded');
    assert.equal(items[0].href, '/infra/hosts/n1');
  });
});
