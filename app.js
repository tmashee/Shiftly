import { DAY, NIGHT, OFF, UNKNOWN, utcDate, parseKey, dayKey, addDays, baseShifts, bothWorking, bothOff, pfizerIsProjection } from './shifts.js?v=20';
import { diffDayChanges, makeActivityEntry, capActivity, unreadPartnerEntries, lastEditForDay,
  upcomingBothOff, upcomingClashes, clashStretches, nextClash, countdownLabel, bothWorkingStretch, shiftLabel,
  leaveBalance, bridgeOpportunities,
  leaveWarnings, bothOffEffective, bothWorkingEffective,
  normalizeHiddenPeople, togglePerson, isPersonHidden, showBothWorkingWash,
  normalizeCalendarNames, normalizeEventTime,
  shouldFallbackToRedirect, authErrorMessage, syncStatusText,
  deriveAuthPanelState, createAuthStateController,
  GENERIC_PROFILE_KEY, normalizeGenericProfile, normalizeGenericSettings,
  genericBaseShifts, genericShiftFor, isValidPatternInput, modeForAuth, shouldWriteCloud,
  blocksToNotation, parseNotation, patternLength,
  buildExport, validateImport, importTarget,
  badgeState, isEditedDay, canUndoDay } from './features.js?v=20';
// FCM web-push: paste the Web Push (VAPID) public key from Firebase console
// (Project settings > Cloud Messaging > Web configuration) here to enable
// token registration. Closed-app push also needs a sender (Cloud Function).
const FCM_VAPID_KEY = '';
// Firebase is loaded lazily so the calendar renders instantly and keeps
// working offline even if the Firebase CDN is unreachable.
let firebaseAuth, firestore, fb;
const firebaseConfig = {
  apiKey: 'AIzaSyCJgBqGe9HvTLdzg3Sn8lbGetWpj8nGtNU',
  authDomain: 'shiftly-4102a.firebaseapp.com',
  projectId: 'shiftly-4102a',
  storageBucket: 'shiftly-4102a.firebasestorage.app',
  messagingSenderId: '274876588338',
  appId: '1:274876588338:web:e7071fcf4fa56c3fe3b72b',
  measurementId: 'G-8LWRFKCB1Y'
};

// Shiftly — ported from the Muse Shift Calendar (dark, letter/number
// badges, one colour for day shifts, one for nights, faint gold on
// both-working days).
// Firebase sync keeps the original Shiftly model: one shared document,
// shared/schedule, holding { settings, overrides, notes, syncMeta }.
// Signed in with Google: the real shared calendar, synced.
// Signed out: a GENERIC calendar (Shift 1 / Shift 2, generic patterns)
// stored only in a separate local profile. Generic state is never
// written to Firestore and never overwrites the cached real data;
// signing in restores the real calendar exactly as it was.

let cloudDocument;
let cloudReady = false;
let currentUserId;
let currentUserLabel = 'You (this device)';
let lastLocalUpdateAt = 0;
let cloudWriteQueue = Promise.resolve();
let stopCloudListener;

function readStoredObject(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch (error) { return {}; }
}

const today = () => { const n = new Date(); return utcDate(n.getFullYear(), n.getMonth() + 1, n.getDate()); };
// Two strictly separate data buckets:
//   real    — the shared calendar. Cached in the original localStorage
//             keys, synced to Firestore when signed in.
//   generic — signed-out Shift 1 / Shift 2 calendar, one local key.
// `state` always holds the ACTIVE bucket; switching mode persists the
// outgoing bucket to its own keys and loads the incoming one. The app
// starts generic and only shows real data after Google sign-in.
function loadRealBucket() {
  return {
    // settings kept compatible with the previous Shiftly app; unknown
    // fields from the synced document are preserved, never dropped.
    settings: normalizeCalendarNames({ leaveAllowanceIntel: 25, leaveAllowancePfizer: 25, ...readStoredObject('shiftly-settings') }),
    overrides: readStoredObject('shiftly-overrides'),
    notes: readStoredObject('shiftly-notes'),
    activity: (() => { try { const a = JSON.parse(localStorage.getItem('shiftly-activity') || '[]'); return capActivity(Array.isArray(a) ? a : []); } catch (e) { return []; } })()
  };
}
function loadGenericBucket() {
  return normalizeGenericProfile(readStoredObject(GENERIC_PROFILE_KEY));
}
let mode = 'generic';
const state = {
  view: 'month',
  cursor: today(),
  selected: today(),
  ...loadGenericBucket(),
  // Who is shown on the calendar (hero-tile toggle). Personal view
  // preference: localStorage only, never written to the shared doc.
  hiddenPeople: normalizeHiddenPeople(readStoredObject('shiftly-hidden-people'))
};
const isGeneric = () => mode === 'generic';
const badgeLetters = () => (isGeneric() ? { intel: '1', pfizer: '2' } : { intel: 'I', pfizer: 'P' });
let deviceId = localStorage.getItem('shiftly-device-id');
if (!deviceId) { deviceId = 'device-' + Math.random().toString(36).slice(2, 10); localStorage.setItem('shiftly-device-id', deviceId); }
const myId = () => currentUserId || deviceId;
const myLabel = () => currentUserLabel || 'You (this device)';
const names = () => ({ intel: state.settings.intelName, pfizer: state.settings.pfizerName });

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmt = (date, options) => new Intl.DateTimeFormat('en-IE', { ...options, timeZone: 'UTC' }).format(date);
const label = t => ({ day: 'Day shift', night: 'Night shift', off: 'Off', unknown: 'Not in calendar data', leave: 'Annual leave', hospital: 'Hospital appointment', overtime: 'Overtime' })[t] || t;

function activeBaseShifts(date) {
  return isGeneric() ? genericBaseShifts(date, state.settings) : baseShifts(date);
}
function shiftsFor(date) {
  const base = activeBaseShifts(date);
  const override = state.overrides[dayKey(date)] || {};
  return { intel: override.intel || base.intel, pfizer: override.pfizer || base.pfizer };
}
function persistLocal() {
  // Each bucket writes only to its own keys — generic edits can never
  // touch the cached real data, and vice versa.
  if (isGeneric()) {
    localStorage.setItem(GENERIC_PROFILE_KEY, JSON.stringify({
      settings: state.settings, overrides: state.overrides,
      notes: state.notes, activity: state.activity
    }));
    return;
  }
  localStorage.setItem('shiftly-settings', JSON.stringify(state.settings));
  localStorage.setItem('shiftly-overrides', JSON.stringify(state.overrides));
  localStorage.setItem('shiftly-notes', JSON.stringify(state.notes));
  localStorage.setItem('shiftly-activity', JSON.stringify(state.activity));
}
// Switch the displayed bucket. Persists the outgoing bucket first;
// the incoming bucket is loaded fresh from its own storage.
function activateMode(nextMode) {
  if (nextMode === mode) return;
  persistLocal();
  mode = nextMode;
  const bucket = isGeneric() ? loadGenericBucket() : loadRealBucket();
  state.settings = bucket.settings;
  state.overrides = bucket.overrides;
  state.notes = bucket.notes;
  state.activity = bucket.activity;
  updateMenuBadge();
  renderChrome();
  render();
}
function recordActivity(lines, dk) {
  if (!lines.length) return;
  const at = new Date().toISOString();
  const entries = lines.map(text => makeActivityEntry({ at, byId: myId(), byLabel: myLabel(), text, dateKey: dk }));
  state.activity = capActivity([...entries, ...state.activity]);
  updateMenuBadge();
}
function seenAt() { return localStorage.getItem('shiftly-activity-seen-at'); }
function updateMenuBadge() {
  const n = unreadPartnerEntries(state.activity, myId(), seenAt()).length;
  const badge = $('#menuBadge');
  badge.textContent = n > 9 ? '9+' : String(n);
  badge.classList.toggle('is-hidden', n === 0);
}

