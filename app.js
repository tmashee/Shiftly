import { DAY, NIGHT, OFF, UNKNOWN, utcDate, parseKey, dayKey, addDays, baseShifts, bothWorking, bothOff, pfizerIsProjection } from './shifts.js?v=16';
import { diffDayChanges, makeActivityEntry, capActivity, unreadPartnerEntries, lastEditForDay,
  upcomingBothOff, upcomingClashes, clashStretches, nextClash, countdownLabel, bothWorkingStretch, shiftLabel,
  leaveBalance, bridgeOpportunities,
  leaveWarnings, bothOffEffective, bothWorkingEffective,
  normalizeHiddenPeople, togglePerson, isPersonHidden, showBothWorkingWash,
  normalizeCalendarNames, normalizeEventTime,
  shouldFallbackToRedirect, authErrorMessage, syncStatusText,
  deriveAuthPanelState, createAuthStateController } from './features.js?v=16';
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

// Shiftly — ported from the Muse Shift Calendar (dark, I/P badges, one
// colour for day shifts, one for nights, faint gold on both-working days).
// Firebase sync keeps the original Shiftly model: one shared document,
// shared/schedule, holding { settings, overrides, notes, syncMeta }.
// Anonymous auth reads; Google sign-in writes (see firestore.rules).
// Everything also works offline from localStorage when Firebase is
// unreachable or the user is signed out.

