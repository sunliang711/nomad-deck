import { it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PRIVATE_NETWORK_PRESETS,
  cloneConfig,
  computeScheduleTimeline,
  parseTimeMinutes,
} from '../src/features/hosts/firewall/rules.ts';

const tr = (zh, en) => en;

it('parses time of day and computes 24h timeline with auto-generated gaps', () => {
  assert.equal(parseTimeMinutes('08:00', false), 480);
  assert.equal(parseTimeMinutes('24:00', false), null);
  assert.equal(parseTimeMinutes('24:00', true), 1440);

  const tl = computeScheduleTimeline(
    [
      { id: 's2', start: '21:00', end: '23:00', label: 'Eve' },
      { id: 's1', start: '08:00', end: '21:00', label: 'Day' },
    ],
    tr,
  );
  assert.equal(tl.error, '');
  assert.deepEqual(tl.gaps, [
    { start: '00:00', end: '08:00' },
    { start: '23:00', end: '24:00' },
  ]);
  assert.equal(tl.segments.length, 4);
  assert.equal(tl.segments[0].kind, 'gap');
  assert.equal(tl.segments[1].kind, 'slot');
  assert.equal(tl.segments[2].kind, 'slot');
  assert.equal(tl.segments[3].kind, 'gap');
});

it('detects overlapping and wrap-around slots accurately', () => {
  const overlap = computeScheduleTimeline(
    [
      { id: 'a', start: '08:00', end: '21:00' },
      { id: 'b', start: '20:30', end: '23:00' },
    ],
    tr,
  );
  assert.notEqual(overlap.error, '');

  const overnight = computeScheduleTimeline(
    [
      { id: 'n', start: '22:00', end: '06:00' },
      { id: 'd', start: '08:00', end: '21:00' },
    ],
    tr,
  );
  assert.equal(overnight.error, '');
  assert.deepEqual(overnight.gaps, [
    { start: '06:00', end: '08:00' },
    { start: '21:00', end: '22:00' },
  ]);
});

it('preserves schedule fields in cloneConfig and includes private network presets', () => {
  const cloned = cloneConfig({
    input_enabled: true,
    forward_enabled: false,
    backend: 'auto',
    ipv6_mode: 'on',
    icmpv6_accept_ra: true,
    icmpv6_accept_mld: true,
    icmpv6_accept_echo: false,
    icmpv6_accept_redirect: false,
    timezone: 'Asia/Shanghai',
    input_slots: [{ id: 'day', start: '08:00', end: '21:00', label: 'Day' }],
    rules: [{ id: 'r1', chain: 'input', slot_id: 'day', src: '', proto: 'tcp', dport: '443', enabled: true }],
  });
  assert.equal(cloned.timezone, 'Asia/Shanghai');
  assert.equal(cloned.input_slots.length, 1);
  assert.equal(cloned.rules[0].slot_id, 'day');
  assert.ok(PRIVATE_NETWORK_PRESETS.some((p) => p.cidr === '192.168.0.0/16'));
  assert.ok(PRIVATE_NETWORK_PRESETS.some((p) => p.cidr === '10.0.0.0/8'));
});
