import assert from 'node:assert/strict';
import test from 'node:test';
import { nodeAt } from '../src/lib/hclBuilder.ts';
import {
  addReadyGroup, addTaskTemplateBlock, findChildBlock, getAttrExpr, listChildBlocks,
  parseLiteralStringList, setAttrExpr, updateTaskTemplateBlock,
} from '../src/lib/hclVisualModel.ts';
import { removeTemplateFile, saveTemplateFile, templateFileMount } from '../src/lib/templateFiles.ts';

function fixture(expression) {
  const base = { nodes: [{ kind: 'block', name: 'job', labels: ['gateway'], leading: '# 保留顶层注释\n', body: { nodes: [], trailing: '\n' } }], trailing: '\n' };
  const group = addReadyGroup(base, [0]);
  const taskPath = listChildBlocks(group.document, group.path, 'task')[0].path;
  let doc = addTaskTemplateBlock(group.document, taskPath, { destination: 'local/app.conf', data: '# 保留模板注释\nserver {}' });
  const configPath = findChildBlock(doc, taskPath, 'config').path;
  if (expression !== undefined) doc = setAttrExpr(doc, configPath, 'volumes', expression);
  const templatePath = listChildBlocks(doc, taskPath, 'template')[0].path;
  return { doc, taskPath, configPath, templatePath };
}

test('普通配置无需 Vault，应用路径与只读挂载一次完成并支持清除挂载', () => {
  const { doc, taskPath, configPath, templatePath } = fixture();
  const next = saveTemplateFile(doc, taskPath, templatePath, { destination: 'local/nginx.conf', containerPath: '/etc/nginx/nginx.conf', readOnly: true });
  assert.equal(findChildBlock(next, taskPath, 'vault'), null);
  assert.equal(getAttrExpr(next, templatePath, 'destination'), '"local/nginx.conf"');
  assert.deepEqual(parseLiteralStringList(getAttrExpr(next, configPath, 'volumes')), ['local/nginx.conf:/etc/nginx/nginx.conf:ro']);
  assert.equal(getAttrExpr(doc, configPath, 'volumes'), undefined);
  const again = saveTemplateFile(next, taskPath, templatePath, { destination: 'local/nginx.conf', containerPath: '/etc/nginx/nginx.conf', readOnly: true });
  assert.deepEqual(again, next);
  const cleared = saveTemplateFile(next, taskPath, templatePath, { destination: 'local/nginx.conf', containerPath: '' });
  assert.deepEqual(parseLiteralStringList(getAttrExpr(cleared, configPath, 'volumes')), []);
  assert.equal(listChildBlocks(cleared, taskPath, 'template').length, 1);
});

test('改名联动挂载来源并保留挂载选项、列表注释、模板正文及原始文档', () => {
  const expression = '[\n# 配置文件\n"local/app.conf:/etc/app.conf:ro,z", // 保留行尾注释\n"local/data:/data",\n]';
  const { doc, taskPath, configPath, templatePath } = fixture(expression);
  const before = structuredClone(doc);
  const next = saveTemplateFile(doc, taskPath, templatePath, { destination: 'local/site.conf', containerPath: '/etc/site.conf', readOnly: false });
  assert.equal(getAttrExpr(next, configPath, 'volumes'), expression.replace('local/app.conf:/etc/app.conf:ro,z', 'local/site.conf:/etc/site.conf:z'));
  assert.equal(getAttrExpr(next, templatePath, 'data'), getAttrExpr(doc, templatePath, 'data'));
  assert.deepEqual(doc, before);
});

test('添加和删除挂载时保留行注释，支持有无尾随逗号的列表', () => {
  for (const expression of ['["local/data:/data" // 保留\n]', '["local/data:/data", // 保留\n]', '[/* 保留 */]']) {
    const { doc, taskPath, configPath, templatePath } = fixture(expression);
    const added = saveTemplateFile(doc, taskPath, templatePath, { destination: 'local/app.conf', containerPath: '/etc/app.conf' });
    const values = parseLiteralStringList(getAttrExpr(added, configPath, 'volumes'));
    assert.ok(values?.includes('local/app.conf:/etc/app.conf:ro'));
    assert.ok(getAttrExpr(added, configPath, 'volumes').includes('保留'));
    const removed = removeTemplateFile(added, taskPath, templatePath);
    assert.deepEqual(parseLiteralStringList(getAttrExpr(removed, configPath, 'volumes')), parseLiteralStringList(expression));
    assert.ok(getAttrExpr(removed, configPath, 'volumes').includes('保留'));
  }
});

