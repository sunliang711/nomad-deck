import assert from 'node:assert/strict';
import test from 'node:test';
import { nodeAt } from '../src/lib/hclBuilder.ts';
import { STARTER_SAMPLES } from '../src/lib/jobBlueprints.ts';
import {
  addGroupPort,
  addGroupService,
  addJobConstraint,
  addReadyGroup,
  addReadyTask,
  addServiceCheck,
  addTaskDockerMount,
  addTaskEnvRow,
  addTaskTemplateBlock,
  addTopLevelVariable,
  declareAndBindTaskPort,
  declareAndMountTaskVolume,
  defaultExprForVariableType,
  findJobPath,
  findChildBlock,
  getAttrExpr,
  inspectTaskImage,
  isVariableUsedAsDockerImage,
  listChildBlocks,
  listGroupPorts,
  listTaskDockerMounts,
  listTaskEnvRows,
  listTopLevelVariables,
  listUnhandledBlocks,
  parseDockerHubImageRef,
  parseLiteralStringList,
  setAttrExpr,
  setGroupEphemeralDisk,
  setJobPeriodic,
  setJobUpdateStrategy,
  setTaskConfigAttr,
  setTaskDockerLogging,
  setTaskDockerMountType,
  setTaskDockerMountVolumeOptions,
  setTaskDriver,
  setTaskResources,
  setTaskVault,
  toggleTaskDockerPort,
  unwrapHeredocOrString,
  updateGroupPort,
  updateTaskTemplateBlock,
  upsertVariableDefaultExpr,
  wrapHeredoc,
} from '../src/lib/hclVisualModel.ts';

function baseDoc() {
  return {
    nodes: [
      {
        kind: 'block',
        name: 'job',
        labels: ['demo'],
        leading: '# top comment\n',
        body: {
          nodes: [
            { kind: 'attribute', name: 'datacenters', expression: '["dc1"]', leading: '\n' },
            { kind: 'attribute', name: 'type', expression: '"service"', leading: '\n' },
          ],
          trailing: '\n',
        },
      },
    ],
    trailing: '\n',
  };
}

test('HCL 字符串列表支持注释和尾随逗号，并保留字符串中的标记及转义', () => {
  const cases = [
    ['[]', []],
    ['["local/data:/data",]', ['local/data:/data']],
    ['[\n# 数据目录\n"local/data:/data", // 行尾注释\n/* CA */ "/tls/ca.crt:/ca.crt:ro",\n]', ['local/data:/data', '/tls/ca.crt:/ca.crt:ro']],
    ['["https://example.com/#data", "a/*b*/c", "a,]b"]', ['https://example.com/#data', 'a/*b*/c', 'a,]b']],
    [String.raw`["a\\b", "a\"b", "\u4e2d",]`, ['a\\b', 'a"b', '中']],
  ];
  for (const [expression, expected] of cases) {
    assert.deepEqual(parseLiteralStringList(expression), expected, expression);
  }
});

test('HCL 动态列表与无法安全解析的表达式不能按空列表处理', () => {
  for (const expression of [
    undefined, '', 'var.volumes', 'concat(var.volumes, ["x"])',
    '[var.volume]', '["x", var.volume]', '[1]', '[true]', '[null]',
    '["a" "b"]', '["a",,]', '["a"] + ["b"]', '["a", /* incomplete',
  ]) {
    assert.equal(parseLiteralStringList(expression), undefined, expression);
  }
});

test('ACME 模板的已有 Docker 挂载能够完整读取', () => {
  const blueprint = STARTER_SAMPLES.find((sample) => sample.id === 'acme-cert-sync');
  const expression = blueprint.hcl.match(/volumes\s*=\s*(\[[\s\S]*?\])/)[1];
  assert.deepEqual(parseLiteralStringList(expression), [
    'local/acme-home:/acme.sh',
    '/opt/nomad-deck/nomad/etc/nomad.d/tls/vault-ca.crt:/etc/ssl/vault-ca.crt:ro',
  ]);
});

