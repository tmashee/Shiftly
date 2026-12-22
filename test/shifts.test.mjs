import assert from 'node:assert';
import { intelShift, pfizerShift, baseShifts, bothWorking, bothOff, parseKey, pfizerIsProjection } from '../shifts.js';
const d = k => parseKey(k);
// Known dates (verified against the CWW calendar and Pfizer card)
assert.equal(intelShift(d('2026-12-21')), 'night');
assert.equal(intelShift(d('2026-12-22')), 'night');
assert.equal(intelShift(d('2026-12-23')), 'night');
assert.equal(pfizerShift(d('2026-12-23')), 'day');
assert.equal(pfizerShift(d('2026-12-24')), 'day');
assert.equal(pfizerShift(d('2026-12-18')), 'night');
for (const k of ['2026-12-25', '2026-12-26', '2026-12-30']) {
  assert.equal(bothOff(baseShifts(d(k))), true, `both off ${k}`);
}
assert.equal(bothWorking(baseShifts(d('2026-12-23'))), true);
assert.equal(intelShift(d('2027-01-01')), 'night');
assert.equal(pfizerShift(d('2027-01-01')), 'day');
assert.equal(pfizerShift(d('2027-01-06')), 'night');
// 2027 totals from the Muse calendar build
let bw = 0, bo = 0;
for (let i = 0; i < 365; i++) {
  const s = baseShifts(new Date(Date.UTC(2027, 0, 1 + i)));
  if (bothWorking(s)) bw++;
  if (bothOff(s)) bo++;
}
assert.equal(bo, 86, '86 both-off days in 2027');
assert.equal(pfizerIsProjection(d('2027-03-01')), false);
assert.equal(pfizerIsProjection(d('2027-09-01')), true);
assert.equal(intelShift(d('2028-06-01')), 'unknown');
console.log('shifts.test.mjs: all assertions passed (both-working 2027 =', bw, ')');