test('目录挂载展示有效容器路径，改名仍保留共享目录，删除不影响其它文件', () => {
  const { doc, taskPath, configPath, templatePath } = fixture('["local:/etc/config:ro"]');
  assert.equal(templateFileMount(doc, taskPath, templatePath).target, '/etc/config/app.conf');
  assert.equal(templateFileMount(doc, taskPath, templatePath).inherited, true);
  const next = saveTemplateFile(doc, taskPath, templatePath, { destination: 'local/new.conf' });
  assert.equal(templateFileMount(next, taskPath, templatePath).target, '/etc/config/new.conf');
  assert.equal(getAttrExpr(next, configPath, 'volumes'), getAttrExpr(doc, configPath, 'volumes'));
  assert.throws(() => saveTemplateFile(doc, taskPath, templatePath, { destination: 'secrets/new.conf' }));
  const removed = removeTemplateFile(doc, taskPath, templatePath);
  assert.equal(getAttrExpr(removed, configPath, 'volumes'), getAttrExpr(doc, configPath, 'volumes'));
});

test('动态挂载表达式和多个来源映射不能被简化编辑覆盖', () => {
  for (const expression of ['var.mounts', 'concat(var.mounts, ["local/app.conf:/etc/app.conf"])', '["local/app.conf:/a", "local/app.conf:/b"]', '["local/${var.name}:/etc/app.conf"]']) {
    const { doc, taskPath, configPath, templatePath } = fixture(expression);
    assert.equal(templateFileMount(doc, taskPath, templatePath).editable, false);
    assert.throws(() => saveTemplateFile(doc, taskPath, templatePath, { destination: 'local/new.conf', containerPath: '/etc/app.conf' }));
    assert.throws(() => saveTemplateFile(doc, taskPath, templatePath, { destination: 'local/new.conf' }));
    assert.equal(getAttrExpr(removeTemplateFile(doc, taskPath, templatePath), configPath, 'volumes'), expression);
  }
});

test('冲突或不安全路径拒绝保存，失败时原始文档保持不变', () => {
  const { doc, taskPath, templatePath } = fixture('["local/data:/data"]');
  const before = structuredClone(doc);
  for (const options of [
    { destination: '' }, { destination: '../escape' }, { destination: '/absolute' },
    { destination: 'local/x', containerPath: 'relative' },
    { destination: 'local/x', containerPath: '/data/file' },
    { destination: 'local/x', containerPath: '/data' },
    { destination: 'local/x', containerPath: '/etc/../data' },
    { destination: 'local/${var.name}', containerPath: '/etc/app' },
  ]) assert.throws(() => saveTemplateFile(doc, taskPath, templatePath, options));
  assert.deepEqual(doc, before);
  const duplicate = addTaskTemplateBlock(doc, taskPath, { destination: 'local/other.conf' });
  assert.throws(() => saveTemplateFile(duplicate, taskPath, templatePath, { destination: 'local/other.conf' }));
});

test('重复新增模板自动生成不同路径，signal 字段保留其它配置和注释', () => {
  const { doc, taskPath, templatePath } = fixture();
  const second = addTaskTemplateBlock(doc, taskPath);
  const third = addTaskTemplateBlock(second, taskPath);
  assert.deepEqual(listChildBlocks(third, taskPath, 'template').map((tpl) => getAttrExpr(third, tpl.path, 'destination')), ['"local/app.conf"', '"local/app-2.conf"', '"local/app-3.conf"']);
  const before = nodeAt(doc, templatePath);
  const signal = updateTaskTemplateBlock(doc, templatePath, { changeMode: 'signal', changeSignal: ' SIGHUP ' });
  assert.equal(getAttrExpr(signal, templatePath, 'change_signal'), '"SIGHUP"');
  assert.equal(getAttrExpr(signal, templatePath, 'data'), getAttrExpr(doc, templatePath, 'data'));
  assert.equal(nodeAt(signal, templatePath).leading, before.leading);
  assert.equal(getAttrExpr(updateTaskTemplateBlock(signal, templatePath, { changeSignal: '' }), templatePath, 'change_signal'), undefined);
});
