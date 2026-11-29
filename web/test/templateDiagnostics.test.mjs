import assert from 'node:assert/strict';
import test from 'node:test';
import { addReadyGroup, addTaskTemplateBlock, addTaskVolumeMount, findChildBlock, listChildBlocks, setAttrExpr, setTaskConfigAttr, updateTaskTemplateBlock } from '../src/lib/hclVisualModel.ts';
import { templateDiagnostics, templateMountRemovalImpact } from '../src/lib/templateDiagnostics.ts';

function fixture({ caddy = false, volumes, main, extra = [] } = {}) {
  const base = { nodes: [{ kind: 'block', name: 'job', labels: ['gateway'], leading: '', body: { nodes: [], trailing: '\n' } }], trailing: '\n' };
  const group = addReadyGroup(base, [0]);
  const taskPath = listChildBlocks(group.document, group.path, 'task')[0].path;
  let doc = setTaskConfigAttr(group.document, taskPath, 'volumes', JSON.stringify(volumes ?? [
    `local/${caddy ? 'Caddyfile' : 'nginx.conf'}:/etc/${caddy ? 'caddy/Caddyfile' : 'nginx/nginx.conf'}:ro`,
    `local/gateway:/etc/${caddy ? 'caddy' : 'nginx'}/nomad:ro`,
  ]));
  for (const [destination, data, env] of [
    [`local/${caddy ? 'Caddyfile' : 'nginx.conf'}`, main ?? 'http { include /etc/nginx/nomad/sites/*.conf; }'],
    ['local/gateway/sites/default.conf', 'server { include /etc/nginx/nomad/proxy.conf; }'],
    ['local/gateway/proxy.conf', 'proxy_http_version 1.1;'],
    ...extra,
  ]) doc = addTaskTemplateBlock(doc, taskPath, { destination, data, env });
  return { doc, taskPath };
}

test('删除共享目录挂载精确列出失去路径的文件，保留主配置，原文档不变', () => {
  const { doc, taskPath } = fixture();
  const before = structuredClone(doc);
  const volumes = ['local/nginx.conf:/etc/nginx/nginx.conf:ro'];
  assert.deepEqual(templateMountRemovalImpact(doc, taskPath, volumes), [
    { destination: 'local/gateway/sites/default.conf', targets: ['/etc/nginx/nomad/sites/default.conf'] },
    { destination: 'local/gateway/proxy.conf', targets: ['/etc/nginx/nomad/proxy.conf'] },
  ]);
  const changed = setTaskConfigAttr(doc, taskPath, 'volumes', JSON.stringify(volumes));
  assert.deepEqual(templateDiagnostics(changed, taskPath).map((check) => check.code), ['unreferenced', 'unreferenced']);
  assert.deepEqual(doc, before);
  assert.deepEqual(templateDiagnostics(doc, taskPath), []);
});

test('其它挂载仍提供相同路径时不报告受影响，多个映射仅列出丢失的路径', () => {
  const volumes = ['local/gateway:/etc/nginx/nomad:ro', 'local/gateway/sites:/etc/nginx/nomad/sites:ro'];
  const { doc, taskPath } = fixture({ volumes });
  assert.deepEqual(templateMountRemovalImpact(doc, taskPath, volumes.slice(1)), [
    { destination: 'local/gateway/proxy.conf', targets: ['/etc/nginx/nomad/proxy.conf'] },
  ]);
});

test('删除主 include 后站点及其间接片段均警告，恢复后清除', () => {
  const { doc, taskPath } = fixture();
  const main = listChildBlocks(doc, taskPath, 'template')[0];
  const changed = updateTaskTemplateBlock(doc, main.path, { dataText: 'http { include mime.types; }' });
  assert.deepEqual(templateDiagnostics(changed, taskPath).map((check) => [check.code, check.destination]), [
    ['unreferenced', 'local/gateway/sites/default.conf'], ['unreferenced', 'local/gateway/proxy.conf'],
  ]);
  assert.deepEqual(templateDiagnostics(doc, taskPath), []);
});

test('注释不算有效引用，带引号的 # 和空格保留，备用片段只提醒', () => {
  const { doc, taskPath } = fixture({
    main: 'http {\n# include /etc/nginx/nomad/sites/*.conf;\ninclude "/etc/nginx/nomad/site #1.conf";\n}',
    extra: [['local/gateway/site #1.conf', 'server {}'], ['local/gateway/tls.conf', 'ssl_protocols TLSv1.3;']],
  });
  assert.deepEqual(templateDiagnostics(doc, taskPath).map((check) => check.destination), [
    'local/gateway/sites/default.conf', 'local/gateway/proxy.conf', 'local/gateway/tls.conf',
  ]);
});

