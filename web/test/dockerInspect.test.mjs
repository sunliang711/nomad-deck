import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatDockerBytes,
  formatDockerPortMapping,
  imageTargetRef,
  imageUsageStatus,
  isDanglingImage,
  isImageSelectable,
  isImageCleanupSelectable,
  isContainerSelectable,
  isVolumeSelectable,
  summarizeImages,
  summarizeSelectedImages,
  summarizeVolumes,
  volumeLinksHint,
} from '../src/features/docker/inspect.ts';

describe('dockerInspect helpers', () => {
  it('formats byte counts using 1000-based SI units', () => {
    assert.equal(formatDockerBytes(0), '0 B');
    assert.equal(formatDockerBytes(512), '512 B');
    assert.equal(formatDockerBytes(1500), '1.5 kB');
    assert.equal(formatDockerBytes(240_000_000), '240 MB');
    assert.equal(formatDockerBytes(1_250_000_000), '1.25 GB');
  });

  it('formats published IPv4, IPv6 and unspecified host endpoints', () => {
    assert.equal(formatDockerPortMapping({ host_ip: '127.0.0.1', host_port: '8080', container_port: '80/tcp' }), '127.0.0.1:8080 → 80/tcp');
    assert.equal(formatDockerPortMapping({ host_ip: '::', host_port: '5353', container_port: '53/udp' }), '[::]:5353 → 53/udp');
    assert.equal(formatDockerPortMapping({ host_ip: '', host_port: '8080', container_port: '80/tcp' }), '*:8080 → 80/tcp');
  });

  it('derives safe image target references and usage status', () => {
    const runningImg = {
      id: 'abc123def456',
      repository: 'postgres',
      tag: '16-alpine',
      size: '240MB',
      size_bytes: 240_000_000,
      created: '2 weeks ago',
      in_use: true,
      running_containers: ['postgres-1'],
    };
    const stoppedImg = {
      id: '999888777666',
      repository: 'redis',
      tag: '7-alpine',
      size: '100MB',
      size_bytes: 100_000_000,
      created: '5 days ago',
      in_use: true,
      stopped_containers: ['redis-old'],
    };
    const danglingImg = {
      id: 'deadbeef0001',
      repository: '<none>',
      tag: '<none>',
      size: '60MB',
      size_bytes: 60_000_000,
      created: '1 month ago',
      in_use: false,
    };

    assert.equal(imageTargetRef(runningImg), 'postgres:16-alpine');
    assert.equal(imageTargetRef(danglingImg), 'deadbeef0001');
    assert.equal(isDanglingImage(danglingImg), true);
    assert.equal(isDanglingImage(runningImg), false);

    assert.equal(imageUsageStatus(runningImg), 'running');
    assert.equal(imageUsageStatus(stoppedImg), 'stopped');
    assert.equal(imageUsageStatus(danglingImg), 'dangling');

    assert.equal(isImageSelectable(runningImg, true), false);
    assert.equal(isImageSelectable(stoppedImg, false), false);
    assert.equal(isImageSelectable(stoppedImg, true), true);
    assert.equal(isImageSelectable(danglingImg, false), true);
  });

  it('deduplicates shared image IDs when summarizing sizes and selections', () => {
    const images = [
      {
        id: 'abc123def456',
        repository: 'app',
        tag: 'v1',
        size: '200MB',
        size_bytes: 200_000_000,
        created: '1 day ago',
      },
      {
        id: 'abc123def456',
        repository: 'app',
        tag: 'latest',
        size: '200MB',
        size_bytes: 200_000_000,
        created: '1 day ago',
      },
      {
        id: 'deadbeef0001',
        repository: '<none>',
        tag: '<none>',
        size: '50MB',
        size_bytes: 50_000_000,
        created: '3 days ago',
      },
    ];

    const all = summarizeImages(images);
    assert.equal(all.count, 3);
    assert.equal(all.rawBytes, 450_000_000);
    assert.equal(all.uniqueBytes, 250_000_000);
    assert.equal(all.hasSharedIDs, true);

    const sel = summarizeSelectedImages(images, new Set(['app:v1', 'deadbeef0001']));
    assert.equal(sel.count, 2);
    assert.equal(sel.uniqueBytes, 250_000_000);
    assert.deepEqual(sel.targets, ['app:v1', 'deadbeef0001']);
  });

  it('summarizes volume counts, unlinked volumes, and total bytes', () => {
    const summary = summarizeVolumes([
      { name: 'pg-data', driver: 'local', links: 1, links_known: true, size: '240MB', size_bytes: 240_000_000 },
      { name: 'orphan-cache', driver: 'local', links: 0, links_known: true, size: '120MB', size_bytes: 120_000_000 },
    ]);
    assert.equal(summary.count, 2);
    assert.equal(summary.unlinkedCount, 1);
    assert.equal(summary.totalBytes, 360_000_000);
  });
});


