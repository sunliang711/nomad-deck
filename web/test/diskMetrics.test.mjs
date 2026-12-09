import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatDiskCompactBytes,
  formatDiskMountsTooltip,
  normalizeDiskSummary,
} from '../src/features/hosts/diskMetrics.ts';

describe('diskMetrics helpers', () => {
  it('normalizes summary fields cleanly when uncollected or populated', () => {
    const empty = normalizeDiskSummary({});
    assert.equal(empty.mount, '/');
    assert.equal(empty.percent, null);
    assert.deepEqual(empty.mounts, []);

    const full = normalizeDiskSummary({
      disk_mount: '/data',
      disk_default_path: '/data/nomad',
      disk_total_bytes: 200 * 1024 ** 3,
      disk_used_bytes: 50 * 1024 ** 3,
      disk_avail_bytes: 150 * 1024 ** 3,
      disk_percent: 25,
      disk_mounts: [
        { device: '/dev/sda1', mount_point: '/', total_bytes: 100 * 1024 ** 3, used_bytes: 40 * 1024 ** 3, avail_bytes: 60 * 1024 ** 3, percent: 40 },
        { device: '/dev/nvme0n1', mount_point: '/data', total_bytes: 200 * 1024 ** 3, used_bytes: 50 * 1024 ** 3, avail_bytes: 150 * 1024 ** 3, percent: 25 },
      ],
    });
    assert.equal(full.mount, '/data');
    assert.equal(full.defaultPath, '/data/nomad');
    assert.equal(full.percent, 25);
    assert.equal(full.mounts.length, 2);
  });

  it('formats sizes across MiB/GiB/TiB and builds readable tooltips', () => {
    assert.equal(formatDiskCompactBytes(0), '0');
    assert.equal(formatDiskCompactBytes(512 * 1024 * 1024), '512M');
    assert.equal(formatDiskCompactBytes(42.5 * 1024 ** 3), '42.5G');
    assert.equal(formatDiskCompactBytes(2 * 1024 ** 4), '2.0T');

    const tip = formatDiskMountsTooltip(
      [{ device: '/dev/sda1', mount_point: '/', total_bytes: 100 * 1024 ** 3, used_bytes: 30 * 1024 ** 3, avail_bytes: 70 * 1024 ** 3, percent: 30 }],
      false,
    );
    assert.match(tip, /已用 30\.0G\/100\.0G/);
  });
});