test('相对 Nginx include 从主配置目录解析，Lua 引用及循环可达', () => {
  const { doc, taskPath } = fixture({
    main: 'http { include nomad/sites/*.conf; server_rewrite_by_lua_file /etc/nginx/nomad/check.lua; }',
    extra: [['local/gateway/check.lua', '-- Lua'], ['local/gateway/unused.lua', '-- 备用']],
  });
  const site = listChildBlocks(doc, taskPath, 'template')[1];
  const changed = updateTaskTemplateBlock(doc, site.path, { dataText: 'server { include nomad/proxy.conf; include nginx.conf; }' });
  assert.deepEqual(templateDiagnostics(changed, taskPath).map((check) => check.destination), ['local/gateway/unused.lua']);
});

test('Caddy 相对 import 从当前文件解析，命名 snippet 不当作缺失文件', () => {
  const { doc, taskPath } = fixture({ caddy: true, main: 'import nomad/sites/*.caddy\nimport common\n# import nomad/standby.caddy', extra: [
    ['local/gateway/sites/app.caddy', 'import ../snippets/common.caddy\n:80 {\nimport common\n}'],
    ['local/gateway/snippets/common.caddy', '(common) {\nencode zstd gzip\n}'],
    ['local/gateway/standby.caddy', ':81 {\nrespond "备用"\n}'],
  ] });
  const checks = templateDiagnostics(doc, taskPath);
  assert.deepEqual(checks.map((check) => check.destination), ['local/gateway/sites/default.conf', 'local/gateway/proxy.conf', 'local/gateway/standby.caddy']);
  // 删除目录映射后，不能因同一文件也存在于 /local 就误判 /etc/caddy 的相对 import 仍有效。
  const removed = setTaskConfigAttr(doc, taskPath, 'volumes', '["local/Caddyfile:/etc/caddy/Caddyfile:ro"]');
  assert.ok(templateDiagnostics(removed, taskPath).some((check) => check.destination.endsWith('/app.caddy') && check.code === 'unreferenced'));
});

test('动态挂载、模板路径、正文或引用需人工确认，不误报确定未引用', () => {
  const { doc, taskPath } = fixture();
  const config = findChildBlock(doc, taskPath, 'config');
  const main = listChildBlocks(doc, taskPath, 'template')[0];
  for (const changed of [
    setAttrExpr(doc, config.path, 'volumes', 'var.mounts'),
    setAttrExpr(doc, main.path, 'data', 'var.nginx_config'),
    setAttrExpr(doc, main.path, 'destination', 'var.path'),
    updateTaskTemplateBlock(doc, main.path, { dataText: 'http { include $config_path; }' }),
    updateTaskTemplateBlock(doc, main.path, { dataText: 'http { include {{ env "CONFIG_PATH" }}; }' }),
  ]) {
    const checks = templateDiagnostics(changed, taskPath);
    assert.ok(checks.some((check) => check.code === 'unknown'));
    assert.ok(checks.every((check) => check.code !== 'unreferenced'));
  }
});

test('Nomad 默认目录引用、env 模板与镜像内置文件不误报缺少挂载', () => {
  const { doc, taskPath } = fixture({ volumes: [], main: 'http { include mime.types; include /local/gateway/sites/*.conf; include /local/gateway/proxy.conf; }', extra: [
    ['secrets/app.env', 'KEY=value', true],
  ] });
  const changed = setTaskConfigAttr(doc, taskPath, 'args', '["-c", "/local/nginx.conf"]');
  assert.deepEqual(templateDiagnostics(changed, taskPath), []);
});

test('外部文件与空通配符不推断成缺失；未知主配置不推断引用状态', () => {
  const { doc, taskPath } = fixture({ main: 'include /etc/nginx/builtin/*.conf; include /certs/tls.conf;' });
  assert.ok(templateDiagnostics(doc, taskPath).every((check) => check.code === 'unreferenced'));
  const main = listChildBlocks(doc, taskPath, 'template')[0];
  const changed = updateTaskTemplateBlock(doc, main.path, { destination: 'local/custom-main.conf' });
  assert.ok(templateDiagnostics(changed, taskPath).every((check) => check.code !== 'unreferenced'));
});

