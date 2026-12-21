// Shift pattern logic for Shiftly (ported from the Muse Shift Calendar).
//
// Intel (C shift, CWW calendar): explicit day-by-day data extracted from the
// official CWW shift calendar PDF, 28 Dec 2025 - 1 Jan 2028. Outside that
// range the shift is reported as 'unknown' rather than guessed.
// Pfizer (Shift D): repeating 28-day pattern confirmed by Thabo, anchored
// 1 Jan 2027. The photographed roster card covers Jan-Jun 2027; dates
// outside that window are pattern-based projections, not confirmed roster
// dates. Shift start/end times are not known and are never shown.

export const DAY = 'day';
export const NIGHT = 'night';
export const OFF = 'off';
export const UNKNOWN = 'unknown';

const INTEL_START = '2025-12-28';
const INTEL_DATA =
  'ODDOOODDDDOOOONNNOOONNNNOOOONNNOOONNNNOOOODDDDOOODDDOOOODDDDOOODDDOOOO' +
  'NNNOOONNNNOOOONNNOOONNNNOOOODDDDOOODDDOOOODDDDOOODDDOOOONNNOOONNNNOOOO' +
  'NNNOOONNNNOOOODDDOOOODDDDOOODDDOOOODDOOODDOOONNNOOOONNNNOOONNNOOOONNNN' +
  'OOOODDDOOODDDDOOOODDDOOODDDDOOONNNOOOONNNNOOONNNOOOONNNNOOOODDDOOODDDD' +
  'OOOODDDOOODDDDOOONNNOOOONNNNOOONNNOOOONNNNOOOODDDOOODDDDOOOODDDOOODDDD' +
  'OOONNNOONNNOOONNOONNNOOOONNNOOODDDDOODDDOODDDDOOODDDOOOONNNOOONNNNOOOO' +
  'NNNOOONNNNOOOODDDDOOODDDOOOODDDDOOODDDOOOONNNOOONNNNOOOONNNOOONNNNOOOO' +
  'DDDDOOODDDOOOODDDDOOODDDOOOONNNOOONNNNOOOONNNOOONNNNOOOODDDDOOODDOOODD' +
  'OOOODDDOOODDDDOOONNNOOOONNNNOOONNNOOOONNNNOOOODDDOOODDDDOOOODDDOOODDDD' +
  'OOONNNOOOONNNNOOONNNOOOONNNNOOOODDDOOODDDDOOOODDDOOODDDDOOONNNOOOONNNN' +
  'OOONNNOOOONNNNOOODDDOODDOODDDOODDOO';

const PFIZER_ANCHOR = '2027-01-01';
// 3D 2O 2N 3O 2D 2O 3N 2O 2D 3O 2N 2O
const PFIZER_CYCLE = 'DDDOONNOOODDOONNNOODDOOONNOO';

export function utcDate(year, month, day) { return new Date(Date.UTC(year, month - 1, day)); }
export function parseKey(key) { const [y, m, d] = key.split('-').map(Number); return utcDate(y, m, d); }
export function dayKey(date) { return date.toISOString().slice(0, 10); }
export function addDays(date, amount) { const next = new Date(date); next.setUTCDate(next.getUTCDate() + amount); return next; }
export function diffDays(a, b) { return Math.round((b - a) / 86400000); }
function mod(value, length) { return ((value % length) + length) % length; }
function codeToShift(code) { return code === 'D' ? DAY : code === 'N' ? NIGHT : OFF; }

export function intelShift(date) {
  const index = diffDays(parseKey(INTEL_START), date);
  if (index < 0 || index >= INTEL_DATA.length) return UNKNOWN;
  return codeToShift(INTEL_DATA[index]);
}

export function pfizerShift(date) {
  const index = mod(diffDays(parseKey(PFIZER_ANCHOR), date), PFIZER_CYCLE.length);
  return codeToShift(PFIZER_CYCLE[index]);
}

// True when a Pfizer date falls outside the photographed Jan-Jun 2027 card,
// i.e. it is a pattern projection rather than a confirmed roster date.
export function pfizerIsProjection(date) {
  const key = dayKey(date);
  return key < '2027-01-01' || key > '2027-06-30';
}

export function baseShifts(date) {
  return { intel: intelShift(date), pfizer: pfizerShift(date) };
}

export function isWorking(shift) { return shift === DAY || shift === NIGHT; }
export function bothWorking(shifts) { return isWorking(shifts.intel) && isWorking(shifts.pfizer); }
export function bothOff(shifts) { return shifts.intel === OFF && shifts.pfizer === OFF; }
