import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyDelayDeadline, applyDelayRemaining, applyDelaySeconds } from '../src/lib/jobApplyDelay.ts';

describe('Job 延迟运行', () => {
  it('支持立即运行、全部预设和自定义秒或分钟', () => {
    for (const seconds of [0, 10, 30, 60, 120, 180, 300, 600]) {
      assert.equal(applyDelaySeconds(String(seconds), '', 'minutes'), seconds);
    }
    assert.equal(applyDelaySeconds('custom', '45', 'seconds'), 45);
    assert.equal(applyDelaySeconds('custom', '4', 'minutes'), 240);
    for (const value of ['', '0', '-1', '1.5', 'NaN', 'Infinity', '9007199254740991']) {
      assert.ok(Number.isNaN(applyDelaySeconds('custom', value, 'minutes')));
    }
  });

  it('只接受在计划有效期内到期的延迟，拒绝过期和无效计划', () => {
    const now = Date.parse('2026-12-06T04:00:00Z');
    const expiry = new Date(now + 15 * 60_000).toISOString();
    assert.equal(applyDelayDeadline(600, expiry, now), now + 600_000);
    assert.equal(applyDelayDeadline(0, expiry, now), now);
    assert.equal(applyDelayDeadline(900, expiry, now), null);
    assert.equal(applyDelayDeadline(600, expiry, now + 6 * 60_000), null);
    assert.equal(applyDelayDeadline(0, expiry, now + 15 * 60_000), null);
    assert.equal(applyDelayDeadline(10, '', now), null);
    assert.equal(applyDelayDeadline(NaN, expiry, now), null);
    assert.equal(applyDelayDeadline(-1, expiry, now), null);
  });

  it('恢复后台页面后按实际时间追赶倒计时，到点和超时都归零', () => {
    assert.equal(applyDelayRemaining(10_000, 0), 10);
    assert.equal(applyDelayRemaining(10_000, 1), 10);
    assert.equal(applyDelayRemaining(10_000, 4_200), 6);
    assert.equal(applyDelayRemaining(10_000, 10_000), 0);
    assert.equal(applyDelayRemaining(10_000, 30_000), 0);
  });
});