test('addReadyGroup and addReadyTask scaffold valid docker tasks while preserving top comments', () => {
  const doc0 = baseDoc();
  const jobPath = findJobPath(doc0);
  assert.deepEqual(jobPath, [0]);

  const { document: doc1, path: groupPath } = addReadyGroup(doc0, jobPath, { name: 'web', count: 2 });
  assert.equal(nodeAt(doc1, [0]).leading, '# top comment\n');
  assert.equal(nodeAt(doc1, groupPath).labels[0], 'web');
  assert.equal(getAttrExpr(doc1, groupPath, 'count'), '2');

  const tasks = listChildBlocks(doc1, groupPath, 'task');
  assert.equal(tasks.length, 1);
  assert.equal(getAttrExpr(doc1, tasks[0].path, 'driver'), '"docker"');
  const config = findChildBlock(doc1, tasks[0].path, 'config');
  const logging = findChildBlock(doc1, config.path, 'logging');
  const logOptions = findChildBlock(doc1, logging.path, 'config');
  assert.equal(getAttrExpr(doc1, logging.path, 'type'), '"json-file"');
  assert.equal(getAttrExpr(doc1, logOptions.path, 'max-file'), '"2"');
  assert.equal(getAttrExpr(doc1, logOptions.path, 'max-size'), '"1m"');

  const { document: doc2, path: task2Path } = addReadyTask(doc1, groupPath, { name: 'sidecar', image: 'busybox:latest', cpu: 50, memory: 64 });
  assert.equal(nodeAt(doc2, task2Path).labels[0], 'sidecar');
  assert.equal(listChildBlocks(doc2, groupPath, 'task').length, 2);
  const execTask = addReadyTask(doc2, groupPath, { driver: 'exec' });
  const execConfig = findChildBlock(execTask.document, execTask.path, 'config');
  assert.equal(findChildBlock(execTask.document, execConfig.path, 'logging'), null);
});

test('日志设置只修改指定字段，并保留注释、自定义参数、驱动别名和原始文档', () => {
  const { document, path: groupPath } = addReadyGroup(baseDoc(), [0]);
  const taskPath = listChildBlocks(document, groupPath, 'task')[0].path;
  const config = findChildBlock(document, taskPath, 'config');
  const logging = findChildBlock(document, config.path, 'logging');
  const options = findChildBlock(document, logging.path, 'config');
  const type = nodeAt(document, logging.path).body.nodes[0];
  type.name = 'driver';
  type.leading = '\n# 保留驱动注释\n';
  nodeAt(document, options.path).body.nodes.push({ kind: 'attribute', name: 'tag', expression: 'var.log_tag', leading: '\n# 保留自定义参数\n' });
  const before = structuredClone(document);
  const next = setTaskDockerLogging(document, taskPath, { type: '"local"', maxSize: '"5m"' });
  assert.deepEqual(document, before);
  assert.equal(getAttrExpr(next, logging.path, 'driver'), '"local"');
  assert.equal(getAttrExpr(next, logging.path, 'type'), undefined);
  assert.equal(nodeAt(next, logging.path).body.nodes[0].leading, type.leading);
  assert.equal(getAttrExpr(next, options.path, 'max-file'), '"2"');
  assert.equal(getAttrExpr(next, options.path, 'max-size'), '"5m"');
  assert.deepEqual(nodeAt(next, options.path).body.nodes[2], nodeAt(document, options.path).body.nodes[2]);
  const cleared = setTaskDockerLogging(next, taskPath, { maxFile: '""', maxSize: '""' });
  assert.equal(getAttrExpr(cleared, options.path, 'max-file'), undefined);
  assert.equal(getAttrExpr(cleared, options.path, 'max-size'), undefined);
  assert.deepEqual(nodeAt(cleared, options.path).body.nodes[0], nodeAt(document, options.path).body.nodes[2]);
});