let cloudDocument;
let cloudReady = false;
let currentUserId;
let currentUserLabel = 'Anonymous device';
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
const state = {
  view: 'month',
  cursor: today(),
  selected: today(),
  // settings kept compatible with the previous Shiftly app; unknown fields
  // from the synced document are preserved, never dropped.
  settings: normalizeCalendarNames({ leaveAllowanceIntel: 25, leaveAllowancePfizer: 25, ...readStoredObject('shiftly-settings') }),
  overrides: readStoredObject('shiftly-overrides'),
  notes: readStoredObject('shiftly-notes'),
  activity: (() => { try { const a = JSON.parse(localStorage.getItem('shiftly-activity') || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } })(),
  // Who is shown on the calendar (hero-tile toggle). Personal view
  // preference: localStorage only, never written to the shared doc.
  hiddenPeople: normalizeHiddenPeople(readStoredObject('shiftly-hidden-people'))
};
let deviceId = localStorage.getItem('shiftly-device-id');
if (!deviceId) { deviceId = 'device-' + Math.random().toString(36).slice(2, 10); localStorage.setItem('shiftly-device-id', deviceId); }
const myId = () => currentUserId || deviceId;
const myLabel = () => (currentUserLabel && currentUserLabel !== 'Anonymous device') ? currentUserLabel : 'You (this device)';
const names = () => ({ intel: state.settings.intelName, pfizer: state.settings.pfizerName });

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmt = (date, options) => new Intl.DateTimeFormat('en-IE', { ...options, timeZone: 'UTC' }).format(date);
const label = t => ({ day: 'Day shift', night: 'Night shift', off: 'Off', unknown: 'Not in calendar data', leave: 'Annual leave', hospital: 'Hospital appointment', overtime: 'Overtime' })[t] || t;

function shiftsFor(date) {
  const base = baseShifts(date);
  const override = state.overrides[dayKey(date)] || {};
  return { intel: override.intel || base.intel, pfizer: override.pfizer || base.pfizer };
}
function persistLocal() {
  localStorage.setItem('shiftly-settings', JSON.stringify(state.settings));
  localStorage.setItem('shiftly-overrides', JSON.stringify(state.overrides));
  localStorage.setItem('shiftly-notes', JSON.stringify(state.notes));
  localStorage.setItem('shiftly-activity', JSON.stringify(state.activity));
}
function recordActivity(lines, dk) {
  if (!lines.length) return;
  const at = new Date().toISOString();
  const entries = lines.map(text => makeActivityEntry({ at, byId: myId(), byLabel: myLabel(), text, dateKey: dk }));
  state.activity = capActivity([...entries, ...state.activity]);
  updateBell();
}
function seenAt() { return localStorage.getItem('shiftly-activity-seen-at'); }
function updateBell() {
  const n = unreadPartnerEntries(state.activity, myId(), seenAt()).length;
  const badge = $('#bellBadge');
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
  // Signed out (or sync not ready): on-device only, nothing to upload.
  if (!syncState.signedIn || !cloudReady || !cloudDocument) { renderSyncStatus(); return; }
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
    updateBell();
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
  currentUserId = user?.uid || null;
  currentUserLabel = panel.signedIn ? panel.identity : 'Anonymous device';
  syncState.signedIn = panel.signedIn;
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
let authBootstrapReady = false;
let anonymousBootstrapInFlight = false;
let stopAuthStateListener;
async function bootstrapAnonymous() {
  if (!authBootstrapReady || !fb || !firebaseAuth || firebaseAuth.currentUser || anonymousBootstrapInFlight) return;
  anonymousBootstrapInFlight = true;
  try {
    await fb.signInAnonymously(firebaseAuth);
  } catch (error) {
    pendingAuthMessage = 'Cloud sync unavailable — anonymous sign-in is not enabled in Firebase Auth > Sign-in method. Changes stay on this device.';
    renderAuthPanel(deriveAuthPanelState(firebaseAuth.currentUser), firebaseAuth.currentUser);
    console.error('Anonymous sign-in failed.', error);
  } finally {
    anonymousBootstrapInFlight = false;
  }
}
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
  onSignedIn: () => saveCloudState(),
  onSignedOut: () => { bootstrapAnonymous(); }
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
    // fallback when popups are blocked/unsupported). Anonymous
    // bootstrap waits until this settles so it cannot race it.
    let redirectError = null;
    try {
      const redirectResult = await fb.getRedirectResult(firebaseAuth);
      if (redirectResult?.user) authController.handle(redirectResult.user);
    } catch (error) {
      redirectError = error;
    }
    authBootstrapReady = true;
    if (redirectError) showAuthError(redirectError);
    if (firebaseAuth.currentUser) authController.handle(firebaseAuth.currentUser);
    else await bootstrapAnonymous();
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
    // -> sign-in again) that could hang. The anonymous session is
    // simply replaced by the Google session.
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
  // listener stops, anonymous session bootstraps for reads.
  await fb.signOut(firebaseAuth);
}

// ---------- Rendering (v2: previous Shiftly layout, iOS-first) ----------
function badge(letter, who, shift) {
  const hidden = isPersonHidden(state.hiddenPeople, who);
  return `<i class="badge ${who} ${shift}${hidden ? ' person-hidden' : ''}" title="${label(shift)}${hidden ? ' (hidden)' : ''}">${letter}</i>`;
}
// Intel and Pfizer always side by side in one row, never stacked.
function badges(shifts) { return `<span class="badges">${badge('I', 'intel', shifts.intel)}${badge('P', 'pfizer', shifts.pfizer)}</span>`; }
function monthStart(date) { return utcDate(date.getUTCFullYear(), date.getUTCMonth() + 1, 1); }
function weekStart(date) { return addDays(date, -((date.getUTCDay() + 6) % 7)); }
function statusText(shifts) {
  return bothWorking(shifts) ? 'Both working' : bothOff(shifts) ? 'Both off' : 'One working, one off';
}

function cellHtml(date, otherMonth) {
  const key = dayKey(date);
  const shifts = shiftsFor(date);
  const classes = ['cell', otherMonth ? 'other' : '', showBothWorkingWash(shifts, state.hiddenPeople) ? 'both' : '',
    key === dayKey(today()) ? 'today' : '', key === dayKey(state.selected) ? 'selected' : ''].join(' ');
  return `<button type="button" class="${classes}" data-date="${key}"
    aria-label="${fmt(date, { weekday: 'long', day: 'numeric', month: 'long' })}: Intel ${label(shifts.intel)}, Pfizer ${label(shifts.pfizer)}">
    <span class="num">${date.getUTCDate()}</span>${badges(shifts)}${state.notes[key] ? '<span class="note-dot"></span>' : ''}</button>`;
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
  const tag = bothWorking(shifts) ? '<span class="tag">Both working</span>'
    : bothOff(shifts) ? '<span class="tag off-tag">Both off</span>' : '';
  return `<button type="button" class="day-row ${showBothWorkingWash(shifts, state.hiddenPeople) ? 'both' : ''} ${key === dayKey(today()) ? 'today' : ''} ${key === dayKey(state.selected) ? 'selected' : ''}" data-date="${key}">
    <span class="when">${whenHtml}</span>${badges(shifts)}
    <span class="what"><span class="${isPersonHidden(state.hiddenPeople, 'intel') ? 'person-hidden' : ''}">${label(shifts.intel)}</span> / <span class="${isPersonHidden(state.hiddenPeople, 'pfizer') ? 'person-hidden' : ''}">${label(shifts.pfizer)}</span></span>
    ${state.notes[key] ? '<span class="note-dot"></span>' : ''}${tag}</button>`;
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
  const statusCls = bothOff(shifts) ? 'both-off' : bothWorking(shifts) ? 'both-work' : '';
  const noteText = [note.title, note.time, note.location, note.text].filter(Boolean).join(' · ');
  $('#hero').innerHTML = `
    <div class="hero-top">
      <div>
        <p class="hero-date">${key === dayKey(today()) ? 'Today · ' : ''}${fmt(date, { weekday: 'short', day: 'numeric', month: 'short' })}</p>
        <p class="hero-meta">${fmt(date, { year: 'numeric' })}${pfizerIsProjection(date) ? ' · Pfizer is a pattern projection' : ''}</p>
      </div>
      <span class="hero-status ${statusCls}">${statusText(shifts)}</span>
    </div>
    <div class="hero-shifts">
      ${[['intel', 'I'], ['pfizer', 'P']].map(([who, letter]) => {
        const hidden = isPersonHidden(state.hiddenPeople, who);
        return `<button type="button" class="hero-shift ${shifts[who]}${hidden ? ' is-person-hidden' : ''}" data-toggle-person="${who}"
        aria-pressed="${!hidden}" aria-label="${hidden ? 'Show' : 'Hide'} ${esc(state.settings[who + 'Name'])} shifts on the calendar">
        ${badge(letter, who, shifts[who])}<span class="hero-shift-text"><b>${esc(state.settings[who + 'Name'])}</b><span>${hidden ? 'Hidden — tap to show' : `${label(shifts[who])}${override[who] ? ' · edited' : ''}`}</span></span><span class="hero-eye" aria-hidden="true">${hidden ? EYE_OFF_SVG : EYE_SVG}</span>
      </button>`;
      }).join('')}
    </div>
    ${noteText ? `<p class="hero-note"><strong>NOTE</strong>${esc(noteText)}</p>` : ''}
    <button type="button" class="hero-summary" id="heroSummary" aria-haspopup="dialog" aria-label="Upcoming clash days and days off together">
      <span><b>${bothWorkCount}</b> clash day${bothWorkCount === 1 ? '' : 's'}</span>
      <span>${clashWhen} ▸</span>
    </button>`;
  $('#heroSummary').onclick = openUpcoming;
  // Tapping Intel/Pfizer shows/hides that person; tapping a date edits.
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
  $('#upcomingBody').innerHTML = `
    <p class="bd-head">Clash days — both working</p>
    ${stretchWarn ? `<p class="bd-warn">⚠ Both working ${stretchWarn.length} days in a row, ${fmt(stretchWarn.start, { weekday: 'short', day: 'numeric', month: 'short' })} – ${fmt(stretchWarn.end, { weekday: 'short', day: 'numeric', month: 'short' })}.</p>` : ''}
    ${clashes.length ? clashes.map(clashRow).join('') : '<p class="sheet-status">No clash days in the next year.</p>'}
    <p class="bd-head">Days off together</p>
    ${offs.length ? offs.map(offRow).join('') : '<p class="sheet-status">None found in the next year.</p>'}
    <div class="bd-actions">
      <button type="button" id="openPlanner">Leave planner</button>
      <button type="button" id="openActivity2">Activity</button>
    </div>`;
  openSheet('#upcomingSheet');
  document.querySelectorAll('[data-upcoming-date]').forEach(el => el.onclick = () => {
    closeSheets2();
    state.selected = parseKey(el.dataset.upcomingDate);
    state.cursor = state.selected;
    render();
    openDaySheet(state.selected);
  });
  $('#openPlanner').onclick = () => { closeSheets2(); openPlanner(); };
  $('#openActivity2').onclick = () => { closeSheets2(); openActivity(); };
}

// ---------- Day sheet (tap a date, or the + button) ----------
let sheetDraft = null;
function segHtml(who, current) {
  const main = [['', 'Pattern'], [DAY, 'Day'], [NIGHT, 'Night'], [OFF, 'Off']];
  const more = [['leave', 'Leave'], ['hospital', 'Hospital'], ['overtime', 'Overtime']];
  const btn = ([v, t]) => `<button type="button" data-seg="${who}" data-value="${v}"
    class="${(current || '') === v ? `selected ${v}` : ''}" aria-pressed="${(current || '') === v}">${t}</button>`;
  return `<div class="seg">${main.map(btn).join('')}</div><div class="seg-more">${more.map(btn).join('')}</div>`;
}
function openDaySheet(date, focusNote = false) {
  const key = dayKey(date);
  const shifts = shiftsFor(date);
  const override = state.overrides[key] || {};
  const note = state.notes[key] || {};
  sheetDraft = { key, intel: override.intel || '', pfizer: override.pfizer || '' };
  $('#sheetOverline').textContent = focusNote ? 'ADD EVENT / NOTE' : 'EDIT DAY';
  $('#sheetTitle').textContent = fmt(date, { weekday: 'long', day: 'numeric', month: 'long' });
  $('#sheetBody').innerHTML = `
    <p class="sheet-status">${statusText(shifts)}${pfizerIsProjection(date) ? ' · Pfizer date is a pattern projection' : ''}</p>
    ${(() => { const e = lastEditForDay(state.activity, key); return e ? `<p class="sheet-edited">Last edited by ${esc(e.byId === myId() ? 'You' : e.byLabel)} · ${new Date(e.at).toLocaleString('en-IE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>` : ''; })()}
    <div class="sheet-row">
      <div class="sheet-row-head">${badge('I', 'intel', shifts.intel)}<b>${esc(state.settings.intelName)}</b><span>${label(shifts.intel)}</span></div>
      ${segHtml('intel', sheetDraft.intel)}
    </div>
    <div class="sheet-row">
      <div class="sheet-row-head">${badge('P', 'pfizer', shifts.pfizer)}<b>${esc(state.settings.pfizerName)}</b><span>${label(shifts.pfizer)}</span></div>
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
    sheetDraft[b.dataset.seg] = b.dataset.value;
    document.querySelectorAll(`[data-seg="${b.dataset.seg}"]`).forEach(x => {
      const on = x === b;
      x.className = on ? `selected ${x.dataset.value}` : '';
      x.setAttribute('aria-pressed', on);
    });
  });
  $('#sheetSave').onclick = () => {
    const beforeShifts = shiftsFor(date);
    const noteBefore = state.notes[key] ? { ...state.notes[key] } : null;
    const next = {};
    if (sheetDraft.intel) next.intel = sheetDraft.intel;
    if (sheetDraft.pfizer) next.pfizer = sheetDraft.pfizer;
    if (Object.keys(next).length) state.overrides[key] = next; else delete state.overrides[key];
    const title = $('#noteTitle').value.trim(), time = normalizeEventTime($('#noteTime').value),
      location = $('#noteLocation').value.trim(), text = $('#noteText').value.trim();
    if (title || time || location || text) {
      const noteData = { ...(state.notes[key] || {}), title, location, text };
      if (time) noteData.time = time; else delete noteData.time; // time is optional; omit when empty
      state.notes[key] = noteData;
    } else delete state.notes[key];
    recordActivity(diffDayChanges({
      dateLabel: fmt(date, { weekday: 'short', day: 'numeric', month: 'short' }), names: names(),
      before: beforeShifts, after: shiftsFor(date),
      noteBefore, noteAfter: state.notes[key] || null
    }), key);
    saveCloudState();
    closeDaySheet();
    render();
  };
  $('#sheetClear').onclick = () => {
    const had = state.overrides[key] || state.notes[key];
    delete state.overrides[key]; delete state.notes[key];
    if (had) recordActivity(diffDayChanges({
      dateLabel: fmt(date, { weekday: 'short', day: 'numeric', month: 'short' }), names: names(),
      before: {}, after: {}, reset: true
    }), key);
    saveCloudState(); closeDaySheet(); render();
  };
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

function render() {
  $('#legendIntel').classList.toggle('person-hidden', isPersonHidden(state.hiddenPeople, 'intel'));
  $('#legendPfizer').classList.toggle('person-hidden', isPersonHidden(state.hiddenPeople, 'pfizer'));
  document.querySelectorAll('nav[aria-label="Main"] .nav').forEach(b => b.classList.toggle('active', b.dataset.view === state.view));
  const start = monthStart(state.cursor);
  $('#monthHeading').textContent = state.view === 'week'
    ? `${fmt(weekStart(state.cursor), { day: 'numeric', month: 'short' })} – ${fmt(addDays(weekStart(state.cursor), 6), { day: 'numeric', month: 'short' })}`
    : fmt(state.view === 'day' ? state.selected : start, { month: 'long', year: 'numeric' });
  renderHero();
  $('#calendar').innerHTML = state.view === 'month' ? renderMonth()
    : state.view === 'week' ? renderWeek()
    : state.view === 'schedule' ? renderSchedule() : renderDayView();
  document.querySelectorAll('[data-date]').forEach(el => el.onclick = () => {
    state.selected = parseKey(el.dataset.date);
    state.cursor = state.selected;
    render();
    openDaySheet(state.selected);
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
$('#monthHeading').onclick = () => { state.cursor = today(); state.selected = today(); render(); };
$('#fabAdd').onclick = () => openDaySheet(state.selected, true);
$('#sheetClose').onclick = closeDaySheet;
$('#sheetScrim').onclick = closeDaySheet;
document.querySelectorAll('nav[aria-label="Main"] .nav').forEach(b => b.onclick = () => { state.view = b.dataset.view; render(); });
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
const openPanel = () => { $('#intelNameInput').value = state.settings.intelName; $('#pfizerNameInput').value = state.settings.pfizerName; $('#leaveIntelInput').value = state.settings.leaveAllowanceIntel ?? 25; $('#leavePfizerInput').value = state.settings.leaveAllowancePfizer ?? 25; refreshNotificationUI(); $('#accountPanel').classList.remove('hidden'); $('#panelClose').focus(); };
const closePanel = () => { $('#accountPanel').classList.add('hidden'); $('#avatarBtn').focus(); };
$('#avatarBtn').onclick = openPanel;
$('#panelClose').onclick = closePanel;
$('#panelShade').onclick = closePanel;
document.addEventListener('keydown', e => { if (e.key === 'Escape') { closePanel(); closeDaySheet(); closeSheets2(); } });
$('#saveNames').onclick = () => {
  state.settings = normalizeCalendarNames({ ...state.settings,
    intelName: $('#intelNameInput').value, pfizerName: $('#pfizerNameInput').value });
  const li = parseInt($('#leaveIntelInput').value, 10), lp = parseInt($('#leavePfizerInput').value, 10);
  if (Number.isFinite(li) && li >= 0) state.settings.leaveAllowanceIntel = li;
  if (Number.isFinite(lp) && lp >= 0) state.settings.leaveAllowancePfizer = lp;
  saveCloudState(); render(); closePanel();
};
$('#googleSignIn').onclick = signInWithGoogle;
$('#signOutButton').onclick = signOutUser;
// ---------- Activity feed ----------
function openSheet(id) { $('#sheetScrim2').classList.remove('is-hidden'); $(id).classList.remove('is-hidden'); document.body.style.overflow = 'hidden'; }
function closeSheets2() { $('#sheetScrim2').classList.add('is-hidden'); $('#activitySheet').classList.add('is-hidden'); $('#plannerSheet').classList.add('is-hidden'); $('#upcomingSheet').classList.add('is-hidden'); document.body.style.overflow = ''; }
// Swipe down on a sheet's grab handle to dismiss it.
document.querySelectorAll('.day-sheet .sheet-handle').forEach(handle => {
  let startY = null;
  handle.addEventListener('touchstart', e => { startY = e.changedTouches[0].clientY; }, { passive: true });
  handle.addEventListener('touchend', e => {
    if (startY !== null && e.changedTouches[0].clientY - startY > 56) { closeDaySheet(); closeSheets2(); }
    startY = null;
  }, { passive: true });
});
function openActivity() {
  const seen = seenAt();
  $('#activityBody').innerHTML = state.activity.length ? state.activity.map(e => {
    const mine = e.byId === myId();
    const fresh = !mine && (!seen || Date.parse(e.at) > Date.parse(seen));
    return `<div class="activity-row ${fresh ? 'is-fresh' : ''}">
      <span class="activity-avatar">${esc((mine ? 'You' : e.byLabel).trim()[0].toUpperCase())}</span>
      <div><p>${esc(e.text)}</p><small>${esc(mine ? 'You' : e.byLabel)} · ${new Date(e.at).toLocaleString('en-IE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}${fresh ? ' · new' : ''}</small></div>
    </div>`;
  }).join('') : '<p class="sheet-status">No changes yet. Edits you and your partner make will show here.</p>';
  openSheet('#activitySheet');
  localStorage.setItem('shiftly-activity-seen-at', new Date().toISOString());
  updateBell();
}
$('#bellBtn').onclick = openActivity;
$('#activityClose').onclick = closeSheets2;
$('#sheetScrim2').onclick = closeSheets2;

// ---------- Leave planner ----------
function balances() {
  const year = today().getUTCFullYear();
  return {
    intel: leaveBalance(state.settings.leaveAllowanceIntel, state.overrides, 'intel', year),
    pfizer: leaveBalance(state.settings.leaveAllowancePfizer, state.overrides, 'pfizer', year)
  };
}
function openPlanner() {
  const b = balances();
  const year = today().getUTCFullYear();
  const bridges = bridgeOpportunities(shiftsFor, today(), { months: 6, maxLeave: 3, top: 5 });
  const warnings = leaveWarnings({ overrides: state.overrides, balances: b, names: names(), baseShiftsFn: k => baseShifts(parseKey(k)) });
  const balRow = (who, letter) => `<div class="planner-bal">
      ${badge(letter, who, 'leave')}<div><b>${esc(names()[who])}</b><small>${b[who].used} used of ${b[who].allowance} in ${year}</small></div>
      <strong class="${b[who].remaining < 0 ? 'negative' : ''}">${b[who].remaining} left</strong></div>`;
  $('#plannerBody').innerHTML = `
    ${balRow('intel', 'I')}${balRow('pfizer', 'P')}
    <p class="bd-head">Best bridge days — next 6 months</p>
    ${bridges.map(x => `<div class="bridge-row">
        <div><b>${fmt(x.start, { weekday: 'short', day: 'numeric', month: 'short' })} – ${fmt(x.end, { weekday: 'short', day: 'numeric', month: 'short' })}</b>
        <small>${x.leaveBy.intel ? `${esc(names().intel)} ${x.leaveBy.intel} leave` : ''}${x.leaveBy.intel && x.leaveBy.pfizer ? ' · ' : ''}${x.leaveBy.pfizer ? `${esc(names().pfizer)} ${x.leaveBy.pfizer} leave` : ''}</small></div>
        <span class="bridge-score">${x.days} days off<br><small>for ${x.leaveDays} leave</small></span>
      </div>`).join('') || '<p class="sheet-status">No bridge opportunities found.</p>'}
    ${warnings.length ? `<p class="bd-head">Warnings</p>${warnings.map(w => `<p class="bd-warn">⚠ ${esc(w)}</p>`).join('')}` : ''}
    <p class="sheet-status">Allowances are editable in the account panel. Marking Annual leave on a day deducts from that person's balance.</p>`;
  openSheet('#plannerSheet');
}
$('#plannerClose').onclick = closeSheets2;
$('#upcomingClose').onclick = closeSheets2;
$('#openPlannerPanel').onclick = () => { closePanel(); openPlanner(); };
$('#openActivityPanel').onclick = () => { closePanel(); openActivity(); };

// ---------- Notifications ----------
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.remove('is-hidden');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.add('is-hidden'), 5000);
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
  if (!FCM_VAPID_KEY || !fb || !firebaseAuth?.currentUser) return;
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
  const warnings = leaveWarnings({ overrides: state.overrides, balances: b, names: names(), baseShiftsFn: k => baseShifts(parseKey(k)) });
  if (warnings.length && 'Notification' in window && Notification.permission === 'granted') localNotify('Leave warning', warnings[0]);
}

updateAuthStatus(null);
updateBell();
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
