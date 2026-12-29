import assert from 'node:assert';
import { baseShifts, parseKey, addDays, dayKey } from '../shifts.js';
import {
  diffDayChanges, capActivity, unreadPartnerEntries, lastEditForDay,
  upcomingBothOff, upcomingClashes, clashStretches, nextClash, clashKind, isHardClash,
  countdownLabel, bothWorkingStretch,
  leaveBalance, leaveUsedInYear, bridgeOpportunities, leaveWarnings,
  bothOffEffective, normalizeHiddenPeople, togglePerson, isPersonHidden, showBothWorkingWash,
  normalizeCalendarNames, normalizeEventTime,
  shouldFallbackToRedirect, authErrorMessage, syncStatusText,
  deriveAuthPanelState, createAuthStateController,
  normalizeGenericProfile, normalizeGenericSettings, genericBaseShifts,
  genericShiftFor, isValidPatternInput, modeForAuth, shouldWriteCloud,
  blocksToNotation, blocksToCycle, parseNotation, isValidNotation,
  patternLength, GENERIC_TEMPLATE_BLOCKS,
  buildExport, validateImport, importTarget,
  badgeState, isEditedDay, canUndoDay, ACTIVITY_CAP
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
// Activity feed keeps only the latest 5 entries.
assert.equal(ACTIVITY_CAP, 5);
assert.equal(capActivity(Array.from({ length: 150 }, (_, i) => ({ id: i }))).length, 5);
assert.deepEqual(capActivity(Array.from({ length: 15 }, (_, i) => ({ id: i }))).map(e => e.id),
  [0, 1, 2, 3, 4]); // newest first, oldest trimmed
assert.equal(capActivity([{ id: 1 }]).length, 1);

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

// --- Clash finder (both working; hard = opposite shifts) ---
assert.equal(clashKind({ intel: 'night', pfizer: 'day' }), 'hard');
assert.equal(clashKind({ intel: 'day', pfizer: 'night' }), 'hard');
assert.equal(clashKind({ intel: 'night', pfizer: 'night' }), 'clash');
assert.equal(clashKind({ intel: 'day', pfizer: 'off' }), null);
assert.equal(clashKind({ intel: 'leave', pfizer: 'day' }), null, 'leave counts as off, no clash');
assert.equal(isHardClash({ intel: 'overtime', pfizer: 'night' }), false);
// Real Dec 2026: both working Wed 23 Dec (Intel night / Pfizer day = hard),
// both off 25-26 Dec; next clash after that Mon 28 Dec (both nights).
const nc = nextClash(noOverrides, from);
assert.equal(dayKey(nc.date), '2026-12-23');
assert.equal(nc.kind, 'hard');
assert.equal(nc.stretch.length, 1);
assert.equal(countdownLabel(from, nc.date), 'tomorrow');
const clashList = upcomingClashes(noOverrides, from, 3);
assert.deepEqual(clashList.map(c => dayKey(c.date)), ['2026-12-23', '2026-12-28', '2027-01-01']);
assert.deepEqual(clashList.map(c => c.kind), ['hard', 'clash', 'hard']);
// Leave override removes the clash
const clashWithLeave = d => dayKey(d) === '2026-12-23'
  ? { intel: 'leave', pfizer: 'day' } : baseShifts(d);
assert.equal(dayKey(nextClash(clashWithLeave, from).date), '2026-12-28');
// Stretches: synthetic ongoing 6-day hard stretch reports true start/length
const ongoingFn = d => {
  const k = dayKey(d);
  return k >= '2026-12-20' && k <= '2026-12-25'
    ? { intel: 'day', pfizer: 'night' } : { intel: 'off', pfizer: 'off' };
};
const ongoing = clashStretches(ongoingFn, from, 2);
assert.equal(ongoing.length, 1);
assert.equal(dayKey(ongoing[0].start), '2026-12-20');
assert.equal(ongoing[0].length, 6);
assert.equal(ongoing[0].hardDays, 6);
assert.equal(dayKey(nextClash(ongoingFn, from).date), '2026-12-22', 'today counts as next clash');
// Past stretches never consume the count (regression: Dec 2026 has earlier clashes)
assert.equal(dayKey(clashStretches(noOverrides, from, 1)[0].start), '2026-12-23');
// Ordering contract for the overlay: clashes section precedes both-off
// (verified in DOM by screenshot harness); both lists are chronological.
assert.ok(clashList[0].date < clashList[1].date && clashList[1].date < clashList[2].date);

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
assert.equal(leaveBalance(-3, overrides, 'intel', 2027).allowance, 0); // clamped, never negative

// New-year reset: used leave counts only its own calendar year.
// 31 Dec 2026 leave belongs to 2026; 1 Jan 2027 starts clean, and
// unused 2026 allowance does NOT carry over automatically.
const boundary = {
  '2026-12-30': { intel: 'leave', pfizer: 'leave' },
  '2026-12-31': { intel: 'leave' },
  '2027-01-01': { intel: 'leave', pfizer: 'leave' },
  '2027-01-02': { intel: 'hospital' }, // not leave, never deducts
  '2027-01-03': { intel: 'overtime' }
};
assert.deepEqual(leaveBalance(25, boundary, 'intel', 2026), { allowance: 25, used: 2, remaining: 23 });
assert.deepEqual(leaveBalance(25, boundary, 'intel', 2027), { allowance: 25, used: 1, remaining: 24 });
assert.deepEqual(leaveBalance(25, boundary, 'pfizer', 2026), { allowance: 25, used: 1, remaining: 24 });
assert.deepEqual(leaveBalance(25, boundary, 'pfizer', 2027), { allowance: 25, used: 1, remaining: 24 });
// Heavy use last year does not reduce this year; light use last
// year does not inflate this year (no carry-over either way).
const heavyLastYear = Object.fromEntries(
  Array.from({ length: 20 }, (_, i) => [`2026-06-${String(i + 1).padStart(2, '0')}`, { intel: 'leave' }]));
assert.equal(leaveBalance(25, heavyLastYear, 'intel', 2026).remaining, 5);
assert.equal(leaveBalance(25, heavyLastYear, 'intel', 2027).remaining, 25);
assert.equal(leaveBalance(25, {}, 'intel', 2027).remaining, 25);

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

// --- Person visibility toggle (hero tiles) ---
assert.deepEqual(normalizeHiddenPeople(null), { intel: false, pfizer: false });
assert.deepEqual(normalizeHiddenPeople({ intel: true, pfizer: 'yes', other: true }), { intel: true, pfizer: false });
let hidden = togglePerson(null, 'intel');
assert.deepEqual(hidden, { intel: true, pfizer: false });
hidden = togglePerson(hidden, 'pfizer'); // both may be hidden
assert.deepEqual(hidden, { intel: true, pfizer: true });
hidden = togglePerson(hidden, 'intel'); // tap again re-shows
assert.deepEqual(hidden, { intel: false, pfizer: true });
assert.equal(isPersonHidden(hidden, 'pfizer'), true);
assert.equal(isPersonHidden(hidden, 'intel'), false);
assert.deepEqual(togglePerson(hidden, 'nobody'), hidden); // unknown person: no-op
const beforeToggle = { intel: false, pfizer: false };
togglePerson(beforeToggle, 'intel');
assert.deepEqual(beforeToggle, { intel: false, pfizer: false }); // pure, no mutation

// --- Optional event time (free text in the field) ---
assert.equal(normalizeEventTime(''), '');
assert.equal(normalizeEventTime('  '), '');
assert.equal(normalizeEventTime('14:30'), '14:30');
assert.equal(normalizeEventTime('9:05'), '09:05');
assert.equal(normalizeEventTime('2:30pm'), '14:30');
assert.equal(normalizeEventTime('12:15am'), '00:15');
assert.equal(normalizeEventTime('12:15pm'), '12:15');
assert.equal(normalizeEventTime('18.45'), '18:45');
assert.equal(normalizeEventTime('25:00'), '25:00'); // unrecognisable: kept as typed
assert.equal(normalizeEventTime('after lunch'), 'after lunch');

// --- Calendar name normalisation (legacy Int/Pfi from the old app) ---
assert.deepEqual(normalizeCalendarNames({ intelName: 'Int', pfizerName: 'Pfi' }),
  { intelName: 'Intel', pfizerName: 'Pfizer' });
assert.deepEqual(normalizeCalendarNames({}), { intelName: 'Intel', pfizerName: 'Pfizer' });
assert.deepEqual(normalizeCalendarNames(null), { intelName: 'Intel', pfizerName: 'Pfizer' });
assert.deepEqual(normalizeCalendarNames({ intelName: '  ', pfizerName: 42 }),
  { intelName: 'Intel', pfizerName: 'Pfizer' });
// Custom names the user actually chose are kept (trimmed); other
// settings fields pass through untouched.
assert.deepEqual(
  normalizeCalendarNames({ intelName: ' Dad ', pfizerName: 'Mum', leaveAllowanceIntel: 20 }),
  { intelName: 'Dad', pfizerName: 'Mum', leaveAllowanceIntel: 20 });
const legacySettings = { intelName: 'Int', pfizerName: 'Pfi' };
normalizeCalendarNames(legacySettings);
assert.deepEqual(legacySettings, { intelName: 'Int', pfizerName: 'Pfi' }); // pure, no mutation

// --- Both-working wash reflects visible people only ---
const clashDay = { intel: 'night', pfizer: 'day' };
assert.equal(showBothWorkingWash(clashDay, { intel: false, pfizer: false }), true);
assert.equal(showBothWorkingWash(clashDay, { intel: true, pfizer: false }), false);
assert.equal(showBothWorkingWash(clashDay, { intel: false, pfizer: true }), false);
assert.equal(showBothWorkingWash({ intel: 'off', pfizer: 'day' }, null), false);
assert.equal(showBothWorkingWash({ intel: 'leave', pfizer: 'day' }, null), false);

// --- Sign-in robustness: redirect fallback, error mapping, sync text ---
assert.equal(shouldFallbackToRedirect('auth/popup-blocked'), true);
assert.equal(shouldFallbackToRedirect('auth/operation-not-supported-in-this-environment'), true);
assert.equal(shouldFallbackToRedirect('auth/internal-error'), true);
// User cancelling is not a failure: no redirect bounce.
assert.equal(shouldFallbackToRedirect('auth/popup-closed-by-user'), false);
assert.equal(shouldFallbackToRedirect('auth/unauthorized-domain'), false);
assert.equal(shouldFallbackToRedirect(undefined), false);

assert.match(authErrorMessage('auth/unauthorized-domain', 'tmashee.github.io'),
  /auth\/unauthorized-domain.*add tmashee\.github\.io in Firebase Auth > Settings > Authorized domains/);
assert.match(authErrorMessage('auth/operation-not-allowed', 'example.com'),
  /Google sign-in is not enabled.*Sign-in method > Google/);
assert.match(authErrorMessage('auth/network-request-failed', 'example.com'), /no connection to Google/);
assert.match(authErrorMessage('auth/popup-blocked', 'example.com'), /blocked the Google popup/);
assert.match(authErrorMessage('auth/popup-closed-by-user', 'example.com'), /cancelled/);
assert.match(authErrorMessage('auth/something-new', 'example.com'), /auth\/something-new/);
assert.match(authErrorMessage(undefined, 'example.com'), /unknown error/);

assert.equal(syncStatusText({ signedIn: false, listenerLive: true }), 'Not signed in — on-device only');
assert.equal(syncStatusText({ signedIn: true, listenerLive: false }), 'Signed in · Syncing…');
assert.equal(syncStatusText({ signedIn: true, listenerLive: true, saving: true }), 'Signed in · Syncing…');
assert.equal(syncStatusText({ signedIn: true, listenerLive: true, offline: true }),
  'Signed in · Offline — changes saved on device');
assert.equal(syncStatusText({ signedIn: true, listenerLive: true }), 'Signed in · Synced');
const syncedAt = new Date(2026, 11, 22, 3, 42).getTime();
assert.equal(syncStatusText({ signedIn: true, listenerLive: true, lastSyncedAt: syncedAt }),
  'Signed in · Synced 03:42');
assert.equal(syncStatusText({ signedIn: true, listenerLive: true, lastSyncedAt: 'junk' }),
  'Signed in · Synced');
assert.equal(syncStatusText(), 'Not signed in — on-device only');

// --- Auth panel derivation + state transitions (mock users/effects) ---
assert.deepEqual(deriveAuthPanelState(null), {
  signedIn: false, anonymous: false, identityKey: 'signed-out',
  identity: 'Not signed in', email: 'Sign in to sync changes', initial: '',
  authStatus: 'Sign in with Google to sync the shared calendar. Until then, changes stay on this device.'
});
const anonUser = { uid: 'anon1', isAnonymous: true };
assert.equal(deriveAuthPanelState(anonUser).signedIn, false);
assert.equal(deriveAuthPanelState(anonUser).identityKey, 'anon1:anonymous');
const googleUser = { uid: 'g1', isAnonymous: false, displayName: 'Test Person', email: 'person@example.com' };
const googlePanel = deriveAuthPanelState(googleUser);
assert.equal(googlePanel.signedIn, true);
assert.equal(googlePanel.identity, 'Test Person');
assert.equal(googlePanel.email, 'person@example.com');
assert.equal(googlePanel.initial, 'T');
assert.match(googlePanel.authStatus, /Signed in as Test Person \(person@example\.com\)/);
assert.equal(deriveAuthPanelState({ uid: 'g2', isAnonymous: false, email: 'only@example.com' }).identity,
  'only@example.com');

const events = [];
const controller = createAuthStateController({
  onPanel: panel => events.push(`panel:${panel.signedIn ? 'in' : 'out'}`),
  onListenerStop: () => events.push('listener:stop'),
  onListenerStart: user => events.push(`listener:start:${user.uid}`),
  onSignedIn: user => events.push(`signed-in:${user.uid}`),
  onSignedOut: () => events.push('signed-out')
});
// signed out -> anonymous (legacy) -> Google (popup result) ->
// duplicate observer emission -> sign out -> anonymous again.
// The cloud listener starts ONLY for the Google user: anonymous and
// signed-out sessions never touch the shared document.
controller.handle(null);
controller.handle(anonUser);
const completed = controller.handle(googleUser);
assert.equal(completed.panel.signedIn, true); // completed sign-in: panel in, never stuck out
assert.equal(completed.changed, true);
const duplicate = controller.handle(googleUser);
assert.equal(duplicate.changed, false); // no double listener restart
controller.handle(null);
controller.handle({ uid: 'anon2', isAnonymous: true });
assert.deepEqual(events, [
  'panel:out', 'listener:stop', 'signed-out',
  'panel:out', 'listener:stop',
  'panel:in', 'listener:stop', 'listener:start:g1', 'signed-in:g1',
  'panel:in',
  'panel:out', 'listener:stop', 'signed-out',
  'panel:out', 'listener:stop'
]);
assert.equal(controller.current().uid, 'anon2');

// --- Generic signed-out profile ---
const generic = normalizeGenericProfile(null);
assert.equal(generic.settings.intelName, 'Shift 1');
assert.equal(generic.settings.pfizerName, 'Shift 2');
assert.deepEqual(generic.overrides, {});
// Default generic template: 28-day alternating blocks, notation form.
assert.equal(blocksToNotation(GENERIC_TEMPLATE_BLOCKS), '3,-2,2,-3,2,-2,3,-2,2,-3,2,-2');
assert.equal(patternLength(generic.settings.patternIntel), 28);
assert.equal(blocksToCycle(GENERIC_TEMPLATE_BLOCKS), 'DDDOONNOOODDOONNNOODDOOONNOO');
assert.equal(genericShiftFor(parseKey('2026-01-05'), generic.settings.patternIntel), 'day');
assert.equal(genericShiftFor(parseKey('2026-01-08'), generic.settings.patternIntel), 'off');
assert.equal(genericShiftFor(parseKey('2026-01-10'), generic.settings.patternIntel), 'night');
assert.equal(genericShiftFor(parseKey('2026-02-02'), generic.settings.patternIntel), 'day'); // cycle repeats
assert.equal(genericShiftFor(parseKey('2026-01-04'), generic.settings.patternIntel), 'off'); // before anchor wraps
// Shift 2 is the same template offset half a cycle: clash + both-off occur.
const jan = Array.from({ length: 28 }, (_, i) => genericBaseShifts(addDays(parseKey('2026-01-05'), i), generic.settings));
assert.ok(jan.some(x => x.intel !== 'off' && x.pfizer !== 'off'), 'generic clash days exist');
assert.ok(jan.some(x => x.intel === 'off' && x.pfizer === 'off'), 'generic both-off days exist');
// Block notation parsing: D/N types preserved by on-block position.
const parsed = parseNotation('2,-2,3,-2', GENERIC_TEMPLATE_BLOCKS);
assert.deepEqual(parsed, [
  { days: 2, type: 'day' }, { days: 2, type: 'off' },
  { days: 3, type: 'night' }, { days: 2, type: 'off' }]);
assert.equal(blocksToNotation(parsed), '2,-2,3,-2');
assert.equal(parseNotation('2,0,3'), null);
assert.equal(parseNotation('2,,3'), null);
assert.equal(parseNotation('two,-2'), null);
assert.equal(parseNotation(''), null);
assert.equal(parseNotation('99,-2'), null);
assert.equal(isValidNotation('2,-2,3,-2'), true);
assert.equal(isValidNotation('2;-2'), false);
// Custom blocks + rename survive normalisation; junk falls back to template.
const custom = normalizeGenericSettings({ intelName: '  Alpha ', patternIntel: { blocks: parsed, anchor: '2026-02-02' } });
assert.equal(custom.intelName, 'Alpha');
assert.deepEqual(custom.patternIntel.blocks, parsed);
assert.equal(normalizeGenericSettings({ patternIntel: { blocks: [{ days: 0, type: 'day' }], anchor: 'nope' } }).patternIntel.anchor, '2026-01-05');
// Legacy cycle-string patterns convert to blocks.
assert.deepEqual(
  normalizeGenericSettings({ patternIntel: { cycle: 'DDOO', anchor: '2026-02-02' } }).patternIntel.blocks,
  [{ days: 2, type: 'day' }, { days: 2, type: 'off' }]);
assert.equal(isValidPatternInput(parsed, '2026-01-05'), true);
assert.equal(isValidPatternInput([], '2026-01-05'), false);
assert.equal(isValidPatternInput(parsed, '2026-13-01'), false);

// --- Data-safety guards: signed-out never writes/reads cloud ---
assert.equal(modeForAuth(null), 'generic');
assert.equal(modeForAuth({ uid: 'a', isAnonymous: true }), 'generic');
assert.equal(modeForAuth(googleUser), 'real');
assert.equal(shouldWriteCloud({ signedIn: false, mode: 'generic' }), false);
assert.equal(shouldWriteCloud({ signedIn: false, mode: 'real' }), false);
assert.equal(shouldWriteCloud({ signedIn: true, mode: 'generic' }), false); // generic can never upload
assert.equal(shouldWriteCloud({ signedIn: true, mode: 'real' }), true);

// --- Export / import round-trip + validation ---
const backup = buildExport({
  kind: 'shared', exportedAt: '2026-12-22T04:00:00.000Z',
  settings: { intelName: 'Intel', pfizerName: 'Pfizer', leaveAllowanceIntel: 25 },
  overrides: { '2026-12-25': { intel: 'leave' }, 'bad-key': { intel: 'day' }, '2026-12-26': { intel: 'bogus' } },
  notes: { '2026-12-25': { title: 'Lunch', time: '13:00', evil: 'x' } },
  activity: [{ id: '1', at: '2026-12-22T00:00:00Z', byId: 'me', byLabel: 'Me', text: 'hi', dateKey: '2026-12-25' }]
});
const roundTrip = validateImport(JSON.parse(JSON.stringify(backup)));
assert.equal(roundTrip.ok, true);
assert.equal(roundTrip.kind, 'shared');
assert.deepEqual(roundTrip.data.overrides, { '2026-12-25': { intel: 'leave' } }); // junk sanitised out
assert.deepEqual(roundTrip.data.notes, { '2026-12-25': { title: 'Lunch', time: '13:00' } });
assert.equal(roundTrip.data.activity.length, 1);
assert.equal(validateImport(null).ok, false);
assert.equal(validateImport({ format: 'other' }).ok, false);
assert.equal(validateImport({ ...backup, version: 99 }).ok, false);
assert.equal(validateImport({ ...backup, kind: 'mystery' }).ok, false);
assert.equal(validateImport({ ...backup, data: null }).ok, false);
assert.equal(validateImport({ ...backup, data: { settings: [] } }).ok, false);
assert.equal(buildExport({ kind: 'generic' }).kind, 'generic');
// Import routing can never land in the wrong profile.
assert.equal(importTarget('shared', true), 'cloud-real');
assert.equal(importTarget('shared', false), 'local-real-cache');
assert.equal(importTarget('generic', false), 'local-generic');
assert.equal(importTarget('generic', true), 'generic-profile');

// Sign-in restores real names; sign-out returns to generic names.
assert.equal(normalizeCalendarNames({ intelName: 'Int', pfizerName: 'Pfi' }).intelName, 'Intel');
assert.equal(normalizeGenericProfile({ settings: { intelName: 'Intel' } }).settings.intelName, 'Intel'); // user rename kept, but default is generic
assert.equal(normalizeGenericProfile({}).settings.pfizerName, 'Shift 2');

console.log('features.test.mjs: all assertions passed (bridges:', bridges.map(b => `${dayKey(b.start)} ${b.days}d/${b.leaveDays}L`).join(', '), ')');

// --- Badge-state mapping (calendar icons by status) ---
assert.deepEqual(badgeState('day'), { visible: true, tone: 'day' });
assert.deepEqual(badgeState('night'), { visible: true, tone: 'night' });
assert.deepEqual(badgeState('overtime'), { visible: true, tone: 'overtime' });
assert.deepEqual(badgeState('hospital'), { visible: true, tone: 'hospital' });
assert.deepEqual(badgeState('leave'), { visible: true, tone: 'leave' });
assert.equal(badgeState('off').visible, false); // off = no icon
assert.equal(badgeState('unknown').visible, false);
assert.equal(badgeState(undefined).visible, false);

// --- Edited-day dot ---
assert.equal(isEditedDay({ intel: 'leave' }, null), true);
assert.equal(isEditedDay({ pfizer: 'overtime' }, null), true);
assert.equal(isEditedDay({}, { title: 'Dentist' }), true);
assert.equal(isEditedDay({}, null), false);
assert.equal(isEditedDay(null, null), false);
assert.equal(isEditedDay({ intel: '' }, undefined), false);

// --- Undo guard ---
// Undo is allowed only while the day still holds exactly what the
// edit saved. A partner change in between blocks the undo.
assert.equal(canUndoDay({
  currentOverride: { intel: 'leave' }, currentNote: null,
  afterOverride: { intel: 'leave' }, afterNote: null
}), true);
assert.equal(canUndoDay({
  currentOverride: null, currentNote: null,
  afterOverride: null, afterNote: null
}), true);
assert.equal(canUndoDay({ // partner changed the other person meanwhile
  currentOverride: { intel: 'leave', pfizer: 'overtime' }, currentNote: null,
  afterOverride: { intel: 'leave' }, afterNote: null
}), false);
assert.equal(canUndoDay({ // partner changed the same person meanwhile
  currentOverride: { intel: 'hospital' }, currentNote: null,
  afterOverride: { intel: 'leave' }, afterNote: null
}), false);
assert.equal(canUndoDay({ // note edited meanwhile
  currentOverride: { intel: 'leave' }, currentNote: { title: 'Changed' },
  afterOverride: { intel: 'leave' }, afterNote: null
}), false);
assert.equal(canUndoDay({
  currentOverride: { intel: 'leave' }, currentNote: { title: 'Dentist' },
  afterOverride: { intel: 'leave' }, afterNote: { title: 'Dentist' }
}), true);
console.log('features.test.mjs: activity-cap, leave-reset and undo-guard assertions passed');