test('关闭日志只移除 logging，重新启用恢复默认配置且不重复创建块', () => {
  const { document, path: groupPath } = addReadyGroup(baseDoc(), [0]);
  const taskPath = listChildBlocks(document, groupPath, 'task')[0].path;
  const config = findChildBlock(document, taskPath, 'config');
  const disabled = setTaskDockerLogging(document, taskPath, null);
  assert.equal(findChildBlock(disabled, config.path, 'logging'), null);
  assert.equal(getAttrExpr(disabled, config.path, 'image'), '"nginx:alpine"');
  assert.ok(findChildBlock(disabled, taskPath, 'resources'));
  const enabled = setTaskDockerLogging(disabled, taskPath, {});
  const again = setTaskDockerLogging(enabled, taskPath, {});
  assert.equal(listChildBlocks(again, config.path, 'logging').length, 1);
  const logging = findChildBlock(again, config.path, 'logging');
  assert.equal(getAttrExpr(again, logging.path, 'type'), '"json-file"');
  const options = findChildBlock(again, logging.path, 'config');
  assert.equal(getAttrExpr(again, options.path, 'max-file'), '"2"');
  assert.equal(getAttrExpr(again, options.path, 'max-size'), '"1m"');
});

test('原生日志对象表达式保持不变，不能被轮转字段操作覆盖', () => {
  const { document, path: groupPath } = addReadyGroup(baseDoc(), [0]);
  const taskPath = listChildBlocks(document, groupPath, 'task')[0].path;
  const config = findChildBlock(document, taskPath, 'config');
  const logging = findChildBlock(document, config.path, 'logging');
  nodeAt(document, logging.path).body.nodes[1] = { kind: 'attribute', name: 'config', expression: '{ "max-file" = var.files, "max-size" = "1m" }', leading: '\n# 原生对象\n' };
  const next = setTaskDockerLogging(document, taskPath, { type: '"json-file"', maxSize: '"2m"' });
  assert.deepEqual(nodeAt(next, logging.path).body.nodes[1], nodeAt(document, logging.path).body.nodes[1]);
  assert.equal(findChildBlock(next, logging.path, 'config'), null);
  nodeAt(document, config.path).body.nodes[1] = { kind: 'attribute', name: 'logging', expression: 'var.logging', leading: '\n' };
  assert.equal(setTaskDockerLogging(document, taskPath, {}), document);
  assert.equal(setTaskDockerLogging(document, taskPath, null), document);
});

test('group ports, task docker port binding, resources, env, and driver switching mutate cleanly', () => {
  let doc = baseDoc();
  const jobPath = findJobPath(doc);
  const { document: withGrp, path: groupPath } = addReadyGroup(doc, jobPath, { name: 'app' });
  doc = addGroupPort(withGrp, groupPath, { label: 'http', staticPort: 8080, toPort: 80 });

  let ports = listGroupPorts(doc, groupPath);
  assert.equal(ports.length, 1);
  assert.equal(ports[0].label, 'http');
  assert.equal(ports[0].staticPort, '8080');
  assert.equal(ports[0].toPort, '80');

  doc = updateGroupPort(doc, ports[0].path, { staticPort: '', toPort: '8081' });
  ports = listGroupPorts(doc, groupPath);
  assert.equal(ports[0].staticPort, '');
  assert.equal(ports[0].toPort, '8081');

  const taskPath = listChildBlocks(doc, groupPath, 'task')[0].path;
  doc = toggleTaskDockerPort(doc, taskPath, 'http');
  const cfgPath = listChildBlocks(doc, taskPath, 'config')[0].path;
  assert.deepEqual(parseLiteralStringList(getAttrExpr(doc, cfgPath, 'ports')), ['http']);

  doc = toggleTaskDockerPort(doc, taskPath, 'http');
  assert.equal(getAttrExpr(doc, cfgPath, 'ports'), undefined);

  doc = setTaskResources(doc, taskPath, { cpu: 500, memory: 512 });
  const resPath = listChildBlocks(doc, taskPath, 'resources')[0].path;
  assert.equal(getAttrExpr(doc, resPath, 'cpu'), '500');
  assert.equal(getAttrExpr(doc, resPath, 'memory'), '512');

  doc = addTaskEnvRow(doc, taskPath, 'LOG_LEVEL', 'debug');
  const envInfo = listTaskEnvRows(doc, taskPath);
  assert.equal(envInfo.mode, 'block');
  assert.equal(envInfo.rows.length, 1);
  assert.equal(envInfo.rows[0].key, 'LOG_LEVEL');
  assert.equal(envInfo.rows[0].value, 'debug');

  doc = setTaskDriver(doc, taskPath, 'raw_exec');
  assert.equal(getAttrExpr(doc, taskPath, 'driver'), '"raw_exec"');
  assert.equal(getAttrExpr(doc, cfgPath, 'command'), '"/bin/sh"');
});

