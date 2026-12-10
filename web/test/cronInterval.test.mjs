import { it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ABNORMAL_INTERVAL_CHIPS,
  inferNormalCronIntervalSeconds,
  parseDurationSeconds,
  validateAbnormalIntervalDraft,
} from '../src/features/cron/cronConstants.ts';

const tr = (zh, en) => en;

it('parses duration strings cleanly', () => {
  assert.equal(parseDurationSeconds('1m'), 60);
  assert.equal(parseDurationSeconds('2m30s'), 150);
  assert.equal(parseDurationSeconds('1h'), 3600);
  assert.equal(parseDurationSeconds('1d'), 86400);
  assert.equal(parseDurationSeconds('0m'), null);
  assert.equal(parseDurationSeconds('bad'), null);
  assert.equal(parseDurationSeconds(''), null);
});

it('infers normal schedule intervals and enforces abnormal <= normal', () => {
  assert.equal(inferNormalCronIntervalSeconds('every_5_minutes', '*/5 * * * *'), 300);
  assert.equal(inferNormalCronIntervalSeconds('every_10_minutes', '*/10 * * * *'), 600);
  assert.equal(inferNormalCronIntervalSeconds('cron', '*/3 * * * *'), 180);
  assert.equal(inferNormalCronIntervalSeconds('cron', '0 */2 * * *'), 7200);
  assert.equal(inferNormalCronIntervalSeconds('cron', '0 9,18 * * *'), null);

  assert.equal(validateAbnormalIntervalDraft('', 'every_5_minutes', '*/5 * * * *', tr), '');
  assert.equal(validateAbnormalIntervalDraft('1m', 'every_5_minutes', '*/5 * * * *', tr), '');
  assert.equal(validateAbnormalIntervalDraft('5m', 'every_5_minutes', '*/5 * * * *', tr), '');
  assert.notEqual(validateAbnormalIntervalDraft('30s', 'every_5_minutes', '*/5 * * * *', tr), '');
  assert.notEqual(validateAbnormalIntervalDraft('6m', 'every_5_minutes', '*/5 * * * *', tr), '');
  assert.ok(ABNORMAL_INTERVAL_CHIPS.some((c) => c.value === '1m'));
});