// ---------- Firebase sync (same shared/schedule document as before) ----------
// One source of truth for sync wording + dot, so the panel can never
// say "Not signed in" and "Synced" at the same time:
//   signed out            -> grey  "Not signed in — on-device only"
//   signed in + live      -> green "Signed in · Synced HH:MM"
//   signed in + saving    -> amber "Signed in · Syncing…"
//   signed in + offline   -> amber "Signed in · Offline — …"
// The dot is green only when signed in AND the listener is live.
const syncState = { signedIn: false, listenerLive: false, saving: false, offline: false, lastSyncedAt: null };
function renderSyncStatus() {
  const offline = syncState.offline || !navigator.onLine;
  let dotCls;
  if (!syncState.signedIn) dotCls = 'is-signed-out';
  else if (offline) dotCls = 'is-offline';
  else if (syncState.saving || !syncState.listenerLive) dotCls = 'is-syncing';
  else dotCls = 'is-synced';
  $('#syncStatus').textContent = syncStatusText({ ...syncState, offline });
  for (const id of ['#avatarSyncDot', '#panelSyncDot']) $(id).className = `sync-dot ${id === '#avatarSyncDot' ? 'avatar-sync-dot ' : ''}${dotCls}`;
}
// Sign-in errors are shown inline in the account panel with the real
// Firebase error code — never a generic alert.
let pendingAuthMessage = null;
function showAuthError(error) {
  pendingAuthMessage = authErrorMessage(error?.code, location.hostname);
  const el = $('#authStatus');
  el.textContent = pendingAuthMessage;
  el.classList.add('is-error');
  console.error('Google sign-in failed.', error);
}
function clearAuthError() { pendingAuthMessage = null; $('#authStatus').classList.remove('is-error'); }
window.addEventListener('online', renderSyncStatus);
window.addEventListener('offline', renderSyncStatus);
function saveCloudState() {
  persistLocal();
  // Hard guard: only a Google-signed-in user in real mode writes to
  // Firestore. Generic/signed-out state is local-only, always.
  if (!shouldWriteCloud({ signedIn: syncState.signedIn, mode }) || !cloudReady || !cloudDocument) { renderSyncStatus(); return; }
  syncState.saving = true; renderSyncStatus();
  const updatedAt = new Date().toISOString();
  lastLocalUpdateAt = Date.parse(updatedAt);
  const payload = { settings: state.settings, overrides: state.overrides, notes: state.notes, activity: state.activity, syncMeta: { updatedAt, updatedBy: currentUserId || 'unknown', updatedByLabel: currentUserLabel } };
  cloudWriteQueue = cloudWriteQueue.then(() => fb.setDoc(cloudDocument, payload))
    .then(() => { syncState.saving = false; syncState.offline = false; syncState.lastSyncedAt = Date.now(); renderSyncStatus(); })
    .catch(error => {
      syncState.saving = false; syncState.offline = true; renderSyncStatus();
      if (error.code === 'permission-denied') $('#authStatus').textContent = 'Google sign-in is required to save changes. Changes are kept on this device.';
      console.error('Unable to sync Shiftly data.', error);
    });
}
function applyCloudData(data) {
  // Cloud data only ever lands in the real bucket while signed in.
  if (isGeneric() || !syncState.signedIn) return;
  const remoteAt = data.syncMeta ? Date.parse(data.syncMeta.updatedAt) : 0;
  if (remoteAt && remoteAt < lastLocalUpdateAt) return;
  if (data.settings && typeof data.settings === 'object') state.settings = normalizeCalendarNames({ ...state.settings, ...data.settings });
  if (data.overrides && typeof data.overrides === 'object') state.overrides = data.overrides;
  if (data.notes && typeof data.notes === 'object') state.notes = data.notes;
  if (Array.isArray(data.activity)) {
    const known = new Set(state.activity.map(e => e.id));
    const fresh = data.activity.filter(e => e && e.id && !known.has(e.id));
    const merged = [...state.activity, ...fresh].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    state.activity = capActivity(merged);
    const partnerFresh = fresh.filter(e => e.byId !== myId());
    if (partnerFresh.length && known.size) onPartnerActivity(partnerFresh);
    updateMenuBadge();
  }
  if (data.syncMeta) {
    const at = new Date(data.syncMeta.updatedAt);
    $('#syncStatus').title = `Last updated by ${data.syncMeta.updatedByLabel || 'another device'} at ${at.toLocaleString()}`;
    const notice = $('#remoteChangeNotice');
    const recent = data.syncMeta.updatedBy && data.syncMeta.updatedBy !== currentUserId && Date.now() - at.getTime() < 120000;
    notice.textContent = recent ? `Updated by ${data.syncMeta.updatedByLabel || 'another device'} at ${at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : '';
    notice.classList.toggle('is-hidden', !recent);
  }
  persistLocal();
  render();
}
function listenForCloudState() {
  if (!shouldWriteCloud({ signedIn: syncState.signedIn, mode })) return;
  if (stopCloudListener) stopCloudListener();
  stopCloudListener = fb.onSnapshot(cloudDocument, snapshot => {
    cloudReady = true;
    syncState.listenerLive = true; syncState.offline = false;
    if (syncState.signedIn) syncState.lastSyncedAt = Date.now();
    renderSyncStatus();
    if (snapshot.exists()) applyCloudData(snapshot.data());
    else if (syncState.signedIn) saveCloudState();
  }, error => {
    cloudReady = false;
    syncState.listenerLive = false; syncState.offline = true; renderSyncStatus();
    console.error('Unable to listen for Shiftly updates.', error);
  });
}
const PERSON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5"/></svg>';
// Panel rendering is derived purely from the auth user (see
// deriveAuthPanelState): no separate signed-in flag can disagree.
function renderAuthPanel(panel, user) {
  currentUserId = panel.signedIn ? (user?.uid || null) : null;
  currentUserLabel = panel.signedIn ? panel.identity : 'You (this device)';
  syncState.signedIn = panel.signedIn;
  // Mode follows auth state, and switches BEFORE the controller starts
  // the listener or saves — so generic data can never be uploaded and
  // real data is never displayed signed out.
  activateMode(modeForAuth(user));
  if (!panel.signedIn) {
    syncState.listenerLive = false; syncState.saving = false;
    syncState.lastSyncedAt = null; cloudReady = false;
  } else {
    pendingAuthMessage = null;
  }
  for (const id of ['#headerAvatar', '#panelAvatar']) {
    const el = $(id);
    el.classList.toggle('is-signed-out', !panel.signedIn);
    el.innerHTML = panel.signedIn ? esc(panel.initial) : PERSON_SVG;
  }
  $('#panelName').textContent = panel.identity;
  $('#panelEmail').textContent = panel.email;
  const status = $('#authStatus');
  status.textContent = (!panel.signedIn && pendingAuthMessage) ? pendingAuthMessage : panel.authStatus;
  status.classList.toggle('is-error', !panel.signedIn && !!pendingAuthMessage);
  $('#googleSignIn').classList.toggle('is-hidden', panel.signedIn);
  $('#signOutButton').classList.toggle('is-hidden', !panel.signedIn);
  renderSyncStatus();
}
function updateAuthStatus(user) { renderAuthPanel(deriveAuthPanelState(user), user || null); }

// Auth-state controller: onAuthStateChanged drives everything. The
// Firestore listener restarts once per identity change (anonymous ->
// Google -> signed out -> anonymous), and sign-in results are fed
// through the same controller, so a completed sign-in immediately
// replaces any signed-out panel state.
let stopAuthStateListener;
const authController = createAuthStateController({
  onPanel: renderAuthPanel,
  onListenerStop: () => {
    if (stopCloudListener) stopCloudListener();
    stopCloudListener = null;
    cloudReady = false;
    syncState.listenerLive = false;
  },
  onListenerStart: () => {
    cloudDocument = fb.doc(firestore, 'shared', 'schedule');
    cloudReady = true;
    listenForCloudState();
  },
  onSignedIn: () => saveCloudState()
  // Signed out: no anonymous session, no cloud access — the generic
  // local calendar is shown instead.
});

async function initializeCloudSync() {
  try {
    const [appMod, authMod, fsMod] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/12.18.0/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/12.18.0/firebase-auth.js'),
      import('https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js')
    ]);
    fb = { ...authMod, ...fsMod };
    const firebaseApp = appMod.initializeApp(firebaseConfig);
    firebaseAuth = authMod.getAuth(firebaseApp);
    firestore = fsMod.getFirestore(firebaseApp);
    await fb.setPersistence(firebaseAuth, fb.browserLocalPersistence);
    // Observer first: every auth change updates the panel immediately
    // and restarts the listener for the new identity.
    stopAuthStateListener = fb.onAuthStateChanged(firebaseAuth,
      user => authController.handle(user),
      error => showAuthError(error));
    // Complete a redirect sign-in if returning from Google (the iOS
    // fallback when popups are blocked/unsupported).
    let redirectError = null;
    try {
      const redirectResult = await fb.getRedirectResult(firebaseAuth);
      if (redirectResult?.user) authController.handle(redirectResult.user);
    } catch (error) {
      redirectError = error;
    }
    if (redirectError) showAuthError(redirectError);
    // A leftover anonymous session from older builds is signed out:
    // signed-out means generic local calendar, no cloud access.
    if (firebaseAuth.currentUser?.isAnonymous) await fb.signOut(firebaseAuth);
    else if (firebaseAuth.currentUser) authController.handle(firebaseAuth.currentUser);
    else authController.handle(null);
  } catch (error) {
    syncState.offline = true; renderSyncStatus();
    $('#authStatus').textContent = 'Cloud sync unavailable — working offline on this device.';
    console.error('Shiftly cloud sync is unavailable.', error);
  }
}
async function signInWithGoogle() {
  const button = $('#googleSignIn');
  if (!fb) {
    $('#authStatus').textContent = 'Cloud sync is still loading or unavailable offline — check your connection and try again in a moment.';
    $('#authStatus').classList.add('is-error');
    return;
  }
  clearAuthError();
  button.disabled = true;
  button.textContent = 'Opening Google…';
  try {
    // Direct sign-in only. Anonymous-account linking was removed: it
    // produced a second Google popup (link -> credential-already-in-use
    // -> sign-in again) that could hang.
    const result = await fb.signInWithPopup(firebaseAuth, new fb.GoogleAuthProvider());
    authController.handle(result.user);
  } catch (error) {
    if (shouldFallbackToRedirect(error.code)) {
      try {
        $('#authStatus').textContent = 'Redirecting to Google to finish sign-in…';
        await fb.signInWithRedirect(firebaseAuth, new fb.GoogleAuthProvider());
        return; // page is navigating to Google
      } catch (redirectError) {
        showAuthError(redirectError);
      }
    } else {
      showAuthError(error);
    }
  } finally {
    button.disabled = false;
    button.textContent = 'Continue with Google';
  }
}

async function signOutUser() {
  clearAuthError();
  // onAuthStateChanged handles the rest: panel -> signed out,
  // listener stops, view returns to the generic local calendar
  // (real data stays cached on-device and in Firestore, untouched).
  await fb.signOut(firebaseAuth);
}

// ---------- Rendering (v2: previous Shiftly layout, iOS-first) ----------
function badge(letter, who, shift, { calendar = false } = {}) {
  const hidden = isPersonHidden(state.hiddenPeople, who);
  // On the calendar an off day shows no icon at all — an invisible
  // spacer keeps the other person's badge in its usual slot.
  if (calendar && !badgeState(shift).visible) return '<i class="badge-spacer" aria-hidden="true"></i>';
  return `<i class="badge ${who} ${shift}${hidden ? ' person-hidden' : ''}" title="${label(shift)}${hidden ? ' (hidden)' : ''}">${letter}</i>`;
}
// The two people always side by side in one row, never stacked.
function badges(shifts) { const l = badgeLetters(); return `<span class="badges">${badge(l.intel, 'intel', shifts.intel, { calendar: true })}${badge(l.pfizer, 'pfizer', shifts.pfizer, { calendar: true })}</span>`; }
const editedDot = key => isEditedDay(state.overrides[key], state.notes[key])
  ? '<span class="edited-dot" title="Edited"></span>' : '';
function monthStart(date) { return utcDate(date.getUTCFullYear(), date.getUTCMonth() + 1, 1); }
function weekStart(date) { return addDays(date, -((date.getUTCDay() + 6) % 7)); }
function statusText(shifts) {
  return bothWorkingEffective(shifts) ? 'Both working' : bothOffEffective(shifts) ? 'Both off' : 'One working, one off';
}
// Short status for the hero tiles, so "Leave · edited" fits one line.
const shortLabel = t => ({ day: 'Day shift', night: 'Night shift', off: 'Off', unknown: 'Not in calendar data', leave: 'Leave', hospital: 'Hospital', overtime: 'Overtime' })[t] || t;

function cellHtml(date, otherMonth) {
  const key = dayKey(date);
  const shifts = shiftsFor(date);
  const classes = ['cell', otherMonth ? 'other' : '', showBothWorkingWash(shifts, state.hiddenPeople) ? 'both' : '',
    key === dayKey(today()) ? 'today' : '', key === dayKey(state.selected) ? 'selected' : ''].join(' ');
  return `<button type="button" class="${classes}" data-date="${key}"
    aria-label="${fmt(date, { weekday: 'long', day: 'numeric', month: 'long' })}: ${esc(names().intel)} ${label(shifts.intel)}, ${esc(names().pfizer)} ${label(shifts.pfizer)}${isEditedDay(state.overrides[key], state.notes[key]) ? ', edited' : ''}">
    <span class="num">${date.getUTCDate()}</span>${badges(shifts)}${editedDot(key)}</button>`;
}
function renderMonth() {
  const start = monthStart(state.cursor);
  const lead = (start.getUTCDay() + 6) % 7; // Monday first
  const first = addDays(start, -lead);
  let html = '<div class="weekdays" aria-hidden="true">' + ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(d => `<span>${d}</span>`).join('') + '</div><div class="month-grid">';
  for (let i = 0; i < 42; i++) {
    const date = addDays(first, i);
    html += cellHtml(date, date.getUTCMonth() !== start.getUTCMonth());
  }
  return html + '</div>';
}
function dayRowHtml(date, whenHtml) {
  const key = dayKey(date);
  const shifts = shiftsFor(date);
  const tag = bothWorkingEffective(shifts) ? '<span class="tag">Both working</span>'
    : bothOffEffective(shifts) ? '<span class="tag off-tag">Both off</span>' : '';
  return `<button type="button" class="day-row ${showBothWorkingWash(shifts, state.hiddenPeople) ? 'both' : ''} ${key === dayKey(today()) ? 'today' : ''} ${key === dayKey(state.selected) ? 'selected' : ''}" data-date="${key}">
    <span class="when">${whenHtml}</span>${badges(shifts)}
    <span class="what"><span class="${isPersonHidden(state.hiddenPeople, 'intel') ? 'person-hidden' : ''}">${shortLabel(shifts.intel)}</span> / <span class="${isPersonHidden(state.hiddenPeople, 'pfizer') ? 'person-hidden' : ''}">${shortLabel(shifts.pfizer)}</span></span>
    ${editedDot(key)}${tag}</button>`;
}
function renderWeek() {
  const start = weekStart(state.cursor);
  let html = '<div class="day-rows">';
  for (let i = 0; i < 7; i++) {
    const date = addDays(start, i);
    html += dayRowHtml(date, `<b>${fmt(date, { weekday: 'short' })} ${date.getUTCDate()}</b><span>${fmt(date, { month: 'short' })}${dayKey(date) === dayKey(today()) ? ' · Today' : ''}</span>`);
  }
  return html + '</div>';
}
function renderSchedule() {
  let html = '<div class="day-rows">';
  for (let i = 0; i < 60; i++) {
    const date = addDays(state.cursor, i);
    html += dayRowHtml(date, `<b>${fmt(date, { weekday: 'short', day: 'numeric', month: 'short' })}</b><span>${dayKey(date) === dayKey(today()) ? 'Today' : fmt(date, { year: 'numeric' })}</span>`);
  }
  return html + '</div>';
}
function renderDayView() {
  const date = state.selected;
  return '<div class="day-rows">' + dayRowHtml(date,
    `<b>${fmt(date, { weekday: 'long' })}</b><span>${fmt(date, { day: 'numeric', month: 'long', year: 'numeric' })}</span>`) + '</div>';
}

const EYE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 3l18 18"/><path d="M10.6 6.1A9.8 9.8 0 0 1 12 6c6 0 9.5 6 9.5 6a17.6 17.6 0 0 1-2.7 3.2M6.6 7.6A16.9 16.9 0 0 0 2.5 12S6 18 12 18c1.5 0 2.9-.4 4.1-1"/></svg>';
function renderHero() {
  const date = state.selected;
  const key = dayKey(date);
  const shifts = shiftsFor(date);
  const override = state.overrides[key] || {};
  const note = state.notes[key] || {};
  const start = monthStart(state.cursor);
  const daysInMonth = utcDate(start.getUTCFullYear(), start.getUTCMonth() + 2, 0).getUTCDate();
  let bothWorkCount = 0;
  for (let i = 0; i < daysInMonth; i++) {
    if (bothWorkingEffective(shiftsFor(addDays(start, i)))) bothWorkCount++;
  }
  // Clash-first summary: next both-working day leads; both-off days are
  // secondary, inside the overlay the summary opens.
  const clash = nextClash(shiftsFor, today());
  const clashWhen = !clash ? 'No clashes ahead'
    : dayKey(clash.date) === dayKey(today())
      ? `Clash <b>today${clash.stretch && clash.stretch.length > 1 ? ` · ${clash.stretch.length}-day stretch` : ''}</b>`
      : `Next clash <b>${fmt(clash.date, { weekday: 'short', day: 'numeric', month: 'short' })} · ${countdownLabel(today(), clash.date)}</b>`;
  const statusCls = bothOffEffective(shifts) ? 'both-off' : bothWorkingEffective(shifts) ? 'both-work' : '';
  const noteText = [note.title, note.time, note.location, note.text].filter(Boolean).join(' · ');
  $('#hero').innerHTML = `
    <div class="hero-top">
      <div>
        <p class="hero-date">${key === dayKey(today()) ? 'Today · ' : ''}${fmt(date, { weekday: 'short', day: 'numeric', month: 'short' })}</p>
        <p class="hero-meta">${fmt(date, { year: 'numeric' })}${!isGeneric() && pfizerIsProjection(date) ? ' · Pfizer is a pattern projection' : ''}${isGeneric() ? ' · Generic calendar — sign in for your shared calendar' : ''}</p>
      </div>
      <div class="hero-side">
        <span class="hero-status ${statusCls}">${statusText(shifts)}</span>
        <button type="button" class="hero-edit" id="heroEdit" aria-label="Edit ${fmt(date, { weekday: 'long', day: 'numeric', month: 'long' })}">Edit day</button>
      </div>
    </div>
    <div class="hero-shifts">
      ${[['intel', badgeLetters().intel], ['pfizer', badgeLetters().pfizer]].map(([who, letter]) => {
        const hidden = isPersonHidden(state.hiddenPeople, who);
        return `<button type="button" class="hero-shift ${shifts[who]}${hidden ? ' is-person-hidden' : ''}" data-toggle-person="${who}"
        aria-pressed="${!hidden}" aria-label="${hidden ? 'Show' : 'Hide'} ${esc(state.settings[who + 'Name'])} shifts on the calendar">
        ${badge(letter, who, shifts[who])}<span class="hero-shift-text"><b>${esc(state.settings[who + 'Name'])}</b><span>${hidden ? 'Hidden — tap to show' : `${shortLabel(shifts[who])}${override[who] ? ' · edited' : ''}`}</span></span><span class="hero-eye" aria-hidden="true">${hidden ? EYE_OFF_SVG : EYE_SVG}</span>
      </button>`;
      }).join('')}
    </div>
    ${noteText ? `<p class="hero-note"><strong>NOTE</strong>${esc(noteText)}</p>` : ''}
    <button type="button" class="hero-summary" id="heroSummary" aria-haspopup="dialog" aria-label="Upcoming clash days and days off together">
      <span><b>${bothWorkCount}</b> clash day${bothWorkCount === 1 ? '' : 's'}</span>
      <span class="hero-summary-when">${clashWhen}</span>
      <span class="see-all">See all</span>
    </button>`;
  $('#heroSummary').onclick = openUpcoming;
  $('#heroEdit').onclick = () => openDaySheet(state.selected);
  // Tapping Intel/Pfizer shows/hides that person. Tapping a date
  // selects it (top section updates); tapping the selected date
  // again, or Edit day above, opens the editor.
  document.querySelectorAll('[data-toggle-person]').forEach(el => el.onclick = () => {
    state.hiddenPeople = togglePerson(state.hiddenPeople, el.dataset.togglePerson);
    localStorage.setItem('shiftly-hidden-people', JSON.stringify(state.hiddenPeople));
    render();
  });
}

// ---------- Upcoming overlay: clashes first, both-off secondary ----------
// Opens as a frosted sheet over the calendar; never expands inline, so
// the calendar never shifts down.
function openUpcoming() {
  const t = today();
  const clashes = upcomingClashes(shiftsFor, t, 8);
  const stretches = clashStretches(shiftsFor, t, 4);
  const stretchWarn = bothWorkingStretch(shiftsFor, t, 14, 5);
  const offs = upcomingBothOff(shiftsFor, t, 8);
  const stretchFor = d => stretches.find(s => d >= s.start && d <= s.end && s.length > 1);
  const clashRow = c => {
    const st = stretchFor(c.date);
    return `<button type="button" class="upcoming-row" data-upcoming-date="${dayKey(c.date)}">
      ${badges({ intel: c.intel, pfizer: c.pfizer })}
      <span class="upcoming-when"><b>${fmt(c.date, { weekday: 'short', day: 'numeric', month: 'short' })}</b>
      <small>${esc(names().intel)} ${shiftLabel(c.intel)} · ${esc(names().pfizer)} ${shiftLabel(c.pfizer)}${st ? ` · ${st.length}-day stretch` : ''}</small></span>
      ${c.kind === 'hard' ? '<span class="tag hard-tag">Hard clash</span>' : ''}
      <b class="upcoming-count">${countdownLabel(t, c.date)}</b></button>`;
  };
  const offRow = d => `<button type="button" class="upcoming-row" data-upcoming-date="${dayKey(d)}">
      ${badges(shiftsFor(d))}
      <span class="upcoming-when"><b>${fmt(d, { weekday: 'short', day: 'numeric', month: 'short' })}</b>
      <small>Both off</small></span>
      <b class="upcoming-count">${countdownLabel(t, d)}</b></button>`;
  // Two tabs instead of one long list. Activity and the leave
  // planner live in the Menu now, not in here. The tab bar sits
  // outside the scrolling body (index.html) so it stays put.
  $('#upcomingBody').innerHTML = `
    <div data-upcoming-panel="clashes">
      ${stretchWarn ? `<p class="bd-warn">⚠ Both working ${stretchWarn.length} days in a row, ${fmt(stretchWarn.start, { weekday: 'short', day: 'numeric', month: 'short' })} – ${fmt(stretchWarn.end, { weekday: 'short', day: 'numeric', month: 'short' })}.</p>` : ''}
      ${clashes.length ? clashes.map(clashRow).join('') : '<p class="sheet-status">No clash days in the next year.</p>'}
    </div>
    <div data-upcoming-panel="off" class="is-hidden">
      ${offs.length ? offs.map(offRow).join('') : '<p class="sheet-status">None found in the next year.</p>'}
    </div>`;
  document.querySelectorAll('[data-upcoming-tab]').forEach(x =>
    x.setAttribute('aria-selected', x.dataset.upcomingTab === 'clashes'));
  $('#upcomingBody').scrollTop = 0;
  openSheet('#upcomingSheet');
  document.querySelectorAll('[data-upcoming-tab]').forEach(tab => tab.onclick = () => {
    document.querySelectorAll('[data-upcoming-tab]').forEach(x => x.setAttribute('aria-selected', x === tab));
    document.querySelectorAll('[data-upcoming-panel]').forEach(panel =>
      panel.classList.toggle('is-hidden', panel.dataset.upcomingPanel !== tab.dataset.upcomingTab));
    $('#upcomingBody').scrollTop = 0;
  });
  // Tapping a listed date selects it and updates the top section,
  // same as tapping the calendar. Edit is Edit day / tap again.
  document.querySelectorAll('[data-upcoming-date]').forEach(el => el.onclick = () => {
    closeSheets2();
    state.selected = parseKey(el.dataset.upcomingDate);
    state.cursor = state.selected;
    render();
  });
}

// ---------- Day sheet (tap a date, or the + button) ----------
let sheetDraft = null;
function segHtml(who, current) {
  const main = [[DAY, 'Day'], [NIGHT, 'Night'], [OFF, 'Off']];
  const more = [['leave', 'Leave'], ['hospital', 'Hospital'], ['overtime', 'Overtime']];
  const btn = ([v, labelText]) => `<button type="button" data-seg="${who}" data-value="${v}"
    class="status-${v}${current === v ? ' selected' : ''}" aria-pressed="${current === v}">${labelText}</button>`;
  return `<div class="seg">${main.map(btn).join('')}</div><div class="seg-more">${more.map(btn).join('')}</div>`;
}
function openDaySheet(date, focusNote = false) {
  const key = dayKey(date);
  const shifts = shiftsFor(date);
  const override = state.overrides[key] || {};
  const note = state.notes[key] || {};
  // Draft holds each person's current effective status. On save, a
  // status equal to the pattern stores no override, so choosing the
  // pattern status again cleanly un-edits that person.
  sheetDraft = { key, intel: shifts.intel, pfizer: shifts.pfizer };
  $('#sheetOverline').textContent = focusNote ? 'ADD EVENT / NOTE' : 'EDIT DAY';
  $('#sheetTitle').textContent = fmt(date, { weekday: 'long', day: 'numeric', month: 'long' });
  $('#sheetBody').innerHTML = `
    <p class="sheet-status">${statusText(shifts)}${!isGeneric() && pfizerIsProjection(date) ? ' · Pfizer date is a pattern projection' : ''}</p>
    ${(() => { const e = lastEditForDay(state.activity, key); return e ? `<p class="sheet-edited">Last edited by ${esc(e.byId === myId() ? 'You' : e.byLabel)} · ${new Date(e.at).toLocaleString('en-IE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>` : ''; })()}
    <div class="sheet-row">
      <div class="sheet-row-head" id="sheetHeadIntel">${badge(badgeLetters().intel, 'intel', shifts.intel)}<b>${esc(state.settings.intelName)}</b><span>${label(shifts.intel)}</span></div>
      ${segHtml('intel', sheetDraft.intel)}
    </div>
    <div class="sheet-row">
      <div class="sheet-row-head" id="sheetHeadPfizer">${badge(badgeLetters().pfizer, 'pfizer', shifts.pfizer)}<b>${esc(state.settings.pfizerName)}</b><span>${label(shifts.pfizer)}</span></div>
      ${segHtml('pfizer', sheetDraft.pfizer)}
    </div>
    <div class="note-fields">
      <label>Event / note title<input id="noteTitle" type="text" placeholder="e.g. Appointment, annual leave" value="${esc(note.title || '')}"></label>
      <div class="cols">
        <label><span class="field-label">Time</span><input id="noteTime" type="text" inputmode="numeric" autocomplete="off" placeholder="Time (optional)" aria-label="Time (optional), e.g. 14:30" value="${esc(note.time || '')}"></label>
        <label><span class="field-label">Location</span><input id="noteLocation" type="text" placeholder="Location (optional)" aria-label="Location (optional)" value="${esc(note.location || '')}"></label>
      </div>
      <label>Details<textarea id="noteText" rows="2" placeholder="Optional details">${esc(note.text || '')}</textarea></label>
    </div>
    <div class="sheet-actions">
      <button type="button" class="save-button" id="sheetSave">Save day</button>
      <button type="button" class="reset-button" id="sheetClear">Reset this day to the pattern</button>
    </div>`;
  document.querySelectorAll('[data-seg]').forEach(b => b.onclick = () => {
    const who = b.dataset.seg;
    sheetDraft[who] = b.dataset.value;
    document.querySelectorAll(`[data-seg="${who}"]`).forEach(x => {
      const on = x === b;
      x.className = `status-${x.dataset.value}${on ? ' selected' : ''}`;
      x.setAttribute('aria-pressed', on);
    });
    // Row head follows the draft, so the current status is always
    // readable at a glance, not only from the selected button.
    const head = $(who === 'intel' ? '#sheetHeadIntel' : '#sheetHeadPfizer');
    head.innerHTML = `${badge(badgeLetters()[who], who, sheetDraft[who])}<b>${esc(state.settings[who + 'Name'])}</b><span>${label(sheetDraft[who])}</span>`;
  });
  $('#sheetSave').onclick = () => {
    const beforeShifts = shiftsFor(date);
    const overrideBefore = state.overrides[key] ? { ...state.overrides[key] } : null;
    const noteBefore = state.notes[key] ? { ...state.notes[key] } : null;
    const base = activeBaseShifts(date);
    const next = {};
    for (const who of ['intel', 'pfizer']) {
      if (sheetDraft[who] && sheetDraft[who] !== base[who]) next[who] = sheetDraft[who];
    }
    if (Object.keys(next).length) state.overrides[key] = next; else delete state.overrides[key];
    const title = $('#noteTitle').value.trim(), time = normalizeEventTime($('#noteTime').value),
      location = $('#noteLocation').value.trim(), text = $('#noteText').value.trim();
    if (title || time || location || text) {
      const noteData = { ...(state.notes[key] || {}), title, location, text };
      if (time) noteData.time = time; else delete noteData.time; // time is optional; omit when empty
      state.notes[key] = noteData;
    } else delete state.notes[key];
    const lines = diffDayChanges({
      dateLabel: fmt(date, { weekday: 'short', day: 'numeric', month: 'short' }), names: names(),
      before: beforeShifts, after: shiftsFor(date),
      noteBefore, noteAfter: state.notes[key] || null
    });
    recordActivity(lines, key);
    saveCloudState();
    closeDaySheet();
    render();
    if (lines.length) showUndoToast({
      date, key, lines,
      beforeShifts, afterShifts: shiftsFor(date),
      overrideBefore, noteBefore,
      overrideAfter: state.overrides[key] ? { ...state.overrides[key] } : null,
      noteAfter: state.notes[key] ? { ...state.notes[key] } : null
    });
  };
  $('#sheetClear').onclick = () => {
    const had = state.overrides[key] || state.notes[key];
    const beforeShifts = shiftsFor(date);
    const overrideBefore = state.overrides[key] ? { ...state.overrides[key] } : null;
    const noteBefore = state.notes[key] ? { ...state.notes[key] } : null;
    delete state.overrides[key]; delete state.notes[key];
    const lines = had ? diffDayChanges({
      dateLabel: fmt(date, { weekday: 'short', day: 'numeric', month: 'short' }), names: names(),
      before: {}, after: {}, reset: true
    }) : [];
    if (had) recordActivity(lines, key);
    saveCloudState(); closeDaySheet(); render();
    if (lines.length) showUndoToast({
      date, key, lines,
      beforeShifts, afterShifts: shiftsFor(date),
      overrideBefore, noteBefore,
      overrideAfter: null, noteAfter: null
    });
  };
  $('#toast').classList.add('is-hidden');
  $('#sheetScrim').classList.remove('is-hidden');
  $('#daySheet').classList.remove('is-hidden');
  document.body.style.overflow = 'hidden';
  if (focusNote) setTimeout(() => $('#noteTitle').focus({ preventScroll: true }), 60);
}
function closeDaySheet() {
  $('#sheetScrim').classList.add('is-hidden');
  $('#daySheet').classList.add('is-hidden');
  document.body.style.overflow = '';
  sheetDraft = null;
}

// Legend, footer and panel labels follow the active mode: signed out
// there is no trace of the real calendar names anywhere on screen.
function renderChrome() {
  const l = badgeLetters();
  $('#legendIntelBadge').textContent = l.intel;
  $('#legendPfizerBadge').textContent = l.pfizer;
  $('#legendIntelName').textContent = state.settings.intelName;
  $('#legendPfizerName').textContent = state.settings.pfizerName;
  $('#footerNote').textContent = isGeneric()
    ? 'Generic calendar: Shift 1 and Shift 2 follow repeating patterns you can rename and change in settings. Sign in with Google to see and sync your shared calendar.'
    : 'Intel: C shift (CWW calendar, 2026–2027). Pfizer: Shift D, 28-day pattern — dates outside Jan–Jun 2027 are pattern-based projections, not confirmed roster dates. Shift times are not shown.';
  $('#activityOverline').textContent = isGeneric() ? 'THIS DEVICE' : 'SHARED CALENDAR';
  // Settings labels stay generic — the actual names are the values
  // typed into the text fields.
  $('#intelNameLabel').textContent = 'Shift 1 calendar name';
  $('#pfizerNameLabel').textContent = 'Shift 2 calendar name';
  $('#leaveIntelLabel').textContent = 'Shift 1 annual leave allowance (days)';
  $('#leavePfizerLabel').textContent = 'Shift 2 annual leave allowance (days)';
  $('#patternFields').classList.toggle('is-hidden', !isGeneric());
  $('#dataNote').textContent = isGeneric()
    ? 'Export saves a backup file of this generic calendar. Importing a shared-calendar backup while signed out stores it on this device only — sign in to view and sync it.'
    : 'Export saves a backup file of the shared calendar (names, overrides, events, leave, activity). Import replaces it after confirmation.';
}
function render() {
  renderChrome();
  $('#legendIntel').classList.toggle('person-hidden', isPersonHidden(state.hiddenPeople, 'intel'));
  $('#legendPfizer').classList.toggle('person-hidden', isPersonHidden(state.hiddenPeople, 'pfizer'));
  document.querySelectorAll('nav[aria-label="Main"] .nav').forEach(b => b.classList.toggle('active', b.dataset.view === state.view));
  const start = monthStart(state.cursor);
  $('#monthHeading').textContent = state.view === 'week'
    ? `${fmt(weekStart(state.cursor), { day: 'numeric', month: 'short' })} – ${fmt(addDays(weekStart(state.cursor), 6), { day: 'numeric', month: 'short' })}`
    : fmt(state.view === 'day' ? state.selected : start, { month: 'long', year: 'numeric' });
  renderHero();
  const t = today();
  const awayFromToday = state.view === 'month'
    ? state.cursor.getUTCFullYear() !== t.getUTCFullYear() || state.cursor.getUTCMonth() !== t.getUTCMonth()
    : state.view === 'week'
      ? t < weekStart(state.cursor) || t > addDays(weekStart(state.cursor), 6)
      : state.view === 'day'
        ? dayKey(state.selected) !== dayKey(t)
        : t < state.cursor || t > addDays(state.cursor, 59);
  $('#todayBtn').classList.toggle('is-hidden', !awayFromToday);
  $('#calendar').innerHTML = state.view === 'month' ? renderMonth()
    : state.view === 'week' ? renderWeek()
    : state.view === 'schedule' ? renderSchedule() : renderDayView();
  document.querySelectorAll('[data-date]').forEach(el => el.onclick = () => {
    if (el.dataset.date === dayKey(state.selected)) {
      openDaySheet(state.selected);
      return;
    }
    state.selected = parseKey(el.dataset.date);
    state.cursor = state.selected;
    render();
  });
}
function move(amount) {
  if (state.view === 'month') state.cursor = utcDate(state.cursor.getUTCFullYear(), state.cursor.getUTCMonth() + 1 + amount, 1);
  else if (state.view === 'week') state.cursor = addDays(state.cursor, 7 * amount);
  else if (state.view === 'day') { state.selected = addDays(state.selected, amount); state.cursor = state.selected; }
  else state.cursor = addDays(state.cursor, 30 * amount);
  render();
}
$('#prevBtn').onclick = () => move(-1);
$('#nextBtn').onclick = () => move(1);
$('#todayBtn').onclick = () => { state.cursor = today(); state.selected = today(); state.view = 'month'; render(); };
$('#fabAdd').onclick = () => openDaySheet(state.selected, true);
$('#sheetClose').onclick = closeDaySheet;
$('#sheetScrim').onclick = closeDaySheet;
document.querySelectorAll('nav[aria-label="Main"] .nav[data-view]').forEach(b => b.onclick = () => { state.view = b.dataset.view; render(); });
// Swipe left/right on the calendar to move, like the old Shiftly.
let touchStartX = null;
const panel = $('#monthPanel');
panel.addEventListener('touchstart', e => { touchStartX = e.changedTouches[0].clientX; }, { passive: true });
panel.addEventListener('touchend', e => {
  if (touchStartX === null) return;
  const dx = e.changedTouches[0].clientX - touchStartX;
  touchStartX = null;
  if (Math.abs(dx) > 56) move(dx < 0 ? 1 : -1);
}, { passive: true });
const openPanel = () => {
  $('#accountPanel').classList.remove('hidden');
  $('#panelClose').focus();
};
const closePanel = () => { $('#accountPanel').classList.add('hidden'); $('#avatarBtn').focus(); };
$('#avatarBtn').onclick = openPanel;
// Settings: every setting in this one place — names, leave
// allowances, patterns, export/import, notifications. Nothing
// settings-like lives in the Menu or the account panel.
const openSettings = () => {
  renderChrome();
  $('#intelNameInput').value = state.settings.intelName;
  $('#pfizerNameInput').value = state.settings.pfizerName;
  $('#leaveIntelInput').value = state.settings.leaveAllowanceIntel ?? 25;
  $('#leavePfizerInput').value = state.settings.leaveAllowancePfizer ?? 25;
  setDataStatus('');
  if (isGeneric()) initPatternEditors();
  refreshNotificationUI();
  openSheet('#settingsSheet');
  $('#settingsClose').focus();
};
$('#settingsBtn').onclick = openSettings;
$('#settingsClose').onclick = () => { closeSheets2(); $('#settingsBtn').focus(); };
$('#panelClose').onclick = closePanel;
$('#panelShade').onclick = closePanel;
document.addEventListener('keydown', e => { if (e.key === 'Escape') { closePanel(); closeDaySheet(); closeSheets2(); } });
// ---------- Generic pattern editor (block notation) ----------
// Drafts live only in the panel until Save settings applies them to
// the generic profile. Notation input and block chips edit the same
// draft; preview shows the next 28 days from the anchor.
const patternDrafts = { intel: null, pfizer: null };
const BLOCK_CYCLE = { day: 'night', night: 'off', off: 'day' };
const BLOCK_TAG = { day: 'D', night: 'N', off: 'O' };
function initPatternEditors() {
  for (const who of ['intel', 'pfizer']) {
    const p = state.settings[who === 'intel' ? 'patternIntel' : 'patternPfizer'];
    patternDrafts[who] = { blocks: p.blocks.map(b => ({ ...b })), anchor: p.anchor, error: null };
    renderPatternEditor(who);
  }
}
function renderPatternEditor(who) {
  const draft = patternDrafts[who];
  const name = who === 'intel' ? 'Shift 1' : 'Shift 2';
  const el = $(who === 'intel' ? '#patternEditorIntel' : '#patternEditorPfizer');
  const preview = draft.error ? '' : Array.from({ length: 28 }, (_, i) => {
    const d = addDays(parseKey(draft.anchor), i);
    const t = genericShiftFor(d, draft);
    return `<i class="preview-day ${t}" title="${dayKey(d)} ${label(t)}">${d.getUTCDate()}</i>`;
  }).join('');
  el.innerHTML = `
    <p class="pattern-title">${esc(name)} pattern · ${patternLength(draft)}-day cycle</p>
    <label class="panel-field">Block notation
      <input type="text" class="pattern-notation" value="${esc(blocksToNotation(draft.blocks))}"
        autocomplete="off" spellcheck="false" inputmode="text" aria-label="${esc(name)} block notation">
    </label>
    <div class="block-chips">
      ${draft.blocks.map((b, i) => `<span class="block-chip ${b.type}">
        <button type="button" class="block-main" data-block="${i}" aria-label="Block ${i + 1}: ${b.days} ${b.type}. Tap to switch type">${b.days}${BLOCK_TAG[b.type]}</button>
        <button type="button" data-block-dec="${i}" aria-label="Shorten block ${i + 1}">−</button>
        <button type="button" data-block-inc="${i}" aria-label="Lengthen block ${i + 1}">+</button>
        <button type="button" data-block-del="${i}" aria-label="Remove block ${i + 1}">×</button>
      </span>`).join('')}
      <button type="button" class="block-add">+ Add block</button>
    </div>
    <label class="panel-field">Pattern start date
      <input type="date" class="pattern-anchor" value="${esc(draft.anchor)}">
    </label>
    ${draft.error ? `<p class="panel-note is-error">${esc(draft.error)}</p>`
      : `<p class="panel-note">Preview from start date:</p><div class="pattern-preview">${preview}</div>
         <p class="panel-note preview-legend"><i class="preview-day day">D</i> Day <i class="preview-day night">N</i> Night <i class="preview-day off">O</i> Off</p>`}`;
  el.querySelector('.pattern-notation').oninput = e => {
    const blocks = parseNotation(e.target.value, draft.blocks);
    if (blocks) { draft.blocks = blocks; draft.error = null; }
    else draft.error = 'Invalid notation — use comma-separated blocks, positive = on, negative = off (e.g. 2,-2,3,-2).';
    const pos = e.target.selectionStart;
    renderPatternEditor(who);
    const input = el.querySelector('.pattern-notation');
    input.focus(); input.setSelectionRange(pos, pos);
  };
  el.querySelector('.pattern-anchor').onchange = e => { draft.anchor = e.target.value; renderPatternEditor(who); };
  el.querySelectorAll('[data-block]').forEach(btn => btn.onclick = () => {
    const b = draft.blocks[+btn.dataset.block];
    b.type = BLOCK_CYCLE[b.type]; draft.error = null; renderPatternEditor(who);
  });
  el.querySelectorAll('[data-block-inc]').forEach(btn => btn.onclick = () => {
    draft.blocks[+btn.dataset.blockInc].days = Math.min(31, draft.blocks[+btn.dataset.blockInc].days + 1);
    renderPatternEditor(who);
  });
  el.querySelectorAll('[data-block-dec]').forEach(btn => btn.onclick = () => {
    draft.blocks[+btn.dataset.blockDec].days = Math.max(1, draft.blocks[+btn.dataset.blockDec].days - 1);
    renderPatternEditor(who);
  });
  el.querySelectorAll('[data-block-del]').forEach(btn => btn.onclick = () => {
    if (draft.blocks.length > 1) draft.blocks.splice(+btn.dataset.blockDel, 1);
    renderPatternEditor(who);
  });
  el.querySelector('.block-add').onclick = () => {
    draft.blocks.push({ days: 2, type: 'off' }); renderPatternEditor(who);
  };
}
$('#saveNames').onclick = () => {
  const li = parseInt($('#leaveIntelInput').value, 10), lp = parseInt($('#leavePfizerInput').value, 10);
  if (isGeneric()) {
    // Generic settings (names + patterns) are local-only.
    const draftI = patternDrafts.intel, draftP = patternDrafts.pfizer;
    if (!draftI || !draftP || draftI.error || draftP.error
      || !isValidPatternInput(draftI.blocks, draftI.anchor)
      || !isValidPatternInput(draftP.blocks, draftP.anchor)) {
      const el = $('#dataStatus');
      el.textContent = 'Pattern not saved: fix the block notation first (positive = on, negative = off, e.g. 2,-2,3,-2) and set a start date for each shift.';
      el.classList.add('is-error');
      return;
    }
    state.settings = normalizeGenericSettings({ ...state.settings,
      intelName: $('#intelNameInput').value, pfizerName: $('#pfizerNameInput').value,
      leaveAllowanceIntel: Number.isFinite(li) && li >= 0 ? li : state.settings.leaveAllowanceIntel,
      leaveAllowancePfizer: Number.isFinite(lp) && lp >= 0 ? lp : state.settings.leaveAllowancePfizer,
      patternIntel: { blocks: draftI.blocks, anchor: draftI.anchor },
      patternPfizer: { blocks: draftP.blocks, anchor: draftP.anchor } });
  } else {
    state.settings = normalizeCalendarNames({ ...state.settings,
      intelName: $('#intelNameInput').value, pfizerName: $('#pfizerNameInput').value });
    if (Number.isFinite(li) && li >= 0) state.settings.leaveAllowanceIntel = li;
    if (Number.isFinite(lp) && lp >= 0) state.settings.leaveAllowancePfizer = lp;
  }
  setDataStatus('');
  saveCloudState(); render(); closeSheets2();
};

// ---------- Export / import (backup before anything else) ----------
function setDataStatus(text, isError = false) {
  const el = $('#dataStatus');
  el.textContent = text;
  el.classList.toggle('is-error', isError);
}
$('#exportData').onclick = () => {
  const payload = buildExport({
    kind: isGeneric() ? 'generic' : 'shared',
    settings: state.settings, overrides: state.overrides,
    notes: state.notes, activity: state.activity
  });
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `shiftly-${payload.kind}-backup-${dayKey(today())}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  setDataStatus(isGeneric()
    ? 'Generic calendar backup exported.'
    : 'Shared calendar backup exported — keep it somewhere safe.');
  toast('Backup exported');
};
$('#importData').onclick = () => $('#importFile').click();
$('#importFile').onchange = async event => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  let parsed;
  try { parsed = JSON.parse(await file.text()); }
  catch (e) { setDataStatus('Import failed: that file is not valid JSON.', true); return; }
  const result = validateImport(parsed);
  if (!result.ok) { setDataStatus(`Import failed: ${result.error}`, true); return; }
  const target = importTarget(result.kind, syncState.signedIn);
  const counts = `${Object.keys(result.data.overrides).length} edited day(s), ${Object.keys(result.data.notes).length} event(s)`;
  const what = {
    'cloud-real': `Replace the shared calendar with this backup (${counts})? It will sync to the other signed-in device.`,
    'local-real-cache': `Store this shared-calendar backup (${counts}) on this device, replacing the on-device copy? It will not be shown or synced until you sign in.`,
    'local-generic': `Replace this generic calendar with the backup (${counts})?`,
    'generic-profile': `Replace the signed-out generic calendar stored on this device (${counts})? Your shared calendar is not affected.`
  }[target];
  if (!confirm(what)) { setDataStatus('Import cancelled — nothing changed.'); return; }
  if (target === 'cloud-real' || target === 'local-generic') {
    // Active bucket is replaced; settings normalised for its mode.
    state.settings = target === 'cloud-real'
      ? normalizeCalendarNames({ leaveAllowanceIntel: 25, leaveAllowancePfizer: 25, ...result.data.settings })
      : normalizeGenericSettings(result.data.settings);
    state.overrides = result.data.overrides;
    state.notes = result.data.notes;
    state.activity = result.data.activity;
    recordActivity([`Imported ${result.kind} backup${result.exportedAt ? ` from ${result.exportedAt.slice(0, 10)}` : ''}`], null);
    saveCloudState(); // cloud only when signed in + real (guard inside)
    updateMenuBadge(); render();
    setDataStatus(target === 'cloud-real' ? 'Backup imported and syncing.' : 'Generic backup imported.');
  } else if (target === 'local-real-cache') {
    // Signed-out restore of a shared backup: write the real cache keys
    // only. Nothing is displayed and nothing reaches Firestore.
    localStorage.setItem('shiftly-settings', JSON.stringify(normalizeCalendarNames({ leaveAllowanceIntel: 25, leaveAllowancePfizer: 25, ...result.data.settings })));
    localStorage.setItem('shiftly-overrides', JSON.stringify(result.data.overrides));
    localStorage.setItem('shiftly-notes', JSON.stringify(result.data.notes));
    localStorage.setItem('shiftly-activity', JSON.stringify(result.data.activity));
    setDataStatus('Shared backup stored on this device. Sign in with Google to view and sync it.');
  } else { // generic-profile while signed in
    localStorage.setItem(GENERIC_PROFILE_KEY, JSON.stringify(normalizeGenericProfile(result.data)));
    setDataStatus('Generic calendar backup stored. It shows when you sign out; your shared calendar is unchanged.');
  }
  toast('Import complete');
};
$('#googleSignIn').onclick = signInWithGoogle;
$('#signOutButton').onclick = signOutUser;
// ---------- Activity feed ----------
function openSheet(id) { $('#toast').classList.add('is-hidden'); $('#sheetScrim2').classList.remove('is-hidden'); $(id).classList.remove('is-hidden'); document.body.style.overflow = 'hidden'; }
function closeSheets2() { $('#sheetScrim2').classList.add('is-hidden'); for (const id of ['#menuSheet', '#settingsSheet', '#upcomingSheet']) $(id).classList.add('is-hidden'); document.body.style.overflow = ''; }
// Swipe down on a sheet's grab handle to dismiss it.
document.querySelectorAll('.day-sheet .sheet-handle').forEach(handle => {
  let startY = null;
  handle.addEventListener('touchstart', e => { startY = e.changedTouches[0].clientY; }, { passive: true });
  handle.addEventListener('touchend', e => {
    if (startY !== null && e.changedTouches[0].clientY - startY > 56) { closeDaySheet(); closeSheets2(); }
    startY = null;
  }, { passive: true });
});
function renderActivity() {
  const seen = seenAt();
  $('#activityBody').innerHTML = state.activity.length ? state.activity.map(e => {
    const mine = e.byId === myId();
    const fresh = !mine && (!seen || Date.parse(e.at) > Date.parse(seen));
    return `<div class="activity-row ${fresh ? 'is-fresh' : ''}">
      <span class="activity-avatar">${esc((mine ? 'You' : e.byLabel).trim()[0].toUpperCase())}</span>
      <div><p>${esc(e.text)}</p><small>${esc(mine ? 'You' : e.byLabel)} · ${new Date(e.at).toLocaleString('en-IE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}${fresh ? ' · new' : ''}</small></div>
    </div>`;
  }).join('') : `<p class="sheet-status">No changes yet.${isGeneric() ? ' Edits on this device will show here.' : ' Edits you and your partner make will show here.'}</p>`;
  localStorage.setItem('shiftly-activity-seen-at', new Date().toISOString());
  updateMenuBadge();
}
// Menu: Activity / Leave planner tabs only. No settings in here,
// and no tab opens another tab.
function openMenu(tab = 'activity') {
  if (tab === 'planner') renderPlanner(); else renderActivity();
  document.querySelectorAll('[data-menu-tab]').forEach(x =>
    x.setAttribute('aria-selected', x.dataset.menuTab === tab));
  $('#activityBody').classList.toggle('is-hidden', tab !== 'activity');
  $('#plannerBody').classList.toggle('is-hidden', tab !== 'planner');
  $(tab === 'planner' ? '#plannerBody' : '#activityBody').scrollTop = 0;
  openSheet('#menuSheet');
}
document.querySelectorAll('[data-menu-tab]').forEach(tab =>
  tab.onclick = () => openMenu(tab.dataset.menuTab));
