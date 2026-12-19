import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { getBlueprintNotes, getBlueprintRequires, STARTER_SAMPLES } from '../src/lib/jobBlueprints.ts';

test('STARTER_SAMPLES include all expected built-in blueprints with structured prerequisites and clean HCL', () => {
  const ids = STARTER_SAMPLES.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, 'blueprint ids must be unique');

  for (const id of [
    'docker',
    'caddy',
    'traefik',
    'nginx-gateway',
    'openresty-gateway',
    'acme-cert-sync',
    'postgres',
    'mysql',
    'redis',
    'rabbitmq',
    'rocketmq',
    'prometheus',
    'grafana',
    'docker_registry',
    'raw_exec',
    'batch',
  ]) {
    assert.ok(ids.includes(id), `missing blueprint ${id}`);
  }

  for (const sample of STARTER_SAMPLES) {
    assert.ok(sample.label.trim().length > 0, `${sample.id} missing label`);
    assert.ok(sample.desc.trim().length > 0, `${sample.id} missing desc`);
    assert.ok(sample.tags.length > 0, `${sample.id} missing tags`);
    assert.ok(sample.requires.length > 0, `${sample.id} must declare structured requires badges`);
    assert.match(sample.hcl, /^job\s+"[^"]+"\s+\{/, `${sample.id} must start with job block`);
    assert.equal(sample.hcl.includes('job "hello'), false, `${sample.id} should use a meaningful job name instead of hello*`);
    assert.equal(sample.hcl.includes('前置依赖'), false, `${sample.id} should keep prerequisites in structured metadata, not HCL comment walls`);
    assert.equal(sample.hcl.includes('<<EOT'), false, `${sample.id} template blocks should use indented heredoc <<-EOT`);
    assert.ok(!sample.hcl.includes('undefined'), `${sample.id} contains unexpected undefined`);
    if (sample.requires.some((r) => r.kind === 'port')) {
      assert.ok(sample.hcl.includes('network {') && sample.hcl.includes('ports'), `${sample.id} declares port requirement and must configure network/ports`);
    }
  }

  const nginxStarter = STARTER_SAMPLES.find((s) => s.id === 'docker');
  assert.ok(nginxStarter?.hcl.startsWith('job "nginx"') && nginxStarter.hcl.includes('to     = 80') || nginxStarter?.hcl.includes('to = 80'));
  assert.ok(nginxStarter?.hcl.includes('ports = ["http"]'));
  assert.ok(STARTER_SAMPLES.find((s) => s.id === 'raw_exec')?.hcl.startsWith('job "shell-daemon"'));
  assert.ok(STARTER_SAMPLES.find((s) => s.id === 'batch')?.hcl.startsWith('job "batch-task"'));

  // Vault-backed blueprints declare Vault role/KV requirements in structured metadata and HCL.
  for (const id of ['acme-cert-sync', 'postgres', 'mysql', 'redis', 'rabbitmq', 'grafana']) {
    const bp = STARTER_SAMPLES.find((s) => s.id === id);
    assert.ok(bp, `missing ${id}`);
    const reqs = getBlueprintRequires(bp, 'zh');
    assert.ok(reqs.some((r) => r.kind === 'vault'), `${id} must declare vault requirement badge`);
    assert.ok(bp.hcl.includes('vault {'), `${id} must include vault block`);
  }

  // Optional advanced gateway / telemetry setup guides live in structured notes.
  const traefik = STARTER_SAMPLES.find((s) => s.id === 'traefik');
  assert.ok(traefik);
  const traefikNotes = getBlueprintNotes(traefik, 'zh').map((n) => n.detail).join('\n');
  assert.ok(
    traefikNotes.includes('签发 Client Token') && traefikNotes.includes('ACL Policies'),
    'traefik structured notes must document how to issue a Nomad read-only token',
  );
  assert.ok(
    traefik.hcl.includes('provider: alidns') &&
      traefik.hcl.includes('provider: cloudflare') &&
      traefik.hcl.includes('CF_DNS_API_TOKEN'),
    'traefik blueprint must provide both alidns and cloudflare DNS-01 examples',
  );

  const prometheus = STARTER_SAMPLES.find((s) => s.id === 'prometheus');
  assert.ok(prometheus);
  const promNotes = getBlueprintNotes(prometheus, 'zh').map((n) => n.detail).join('\n');
  assert.ok(
    promNotes.includes('prometheus_metrics') && promNotes.includes('签发 Client Token'),
    'prometheus structured notes must document telemetry setting and ACL token acquisition',
  );

  const rocketmq = STARTER_SAMPLES.find((s) => s.id === 'rocketmq');
  assert.ok(rocketmq?.hcl.includes('${NOMAD_ADDR_namesrv}'), 'rocketmq broker must reference NOMAD_ADDR_namesrv');

  const nginxGw = STARTER_SAMPLES.find((s) => s.id === 'nginx-gateway');
  assert.ok(nginxGw?.hcl.includes('nginx:alpine') && nginxGw?.hcl.includes('SIGHUP'), 'nginx-gateway must use nginx:alpine and SIGHUP');
  const openrestyGw = STARTER_SAMPLES.find((s) => s.id === 'openresty-gateway');
  assert.ok(openrestyGw?.hcl.includes('openresty/openresty:alpine') && openrestyGw?.hcl.includes('ban-check.lua'), 'openresty-gateway must include Lua WAF');
  const acmeSync = STARTER_SAMPLES.find((s) => s.id === 'acme-cert-sync');
  assert.ok(acmeSync && acmeSync.hcl.includes('periodic') && acmeSync.hcl.includes('acme.sh'), 'acme-cert-sync must be a periodic acme.sh job');
  assert.ok(
    getBlueprintNotes(acmeSync, 'zh').some((n) => n.detail.includes('secret/data/certs/tls')),
    'acme-cert-sync notes must explain read/write custom policy',
  );
  assert.ok(
    acmeSync.hcl.includes('CF_Token=') && acmeSync.secretHints?.cf_token && acmeSync.secretHints?.dns_provider?.placeholder?.includes('dns_cf'),
    'acme-cert-sync blueprint must support Cloudflare dns_cf alongside dns_ali',
  );

  for (const id of ['caddy', 'traefik', 'nginx-gateway', 'openresty-gateway', 'rabbitmq', 'rocketmq', 'prometheus', 'grafana', 'docker_registry']) {
    const bp = STARTER_SAMPLES.find((s) => s.id === id);
    assert.ok(bp?.hcl.includes('shutdown_delay'), `${id} with service block must define shutdown_delay`);
  }
});

