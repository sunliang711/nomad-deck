import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_SESSION_IDLE,
  DEFAULT_SESSION_TTL,
  parseSessionDuration,
  validateSessionDurations,
} from '../src/lib/sessionDuration.ts';

test('parseSessionDuration preserves exact unit and rejects invalid values', () => {
  assert.deepEqual(parseSessionDuration('30d'), { value: 30, unit: 'd', minutes: 43200 });
  assert.deepEqual(parseSessionDuration('24h'), { value: 24, unit: 'h', minutes: 1440 });
  assert.deepEqual(parseSessionDuration('90m'), { value: 90, unit: 'm', minutes: 90 });
  assert.deepEqual(parseSessionDuration('400d'), { value: 400, unit: 'd', minutes: 576000 });
  assert.equal(parseSessionDuration('0d'), null);
  assert.equal(parseSessionDuration('-1h'), null);
  assert.equal(parseSessionDuration('1.5h'), null);
  assert.equal(parseSessionDuration('401d'), null);
  assert.equal(parseSessionDuration('12w'), null);
});

test('validateSessionDurations enforces bounds and idle <= ttl', () => {
  assert.equal(validateSessionDurations(DEFAULT_SESSION_TTL, DEFAULT_SESSION_IDLE), '');
  assert.equal(validateSessionDurations('24h', '24h'), '');
  assert.equal(validateSessionDurations('2h', '120m'), '');
  assert.equal(validateSessionDurations('90m', '5m'), '');
  assert.match(validateSessionDurations('59m', '5m'), /1 小时/);
  assert.match(validateSessionDurations('401d', '1d'), /正整数|400/);
  assert.match(validateSessionDurations('1d', '4m'), /5 分钟/);
  assert.match(validateSessionDurations('24h', '25h'), /不能大于/);
  assert.match(validateSessionDurations('2h', '121m'), /不能大于/);
});