test('非 Docker 任务不套用容器挂载检测', () => {
  const { doc, taskPath } = fixture();
  assert.deepEqual(templateDiagnostics(setAttrExpr(doc, taskPath, 'driver', '"exec"'), taskPath), []);
});

test('其它挂载机制保持待确认，不把未解析的挂载判成缺失', () => {
  const { doc, taskPath } = fixture({ volumes: [] });
  const changed = addTaskVolumeMount(doc, taskPath, { volume: 'config', destination: '/etc/nginx/nomad', readOnly: true });
  assert.deepEqual(templateDiagnostics(changed, taskPath).map((check) => check.code), ['unknown']);
});

test('glob 支持字符范围与问号，点号按字面匹配，secrets 文件无需重复挂载', () => {
  const { doc, taskPath } = fixture({ main: 'include /etc/nginx/nomad/site-[ab]?.conf; include /etc/nginx/nomad/literal.a1.conf;', extra: [
    ['local/gateway/site-a1.conf', 'server {}'], ['local/gateway/site-b2.conf', 'server {}'],
    ['local/gateway/literal.a1.conf', 'server {}'], ['local/gateway/literalXa1.conf', '备用'], ['secrets/cert.pem', '证书'],
  ] });
  const checks = templateDiagnostics(doc, taskPath);
  assert.ok(checks.every((check) => !/site-a1\.conf|site-b2\.conf|literal\.a1\.conf|cert\.pem/.test(check.destination)));
  assert.ok(checks.some((check) => check.destination === 'local/gateway/literalXa1.conf'));
  assert.ok(checks.some((check) => check.destination === 'local/gateway/sites/default.conf'));
});

test('主配置直接挂载删除后也会提醒，不能因 /local 中存在文件就假定应用会读取', () => {
  const { doc, taskPath } = fixture();
  const changed = setTaskConfigAttr(doc, taskPath, 'volumes', '["local/gateway:/etc/nginx/nomad:ro"]');
  assert.ok(templateDiagnostics(changed, taskPath).some((check) => check.code === 'unknown' && check.destination === 'local/nginx.conf'));
});

test('主配置使用 source 外部文件时不把未知正文当作空配置', () => {
  const { doc, taskPath } = fixture();
  const main = listChildBlocks(doc, taskPath, 'template')[0];
  const changed = setAttrExpr(doc, main.path, 'source', '"local/nginx.tpl"');
  assert.deepEqual(templateDiagnostics(changed, taskPath).map((check) => check.code), ['unknown']);
});

test('仅有环境变量模板时不因持久卷出现配置文件提醒', () => {
  const { doc, taskPath } = fixture();
  let changed = addTaskVolumeMount(doc, taskPath, { volume: 'data', destination: '/data' });
  for (const template of listChildBlocks(changed, taskPath, 'template')) changed = setAttrExpr(changed, template.path, 'env', 'true');
  assert.deepEqual(templateDiagnostics(changed, taskPath), []);
});

test('Redis 及其它应用的自动目录文件不要求 volumes，也不套用网关引用规则', () => {
  const { doc, taskPath } = fixture({ volumes: [] });
  let changed = doc;
  const destinations = ['secrets/redis-auth.conf', 'local/redis.conf', 'local/redis-acl.conf'];
  listChildBlocks(doc, taskPath, 'template').forEach((template, index) => {
    changed = updateTaskTemplateBlock(changed, template.path, { destination: destinations[index] });
  });
  changed = setTaskConfigAttr(changed, taskPath, 'args', '["redis-server", "--include", "/secrets/redis-auth.conf"]');
  assert.deepEqual(templateDiagnostics(changed, taskPath), []);
  changed = addTaskTemplateBlock(changed, taskPath, { destination: 'config/custom.conf', data: 'custom' });
  assert.deepEqual(templateDiagnostics(changed, taskPath).map((check) => [check.code, check.destination]), [['mount', 'config/custom.conf']]);
});

test('网关自动目录的证书、密钥与 conf 后缀的证书依赖均被识别且不解析正文', () => {
  const { doc, taskPath } = fixture({ main: 'http { include /etc/nginx/nomad/sites/*.conf; ssl_certificate /secrets/cert.pem; ssl_certificate_key /secrets/cert.key; ssl_trusted_certificate /secrets/ca.conf; }', extra: [
    ['secrets/cert.pem', 'certificate'], ['secrets/cert.key', 'private key'], ['secrets/ca.conf', 'include $not_a_config;'],
  ] });
  assert.deepEqual(templateDiagnostics(doc, taskPath), []);
});