test('heredoc unwrap/wrap and template editing preserve non-colliding delimiters', () => {
  const raw = '<<EOT\n{{ with secret "secret/data/apps/db" }}{{ .Data.data.password }}{{ end }}\nEOT';
  const parsed = unwrapHeredocOrString(raw);
  assert.equal(parsed.editable, true);
  assert.equal(parsed.marker, 'EOT');
  assert.match(parsed.text, /secret\/data\/apps\/db/);

  const wrapped = wrapHeredoc('line1\nEOT\nline2', 'EOT');
  assert.match(wrapped, /^<<EOT_END\n/);
  assert.match(wrapped, /\nEOT_END$/);

  let doc = baseDoc();
  const { document: d1, path: gp } = addReadyGroup(doc, [0]);
  const tp = listChildBlocks(d1, gp, 'task')[0].path;
  doc = setTaskVault(d1, tp, 'postgres', { env: false });
  doc = addTaskTemplateBlock(doc, tp, { destination: 'secrets/db.pass', env: false, perms: '0600', data: 'abc' });
  const tplPath = listChildBlocks(doc, tp, 'template')[0].path;
  doc = updateTaskTemplateBlock(doc, tplPath, { mode: 'env', dataText: 'FOO=bar' });
  assert.equal(getAttrExpr(doc, tplPath, 'env'), 'true');
  assert.equal(getAttrExpr(doc, tplPath, 'perms'), undefined);
  assert.match(getAttrExpr(doc, tplPath, 'data'), /<<EOT\nFOO=bar\nEOT/);
});

test('optional Job/Group features and unhandled block detection work cleanly', () => {
  let doc = baseDoc();
  doc = setJobUpdateStrategy(doc, [0], true, { maxParallel: 2, autoRevert: true });
  doc = setJobPeriodic(doc, [0], true, { cron: '*/5 * * * *', prohibitOverlap: true });
  doc = addJobConstraint(doc, [0], { attribute: '${node.class}', operator: '=', value: 'db' });

  const { document: d1, path: gp } = addReadyGroup(doc, [0]);
  doc = setGroupEphemeralDisk(d1, gp, true, { size: 1024, sticky: true });
  doc = addGroupService(doc, gp, { name: 'pg', port: 'db', provider: 'nomad', addressMode: 'driver' });
  const svcPath = listChildBlocks(doc, gp, 'service')[0].path;
  assert.equal(getAttrExpr(doc, svcPath, 'address_mode'), '"driver"');
  doc = addServiceCheck(doc, svcPath, { type: 'tcp', addressMode: 'alloc', interval: '10s', timeout: '2s' });
  const chkPath = listChildBlocks(doc, svcPath, 'check')[0].path;
  assert.equal(getAttrExpr(doc, chkPath, 'address_mode'), '"alloc"');

  assert.equal(listChildBlocks(doc, [0], 'update').length, 1);
  assert.equal(listChildBlocks(doc, [0], 'periodic').length, 1);
  assert.equal(listChildBlocks(doc, [0], 'constraint').length, 1);
  assert.equal(listChildBlocks(doc, svcPath, 'check').length, 1);

  const extra = listUnhandledBlocks(doc, gp, new Set(['task', 'network', 'ephemeral_disk']));
  assert.equal(extra.length, 1);
  assert.equal(extra[0].name, 'service');
});

test('declaring and binding a port preserves existing bindings and leaves expressions untouched', () => {
  const { document, path: groupPath } = addReadyGroup(baseDoc(), [0]);
  const taskPath = listChildBlocks(document, groupPath, 'task')[0].path;
  const configPath = listChildBlocks(document, taskPath, 'config')[0].path;
  const original = setAttrExpr(document, configPath, 'ports', '["existing"]');
  const next = declareAndBindTaskPort(original, groupPath, taskPath, 'web', 8080);

  assert.deepEqual(parseLiteralStringList(getAttrExpr(next, configPath, 'ports')), ['existing', 'web']);
  assert.equal(listGroupPorts(next, groupPath)[0].toPort, '8080');
  assert.equal(listGroupPorts(original, groupPath).length, 0);
  assert.equal(declareAndBindTaskPort(next, groupPath, taskPath, 'web', 80), next);

  const dynamic = setAttrExpr(original, configPath, 'ports', 'var.docker_ports');
  assert.equal(declareAndBindTaskPort(dynamic, groupPath, taskPath, 'web', 80), dynamic);
});

