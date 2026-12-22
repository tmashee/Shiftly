import assert from 'node:assert';
import { baseShifts, parseKey, addDays, dayKey } from '../shifts.js';
import {
  diffDayChanges, capActivity, unreadPartnerEntries, lastEditForDay,
  upcomingBothOff, countdownLabel, bothWorkingStretch,
  leaveBalance, leaveUsedInYear, bridgeOpportunities, leaveWarnings,
  bothOffEffective
} from '../features.js';

const names = { intel: 'Intel', pfizer: 'Pfizer' };
const noOverrides = d => baseShifts(d);

// --- Activity diffing ---
assert.deepEqual(
  diffDayChanges({ dateLabel: 'Fri 25 Dec', names, before: { intel: 'night', pfizer: 'off' }, after: { intel: 'off', pfizer: 'off' }, noteBefore: null, noteAfter: null }),
  ['Intel Fri 25 Dec: Night → Off']);
assert.deepEqual(
  diffDayChanges({ dateLabel: '25 Dec', names, before: { intel: 'off', pfizer: 'off' }, after: { intel: 'off', pfizer: 'off' }, noteBefore: null, noteAfter: { title: 'Family lunch' } }),
  ["Added event 'Family lunch' 25 Dec"]);
assert.deepEqual(
  diffDayChanges({ dateLabel: '25 Dec', names, before: { intel: 'off', pfizer: 'day' }, after: { intel: 'off', pfizer: 'leave' }, noteBefore: { title: 'X' }, noteAfter: null }),
  ['Pfizer 25 Dec: Day → Annual leave', "Removed event 'X' 25 Dec"]);
assert.deepEqual(
  diffDayChanges({ dateLabel: '25 Dec', names, before: { intel: 'off', pfizer: 'off' }, after: { intel: 'off', pfizer: 'off' }, noteBefore: null, noteAfter: null }),
  []);
assert.deepEqual(
  diffDayChanges({ dateLabel: 'Fri 25 Dec', names, before: {}, after: {}, reset: true }),
  ['Reset Fri 25 Dec to the pattern']);
assert.equal(capActivity(Array.from({ length: 150 }, (_, i) => ({ id: i }))).length, 100);

const feed = [
  { id: '1', at: '2026-12-22T10:00:00Z', byId: 'partner', byLabel: 'Partner', text: 'a', dateKey: '2026-12-25' },
  { id: '2', at: '2026-12-22T09:00:00Z', byId: 'me', byLabel: 'Me', text: 'b', dateKey: '2026-12-25' },
  { id: '3', at: '2026-12-21T09:00:00Z', byId: 'partner', byLabel: 'Partner', text: 'c', dateKey: '2026-12-26' }
];
assert.equal(unreadPartnerEntries(feed, 'me', '2026-12-22T00:00:00Z').length, 1);
assert.equal(unreadPartnerEntries(feed, 'me', null).length, 2);
assert.equal(lastEditForDay(feed, '2026-12-25').id, '1');
assert.equal(lastEditForDay(feed, '2026-12-27'), null);

// --- Both-off finder (known Dec 2026 dates) ---
const from = parseKey('2026-12-22');
const upcoming = upcomingBothOff(noOverrides, from, 4).map(dayKey);
assert.deepEqual(upcoming.slice(0, 3), ['2026-12-25', '2026-12-26', '2026-12-30']);
assert.equal(countdownLabel(from, parseKey('2026-12-25')), 'in 3 days');
assert.equal(countdownLabel(from, from), 'today');
assert.equal(countdownLabel(from, addDays(from, 1)), 'tomorrow');
// Leave override makes a both-working day both-off
const withLeave = d => {
  const s = baseShifts(d);
  if (dayKey(d) === '2026-12-23') return { intel: 'leave', pfizer: 'leave' };
  return s;
};
assert.equal(dayKey(upcomingBothOff(withLeave, from, 1)[0]), '2026-12-23');
assert.equal(bothOffEffective({ intel: 'leave', pfizer: 'off' }), true);

// Both-working stretch: synthetic 6-day stretch
const stretchFn = d => {
  const i = Math.round((d - from) / 86400000);
  return i >= 2 && i < 8 ? { intel: 'day', pfizer: 'night' } : { intel: 'off', pfizer: 'off' };
};
const stretch = bothWorkingStretch(stretchFn, from, 14, 5);
assert.equal(stretch.length, 6);
assert.equal(dayKey(stretch.start), '2026-12-24');
assert.equal(bothWorkingStretch(noOverrides, from, 14, 5), null, 'no 5-day both-working stretch late Dec 2026');

// --- Leave balance maths ---
const overrides = {
  '2027-01-05': { intel: 'leave' },
  '2027-02-10': { intel: 'leave', pfizer: 'leave' },
  '2026-12-25': { intel: 'leave' },
  '2027-03-01': { pfizer: 'day' }
};
assert.equal(leaveUsedInYear(overrides, 'intel', 2027), 2);
assert.deepEqual(leaveBalance(25, overrides, 'intel', 2027), { allowance: 25, used: 2, remaining: 23 });
assert.equal(leaveBalance(1, overrides, 'intel', 2027).remaining, -1);
assert.equal(leaveBalance(undefined, overrides, 'pfizer', 2027).remaining, -1);

// --- Bridge opportunities ---
const bridges = bridgeOpportunities(noOverrides, parseKey('2027-01-01'), { months: 6, maxLeave: 3, top: 5 });
assert.ok(bridges.length >= 1 && bridges.length <= 5);
for (const b of bridges) {
  assert.ok(b.leaveDays >= 1 && b.leaveDays <= 3);
  assert.ok(b.days >= 3);
  assert.equal(b.leaveBy.intel + b.leaveBy.pfizer, b.leaveDays);
  // Applying the leave really makes every day in the window both-off
  for (let d = b.start; d <= b.end; d = addDays(d, 1)) {
    const s = baseShifts(d);
    const eff = {
      intel: s.intel === 'day' || s.intel === 'night' ? 'leave' : s.intel,
      pfizer: s.pfizer === 'day' || s.pfizer === 'night' ? 'leave' : s.pfizer
    };
    assert.equal(bothOffEffective(eff), true);
  }
}
// Non-overlapping picks
for (let i = 0; i < bridges.length; i++) for (let j = i + 1; j < bridges.length; j++) {
  assert.ok(bridges[i].end < bridges[j].start || bridges[j].end < bridges[i].start);
}

// --- Leave warnings ---
const warnings = leaveWarnings({
  overrides: { '2026-12-25': { intel: 'leave' } }, // Intel already off 25 Dec
  balances: { intel: { remaining: -2 }, pfizer: { remaining: 10 } },
  names,
  baseShiftsFn: k => baseShifts(parseKey(k))
});
assert.equal(warnings.length, 2);
assert.ok(warnings[0].includes('over the allowance'));
assert.ok(warnings[1].includes('already off'));

console.log('features.test.mjs: all assertions passed (bridges:', bridges.map(b => `${dayKey(b.start)} ${b.days}d/${b.leaveDays}L`).join(', '), ')');