$('#menuBtn').onclick = () => openMenu('activity');
$('#menuClose').onclick = () => { closeSheets2(); $('#menuBtn').focus(); };
$('#sheetScrim2').onclick = closeSheets2;

// ---------- Leave planner ----------
function balances() {
  const year = today().getUTCFullYear();
  return {
    intel: leaveBalance(state.settings.leaveAllowanceIntel, state.overrides, 'intel', year),
    pfizer: leaveBalance(state.settings.leaveAllowancePfizer, state.overrides, 'pfizer', year)
  };
}
function renderPlanner() {
  const b = balances();
  const year = today().getUTCFullYear();
  const bridges = bridgeOpportunities(shiftsFor, today(), { months: 6, maxLeave: 3, top: 5 });
  const warnings = leaveWarnings({ overrides: state.overrides, balances: b, names: names(), baseShiftsFn: k => activeBaseShifts(parseKey(k)) });
  const balRow = (who, letter) => `<div class="planner-bal">
      ${badge(letter, who, 'leave')}<div><b>${esc(names()[who])}</b><small>${b[who].used} used of ${b[who].allowance} in ${year}</small></div>
      <strong class="${b[who].remaining < 0 ? 'negative' : ''}">${b[who].remaining} left</strong></div>`;
  $('#plannerBody').innerHTML = `
    ${balRow('intel', badgeLetters().intel)}${balRow('pfizer', badgeLetters().pfizer)}
    <p class="bd-head">Best bridge days — next 6 months</p>
    ${bridges.map(x => `<div class="bridge-row">
        <div><b>${fmt(x.start, { weekday: 'short', day: 'numeric', month: 'short' })} – ${fmt(x.end, { weekday: 'short', day: 'numeric', month: 'short' })}</b>
        <small>${x.leaveBy.intel ? `${esc(names().intel)} ${x.leaveBy.intel} leave` : ''}${x.leaveBy.intel && x.leaveBy.pfizer ? ' · ' : ''}${x.leaveBy.pfizer ? `${esc(names().pfizer)} ${x.leaveBy.pfizer} leave` : ''}</small></div>
        <span class="bridge-score">${x.days} days off<br><small>for ${x.leaveDays} leave</small></span>
      </div>`).join('') || '<p class="sheet-status">No bridge opportunities found.</p>'}
    ${warnings.length ? `<p class="bd-head">Warnings</p>${warnings.map(w => `<p class="bd-warn">⚠ ${esc(w)}</p>`).join('')}` : ''}
    <p class="sheet-status">Allowances are editable in Settings. Marking Annual leave on a day deducts from that person's balance for that year; balances reset on 1 Jan.</p>`;
}
$('#upcomingClose').onclick = closeSheets2;

