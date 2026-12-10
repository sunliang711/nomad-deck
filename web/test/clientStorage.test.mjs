import { it } from 'node:test';
import assert from 'node:assert/strict';
import {
  HOST_VOLUME_CHECKBOX_LABELS,
  LOOPBACK_HOST_NETWORK,
  addEditingIndex,
  appendLoopbackHostNetwork,
  createEmptyHostVolume,
  hasLoopbackHostNetwork,
  removeEditingIndex,
  toggleEditingIndex,
  updateHostVolumeName,
} from '../src/features/nomad/clientStorage.ts';

it('uses concise labels and builds blank host volumes cleanly', () => {
  assert.deepEqual(HOST_VOLUME_CHECKBOX_LABELS, {
    readOnly: { zh: '只读', en: 'Read-only' },
    autoCreate: { zh: '自动创建', en: 'Auto-create' },
  });

  const blank = createEmptyHostVolume();
  assert.deepEqual(blank, {
    name: '',
    path: '/opt/nomad-deck/nomad/volumes/',
    read_only: false,
    create: true,
    customPath: false,
  });

  const named = updateHostVolumeName(blank, 'pgdata');
  assert.equal(named.path, '/opt/nomad-deck/nomad/volumes/pgdata');

  const custom = updateHostVolumeName({ ...named, customPath: true, path: '/srv/pg' }, 'pg2');
  assert.equal(custom.path, '/srv/pg');
});

it('tracks per-row edit indices accurately on add, toggle, and delete', () => {
  let editing = addEditingIndex([], 1);
  editing = addEditingIndex(editing, 1);
  editing = addEditingIndex(editing, 3);
  assert.deepEqual(editing, [1, 3]);

  // Removing row 0 shifts indices 1 and 3 down by one.
  editing = removeEditingIndex(editing, 0);
  assert.deepEqual(editing, [0, 2]);

  // Removing row 0 removes it and keeps row 2 shifted to 1.
  editing = removeEditingIndex(editing, 0);
  assert.deepEqual(editing, [1]);

  assert.deepEqual(toggleEditingIndex(editing, 1), []);
  assert.deepEqual(toggleEditingIndex(editing, 2), [1, 2]);
});

it('quick-adds loopback (127.0.0.1/32) host network without duplicates', () => {
  assert.equal(hasLoopbackHostNetwork([]), false);
  const once = appendLoopbackHostNetwork([]);
  assert.deepEqual(once, [LOOPBACK_HOST_NETWORK]);
  assert.equal(once[0].name, 'loopback');
  assert.equal(once[0].cidr, '127.0.0.1/32');
  assert.equal(hasLoopbackHostNetwork(once), true);

  // Deduplicates by name (case-insensitive) or CIDR.
  assert.deepEqual(appendLoopbackHostNetwork(once), once);
  assert.equal(hasLoopbackHostNetwork([{ name: 'Loopback', cidr: '10.0.0.1/32', interface: '', reserved_ports: '' }]), true);
  assert.equal(hasLoopbackHostNetwork([{ name: 'local', cidr: '127.0.0.1/32', interface: '', reserved_ports: '' }]), true);
});
