// Shared-calendar features for Shiftly: activity diffing, clash finder
// (both-working days first), both-off finder, leave balances and
// bridge-day opportunities. Pure logic (no DOM/Firebase)
// so it can be unit-tested in Node. `shiftsFn(date)` must return the
// effective shifts { intel, pfizer } including overrides/leave.
import { DAY, NIGHT, OFF, addDays, dayKey, diffDays } from './shifts.js';

export const ACTIVITY_CAP = 5;

export const SHIFT_LABELS = {
  day: 'Day', night: 'Night', off: 'Off', unknown: 'Unknown',
  leave: 'Annual leave', hospital: 'Hospital', overtime: 'Overtime'
};
export const shiftLabel = t => SHIFT_LABELS[t] || t;

// Leave counts as off for "off together" purposes.
export const isOffShift = t => t === OFF || t === 'leave';
export const isWorkingShift = t => t === DAY || t === NIGHT || t === 'overtime';
export const bothOffEffective = s => isOffShift(s.intel) && isOffShift(s.pfizer);
export const bothWorkingEffective = s => isWorkingShift(s.intel) && isWorkingShift(s.pfizer);

// Calendar badge treatment per status: day orange, night blue,
// overtime green, hospital rose, leave greyed-out (letter visible).
// Off (and unknown) shows NO badge on the calendar, so a working
// badge — or a grey leave badge — stands out at a glance.
export function badgeState(shift) {
  switch (shift) {
    case DAY: return { visible: true, tone: 'day' };
    case NIGHT: return { visible: true, tone: 'night' };
    case 'overtime': return { visible: true, tone: 'overtime' };
    case 'hospital': return { visible: true, tone: 'hospital' };
    case 'leave': return { visible: true, tone: 'leave' };
    default: return { visible: false, tone: 'off' };
  }
}

// A date counts as edited when it carries a shift override for either
// person or an event/note.
export function isEditedDay(override, note) {
  return Boolean((override && (override.intel || override.pfizer)) || note);
}

// ---------- Activity feed ----------
let activitySeq = 0;
export function makeActivityEntry({ at, byId, byLabel, text, dateKey: dk }) {
  return {
    id: `${Date.parse(at) || Date.now()}-${byId || 'local'}-${activitySeq++}`,
    at, byId: byId || 'local', byLabel: byLabel || 'You', text, dateKey: dk || null
  };
}

// Human-readable change lines for one day save. `before`/`after` are
// { intel, pfizer } effective shifts; notes are note objects or null.
export function diffDayChanges({ dateLabel, names, before, after, noteBefore, noteAfter, reset }) {
  const lines = [];
  if (reset) {
    lines.push(`Reset ${dateLabel} to the pattern`);
    return lines;
  }
  for (const who of ['intel', 'pfizer']) {
    if (before[who] !== after[who]) {
      lines.push(`${names[who]} ${dateLabel}: ${shiftLabel(before[who])} → ${shiftLabel(after[who])}`);
    }
  }
  const titleOf = n => (n && (n.title || n.text || n.location)) ? (n.title || n.text || n.location) : null;
  const tBefore = titleOf(noteBefore), tAfter = titleOf(noteAfter);
  const sameNote = JSON.stringify(noteBefore || null) === JSON.stringify(noteAfter || null);
  if (!sameNote) {
    if (!noteBefore && noteAfter) lines.push(`Added event '${tAfter || 'Note'}' ${dateLabel}`);
    else if (noteBefore && !noteAfter) lines.push(`Removed event '${tBefore || 'Note'}' ${dateLabel}`);
    else lines.push(`Edited event '${tAfter || tBefore || 'Note'}' ${dateLabel}`);
  }
  return lines;
}

export function capActivity(activity, cap = ACTIVITY_CAP) {
  return (Array.isArray(activity) ? activity : []).slice(0, cap);
}

