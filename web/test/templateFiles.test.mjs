import assert from 'node:assert/strict';
import test from 'node:test';
import { nodeAt } from '../src/lib/hclBuilder.ts';
import {
  addReadyGroup, addTaskTemplateBlock, findChildBlock, getAttrExpr, listChildBlocks,
  parseLiteralStringList, setAttrExpr, updateTaskTemplateBlock,
} from '../src/lib/hclVisualModel.ts';
import { addTemplateDirectory, addTemplateFileInDirectory, nomadTemplatePath, removeTemplateFile, saveTemplateFile, templateFileGroups, templateFileMount, templateFileTree } from '../src/lib/templateFiles.ts';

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

test('Nomad 自动目录路径与额外挂载分离，保存或改名不会新增 volumes', () => {
  const { doc, taskPath, configPath, templatePath } = fixture();
  for (const destination of ['local/app.conf', 'secrets/redis-auth.conf', 'secrets/cert.pem', 'secrets/cert.key', 'alloc/shared/app.conf']) {
    const changed = updateTaskTemplateBlock(doc, templatePath, { destination });
    const mounting = templateFileMount(changed, taskPath, templatePath);
    assert.equal(mounting.target, '');
    assert.equal(mounting.automaticTarget, `/${destination}`);
    const saved = saveTemplateFile(changed, taskPath, templatePath, { destination, containerPath: mounting.target });
    assert.equal(getAttrExpr(saved, configPath, 'volumes'), undefined);
    const renamed = saveTemplateFile(changed, taskPath, templatePath, { destination: `${destination}.bak`, containerPath: '' });
    assert.equal(getAttrExpr(renamed, configPath, 'volumes'), undefined);
    assert.equal(templateFileMount(renamed, taskPath, templatePath).automaticTarget, `/${destination}.bak`);
  }
});

test('不将动态路径、目录跳转或其它相对目录认作 Nomad 自动路径', () => {
  for (const destination of [undefined, '', 'app.conf', '/secrets/cert.pem', 'local/../app.conf', 'secrets/./key', 'local/${var.path}', 'local//app.conf', 'local/a\\b', 'local/']) {
    assert.equal(nomadTemplatePath(destination), '');
  }
});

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

test('文件按渲染目录分组，保留原模板序号并单独显示路径表达式', () => {
  const { doc, taskPath } = fixture();
  let next = doc;
  for (const destination of ['local/gateway/sites/default.conf', 'local/gateway/upstreams.conf', 'local/gateway/sites/share.conf', 'app.conf', 'secrets/app.env']) {
    next = addTaskTemplateBlock(next, taskPath, { destination, env: destination.endsWith('.env') });
  }
  next = addTaskTemplateBlock(next, taskPath, { destination: 'local/dynamic.conf' });
  next = setAttrExpr(next, listChildBlocks(next, taskPath, 'template').at(-1).path, 'destination', 'var.config_path');
  next = addTaskTemplateBlock(next, taskPath, { destination: 'local/${var.name}.conf' });
  const groups = templateFileGroups(next, taskPath);
  assert.deepEqual(groups.map((group) => group.directory), ['.', 'local', 'local/gateway', 'local/gateway/sites', 'secrets', undefined]);
  assert.deepEqual(groups.find((group) => group.directory === 'local/gateway/sites').files.map((file) => file.index), [1, 3]);
  assert.deepEqual(groups.at(-1).files.map((file) => file.index), [6, 7]);
  for (const group of groups) {
    for (const file of group.files) assert.deepEqual(file.path, listChildBlocks(next, taskPath, 'template')[file.index].path);
  }
});

test('在目录中新建站点自动使用已有挂载，主配置及 volumes 保持不变', () => {
  const { doc, taskPath, configPath, templatePath } = fixture('["local/gateway:/etc/nginx/nomad:ro"]');
  const before = structuredClone(doc);
  const next = addTemplateFileInDirectory(doc, taskPath, 'local/gateway/sites', 'share.conf');
  const added = listChildBlocks(next, taskPath, 'template').at(-1);
  assert.equal(getAttrExpr(next, added.path, 'destination'), '"local/gateway/sites/share.conf"');
  assert.equal(templateFileMount(next, taskPath, added.path).inherited, true);
  assert.equal(templateFileMount(next, taskPath, added.path).target, '/etc/nginx/nomad/sites/share.conf');
  assert.equal(getAttrExpr(next, configPath, 'volumes'), getAttrExpr(doc, configPath, 'volumes'));
  assert.deepEqual(nodeAt(next, templatePath), nodeAt(doc, templatePath));
  assert.deepEqual(doc, before);
});