test('declaring and mounting a volume uses the selected declaration and preserves existing volumes', () => {
  const { document, path: groupPath } = addReadyGroup(baseDoc(), [0]);
  const taskPath = listChildBlocks(document, groupPath, 'task')[0].path;
  const next = declareAndMountTaskVolume(document, groupPath, taskPath, {
    name: 'shared', type: 'csi', source: 'data-volume', readOnly: true,
  }, '/data');
  const [volume] = listChildBlocks(next, groupPath, 'volume');
  const [mount] = listChildBlocks(next, taskPath, 'volume_mount');
  assert.equal(volume.label, 'shared');
  assert.equal(getAttrExpr(next, volume.path, 'source'), '"data-volume"');
  assert.equal(getAttrExpr(next, volume.path, 'attachment_mode'), '"file-system"');
  assert.equal(getAttrExpr(next, volume.path, 'access_mode'), '"single-node-reader-only"');
  assert.equal(getAttrExpr(next, mount.path, 'volume'), '"shared"');
  assert.equal(getAttrExpr(next, mount.path, 'destination'), '"/data"');
  assert.equal(getAttrExpr(next, mount.path, 'read_only'), 'true');
  assert.equal(listChildBlocks(document, groupPath, 'volume').length, 0);
  assert.equal(listChildBlocks(document, taskPath, 'volume_mount').length, 0);
  assert.equal(declareAndMountTaskVolume(next, groupPath, taskPath, {
    name: 'shared', type: 'host', source: 'other', readOnly: false,
  }, '/other'), next);
});

test('addTopLevelVariable scaffolds variables before job, ensures unique names, and preserves job comments', () => {
  const doc0 = baseDoc();
  const res1 = addTopLevelVariable(doc0);
  assert.deepEqual(res1.path, [0]);
  assert.equal(nodeAt(res1.document, [0]).name, 'variable');
  assert.equal(nodeAt(res1.document, [0]).labels[0], 'var_1');
  assert.equal(getAttrExpr(res1.document, [0], 'type'), 'string');
  assert.equal(getAttrExpr(res1.document, [0], 'default'), undefined);
  assert.equal(findJobPath(res1.document)[0], 1);
  assert.equal(nodeAt(res1.document, [1]).leading, '\n# top comment\n');

  const res2 = addTopLevelVariable(res1.document, { name: 'replicas', type: 'number', defaultExpr: '2', description: 'instance count' });
  assert.deepEqual(res2.path, [1]);
  assert.equal(nodeAt(res2.document, [1]).labels[0], 'replicas');
  assert.equal(getAttrExpr(res2.document, [1], 'type'), 'number');
  assert.equal(getAttrExpr(res2.document, [1], 'default'), '2');
  assert.equal(getAttrExpr(res2.document, [1], 'description'), '"instance count"');
  assert.equal(findJobPath(res2.document)[0], 2);

  const res3 = addTopLevelVariable(res2.document, { name: 'replicas' });
  assert.deepEqual(res3.path, [2]);
  assert.equal(nodeAt(res3.document, [2]).labels[0], 'replicas_2');
  assert.deepEqual(listTopLevelVariables(res3.document).map((v) => v.label), ['var_1', 'replicas', 'replicas_2']);

  assert.equal(defaultExprForVariableType('string'), '""');
  assert.equal(defaultExprForVariableType('number'), '0');
  assert.equal(defaultExprForVariableType('bool'), 'false');
  assert.equal(defaultExprForVariableType('list(string)'), '[]');
  assert.equal(defaultExprForVariableType('map(string)'), '{}');
});

