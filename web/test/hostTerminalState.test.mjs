import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  closeHostTerminal,
  emptyHostTerminalWorkspace,
  hostTerminalAddress,
  hostTerminalTone,
  minimizeHostTerminal,
  minimizedHostTerminals,
  openHostTerminal,
  restoreHostTerminal,
  setHostTerminalStatus,
} from '../src/lib/hostTerminalState.ts';
import { DOCK_SECTION_ORDER, dockSectionIndex, visibleDockSections } from '../src/lib/minimizedDock.ts';

const web = { id: 'n1', name: 'web-1', address: 'root@10.0.0.1:22' };
const db = { id: 'n2', name: 'db-1', address: 'root@10.0.0.2:22' };

// 最小化只是隐藏窗口，会话的保留与断开取决于工作区里是否还有这条记录。
describe('主机终端工作区', () => {
  it('打开新主机时展开它，之前展开的终端收进停靠区', () => {
    let state = openHostTerminal(emptyHostTerminalWorkspace(), web, 'a');
    state = openHostTerminal(state, db, 'b');
    assert.equal(state.activeId, 'b');
    assert.deepEqual(minimizedHostTerminals(state).map((session) => session.host.name), ['web-1']);
  });

  it('再次打开同一主机时复用原会话，不新建连接', () => {
    let state = openHostTerminal(emptyHostTerminalWorkspace(), web, 'a');
    state = setHostTerminalStatus(state, 'a', 'connected');
    state = minimizeHostTerminal(state);
    state = openHostTerminal(state, { ...web, name: 'web-1-renamed' }, 'dup');
    assert.equal(state.sessions.length, 1);
    assert.equal(state.activeId, 'a');
    assert.equal(state.sessions[0].status, 'connected');
    assert.equal(state.sessions[0].host.name, 'web-1-renamed');
  });

  it('最小化后会话仍在，可按会话分别恢复', () => {
    let state = openHostTerminal(emptyHostTerminalWorkspace(), web, 'a');
    state = openHostTerminal(state, db, 'b');
    state = minimizeHostTerminal(state);
    assert.equal(state.activeId, null);
    assert.equal(state.sessions.length, 2);
    assert.deepEqual(minimizedHostTerminals(state).map((session) => session.id), ['a', 'b']);
    state = restoreHostTerminal(state, 'a');
    assert.equal(state.activeId, 'a');
    assert.deepEqual(minimizedHostTerminals(state).map((session) => session.id), ['b']);
    assert.equal(restoreHostTerminal(state, 'missing'), state);
  });

  it('关闭会话会移除记录；关闭停靠区里的终端不影响展开中的终端', () => {
    let state = openHostTerminal(emptyHostTerminalWorkspace(), web, 'a');
    state = openHostTerminal(state, db, 'b');
    state = closeHostTerminal(state, 'a');
    assert.deepEqual(state.sessions.map((session) => session.id), ['b']);
    assert.equal(state.activeId, 'b');
    state = closeHostTerminal(state, 'b');
    assert.deepEqual(state, emptyHostTerminalWorkspace());
    assert.equal(closeHostTerminal(state, 'b'), state);
  });

  it('状态不变时返回原对象，避免无谓重渲染', () => {
    let state = openHostTerminal(emptyHostTerminalWorkspace(), web, 'a');
    assert.equal(setHostTerminalStatus(state, 'a', 'connecting'), state);
    assert.equal(setHostTerminalStatus(state, 'missing', 'connected'), state);
    state = setHostTerminalStatus(state, 'a', 'closed');
    assert.equal(state.sessions[0].status, 'closed');
    const minimized = minimizeHostTerminal(state);
    assert.equal(minimizeHostTerminal(minimized), minimized);
  });

  it('状态点颜色分组', () => {
    assert.equal(hostTerminalTone('connected'), 'ok');
    assert.equal(hostTerminalTone('closed'), 'off');
    assert.equal(hostTerminalTone('failed'), 'error');
    for (const status of ['connecting', 'ticket', 'password', 'ws']) assert.equal(hostTerminalTone(status), 'pending');
  });

  it('SSH 地址为 IPv6 主机加方括号', () => {
    assert.equal(hostTerminalAddress({ host: '10.0.0.1', ssh_user: 'root', ssh_port: 22 }), 'root@10.0.0.1:22');
    assert.equal(hostTerminalAddress({ host: 'fd00::1', ssh_user: 'admin', ssh_port: 2222 }), 'admin@[fd00::1]:2222');
  });
});

describe('右下角停靠区分区', () => {
  it('主机终端在上，Job 编排草稿贴近右下角', () => {
    assert.deepEqual([...DOCK_SECTION_ORDER], ['host-terminals', 'job-composer']);
    assert.ok(dockSectionIndex('host-terminals') < dockSectionIndex('job-composer'));
  });

  it('只排列有内容的分区，顺序与传入顺序无关', () => {
    assert.deepEqual(visibleDockSections({ 'job-composer': 2, 'host-terminals': 1 }), ['host-terminals', 'job-composer']);
    assert.deepEqual(visibleDockSections({ 'job-composer': 1, 'host-terminals': 0 }), ['job-composer']);
    assert.deepEqual(visibleDockSections({}), []);
  });
});
