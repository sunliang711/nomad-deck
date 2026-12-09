import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  buildEntitySearchEntries,
  buildEntitySubPageEntries,
  buildPageSearchEntries,
  buildSettingSearchEntries,
  isCommandSearchShortcut,
  pushRecent,
  resolveRecent,
  scoreEntry,
  searchEntries,
} from '../src/lib/commandSearch.ts';
import {
  buildSettingsPath,
  filterSettingsCatalog,
  SETTING_ITEMS,
  settingFocusId,
  SETTINGS_SEARCH_CATALOG,
} from '../src/lib/settingsCatalog.ts';
import { SMTP_RULE_GROUPS } from '../src/lib/notify.ts';

const entry = (id, kind, title, extra = {}) => ({ id, kind, title, to: '/', ...extra });

describe('commandSearch scoring & grouping', () => {
  const entries = [
    entry('setting:timezone', 'setting', '定时任务时区', {
      subtitle: '系统设置 · 基础与调度',
      keywords: ['cron.timezone', 'timezone', 'utc'],
      to: '/settings?focus=setting-cron.timezone',
    }),
    entry('setting:smtp', 'setting', 'SMTP 服务器与收发件设置', {
      subtitle: '系统设置 · 消息通知',
      keywords: ['smtp', 'email', '收件人', '端口'],
      to: '/settings?tab=notifications&focus=smtp-server',
    }),
    entry('page:jobs', 'page', 'Job 中心', { subtitle: '集群工作区', keywords: ['nomad', 'hcl'] }),
    entry('cluster:1', 'cluster', 'nomad-prod', { subtitle: 'Nomad · 高可用', keywords: ['nomad'] }),
    entry('host:1', 'host', 'hk-edge', { subtitle: '10.0.0.10 · 香港节点' }),
    entry('host:2', 'host', 'my-hk-edge', { subtitle: '10.0.0.11' }),
    entry('host:3', 'host', 'tokyo-1', { subtitle: 'hk-edge 的备用主机' }),
  ];

  const titles = (groups) => groups.flatMap((group) => group.entries.map((item) => item.title));

  it('ranks title prefix ahead of substring and subtitle/keyword matches', () => {
    const groups = searchEntries(entries, 'hk-edge', 'zh');
    assert.deepEqual(titles(groups), ['hk-edge', 'my-hk-edge', 'tokyo-1']);
  });

  it('requires all whitespace-separated terms and ignores case and full-width chars', () => {
    assert.deepEqual(titles(searchEntries(entries, 'HK 香港', 'zh')), ['hk-edge']);
    assert.deepEqual(titles(searchEntries(entries, 'ＳＭＴＰ', 'zh')), ['SMTP 服务器与收发件设置']);
    assert.deepEqual(titles(searchEntries(entries, 'hk 不存在', 'zh')), []);
  });

  it('only matches prefix on single-character queries for keywords', () => {
    assert.equal(scoreEntry(entries[0], 'z'), 0);
    assert.ok(scoreEntry(entries[0], 'tz') === 0);
    assert.ok(scoreEntry(entries[0], 'ti') > 0);
    assert.ok(scoreEntry(entries[0], 'u') > 0);
  });

  it('matches word boundaries before middle substrings and supports ASCII subsequences', () => {
    assert.ok(scoreEntry(entry('x', 'cluster', 'nomad-prod'), 'prod') > scoreEntry(entry('x', 'cluster', 'unproduced'), 'prod'));
    assert.ok(scoreEntry(entry('x', 'cluster', 'nomad-prod'), 'nmpd') > 0);
    assert.equal(scoreEntry(entry('x', 'cluster', 'nomad-prod'), 'pdnm'), 0);
    assert.equal(scoreEntry(entry('x', 'setting', '定时任务时区'), '定区'), 0);
  });

  it('truncates empty queries and limits results per group', () => {
    assert.deepEqual(searchEntries(entries, '   ', 'zh'), []);
    const many = Array.from({ length: 15 }, (_, i) => entry(`host:${i}`, 'host', `node-${i}`));
    assert.equal(searchEntries(many, 'node', 'zh', 5)[0].entries.length, 5);
  });

  it('deduplicates recent picks and drops removed entries', () => {
    assert.deepEqual(pushRecent(['a', 'b', 'c'], 'b'), ['b', 'a', 'c']);
    assert.deepEqual(pushRecent(['a', 'b', 'c'], 'd', 3), ['d', 'a', 'b']);
    assert.deepEqual(
      resolveRecent(['host:999', 'setting:smtp', 'cluster:1'], entries).map((item) => item.id),
      ['setting:smtp', 'cluster:1'],
    );
  });
});