test('inspectTaskImage parses literal images, var references, and arbitrary HCL expressions', () => {
  const { document: withDefaultVar } = addTopLevelVariable(baseDoc(), {
    name: 'image',
    type: 'string',
    defaultExpr: '"nginx:1.27"',
  });
  const { document: withNoDefaultVar } = addTopLevelVariable(withDefaultVar, {
    name: 'custom_image',
    type: 'string',
  });

  const literal = inspectTaskImage(withNoDefaultVar, '"redis:7-alpine"');
  assert.equal(literal.isExpression, false);
  assert.equal(literal.literal, 'redis:7-alpine');
  assert.equal(literal.summary, 'redis:7-alpine');

  const varWithDefault = inspectTaskImage(withNoDefaultVar, 'var.image');
  assert.equal(varWithDefault.isExpression, true);
  assert.equal(varWithDefault.literal, undefined);
  assert.equal(varWithDefault.variableName, 'image');
  assert.equal(varWithDefault.variableDefault, 'nginx:1.27');
  assert.equal(varWithDefault.summary, 'var.image (nginx:1.27)');
  assert.ok(varWithDefault.variable);

  const varWithoutDefault = inspectTaskImage(withNoDefaultVar, 'var.custom_image');
  assert.equal(varWithoutDefault.isExpression, true);
  assert.equal(varWithoutDefault.variableName, 'custom_image');
  assert.equal(varWithoutDefault.variableDefault, undefined);
  assert.equal(varWithoutDefault.summary, 'var.custom_image');
  assert.ok(varWithoutDefault.variable);

  const undeclaredVar = inspectTaskImage(withNoDefaultVar, 'var.missing_image');
  assert.equal(undeclaredVar.isExpression, true);
  assert.equal(undeclaredVar.variableName, 'missing_image');
  assert.equal(undeclaredVar.variable, undefined);
  assert.equal(undeclaredVar.summary, 'var.missing_image');

  const localExpr = inspectTaskImage(withNoDefaultVar, 'local.app_image');
  assert.equal(localExpr.isExpression, true);
  assert.equal(localExpr.variableName, undefined);
  assert.equal(localExpr.summary, 'local.app_image');

  const empty = inspectTaskImage(withNoDefaultVar, undefined);
  assert.equal(empty.isExpression, false);
  assert.equal(empty.summary, '');
});

test('Docker mount 命名卷支持新增、volume_options 管理、类型切换和不可变保留', () => {
  const { document: d0, path: gp } = addReadyGroup(baseDoc(), [0]);
  const taskPath = listChildBlocks(d0, gp, 'task')[0].path;
  const before = structuredClone(d0);

  const d1 = addTaskDockerMount(d0, taskPath, {
    type: 'volume',
    source: 'pgdata',
    target: '/var/lib/postgresql/data',
    readonly: false,
  });
  assert.deepEqual(d0, before);

  const mounts1 = listTaskDockerMounts(d1, taskPath);
  assert.equal(mounts1.length, 1);
  assert.equal(getAttrExpr(d1, mounts1[0].path, 'type'), '"volume"');
  assert.equal(getAttrExpr(d1, mounts1[0].path, 'source'), '"pgdata"');
  assert.equal(getAttrExpr(d1, mounts1[0].path, 'target'), '"/var/lib/postgresql/data"');
  assert.equal(getAttrExpr(d1, mounts1[0].path, 'readonly'), 'false');

  const d2 = setTaskDockerMountVolumeOptions(d1, mounts1[0].path, { noCopy: true, driverName: 'local' });
  const volOpts = findChildBlock(d2, mounts1[0].path, 'volume_options');
  assert.ok(volOpts);
  assert.equal(getAttrExpr(d2, volOpts.path, 'no_copy'), 'true');
  const drvCfg = findChildBlock(d2, volOpts.path, 'driver_config');
  assert.ok(drvCfg);
  assert.equal(getAttrExpr(d2, drvCfg.path, 'name'), '"local"');

  // Preserve custom labels while clearing no_copy and driver_config.name.
  const d2WithLabels = setAttrExpr(d2, volOpts.path, 'labels', '{ app = "db" }');
  const d3 = setTaskDockerMountVolumeOptions(d2WithLabels, mounts1[0].path, { noCopy: false, driverName: '' });
  const volOptsAfter = findChildBlock(d3, mounts1[0].path, 'volume_options');
  assert.ok(volOptsAfter);
  assert.equal(getAttrExpr(d3, volOptsAfter.path, 'no_copy'), undefined);
  assert.equal(findChildBlock(d3, volOptsAfter.path, 'driver_config'), null);
  assert.equal(getAttrExpr(d3, volOptsAfter.path, 'labels'), '{ app = "db" }');

  // Without extra attributes, clearing volume_options removes the empty block cleanly.
  const d4 = setTaskDockerMountVolumeOptions(d2, mounts1[0].path, { noCopy: false, driverName: '' });
  assert.equal(findChildBlock(d4, mounts1[0].path, 'volume_options'), null);

  // Switching to tmpfs removes source and volume_options; switching back to bind restores source.
  const d5 = setTaskDockerMountType(d2, mounts1[0].path, 'tmpfs');
  assert.equal(getAttrExpr(d5, mounts1[0].path, 'type'), '"tmpfs"');
  assert.equal(getAttrExpr(d5, mounts1[0].path, 'source'), undefined);
  assert.equal(findChildBlock(d5, mounts1[0].path, 'volume_options'), null);

  const d6 = setTaskDockerMountType(d5, mounts1[0].path, 'bind');
  assert.equal(getAttrExpr(d6, mounts1[0].path, 'type'), '"bind"');
  assert.equal(getAttrExpr(d6, mounts1[0].path, 'source'), '""');
});

