import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { composerDraftColor, composerJobName, composerStorageKey, createComposerDraft, emptyComposerWorkspace, openComposerDraft, removeComposerDraft, renameComposerCluster, restoreComposerWorkspace, serializeComposerWorkspace } from '../src/lib/jobComposerState.ts';

const input = { clusterId: 'cluster-a', clusterName: 'Cluster A', namespace: 'default', selectedJobId: 'api' };

// 会话的独立性、持久化和清理关系到未提交内容是否丢失。
describe('编排草稿工作区', () => {
  it('再次打开同一个 Job 时保留草稿，并且一次只激活一个窗口', () => {
    let state = openComposerDraft(emptyComposerWorkspace(), input, 'a');
    state.drafts[0].source = 'job "api" { # unsaved\n}';
    state.drafts[0].sourceLoaded = true;
    state = openComposerDraft(state, { ...input, selectedJobId: 'worker' }, 'b');
    assert.equal(state.activeId, 'b');
    state = openComposerDraft(state, input, 'duplicate');
    assert.equal(state.drafts.length, 2);
    assert.equal(state.activeId, 'a');
    assert.match(state.drafts[0].source, /unsaved/);
  });

  it('不同集群、命名空间及新建任务拥有独立会话', () => {
    let state = openComposerDraft(emptyComposerWorkspace(), input, 'a');
    state = openComposerDraft(state, { ...input, namespace: 'prod' }, 'b');
    state = openComposerDraft(state, { ...input, clusterId: 'cluster-b' }, 'c');
    state = openComposerDraft(state, { ...input, selectedJobId: '', source: 'job "new" {}' }, 'd');
    state = openComposerDraft(state, { ...input, selectedJobId: '', source: 'job "new" {}' }, 'e');
    assert.equal(state.drafts.length, 5);
  });

  it('刷新恢复源码、编辑模式、变量、最新表单结构和最小化状态', () => {
    const draft = createComposerDraft({ ...input, source: 'job "api" {}', variables: { image: 'api:2' } }, 'a');
    draft.visualDocument = { nodes: [{ kind: 'block', name: 'job', leading: '', labels: ['renamed'], body: { nodes: [], trailing: '' } }], trailing: '' };
    draft.templateName = '未保存模板';
    draft.templateDescription = '保留说明';
    draft.composeText = 'services:\n  api: {}';
    draft.formatCache = { hcl: draft.source, variables: draft.variables, json: '{"ID":"api"}' };
    const state = { drafts: [draft], activeId: null };
    assert.deepEqual(restoreComposerWorkspace(serializeComposerWorkspace(state)), state);
    assert.equal(composerJobName(draft), 'renamed');
    assert.equal(restoreComposerWorkspace(serializeComposerWorkspace({ ...state, activeId: 'a' })).activeId, 'a');
  });

  it('关闭或提交成功后删除对应草稿，刷新也不会复活', () => {
    const first = openComposerDraft(emptyComposerWorkspace(), input, 'a');
    const second = openComposerDraft(first, { ...input, selectedJobId: 'worker' }, 'b');
    const state = removeComposerDraft(second, 'a');
    assert.equal(state.activeId, 'b');
    assert.deepEqual(restoreComposerWorkspace(serializeComposerWorkspace(state)).drafts.map((draft) => draft.id), ['b']);
    assert.deepEqual(removeComposerDraft(state, 'b'), emptyComposerWorkspace());
  });

  it('按账号隔离存储，忽略损坏数据、重复 ID 与过期活动窗口', () => {
    assert.notEqual(composerStorageKey('alice'), composerStorageKey('bob'));
    assert.deepEqual(restoreComposerWorkspace('{broken'), emptyComposerWorkspace());
    assert.deepEqual(restoreComposerWorkspace('{"version":9,"drafts":[]}'), emptyComposerWorkspace());
    const draft = createComposerDraft(input, 'a');
    const restored = restoreComposerWorkspace(JSON.stringify({ version: 1, activeId: 'missing', drafts: [null, draft, draft, { id: 'b' }] }));
    assert.equal(restored.drafts.length, 1);
    assert.equal(restored.activeId, null);
    assert.equal(restored.drafts[0].sourceLoaded, false);
  });

  it('显示 HCL、JSON 与未完成编辑时的 Job 名称', () => {
    const draft = createComposerDraft({ ...input, source: 'job "api-blue" {\n}' }, 'a');
    assert.equal(composerJobName(draft), 'api-blue');
    draft.mode = 'json';
    draft.source = '{"Job":{"ID":"api-green"}}';
    assert.equal(composerJobName(draft), 'api-green');
    draft.source = '{"ID":';
    assert.equal(composerJobName(draft), 'api');
    assert.equal(createComposerDraft({ ...input, namespace: '*' }, 'b').namespace, 'default');
  });

  it('草稿颜色互不重复，恢复、重命名和关闭其它草稿后保持不变', () => {
    let state = emptyComposerWorkspace();
    for (let index = 0; index < 24; index++) state = openComposerDraft(state, { ...input, selectedJobId: `job-${index}` }, String(index));
    const colors = state.drafts.map(composerDraftColor);
    assert.equal(new Set(colors).size, 24);
    state = restoreComposerWorkspace(serializeComposerWorkspace(state));
    assert.deepEqual(state.drafts.map(composerDraftColor), colors);
    state = removeComposerDraft(state, '0');
    state.drafts[0].source = 'job "renamed" {}';
    state = openComposerDraft(state, { ...input, selectedJobId: 'job-1' }, 'duplicate');
    assert.equal(composerDraftColor(state.drafts[0]), colors[1]);
    state = openComposerDraft(state, { ...input, selectedJobId: 'replacement' }, 'new');
    assert.equal(new Set(state.drafts.map(composerDraftColor)).size, 24);
  });

  it('兼容旧草稿并修复重复或损坏的颜色标识', () => {
    const drafts = ['old', 'duplicate', 'invalid'].map((id) => createComposerDraft(input, id));
    delete drafts[0].colorIndex;
    drafts[2].colorIndex = -1;
    const state = restoreComposerWorkspace(JSON.stringify({ version: 1, drafts, activeId: null }));
    assert.equal(state.drafts.length, 3);
    assert.equal(new Set(state.drafts.map(composerDraftColor)).size, 3);
    assert.deepEqual(restoreComposerWorkspace(serializeComposerWorkspace(state)), state);
  });

  it('集群改名后同步更新匹配草稿的集群展示名，不影响其他集群', () => {
    let state = openComposerDraft(emptyComposerWorkspace(), input, 'a');
    state = openComposerDraft(state, { ...input, clusterId: 'cluster-b', clusterName: 'Cluster B' }, 'b');
    const renamed = renameComposerCluster(state, 'cluster-a', 'Cluster A Renamed');
    assert.equal(renamed.drafts[0].clusterName, 'Cluster A Renamed');
    assert.equal(renamed.drafts[1].clusterName, 'Cluster B');
    assert.equal(renameComposerCluster(renamed, 'cluster-a', 'Cluster A Renamed'), renamed);
  });
});