describe('commandSearch shortcut matching', () => {
  const base = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, key: 'k', isComposing: false };

  it('uses Cmd+K on macOS and Ctrl+K on non-macOS', () => {
    assert.equal(isCommandSearchShortcut({ ...base, metaKey: true }, true), true);
    assert.equal(isCommandSearchShortcut({ ...base, metaKey: true, key: 'K' }, true), true);
    assert.equal(isCommandSearchShortcut({ ...base, ctrlKey: true }, true), false);

    assert.equal(isCommandSearchShortcut({ ...base, ctrlKey: true }, false), true);
    assert.equal(isCommandSearchShortcut({ ...base, metaKey: true }, false), false);
  });

  it('ignores extra modifiers and IME composition', () => {
    assert.equal(isCommandSearchShortcut({ ...base, metaKey: true, shiftKey: true }, true), false);
    assert.equal(isCommandSearchShortcut({ ...base, metaKey: true, altKey: true }, true), false);
    assert.equal(isCommandSearchShortcut({ ...base, metaKey: true, isComposing: true }, true), false);
  });
});

describe('settingsCatalog & entity search integration', () => {
  it('indexes every SETTING_ITEMS entry and every SMTP rule', () => {
    const ids = new Set(SETTINGS_SEARCH_CATALOG.map((item) => item.id));
    for (const item of SETTING_ITEMS) {
      assert.ok(ids.has(`setting:item:${item.key}`), `missing catalog entry for ${item.key}`);
    }
    for (const group of SMTP_RULE_GROUPS) {
      for (const rule of group.items) {
        assert.ok(ids.has(`setting:notifications:rule:${rule.key}`), `missing catalog entry for SMTP rule ${rule.key}`);
      }
    }
  });

  it('keeps every non-tab focusId anchored in SettingsPage / SmtpSettingsTab / ReleaseCacheTab', async () => {
    const [settingsSrc, smtpSrc, cacheSrc] = await Promise.all([
      readFile(new URL('../src/pages/SettingsPage.tsx', import.meta.url), 'utf8'),
      readFile(new URL('../src/components/SmtpSettingsTab.tsx', import.meta.url), 'utf8'),
      readFile(new URL('../src/components/ReleaseCacheTab.tsx', import.meta.url), 'utf8'),
    ]);
    const combined = `${settingsSrc}\n${smtpSrc}\n${cacheSrc}`;
    for (const record of SETTINGS_SEARCH_CATALOG) {
      if (record.isTabSummary) continue;
      if (record.focusId.startsWith('setting-')) {
        assert.ok(combined.includes('data-setting-focus={focusId}'));
      } else if (record.focusId.startsWith('smtp-rule-')) {
        assert.ok(combined.includes('data-setting-focus={ruleFocusId}'));
      } else {
        assert.ok(
          combined.includes(`data-setting-focus="${record.focusId}"`),
          `missing data-setting-focus="${record.focusId}" in Settings UI`,
        );
      }
    }
  });

  it('hides admin-only settings and pages for non-admin users', () => {
    const adminSettings = buildSettingSearchEntries('zh', true);
    const viewerSettings = buildSettingSearchEntries('zh', false);
    assert.ok(adminSettings.some((item) => item.id === 'setting:security:master-key'));
    assert.ok(!viewerSettings.some((item) => item.id === 'setting:security:master-key'));
    assert.ok(!viewerSettings.some((item) => item.id === 'setting:tab:security'));

    const adminPages = buildPageSearchEntries('zh', true);
    const viewerPages = buildPageSearchEntries('zh', false);
    assert.ok(adminPages.some((item) => item.to === '/migration-backup'));
    assert.ok(!viewerPages.some((item) => item.to === '/migration-backup'));
  });

  it('finds settings in both Chinese and English and builds focus deep links', () => {
    const zhEntries = buildSettingSearchEntries('zh', true);
    const tzHits = searchEntries(zhEntries, '时区', 'zh');
    assert.equal(tzHits[0]?.entries[0]?.to, buildSettingsPath('general', settingFocusId('cron.timezone')));

    const vimHits = searchEntries(zhEntries, 'vim', 'zh');
    assert.equal(vimHits[0]?.entries[0]?.to, '/settings?tab=editor&focus=editor-vim');

    const enEntries = buildSettingSearchEntries('en', true);
    const enSmtpHits = searchEntries(enEntries, 'smtp relay', 'en');
    assert.ok(enSmtpHits[0]?.entries.some((item) => item.to === '/settings?tab=notifications&focus=smtp-server'));
  });

  it('filters in-page settings catalog across tabs with accurate counts', () => {
    const res = filterSettingsCatalog('SMTP', 'zh', true);
    assert.equal(res.active, true);
    assert.ok(res.matchedTabs.includes('notifications'));
    assert.ok((res.countsByTab.notifications ?? 0) >= 4);
    assert.ok(res.matchedFocusIds.has('smtp-server'));

    const viewerSecurity = filterSettingsCatalog('主密钥', 'zh', false);
    assert.ok(!viewerSecurity.matchedTabs.includes('security'));
  });

  it('builds entity search entries for clusters and hosts', () => {
    const entries = buildEntitySearchEntries(
      [{ id: 'n1', name: 'hk-node-1', host: '10.2.1.5', status: 'online', notes: 'edge' }],
      [{ id: 'c1', name: 'prod-nomad', type: 'nomad', mode: 'ha', version: '1.9.3' }],
      'zh',
    );
    assert.equal(entries.length, 2);
    assert.equal(entries[0].to, '/nomad?id=c1');
    assert.equal(entries[1].to, '/infra/hosts/n1');
  });

  it('builds dynamic sub-page entries for host, Docker, cluster, and Nomad member tabs', () => {
    const nodes = [{ id: 'n1', name: 'aliyun', host: '10.0.0.5', status: 'online' }];
    const clusters = [
      { id: 'c1', name: 'n-aliyun', type: 'nomad', mode: 'single', tls_enabled: true },
      { id: 'c2', name: 'v-aliyun', type: 'vault', mode: 'single' },
    ];
    const members = [
      { cluster_id: 'c1', cluster_name: 'n-aliyun', cluster_tls_enabled: true, node_id: 'n1', name: 'aliyun', host: '10.0.0.5', role: 'server_client' },
      { cluster_id: 'c1', cluster_name: 'n-aliyun', cluster_tls_enabled: false, node_id: 'n2', name: 'srv-only', role: 'server' },
    ];

    const adminSubs = buildEntitySubPageEntries(nodes, clusters, 'zh', true, members);
    const urls = new Set(adminSubs.map((e) => e.to));
    assert.ok(urls.has('/infra/hosts/n1?tab=proxy'));
    assert.ok(urls.has('/infra/hosts/n1?tab=firewall'));
    assert.ok(urls.has('/docker/hosts/n1?tab=proxy'));
    assert.ok(urls.has('/docker/hosts/n1?tab=config'));
    assert.ok(urls.has('/nomad?id=c1&tab=ops&sub=proxy'));
    assert.ok(urls.has('/nomad?id=c1&tab=ops&sub=config'));
    assert.ok(urls.has('/jobs?cluster_id=c1'));
    assert.ok(urls.has('/docker?tab=clusters&cluster=c1'));
    assert.ok(urls.has('/vault?id=c2&tab=custody'));
    assert.ok(urls.has('/nomad?id=c1&node=n1&node_tab=proxy'));
    assert.ok(!urls.has('/nomad?id=c1&node=n2&node_tab=proxy'));

    const proxyHits = searchEntries(adminSubs, 'aliyun 代理', 'zh');
    assert.equal(proxyHits[0]?.kind, 'subpage');
    const hitURLs = new Set(proxyHits[0].entries.map((e) => e.to));
    assert.ok(hitURLs.has('/infra/hosts/n1?tab=proxy'));
    assert.ok(hitURLs.has('/docker/hosts/n1?tab=proxy'));
    assert.ok(hitURLs.has('/nomad?id=c1&tab=ops&sub=proxy'));
    assert.ok(hitURLs.has('/nomad?id=c1&node=n1&node_tab=proxy'));

    const viewerSubs = buildEntitySubPageEntries(nodes, clusters, 'zh', false, members);
    const viewerURLs = new Set(viewerSubs.map((e) => e.to));
    assert.ok(viewerURLs.has('/infra/hosts/n1?tab=proxy'));
    assert.ok(viewerURLs.has('/docker/hosts/n1?tab=inspect'));
    assert.ok(!viewerURLs.has('/docker/hosts/n1?tab=proxy'));
    assert.ok(!viewerURLs.has('/nomad?id=c1&tab=ops&sub=proxy'));
    assert.ok(!viewerURLs.has('/nomad?id=c1&node=n1&node_tab=proxy'));
  });
});