// ---------- Notifications ----------
function toast(text, { actionLabel = null, onAction = null, duration = 5000 } = {}) {
  const t = $('#toast');
  t.innerHTML = '';
  const span = document.createElement('span');
  span.textContent = text;
  t.appendChild(span);
  if (actionLabel && onAction) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = actionLabel;
    btn.onclick = () => { t.classList.add('is-hidden'); onAction(); };
    t.appendChild(btn);
  }
  t.classList.toggle('has-action', Boolean(actionLabel));
  t.classList.remove('is-hidden');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.add('is-hidden'), duration);
}
// Undo after an edit: restores the day exactly as it was, syncs
// like a normal edit and logs to Activity. If the day changed
// since the edit (partner edited meanwhile), undo is skipped
// rather than overwriting their change.
function showUndoToast(snapshot) {
  toast(snapshot.lines.join(' · '), {
    actionLabel: 'Undo',
    duration: 8000,
    onAction: () => {
      const { date, key } = snapshot;
      if (!canUndoDay({
        currentOverride: state.overrides[key] || null,
        currentNote: state.notes[key] || null,
        afterOverride: snapshot.overrideAfter,
        afterNote: snapshot.noteAfter
      })) {
        toast('That day changed since — undo skipped');
        return;
      }
      if (snapshot.overrideBefore) state.overrides[key] = { ...snapshot.overrideBefore };
      else delete state.overrides[key];
      if (snapshot.noteBefore) state.notes[key] = { ...snapshot.noteBefore };
      else delete state.notes[key];
      const lines = diffDayChanges({
        dateLabel: fmt(date, { weekday: 'short', day: 'numeric', month: 'short' }), names: names(),
        before: snapshot.afterShifts, after: shiftsFor(date),
        noteBefore: snapshot.noteAfter, noteAfter: snapshot.noteBefore
      });
      recordActivity((lines.length ? lines : [`Restored ${fmt(date, { weekday: 'short', day: 'numeric', month: 'short' })}`])
        .map(line => `Undo — ${line}`), key);
      saveCloudState();
      render();
      toast('Undone');
    }
  });
}
async function localNotify(title, body) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.showNotification(title, { body, icon: 'icon.svg', badge: 'icon.svg' });
    else new Notification(title, { body, icon: 'icon.svg' });
  } catch (e) { console.warn('Notification failed', e); }
}
function onPartnerActivity(entries) {
  const first = entries[0];
  toast(`${first.byLabel}: ${first.text}${entries.length > 1 ? ` (+${entries.length - 1} more)` : ''}`);
  if (document.hidden) localNotify('Shiftly updated', `${first.byLabel}: ${first.text}`);
}
function refreshNotificationUI() {
  const el = $('#notifStatus');
  if (!('Notification' in window)) { el.textContent = 'Notifications are not supported in this browser.'; return; }
  el.textContent = Notification.permission === 'granted'
    ? 'On — partner edits and both-off reminders notify while Shiftly is open or in a background tab.'
    : Notification.permission === 'denied'
      ? 'Blocked in browser settings. Allow notifications for this site to turn them on.'
      : 'Off — enable to get partner-edit and both-off reminders while Shiftly is open.';
  $('#enableNotifs').classList.toggle('is-hidden', Notification.permission === 'granted');
  $('#fcmStatus').textContent = FCM_VAPID_KEY
    ? 'Push registration available.'
    : 'Closed-app push: pending Firebase console step (VAPID key + sender). See README.';
}
$('#enableNotifs').onclick = async () => {
  if (!('Notification' in window)) return;
  const perm = await Notification.requestPermission();
  refreshNotificationUI();
  if (perm === 'granted') { toast('Notifications on'); registerPushToken(); }
};
async function registerPushToken() {
  if (!FCM_VAPID_KEY || !fb || !syncState.signedIn) return;
  try {
    const msgMod = await import('https://www.gstatic.com/firebasejs/12.18.0/firebase-messaging.js');
    const messaging = msgMod.getMessaging();
    const reg = await navigator.serviceWorker.getRegistration();
    const token = await msgMod.getToken(messaging, { vapidKey: FCM_VAPID_KEY, serviceWorkerRegistration: reg });
    if (token) {
      state.settings.fcmTokens = { ...(state.settings.fcmTokens || {}), [myId()]: token };
      saveCloudState();
      $('#fcmStatus').textContent = 'Push token registered for this device.';
    }
  } catch (e) { console.warn('FCM token registration failed', e); }
}
function dailyReminders() {
  const key = 'shiftly-reminded-' + dayKey(today());
  if (localStorage.getItem(key)) return;
  const tomorrow = addDays(today(), 1);
  if (bothOffEffective(shiftsFor(tomorrow))) {
    localNotify('Day off together tomorrow', `${fmt(tomorrow, { weekday: 'long', day: 'numeric', month: 'long' })} — you are both off.`);
    localStorage.setItem(key, '1');
  }
  const b = balances();
  const warnings = leaveWarnings({ overrides: state.overrides, balances: b, names: names(), baseShiftsFn: k => activeBaseShifts(parseKey(k)) });
  if (warnings.length && 'Notification' in window && Notification.permission === 'granted') localNotify('Leave warning', warnings[0]);
}

updateAuthStatus(null);
updateMenuBadge();
refreshNotificationUI();
render();
setTimeout(dailyReminders, 3000);
initializeCloudSync();
if ('serviceWorker' in navigator) {
  // If an old worker was controlling this page and the new one takes
  // over (skipWaiting + clients.claim), reload once so the fresh HTML
  // and versioned assets replace any stale cached shell.
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !sessionStorage.getItem('shiftly-sw-reloaded')) {
      sessionStorage.setItem('shiftly-sw-reloaded', '1');
      location.reload();
    }
  });
  navigator.serviceWorker.register('sw.js')
    .then(reg => reg.update())
    .catch(() => {});
}
