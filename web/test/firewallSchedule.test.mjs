import { it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PRIVATE_NETWORK_PRESETS,
  cloneConfig,
  computeScheduleTimeline,
  parseTimeMinutes,
  SLOT_LABEL_DISPLAY_CHARS,
  slotDisplayName,
  groupRulesBySlot,
  resizeSlotEdge,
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

it('shortens long slot labels for display but keeps the time range and full title', () => {
  assert.deepEqual(slotDisplayName({ start: '08:00', end: '21:00' }), { text: '08:00-21:00', title: '08:00-21:00' });
  assert.deepEqual(slotDisplayName({ start: '18:00', end: '20:00', label: '晚间开放' }), {
    text: '晚间开放 · 18:00-20:00',
    title: '晚间开放 · 18:00-20:00',
  });
  const long = '上午控制面可管时段'.repeat(9);
  const name = slotDisplayName({ start: '00:00', end: '12:05', label: long });
  assert.equal(name.text, `${Array.from(long).slice(0, SLOT_LABEL_DISPLAY_CHARS).join('')}… · 00:00-12:05`);
  assert.equal(name.title, `${long} · 00:00-12:05`);
});

it('groups a chain\'s rules: permanent first, then one group per slot in slot order', () => {
  const slots = [
    { id: 'eve', start: '18:00', end: '20:00' },
    { id: 'am', start: '00:00', end: '12:05' },
  ];
  const rules = [
    { id: 'r1', slot_id: '' },
    { id: 'r2', slot_id: 'am' },
    { id: 'r3', slot_id: 'eve' },
    { id: 'r4', slot_id: 'am' },
    { id: 'r5', slot_id: 'gone' },
  ];
  const groups = groupRulesBySlot(rules, slots);
  assert.deepEqual(
    groups.map((g) => [g.key, g.slot ? g.slot.id : null, g.rules.map((r) => r.id)]),
    [
      ['permanent', null, ['r1', 'r5']],
      ['eve', 'eve', ['r3']],
      ['am', 'am', ['r2', 'r4']],
    ],
  );
  assert.deepEqual(groupRulesBySlot([{ id: 'x' }], []).map((g) => g.rules.length), [1]);
});

it('resizes a slot edge with 15-minute snapping, neighbor limits and no midnight crossing', () => {
  const slots = [
    { id: 'am', start: '08:00', end: '12:00' },
    { id: 'pm', start: '13:00', end: '18:00' },
    { id: 'night', start: '22:00', end: '06:00' },
  ];
  const r = (id, edge, min) => resizeSlotEdge(slots, id, edge, min);
  // Snap to 15 minutes.
  assert.deepEqual(r('am', 'end', 12 * 60 + 22), { start: '08:00', end: '12:15' });
  assert.deepEqual(r('am', 'end', 12 * 60 + 23), { start: '08:00', end: '12:30' });
  // Stop at the neighbor: am end cannot pass pm start; pm start cannot pass am end.
  assert.deepEqual(r('am', 'end', 15 * 60), { start: '08:00', end: '13:00' });
  assert.deepEqual(r('pm', 'start', 10 * 60), { start: '12:00', end: '18:00' });
  // Keep at least 15 minutes.
  assert.deepEqual(r('am', 'start', 13 * 60), { start: '11:45', end: '12:00' });
  assert.deepEqual(r('pm', 'end', 0), { start: '13:00', end: '13:15' });
  // Stop at 00:00 / 24:00 and at the overnight slot's pieces.
  assert.deepEqual(r('am', 'start', -100), { start: '06:00', end: '12:00' });
  assert.deepEqual(r('pm', 'end', 1440), { start: '13:00', end: '22:00' });
  // Overnight slot: start stays before 24:00, end stays after 00:00, both stop at neighbors.
  assert.deepEqual(r('night', 'start', 1440), { start: '23:45', end: '06:00' });
  assert.deepEqual(r('night', 'start', 15 * 60), { start: '18:00', end: '06:00' });
  assert.deepEqual(r('night', 'end', 0), { start: '22:00', end: '00:15' });
  assert.deepEqual(r('night', 'end', 10 * 60), { start: '22:00', end: '08:00' });

  // A lone slot can grow to the whole day edges but not past them.
  const lone = [{ id: 'x', start: '08:00', end: '21:00' }];
  assert.deepEqual(resizeSlotEdge(lone, 'x', 'start', -30), { start: '00:00', end: '21:00' });
  assert.deepEqual(resizeSlotEdge(lone, 'x', 'end', 1500), { start: '08:00', end: '24:00' });

  // A bound the slot already violates does not make the edge jump.
  const tight = [
    { id: 'a', start: '08:00', end: '08:07' },
    { id: 'b', start: '08:07', end: '09:00' },
  ];
  assert.deepEqual(resizeSlotEdge(tight, 'a', 'start', 8 * 60 + 5), { start: '08:00', end: '08:07' });
  assert.deepEqual(resizeSlotEdge(tight, 'b', 'start', 8 * 60), { start: '08:07', end: '09:00' });

  // Unreadable slot.
  assert.equal(resizeSlotEdge([{ id: 'bad', start: 'x', end: '09:00' }], 'bad', 'end', 600), null);
  assert.equal(resizeSlotEdge(slots, 'missing', 'end', 600), null);
});