test('acme-cert-sync skips blank custom CA files and preserves TLS selection priority', () => {
  const blueprint = STARTER_SAMPLES.find((s) => s.id === 'acme-cert-sync');
  const tlsBlock = blueprint.hcl.match(/^CURL_TLS=""\n[\s\S]*?^fi$/m)?.[0];
  assert.ok(tlsBlock, 'missing CA selection block');

  const cases = [
    { name: 'missing custom CA', custom: null, mounted: 'mounted-ca', expected: 'mounted' },
    { name: 'empty custom CA', custom: '', mounted: 'mounted-ca', expected: 'mounted' },
    { name: 'template trailing newline', custom: '\n', mounted: 'mounted-ca', expected: 'mounted' },
    { name: 'whitespace custom CA', custom: ' \t\r\n', mounted: 'mounted-ca', expected: 'mounted' },
    { name: 'custom CA takes priority', custom: 'custom-ca\n', mounted: 'mounted-ca', expected: 'custom' },
    { name: 'no configured CA', custom: '\n', mounted: null, expected: '' },
    { name: 'explicit skip verify', custom: 'custom-ca', mounted: 'mounted-ca', skip: 'true', expected: '-k' },
  ];

  for (const scenario of cases) {
    const dir = mkdtempSync(join(tmpdir(), 'acme-ca-'));
    try {
      const customPath = join(dir, 'custom.crt');
      const mountedPath = join(dir, 'mounted.crt');
      if (scenario.custom !== null) writeFileSync(customPath, scenario.custom);
      if (scenario.mounted !== null) writeFileSync(mountedPath, scenario.mounted);
      // 执行模板中的真实 Shell 分支，仅将 CA 文件路径替换为隔离的临时文件。
      const script = tlsBlock
        .replaceAll('/secrets/vault-ca.crt', customPath)
        .replaceAll('/etc/ssl/vault-ca.crt', mountedPath);
      const result = spawnSync('/bin/sh', ['-eu', '-c', `${script}\nprintf '%s' "$CURL_TLS"`], {
        encoding: 'utf8',
        env: { ...process.env, VAULT_SKIP_VERIFY: scenario.skip ?? 'false' },
      });
      assert.equal(result.status, 0, `${scenario.name}: ${result.stderr}`);
      const expected = scenario.expected === 'custom' ? `--cacert ${customPath}`
        : scenario.expected === 'mounted' ? `--cacert ${mountedPath}` : scenario.expected;
      assert.equal(result.stdout, expected, scenario.name);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('网关分文件模板的服务发现循环完整，目录挂载覆盖可扩展站点', () => {
  for (const id of ['nginx-gateway', 'openresty-gateway', 'caddy']) {
    const blueprint = STARTER_SAMPLES.find((sample) => sample.id === id);
    const files = new Map([...blueprint.hcl.matchAll(/^      template \{\n\s*destination\s*= "([^"]+)"[\s\S]*?<<-EOT\n([\s\S]*?)\nEOT\n      \}/gm)].map((match) => [match[1], match[2]]));
    // 分文件时不能把 Go template 的循环起止拆到不同的渲染模板中。
    for (const [path, content] of files) {
      const stack = [];
      for (const match of content.matchAll(/{{-?\s*(range|with|if|end)\b[\s\S]*?}}/g)) {
        if (match[1] === 'end') assert.ok(stack.pop(), `${id}: ${path} has an unmatched end`);
        else stack.push(match[1]);
      }
      assert.deepEqual(stack, [], `${id}: ${path} has an unclosed template action`);
    }
    if (id === 'caddy') {
      assert.match(files.get('local/Caddyfile'), /import \/etc\/caddy\/sites\/\*\.caddy/);
      assert.match(blueprint.hcl, /local\/caddy-sites:\/etc\/caddy\/sites:ro/);
      assert.match(files.get('local/caddy-sites/default.caddy'), /respond "NomadDeck Caddy ready" 200/);
      continue;
    }
    const main = files.get('local/nginx.conf');
    assert.match(main, /include .*\/nomad\/sites\/\*\.conf;/);
    assert.match(blueprint.hcl, /local\/gateway:[^"\n]+\/nomad:ro/);
    assert.match(files.get('local/gateway/upstreams.conf'), /range nomadService "app"[\s\S]*?server {{ \.Address }}:{{ \.Port }};[\s\S]*?{{- end }}/);
    assert.match(files.get('local/gateway/sites/default.conf'), /location = \/healthz/);
    assert.equal(files.get('local/gateway/sites/default.conf').includes('{{ .Address }}'), false);
    assert.match(files.get('local/gateway/sites/default.conf'), /include .*\/nomad\/tls\.conf;/);
    assert.match(files.get('local/gateway/sites/default.conf'), /include .*\/nomad\/proxy\.conf;/);
    if (id === 'openresty-gateway') {
      assert.match(main, /server_rewrite_by_lua_file \/usr\/local\/openresty\/nginx\/conf\/ban-check\.lua;/);
      assert.match(main, /log_by_lua_file \/usr\/local\/openresty\/nginx\/conf\/ban-log\.lua;/);
      assert.ok(files.has('local/ban-check.lua'));
      assert.ok(files.has('local/ban-log.lua'));
      assert.match(files.get('local/ban-rules.conf'), /waf_404_counter/);
      assert.match(files.get('local/ban-rules.conf'), /\$waf_ip_whitelist/);
      assert.match(files.get('local/ban-rules.conf'), /\$waf_path_whitelist/);
      assert.match(files.get('local/ban-check.lua'), /waf_ip_whitelist/);
      assert.match(files.get('local/ban-check.lua'), /waf_path_whitelist/);
      assert.match(files.get('local/ban-log.lua'), /waf_404_counter/);
    }
  }
});