test('目录树补齐中间目录，保留直属文件序号及渲染路径', () => {
  const { doc, taskPath } = fixture();
  let next = doc;
  for (const destination of ['local/gateway/sites/default.conf', 'local/gateway-canary/upstreams.conf', 'secrets/app.env', 'local/${var.name}.conf']) {
    next = addTaskTemplateBlock(next, taskPath, { destination });
  }
  const { roots, directories } = templateFileTree(templateFileGroups(next, taskPath));
  assert.deepEqual(roots.map((root) => root.directory), ['local', 'secrets', undefined]);
  const local = directories.get('local');
  const gateway = directories.get('local/gateway');
  const sites = directories.get('local/gateway/sites');
  assert.deepEqual(local.children.map((child) => child.directory), ['local/gateway', 'local/gateway-canary']);
  assert.deepEqual(local.files.map((file) => file.index), [0]);
  assert.deepEqual(gateway.files, []);
  assert.deepEqual(gateway.children, [sites]);
  assert.deepEqual(sites.files.map((file) => [file.index, file.destination]), [[1, 'local/gateway/sites/default.conf']]);
  assert.deepEqual(directories.get(undefined).children, []);
});

test('新建目录随首个文件加入草稿，沿用父目录挂载，也可建在顶层', () => {
  const { doc, taskPath, configPath } = fixture('["local/gateway:/etc/nginx/nomad:ro"]');
  let next = addTemplateDirectory(doc, taskPath, 'local/gateway', ' sites ', 'default.conf');
  const path = listChildBlocks(next, taskPath, 'template').at(-1).path;
  assert.equal(getAttrExpr(next, path, 'destination'), '"local/gateway/sites/default.conf"');
  assert.equal(templateFileMount(next, taskPath, path).target, '/etc/nginx/nomad/sites/default.conf');
  next = addTemplateDirectory(next, taskPath, '.', 'secrets', 'demo.env');
  assert.equal(templateFileTree(templateFileGroups(next, taskPath)).directories.get('secrets').files[0].destination, 'secrets/demo.env');
  assert.equal(getAttrExpr(next, configPath, 'volumes'), getAttrExpr(doc, configPath, 'volumes'));
});

test('新建目录拒绝占用已有目录或文件路径，也不会因无效名称留下模板', () => {
  const { doc, taskPath } = fixture();
  const next = addTemplateFileInDirectory(doc, taskPath, 'local/gateway/sites', 'app.conf');
  const before = structuredClone(next);
  for (const [parent, name, filename] of [
    ['local', 'gateway', 'other.conf'], ['local', 'app.conf', 'other.conf'],
    ['local', '..', 'app.conf'], ['local', 'a/b', 'app.conf'], ['local', '${var.name}', 'app.conf'],
    ['local', 'valid', ''],
  ]) assert.throws(() => addTemplateDirectory(next, taskPath, parent, name, filename));
  assert.deepEqual(next, before);
});

test('新建文件拒绝重名、路径跳转与动态路径，失败不会留下额外模板', () => {
  const { doc, taskPath } = fixture();
  const before = structuredClone(doc);
  for (const [directory, name] of [
    ['local', 'app.conf'], ['local', ''], ['local', '../escape.conf'], ['local', 'sites/app.conf'],
    ['../outside', 'app.conf'], ['/absolute', 'app.conf'], ['local', '${var.name}.conf'],
    ['local/${var.name}', 'app.conf'], ['local', 'a\\b.conf'], ['', 'app.conf'], ['local', '..'],
  ]) assert.throws(() => addTemplateFileInDirectory(doc, taskPath, directory, name));
  assert.deepEqual(doc, before);
});

test('支持根目录、Caddy 目录和未挂载目录的新文件，不自动添加单文件挂载', () => {
  const { doc, taskPath, configPath } = fixture('["local/caddy-sites/:/etc/caddy/sites/:ro"]');
  let next = addTemplateFileInDirectory(doc, taskPath, 'local/caddy-sites/', 'share.caddy');
  let added = listChildBlocks(next, taskPath, 'template').at(-1);
  assert.equal(templateFileMount(next, taskPath, added.path).target, '/etc/caddy/sites/share.caddy');
  next = addTemplateFileInDirectory(next, taskPath, '.', 'root.conf');
  added = listChildBlocks(next, taskPath, 'template').at(-1);
  assert.equal(getAttrExpr(next, added.path, 'destination'), '"root.conf"');
  assert.equal(templateFileMount(next, taskPath, added.path).target, '');
  next = addTemplateFileInDirectory(next, taskPath, 'local/other', 'other.conf');
  added = listChildBlocks(next, taskPath, 'template').at(-1);
  assert.equal(templateFileMount(next, taskPath, added.path).target, '');
  assert.equal(getAttrExpr(next, configPath, 'volumes'), getAttrExpr(doc, configPath, 'volumes'));
});