test('parseDockerHubImageRef parses Docker Hub refs and skips third-party registries', () => {
  assert.deepEqual(parseDockerHubImageRef('nginx:alpine'), { repository: 'nginx', tag: 'alpine' });
  assert.deepEqual(parseDockerHubImageRef('library/redis'), { repository: 'redis', tag: undefined });
  assert.deepEqual(parseDockerHubImageRef('docker.io/library/postgres:17-bookworm'), {
    repository: 'postgres',
    tag: '17-bookworm',
  });
  assert.deepEqual(parseDockerHubImageRef('grafana/grafana:11.0.0@sha256:abc123'), {
    repository: 'grafana/grafana',
    tag: '11.0.0',
  });
  assert.equal(parseDockerHubImageRef('ghcr.io/org/app:latest'), null);
  assert.equal(parseDockerHubImageRef('localhost:5000/app:dev'), null);
  assert.equal(parseDockerHubImageRef(''), null);
});

test('upsertVariableDefaultExpr updates existing variable or creates a new one and detects image usage', () => {
  const doc0 = baseDoc();
  const jobPath = findJobPath(doc0);
  assert.ok(jobPath);
  const g = addReadyGroup(doc0, jobPath);
  const t = addReadyTask(g.document, g.path, { driver: 'docker' });
  const taskPath = t.path;

  const docWithVarRef = setTaskConfigAttr(t.document, taskPath, 'image', 'var.app_image');
  assert.equal(isVariableUsedAsDockerImage(docWithVarRef, 'app_image'), true);
  assert.equal(isVariableUsedAsDockerImage(docWithVarRef, 'other_var'), false);

  const createdDoc = upsertVariableDefaultExpr(docWithVarRef, 'app_image', '"nginx:alpine"');
  const createdVars = listTopLevelVariables(createdDoc);
  const appVar = createdVars.find((v) => v.label === 'app_image');
  assert.ok(appVar);
  assert.equal(getAttrExpr(createdDoc, appVar.path, 'default'), '"nginx:alpine"');
  assert.equal(getAttrExpr(createdDoc, appVar.path, 'type'), 'string');

  const updatedDoc = upsertVariableDefaultExpr(createdDoc, 'app_image', '"redis:7-alpine"');
  const updatedVar = listTopLevelVariables(updatedDoc).find((v) => v.label === 'app_image');
  assert.ok(updatedVar);
  assert.equal(getAttrExpr(updatedDoc, updatedVar.path, 'default'), '"redis:7-alpine"');
  assert.equal(inspectTaskImage(updatedDoc, 'var.app_image').variableDefault, 'redis:7-alpine');
});