// Entries from the partner (not me) newer than `seenAt` (ISO string or null).
export function unreadPartnerEntries(activity, myId, seenAt) {
  const seenMs = seenAt ? Date.parse(seenAt) : 0;
  return (activity || []).filter(e => e.byId !== myId && Date.parse(e.at) > seenMs);
}
export function lastEditForDay(activity, dk) {
  return (activity || []).find(e => e.dateKey === dk) || null;
}

// ---------- Both-off finder ----------
export function upcomingBothOff(shiftsFn, from, count = 8, horizonDays = 370) {
  const out = [];
  for (let i = 0; i < horizonDays && out.length < count; i++) {
    const d = addDays(from, i);
    if (bothOffEffective(shiftsFn(d))) out.push(d);
  }
  return out;
}
export function countdownLabel(from, target) {
  const n = diffDays(from, target);
  return n <= 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`;
}
// Longest run of consecutive both-working days starting within the next
// `windowDays`; warn when it reaches `threshold`.
export function bothWorkingStretch(shiftsFn, from, windowDays = 14, threshold = 5) {
  let best = null, run = 0, runStart = null;
  for (let i = 0; i < windowDays + threshold; i++) {
    const d = addDays(from, i);
    if (bothWorkingEffective(shiftsFn(d))) {
      if (!run) runStart = d;
      run++;
      if (!best || run > best.length) best = { start: runStart, end: d, length: run };
    } else { run = 0; runStart = null; }
    if (i >= windowDays && run === 0) break;
  }
  if (best && best.length >= threshold && diffDays(from, best.start) < windowDays) return best;
  return null;
}

// ---------- Clash finder (both working) ----------
// A clash day is a both-working day. A HARD clash is opposite shifts
// (one on days, one on nights) — barely any awake time together.
export const isHardClash = s =>
  (s.intel === DAY && s.pfizer === NIGHT) || (s.intel === NIGHT && s.pfizer === DAY);
export const clashKind = s => !bothWorkingEffective(s) ? null : isHardClash(s) ? 'hard' : 'clash';

export function upcomingClashes(shiftsFn, from, count = 8, horizonDays = 370) {
  const out = [];
  for (let i = 0; i < horizonDays && out.length < count; i++) {
    const d = addDays(from, i);
    const s = shiftsFn(d);
    const kind = clashKind(s);
    if (kind) out.push({ date: d, kind, intel: s.intel, pfizer: s.pfizer });
  }
  return out;
}

// Runs of consecutive clash days. Scans back a fortnight so a stretch
// already under way reports its true start/length; only stretches that
// end today or later are returned, soonest first.
export function clashStretches(shiftsFn, from, count = 4, horizonDays = 180) {
  const runs = [];
  let run = null;
  for (let i = -14; i < horizonDays; i++) {
    const d = addDays(from, i);
    const kind = clashKind(shiftsFn(d));
    if (kind) {
      if (!run) run = { start: d, end: d, length: 0, hardDays: 0 };
      run.end = d; run.length++;
      if (kind === 'hard') run.hardDays++;
    } else if (run) { runs.push(run); run = null; }
    // Only stretches ending today or later count towards `count`.
    if (!run && runs.filter(r => diffDays(from, r.end) >= 0).length >= count) break;
  }
  if (run) runs.push(run);
  return runs.filter(r => diffDays(from, r.end) >= 0).slice(0, count);
}

// Next clash day (today counts) with the stretch it belongs to.
export function nextClash(shiftsFn, from, horizonDays = 370) {
  const first = upcomingClashes(shiftsFn, from, 1, horizonDays)[0];
  if (!first) return null;
  const stretch = clashStretches(shiftsFn, from, 1, horizonDays)[0] || null;
  return { ...first, stretch };
}

// ---------- Leave planner ----------
export function leaveUsedInYear(overrides, who, year) {
  return Object.entries(overrides || {})
    .filter(([k, v]) => k.startsWith(`${year}-`) && v && v[who] === 'leave').length;
}
// Allowance is per calendar year: only leave overrides dated in
// `year` count, so used leave resets clean on 1 Jan with no
// automatic carry-over (the allowance itself is edited in Settings
// if leave is carried over manually).
export function leaveBalance(allowance, overrides, who, year) {
  const used = leaveUsedInYear(overrides, who, year);
  const total = Number.isFinite(+allowance) ? Math.max(0, +allowance) : 0;
  return { allowance: total, used, remaining: total - used };
}

// Undo guard: an edit may only be undone while the day still holds
// exactly the state that edit saved. If the other person changed the
// same day in the meantime, undoing would silently overwrite their
// change, so the caller must skip the undo instead.
const sameDayPart = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null);
export function canUndoDay({ currentOverride, currentNote, afterOverride, afterNote } = {}) {
  return sameDayPart(currentOverride, afterOverride) && sameDayPart(currentNote, afterNote);
}

// Bridge opportunities: windows of M consecutive days that become
// "both off" if N leave days are taken (N = person-days where someone
// is rostered working; existing leave/off needs none). N in 1..3,
// maximise M/N. Windows must be maximal for their leave cost (extending
// either side would cost more leave or leave the horizon).
export function bridgeOpportunities(shiftsFn, from, { months = 6, maxLeave = 3, top = 5 } = {}) {
  const horizon = Math.round(months * 30.44);
  const cost = []; // leave person-days needed per day
  const who = [];  // who would need leave that day
  for (let i = 0; i < horizon; i++) {
    const s = shiftsFn(addDays(from, i));
    const need = [];
    if (isWorkingShift(s.intel)) need.push('intel');
    if (isWorkingShift(s.pfizer)) need.push('pfizer');
    cost.push(need.length);
    who.push(need);
  }
  const found = [];
  for (let start = 0; start < horizon; start++) {
    let leave = 0;
    for (let end = start; end < horizon && end - start < 21; end++) {
      leave += cost[end];
      if (leave > maxLeave) break;
      const length = end - start + 1;
      if (leave >= 1 && length >= 3) {
        // Maximal: cannot extend right without more leave (or horizon end)
        const rightCost = end + 1 < horizon ? cost[end + 1] : Infinity;
        const leftCost = start > 0 ? cost[start - 1] : Infinity;
        if (rightCost > 0 && leftCost > 0) {
          const leaveBy = { intel: 0, pfizer: 0 };
          for (let i = start; i <= end; i++) who[i].forEach(w => leaveBy[w]++);
          found.push({
            start: addDays(from, start), end: addDays(from, end),
            days: length, leaveDays: leave, leaveBy,
            score: length / leave
          });
        }
      }
    }
  }
  found.sort((a, b) => b.score - a.score || b.days - a.days || a.start - b.start);
  const picked = [];
  for (const f of found) {
    const overlaps = picked.some(p => f.start <= p.end && p.start <= f.end);
    if (!overlaps) picked.push(f);
    if (picked.length >= top) break;
  }
  return picked.sort((a, b) => a.start - b.start);
}

// Warnings: negative balance, leave booked on a day already off
// (wasted), or both on leave the same day when both were already off.
export function leaveWarnings({ overrides, balances, names, baseShiftsFn }) {
  const warnings = [];
  for (const who of ['intel', 'pfizer']) {
    if (balances[who] && balances[who].remaining < 0) {
      warnings.push(`${names[who]} leave balance is ${balances[who].remaining} — over the allowance by ${-balances[who].remaining} day(s).`);
    }
  }
  for (const [k, v] of Object.entries(overrides || {})) {
    if (!v) continue;
    const base = baseShiftsFn(k);
    for (const who of ['intel', 'pfizer']) {
      if (v[who] === 'leave' && base[who] === OFF) {
        warnings.push(`${names[who]} has leave booked ${k} but was already off — that day may be wasted.`);
      }
    }
  }
  return warnings;
}
export { dayKey };

// ---------- Person visibility toggle (hero tiles) ----------
// Tapping the Intel/Pfizer hero tile shows/hides that person's shifts
// across the calendar and views. Personal view preference only — never
// synced. Both people may be hidden at once.
export const PEOPLE = ['intel', 'pfizer'];
export function normalizeHiddenPeople(value) {
  const out = { intel: false, pfizer: false };
  if (value && typeof value === 'object') {
    for (const who of PEOPLE) out[who] = value[who] === true;
  }
  return out;
}
export function togglePerson(hidden, who) {
  const next = normalizeHiddenPeople(hidden);
  if (PEOPLE.includes(who)) next[who] = !next[who];
  return next;
}
export const isPersonHidden = (hidden, who) => normalizeHiddenPeople(hidden)[who] === true;

// The both-working gold wash reflects visible people only: if either
// person is hidden via the hero toggle, no wash (they are not part of
// the visible picture, so a "clash" highlight would mislead).
export function showBothWorkingWash(shifts, hidden) {
  const h = normalizeHiddenPeople(hidden);
  return bothWorkingEffective(shifts) && !h.intel && !h.pfizer;
}

// ---------- Calendar name normalisation ----------
// The previous Shiftly app stored short calendar names ("Int"/"Pfi")
// in settings (localStorage and the shared Firestore doc). Those are
// legacy defaults, not names the user chose, so upgrade them to the
// full names on every load/merge. Genuinely custom names are kept.
export const DEFAULT_CALENDAR_NAMES = { intelName: 'Intel', pfizerName: 'Pfizer' };
const LEGACY_CALENDAR_NAMES = { intelName: 'Int', pfizerName: 'Pfi' };
export function normalizeCalendarNames(settings) {
  const out = { ...(settings && typeof settings === 'object' ? settings : {}) };
  for (const key of Object.keys(DEFAULT_CALENDAR_NAMES)) {
    const value = typeof out[key] === 'string' ? out[key].trim() : '';
    out[key] = !value || value === LEGACY_CALENDAR_NAMES[key]
      ? DEFAULT_CALENDAR_NAMES[key]
      : value;
  }
  return out;
}

// Event time is optional and entered as free text (placeholder inside
// the field). Normalise recognisable times to 24h "HH:MM"; keep other
// text as typed; empty stays empty.
export function normalizeEventTime(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  const m = text.match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/i);
  if (!m) return text;
  let hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  const suffix = m[3] ? m[3].toLowerCase() : '';
  if (minute > 59) return text;
  if (suffix === 'pm' && hour < 12) hour += 12;
  if (suffix === 'am' && hour === 12) hour = 0;
  if (hour > 23) return text;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

// ---------- Sign-in robustness (pure helpers, unit-tested) ----------
// Popup sign-in is unreliable on iOS (blocked/unsupported in some
// contexts); these codes mean "try the redirect flow instead". A user
// closing the popup themselves (auth/popup-closed-by-user) is a
// cancellation, not a failure — never bounce them into a redirect.
const REDIRECT_FALLBACK_CODES = new Set([
  'auth/popup-blocked',
  'auth/operation-not-supported-in-this-environment',
  'auth/internal-error'
]);
export const shouldFallbackToRedirect = code => REDIRECT_FALLBACK_CODES.has(code);

// Friendly, actionable message for a Firebase Auth error, always with
// the raw code so the exact failure is visible (no generic alerts).
export function authErrorMessage(code, hostname) {
  const host = hostname || 'this site';
  const known = {
    'auth/unauthorized-domain': `Sign-in failed (${code}) — add ${host} in Firebase Auth > Settings > Authorized domains.`,
    'auth/popup-blocked': `Sign-in failed (${code}) — the browser blocked the Google popup. Allow popups for ${host}, or tap Continue with Google again to use the redirect flow.`,
    'auth/popup-closed-by-user': `Sign-in cancelled (${code}) — the Google window was closed before finishing.`,
    'auth/cancelled-popup-request': `Sign-in cancelled (${code}) — another sign-in attempt replaced this one.`,
    'auth/network-request-failed': `Sign-in failed (${code}) — no connection to Google. Check your network and try again.`,
    'auth/operation-not-allowed': `Sign-in failed (${code}) — Google sign-in is not enabled. Enable it in Firebase Auth > Sign-in method > Google.`,
    'auth/credential-already-in-use': `Sign-in failed (${code}) — that Google account is already linked to another sign-in. Try again to sign in directly.`,
    'auth/user-disabled': `Sign-in failed (${code}) — this account has been disabled in Firebase Auth.`,
    'auth/too-many-requests': `Sign-in failed (${code}) — too many attempts. Wait a few minutes and try again.`
  };
  return known[code] || `Sign-in failed (${code || 'unknown error'}) — try again, and check Firebase Auth settings if it persists.`;
}

// One unmistakable sync line. Green dot only when signed in AND the
// Firestore listener is live (enforced by the caller via dot class).
export function syncStatusText({ signedIn, listenerLive, saving, offline, lastSyncedAt } = {}) {
  if (!signedIn) return 'Not signed in — on-device only';
  if (offline) return 'Signed in · Offline — changes saved on device';
  if (saving || !listenerLive) return 'Signed in · Syncing…';
  if (lastSyncedAt) {
    const t = new Date(lastSyncedAt);
    if (!Number.isNaN(t.getTime())) {
      const hh = String(t.getHours()).padStart(2, '0');
      const mm = String(t.getMinutes()).padStart(2, '0');
      return `Signed in · Synced ${hh}:${mm}`;
    }
  }
  return 'Signed in · Synced';
}

// The account panel is derived purely from the Firebase Auth user:
// null/anonymous is signed out; any non-anonymous user is signed in.
// There is no separate UI flag that can disagree with auth state.
export function deriveAuthPanelState(user) {
  const signedIn = !!user && !user.isAnonymous;
  const identity = signedIn ? (user.displayName || user.email || 'Google account') : 'Not signed in';
  return {
    signedIn,
    anonymous: !!user?.isAnonymous,
    identityKey: user ? `${user.uid || 'unknown'}:${user.isAnonymous ? 'anonymous' : 'google'}` : 'signed-out',
    identity,
    email: signedIn ? (user.email || 'Google account') : 'Sign in to sync changes',
    initial: signedIn ? (identity.trim()[0] || 'G').toUpperCase() : '',
    authStatus: signedIn
      ? `Signed in as ${identity}${user.email && user.email !== identity ? ` (${user.email})` : ''}. Changes sync to the shared calendar.`
      : 'Sign in with Google to sync the shared calendar. Until then, changes stay on this device.'
  };
}

// Small auth-state controller used by app.js and unit-tested with mock
// users/effects. Every auth emission re-renders the panel immediately;
// listener restart + signed-in work happen once per identity change,
// so a duplicate emission (popup result + observer) cannot double-start
// the Firestore listener, and a completed sign-in cannot leave the
// panel showing signed-out.
export function createAuthStateController(effects = {}) {
  let identityKey = null;
  let currentUser = null;
  return {
    handle(user) {
      const panel = deriveAuthPanelState(user);
      const changed = panel.identityKey !== identityKey;
      const previousUser = currentUser;
      currentUser = user || null;
      identityKey = panel.identityKey;
      effects.onPanel?.(panel, currentUser, changed);
      if (changed) {
        effects.onListenerStop?.(previousUser, currentUser, panel);
        // Cloud reads/writes are for Google-signed-in users only.
        // Anonymous/signed-out sessions never touch the shared doc:
        // signed out shows the local generic calendar instead.
        if (panel.signedIn) effects.onListenerStart?.(currentUser, panel);
        if (panel.signedIn) effects.onSignedIn?.(currentUser, panel);
        if (!currentUser) effects.onSignedOut?.(panel);
      }
      return { panel, changed };
    },
    current: () => currentUser
  };
}

// ---------- Generic signed-out profile ----------
// Signed out, Shiftly shows a generic calendar (Shift 1 / Shift 2,
// generic repeating patterns) stored ONLY in a separate local profile.
// The real shared-calendar data lives in different storage keys and in
// Firestore; generic state must never be written to the shared doc or
// over the cached real data. Internal person keys stay 'intel'/'pfizer'
// in both profiles so overrides/notes shapes are identical.
export const GENERIC_PROFILE_KEY = 'shiftly-generic-profile';
// Generic example template: a 28-day alternating day/night block cycle
// in standard block notation (positive = on, negative = off):
//   3,-2,2,-3,2,-2,3,-2,2,-3,2,-2
// On-blocks alternate Day/Night. Shift 2 uses the same template offset
// by half a cycle (anchor 14 days earlier). Generic naming only.
export const GENERIC_TEMPLATE_BLOCKS = [
  { days: 3, type: DAY }, { days: 2, type: OFF },
  { days: 2, type: NIGHT }, { days: 3, type: OFF },
  { days: 2, type: DAY }, { days: 2, type: OFF },
  { days: 3, type: NIGHT }, { days: 2, type: OFF },
  { days: 2, type: DAY }, { days: 3, type: OFF },
  { days: 2, type: NIGHT }, { days: 2, type: OFF }
];
export const DEFAULT_GENERIC_SETTINGS = {
  intelName: 'Shift 1',
  pfizerName: 'Shift 2',
  leaveAllowanceIntel: 25,
  leaveAllowancePfizer: 25,
  patternIntel: { blocks: GENERIC_TEMPLATE_BLOCKS, anchor: '2026-01-05' },
  patternPfizer: { blocks: GENERIC_TEMPLATE_BLOCKS, anchor: '2025-12-22' }
};
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const BLOCK_TYPES = new Set([DAY, NIGHT, OFF]);
export function normalizeBlocks(value) {
  if (!Array.isArray(value)) return null;
  const blocks = [];
  for (const b of value) {
    const days = Math.round(+b?.days);
    if (!Number.isFinite(days) || days < 1 || days > 31 || !BLOCK_TYPES.has(b?.type)) return null;
    blocks.push({ days, type: b.type });
  }
  if (!blocks.length || blocks.length > 24) return null;
  const total = blocks.reduce((n, b) => n + b.days, 0);
  if (total < 1 || total > 92) return null;
  return blocks;
}
// Legacy { cycle: 'DDNNOOOO' } patterns convert to blocks.
export function cycleToBlocks(cycle) {
  if (typeof cycle !== 'string' || !/^[DNO]{1,92}$/i.test(cycle.trim())) return null;
  const code = { D: DAY, N: NIGHT, O: OFF };
  const blocks = [];
  for (const ch of cycle.trim().toUpperCase()) {
    const type = code[ch];
    if (blocks.length && blocks[blocks.length - 1].type === type) blocks[blocks.length - 1].days++;
    else blocks.push({ days: 1, type });
  }
  return normalizeBlocks(blocks);
}
export function normalizePattern(value, fallback) {
  const blocks = normalizeBlocks(value?.blocks) || cycleToBlocks(value?.cycle);
  const anchor = typeof value?.anchor === 'string' && DATE_KEY_RE.test(value.anchor)
    && !Number.isNaN(Date.parse(`${value.anchor}T00:00:00Z`)) ? value.anchor : '';
  return {
    blocks: blocks || fallback.blocks.map(b => ({ ...b })),
    anchor: anchor || fallback.anchor
  };
}
export const patternLength = pattern =>
  (normalizeBlocks(pattern?.blocks) || []).reduce((n, b) => n + b.days, 0);
export function blocksToCycle(blocks) {
  const code = { [DAY]: 'D', [NIGHT]: 'N', [OFF]: 'O' };
  return (normalizeBlocks(blocks) || []).map(b => code[b.type].repeat(b.days)).join('');
}
// Standard block notation: on-blocks positive, off-blocks negative.
export function blocksToNotation(blocks) {
  return (normalizeBlocks(blocks) || [])
    .map(b => (b.type === OFF ? -b.days : b.days)).join(',');
}
// Parse block notation like "2,-2,3,-2". On-block Day/Night types are
// taken from `previousBlocks` by on-block position where possible
// (so editing lengths keeps D/N choices); new on-blocks default to Day.
// Returns null for invalid notation.
export function parseNotation(text, previousBlocks = []) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const parts = text.split(',').map(x => x.trim());
  if (parts.length > 24) return null;
  const prevOn = (normalizeBlocks(previousBlocks) || []).filter(b => b.type !== OFF);
  let onIndex = 0;
  const blocks = [];
  for (const part of parts) {
    if (!/^-?\d+$/.test(part)) return null;
    const n = Number(part);
    if (n === 0 || Math.abs(n) > 31) return null;
    if (n < 0) blocks.push({ days: -n, type: OFF });
    else {
      const prev = prevOn[onIndex++];
      blocks.push({ days: n, type: prev && prev.type !== OFF ? prev.type : DAY });
    }
  }
  return normalizeBlocks(blocks);
}
export const isValidNotation = text => parseNotation(text) !== null;
export function isValidPatternInput(blocks, anchor) {
  return normalizeBlocks(blocks) !== null
    && typeof anchor === 'string' && DATE_KEY_RE.test(anchor)
    && !Number.isNaN(Date.parse(`${anchor}T00:00:00Z`));
}
export function normalizeGenericSettings(settings) {
  const s = settings && typeof settings === 'object' ? settings : {};
  const name = (v, fallback) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 24) : fallback);
  const allowance = (v, fallback) => (Number.isFinite(+v) && +v >= 0 ? +v : fallback);
  return {
    ...s,
    intelName: name(s.intelName, DEFAULT_GENERIC_SETTINGS.intelName),
    pfizerName: name(s.pfizerName, DEFAULT_GENERIC_SETTINGS.pfizerName),
    leaveAllowanceIntel: allowance(s.leaveAllowanceIntel, 25),
    leaveAllowancePfizer: allowance(s.leaveAllowancePfizer, 25),
    patternIntel: normalizePattern(s.patternIntel, DEFAULT_GENERIC_SETTINGS.patternIntel),
    patternPfizer: normalizePattern(s.patternPfizer, DEFAULT_GENERIC_SETTINGS.patternPfizer)
  };
}
export function normalizeGenericProfile(value) {
  const p = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    settings: normalizeGenericSettings(p.settings),
    overrides: p.overrides && typeof p.overrides === 'object' && !Array.isArray(p.overrides) ? p.overrides : {},
    notes: p.notes && typeof p.notes === 'object' && !Array.isArray(p.notes) ? p.notes : {},
    activity: Array.isArray(p.activity) ? capActivity(p.activity) : []
  };
}
export function genericShiftFor(date, pattern) {
  const p = normalizePattern(pattern, DEFAULT_GENERIC_SETTINGS.patternIntel);
  const cycle = blocksToCycle(p.blocks);
  const [y, m, d] = p.anchor.split('-').map(Number);
  const anchor = new Date(Date.UTC(y, m - 1, d));
  const index = ((diffDays(anchor, date) % cycle.length) + cycle.length) % cycle.length;
  return { D: DAY, N: NIGHT, O: OFF }[cycle[index]];
}
export function genericBaseShifts(date, settings) {
  const s = normalizeGenericSettings(settings);
  return {
    intel: genericShiftFor(date, s.patternIntel),
    pfizer: genericShiftFor(date, s.patternPfizer)
  };
}

// ---------- Data-safety guards ----------
// The one rule everything else hangs off: cloud writes happen only for
// a Google-signed-in user in real mode. Generic (signed-out) state is
// local-only, always.
export const modeForAuth = user => (user && !user.isAnonymous ? 'real' : 'generic');
export const shouldWriteCloud = ({ signedIn, mode } = {}) => signedIn === true && mode === 'real';
export const shouldReadCloud = shouldWriteCloud;

// ---------- Export / import ----------
// Backup file for the full calendar state. `kind` records which profile
// it came from so an import can never land in the wrong place:
//   shared  + signed in  -> real data + Firestore
//   shared  + signed out -> on-device real cache only (not displayed)
//   generic + signed out -> generic profile
//   generic + signed in  -> generic profile storage only (not displayed)
export const EXPORT_FORMAT = 'shiftly-backup';
export const EXPORT_VERSION = 1;
export function buildExport({ kind, settings, overrides, notes, activity, exportedAt } = {}) {
  return {
    app: 'Shiftly',
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    kind: kind === 'generic' ? 'generic' : 'shared',
    exportedAt: exportedAt || new Date().toISOString(),
    data: {
      settings: settings && typeof settings === 'object' ? settings : {},
      overrides: overrides && typeof overrides === 'object' ? overrides : {},
      notes: notes && typeof notes === 'object' ? notes : {},
      activity: Array.isArray(activity) ? capActivity(activity) : []
    }
  };
}
const OVERRIDE_VALUES = new Set([DAY, NIGHT, OFF, 'leave', 'hospital', 'overtime']);
function sanitizeOverrides(value) {
  const out = {};
  for (const [k, v] of Object.entries(value || {})) {
    if (!DATE_KEY_RE.test(k) || !v || typeof v !== 'object') continue;
    const entry = {};
    for (const who of PEOPLE) if (OVERRIDE_VALUES.has(v[who])) entry[who] = v[who];
    if (Object.keys(entry).length) out[k] = entry;
  }
  return out;
}
function sanitizeNotes(value) {
  const out = {};
  for (const [k, v] of Object.entries(value || {})) {
    if (!DATE_KEY_RE.test(k) || !v || typeof v !== 'object') continue;
    const entry = {};
    for (const field of ['title', 'time', 'location', 'text']) {
      if (typeof v[field] === 'string' && v[field]) entry[field] = v[field].slice(0, 500);
    }
    if (Object.keys(entry).length) out[k] = entry;
  }
  return out;
}
function sanitizeActivity(value) {
  return capActivity((Array.isArray(value) ? value : [])
    .filter(e => e && typeof e === 'object' && typeof e.text === 'string' && typeof e.at === 'string')
    .map(e => ({
      id: String(e.id || `${Date.parse(e.at) || 0}-import`),
      at: e.at,
      byId: String(e.byId || 'import'),
      byLabel: String(e.byLabel || 'Import').slice(0, 60),
      text: e.text.slice(0, 300),
      dateKey: DATE_KEY_RE.test(e.dateKey || '') ? e.dateKey : null
    })));
}
export function validateImport(value) {
  const fail = error => ({ ok: false, error });
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('That file is not a Shiftly backup.');
  if (value.format !== EXPORT_FORMAT) return fail('That file is not a Shiftly backup (missing format marker).');
  if (value.version !== EXPORT_VERSION) return fail(`Unsupported backup version (${value.version ?? 'none'}).`);
  if (value.kind !== 'shared' && value.kind !== 'generic') return fail('Backup does not say which calendar it belongs to.');
  const data = value.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return fail('Backup has no calendar data.');
  if (!data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings)) return fail('Backup settings are missing or invalid.');
  for (const field of ['overrides', 'notes']) {
    if (data[field] !== undefined && (typeof data[field] !== 'object' || Array.isArray(data[field]))) {
      return fail(`Backup ${field} are invalid.`);
    }
  }
  if (data.activity !== undefined && !Array.isArray(data.activity)) return fail('Backup activity is invalid.');
  return {
    ok: true,
    kind: value.kind,
    exportedAt: typeof value.exportedAt === 'string' ? value.exportedAt : null,
    data: {
      settings: data.settings,
      overrides: sanitizeOverrides(data.overrides),
      notes: sanitizeNotes(data.notes),
      activity: sanitizeActivity(data.activity)
    }
  };
}
export function importTarget(kind, signedIn) {
  if (kind === 'shared') return signedIn ? 'cloud-real' : 'local-real-cache';
  return signedIn ? 'generic-profile' : 'local-generic';
}