describe('explicit cleanup selection', () => {
  it('lists linked container names and distinguishes incomplete collection from zero links', () => {
    const volume = { name: 'data', links: 2, links_known: true, linked_containers: ['app', 'old-app'] };
    assert.equal(volumeLinksHint(volume, 'zh'), '关联容器（含停止容器）：\napp\nold-app');
    assert.equal(volumeLinksHint(volume, 'en'), 'Linked containers (including stopped):\napp\nold-app');
    assert.match(volumeLinksHint({ ...volume, linked_containers: ['app'] }, 'zh'), /app\n关联容器信息不完整/);
    assert.match(volumeLinksHint({ ...volume, links_known: false }, 'zh'), /关联容器信息不完整/);
    assert.match(volumeLinksHint({ ...volume, linked_containers: undefined }, 'en'), /incomplete/);
    assert.equal(volumeLinksHint({ ...volume, links: 0, linked_containers: [] }, 'zh'), '当前没有容器关联此卷。');
    assert.match(volumeLinksHint({ ...volume, links: 0, links_known: false, linked_containers: [] }, 'zh'), /信息不完整/);
  });

  it('requires every stopped container reference to be selected', () => {
    const image = { id: 'abc', repository: 'app', tag: 'latest', in_use: true, stopped_containers: ['old-a', 'old-b'] };
    const a = { id: 'aaa', name: 'old-a', state: 'exited' };
    const b = { id: 'bbb', name: 'old-b', state: 'created' };
    assert.equal(isImageCleanupSelectable(image, []), false);
    assert.equal(isImageCleanupSelectable(image, [a]), false);
    assert.equal(isImageCleanupSelectable(image, [a, b]), true);
    assert.equal(isImageCleanupSelectable({ ...image, running_containers: ['live'] }, [a, b]), false);
    assert.equal(isImageCleanupSelectable({ ...image, stopped_containers: [] }, [a, b]), false);
  });

  it('never selects active or unknown container states', () => {
    for (const state of ['running', 'paused', 'restarting', 'removing', '', 'unknown']) assert.equal(isContainerSelectable({ state }), false);
    for (const state of ['exited', 'created', 'dead']) assert.equal(isContainerSelectable({ state }), true);
  });

  it('requires confirmed zero links and a local volume driver', () => {
    const volume = { name: 'data', driver: 'local', links: 0, links_known: true };
    assert.equal(isVolumeSelectable(volume), true);
    assert.equal(isVolumeSelectable({ ...volume, links_known: false }), false);
    assert.equal(isVolumeSelectable({ ...volume, links_known: undefined }), false);
    assert.equal(isVolumeSelectable({ ...volume, links: 1 }), false);
    assert.equal(isVolumeSelectable({ ...volume, driver: 'nfs' }), false);
    assert.equal(summarizeVolumes([{ ...volume, links_known: false }]).unlinkedCount, 0);
  });
});
