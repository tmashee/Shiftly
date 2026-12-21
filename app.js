import { DAY, NIGHT, OFF, UNKNOWN, utcDate, parseKey, dayKey, addDays, baseShifts, bothWorking, bothOff, pfizerIsProjection } from './shifts.js';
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
  settings: { intelName: 'Intel', pfizerName: 'Pfizer', ...readStoredObject('shiftly-settings') },
  overrides: readStoredObject('shiftly-overrides'),
  notes: readStoredObject('shiftly-notes')
};
if (!state.settings.intelName || state.settings.intelName === 'Int') state.settings.intelName = 'Intel';
if (!state.settings.pfizerName || state.settings.pfizerName === 'Pfi') state.settings.pfizerName = 'Pfizer';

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
}

// ---------- Firebase sync (same shared/schedule document as before) ----------
function setSyncStatus(text, cls = '') {
  $('#syncStatus').textContent = text;
  const dotCls = cls === 'synced' ? 'is-synced' : cls === 'saving' ? 'is-syncing' : cls === 'offline' ? 'is-blocked' : '';
  for (const id of ['#avatarSyncDot', '#panelSyncDot']) $(id).className = `sync-dot ${id === '#avatarSyncDot' ? 'avatar-sync-dot ' : ''}${dotCls}`;
}
function saveCloudState() {
  persistLocal();
  if (!cloudReady || !cloudDocument) return;
  setSyncStatus('Saving', 'saving');
  const updatedAt = new Date().toISOString();
  lastLocalUpdateAt = Date.parse(updatedAt);
  const payload = { settings: state.settings, overrides: state.overrides, notes: state.notes, syncMeta: { updatedAt, updatedBy: currentUserId || 'unknown', updatedByLabel: currentUserLabel } };
  cloudWriteQueue = cloudWriteQueue.then(() => fb.setDoc(cloudDocument, payload))
    .then(() => setSyncStatus('Synced', 'synced'))
    .catch(error => {
      setSyncStatus(error.code === 'permission-denied' ? 'Sign in to sync' : 'Offline', 'offline');
      if (error.code === 'permission-denied') $('#authStatus').textContent = 'Google sign-in is required to save changes. Changes are kept on this device.';
      console.error('Unable to sync Shiftly data.', error);
    });
}
function applyCloudData(data) {
  const remoteAt = data.syncMeta ? Date.parse(data.syncMeta.updatedAt) : 0;
  if (remoteAt && remoteAt < lastLocalUpdateAt) return;
  if (data.settings && typeof data.settings === 'object') state.settings = { ...state.settings, ...data.settings };
  if (data.overrides && typeof data.overrides === 'object') state.overrides = data.overrides;
  if (data.notes && typeof data.notes === 'object') state.notes = data.notes;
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
    setSyncStatus('Synced', 'synced');
    if (snapshot.exists()) applyCloudData(snapshot.data());
    else if (firebaseAuth.currentUser?.isAnonymous) setSyncStatus('Sign in to sync', 'offline');
    else saveCloudState();
  }, error => {
    cloudReady = false;
    setSyncStatus(error.code === 'permission-denied' ? 'Sign in to sync' : 'Offline', 'offline');
    console.error('Unable to listen for Shiftly updates.', error);
  });
}
const PERSON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5"/></svg>';
function updateAuthStatus(user) {
  const anonymous = !user || user.isAnonymous;
  const identity = user?.displayName || user?.email || 'Google account';
  const initial = (identity.trim()[0] || 'G').toUpperCase();
  for (const id of ['#headerAvatar', '#panelAvatar']) {
    const el = $(id);
    el.classList.toggle('is-signed-out', anonymous);
    el.innerHTML = anonymous ? PERSON_SVG : esc(initial);
  }
  $('#panelName').textContent = anonymous ? 'Not signed in' : identity;
  $('#panelEmail').textContent = anonymous ? 'Sign in to sync changes' : (user.email || 'Google account');
  $('#authStatus').textContent = anonymous ? 'Viewing the shared calendar anonymously. Sign in with Google to save changes.' : `Signed in as ${identity}. Changes sync to the shared calendar.`;
  $('#googleSignIn').classList.toggle('is-hidden', !anonymous);
  $('#signOutButton').classList.toggle('is-hidden', anonymous);
}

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
    await firebaseAuth.authStateReady();
    const credential = firebaseAuth.currentUser ? { user: firebaseAuth.currentUser } : await fb.signInAnonymously(firebaseAuth);
    currentUserId = credential.user.uid;
    currentUserLabel = credential.user.displayName || credential.user.email || 'Anonymous device';
    updateAuthStatus(credential.user);
    cloudDocument = fb.doc(firestore, 'shared', 'schedule');
    listenForCloudState();
  } catch (error) {
    setSyncStatus('Offline', 'offline');
    $('#authStatus').textContent = 'Cloud sync unavailable — working offline on this device.';
    console.error('Shiftly cloud sync is unavailable.', error);
  }
}
async function signInWithGoogle() {
  if (!fb) { alert('Cloud sync is still loading or unavailable offline.'); return; }
  try {
    const user = firebaseAuth.currentUser;
    const result = user?.isAnonymous ? await fb.linkWithPopup(user, new fb.GoogleAuthProvider()) : await fb.signInWithPopup(firebaseAuth, new fb.GoogleAuthProvider());
    currentUserId = result.user.uid;
    currentUserLabel = result.user.displayName || result.user.email || 'Google account';
    updateAuthStatus(result.user);
    if (!cloudDocument) cloudDocument = fb.doc(firestore, 'shared', 'schedule');
    cloudReady = true;
    listenForCloudState();
    saveCloudState();
  } catch (error) {
    if (error.code === 'auth/credential-already-in-use' || error.code === 'auth/provider-already-linked') {
      try {
        const result = await fb.signInWithPopup(firebaseAuth, new fb.GoogleAuthProvider());
        currentUserId = result.user.uid;
        currentUserLabel = result.user.displayName || result.user.email || 'Google account';
        updateAuthStatus(result.user);
        if (!cloudDocument) cloudDocument = fb.doc(firestore, 'shared', 'schedule');
        cloudReady = true;
        listenForCloudState();
        return;
      } catch (e) { console.error('Unable to sign in with Google.', e); }
    }
    alert(error.code === 'auth/popup-closed-by-user' ? 'Google sign-in was cancelled.' : 'Google sign-in was unavailable. Enable Google in Firebase Authentication and check authorized domains.');
  }
}

async function signOutUser() {
  await fb.signOut(firebaseAuth);
  currentUserId = null; currentUserLabel = 'Anonymous device'; cloudReady = false;
  if (stopCloudListener) stopCloudListener();
  updateAuthStatus({ isAnonymous: true });
  setSyncStatus('Loading', 'saving');
  const credential = await fb.signInAnonymously(firebaseAuth);
  currentUserId = credential.user.uid;
  cloudDocument = fb.doc(firestore, 'shared', 'schedule');
  listenForCloudState();
}

// ---------- Rendering ----------
function badge(letter, shift) { return `<i class="badge ${shift}" title="${label(shift)}">${letter}</i>`; }
function badges(shifts) { return `<span class="badges">${badge('I', shifts.intel)}${badge('P', shifts.pfizer)}</span>`; }
function cellHtml(date, otherMonth) {
  const key = dayKey(date);
  const shifts = shiftsFor(date);
  const note = state.notes[key];
  const classes = ['cell', otherMonth ? 'other' : '', bothWorking(shifts) ? 'both' : '', key === dayKey(today()) ? 'today' : '', key === dayKey(state.selected) ? 'selected' : ''].join(' ');
  return `<button type="button" class="${classes}" data-date="${key}" aria-label="${fmt(date, { weekday: 'long', day: 'numeric', month: 'long' })}: Intel ${label(shifts.intel)}, Pfizer ${label(shifts.pfizer)}">
    <span class="num">${date.getUTCDate()}</span>${badges(shifts)}${note ? '<span class="note-dot">● note</span>' : ''}</button>`;
}
function monthStart(date) { return utcDate(date.getUTCFullYear(), date.getUTCMonth() + 1, 1); }
function renderMonth() {
  const start = monthStart(state.cursor);
  const lead = (start.getUTCDay() + 6) % 7; // Monday first
  const first = addDays(start, -lead);
  let html = '<div class="weekday-row">' + ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => `<span>${d}</span>`).join('') + '</div><div class="month-grid">';
  for (let i = 0; i < 42; i++) {
    const date = addDays(first, i);
    html += cellHtml(date, date.getUTCMonth() !== start.getUTCMonth());
  }
  return html + '</div>';
}
function weekStart(date) { return addDays(date, -((date.getUTCDay() + 6) % 7)); }
function renderWeek() {
  const start = weekStart(state.cursor);
  let html = '<div class="week-grid">';
  for (let i = 0; i < 7; i++) {
    const date = addDays(start, i);
    const shifts = shiftsFor(date);
    html += `<button type="button" class="cell ${bothWorking(shifts) ? 'both' : ''} ${dayKey(date) === dayKey(today()) ? 'today' : ''} ${dayKey(date) === dayKey(state.selected) ? 'selected' : ''}" data-date="${dayKey(date)}">
      <span class="num">${fmt(date, { weekday: 'short' })} ${date.getUTCDate()}</span>
      <span class="shift-line">${badge('I', shifts.intel)} ${esc(state.settings.intelName)} · ${label(shifts.intel)}</span>
      <span class="shift-line">${badge('P', shifts.pfizer)} ${esc(state.settings.pfizerName)} · ${label(shifts.pfizer)}</span>
    </button>`;
  }
  return html + '</div>';
}
function renderSchedule() {
  let html = '<div class="schedule">';
  for (let i = 0; i < 60; i++) {
    const date = addDays(state.cursor, i);
    const shifts = shiftsFor(date);
    const tags = [bothWorking(shifts) ? '<span class="tag">Both working</span>' : '', bothOff(shifts) ? '<span class="tag">Both off</span>' : ''].join('');
    html += `<button type="button" class="sched-row ${bothWorking(shifts) ? 'both' : ''}" data-date="${dayKey(date)}">
      <span class="when"><b>${fmt(date, { weekday: 'short', day: 'numeric', month: 'short' })}</b><span>${dayKey(date) === dayKey(today()) ? 'Today' : fmt(date, { year: 'numeric' })}</span></span>
      ${badges(shifts)}<span>${label(shifts.intel)} / ${label(shifts.pfizer)}</span>${tags}</button>`;
  }
  return html + '</div>';
}
function renderDayPanel() {
  const date = state.selected;
  const key = dayKey(date);
  const shifts = shiftsFor(date);
  const base = baseShifts(date);
  const override = state.overrides[key] || {};
  const note = state.notes[key] || {};
  const options = current => ['', DAY, NIGHT, OFF, 'leave', 'hospital', 'overtime'].map(v =>
    `<option value="${v}" ${v === (current || '') ? 'selected' : ''}>${v === '' ? 'Use pattern' : label(v)}</option>`).join('');
  $('#dayPanel').innerHTML = `
    <h2>${fmt(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</h2>
    <p class="sub">${bothWorking(shifts) ? 'Both working' : bothOff(shifts) ? 'Both off' : 'One working, one off'}${pfizerIsProjection(date) ? ' · Pfizer date is a pattern projection' : ''}</p>
    <div class="rows">
      <span class="shift-line">${badge('I', shifts.intel)} ${esc(state.settings.intelName)} — ${label(shifts.intel)}${override.intel ? ' (edited)' : ''}</span>
      <span class="shift-line">${badge('P', shifts.pfizer)} ${esc(state.settings.pfizerName)} — ${label(shifts.pfizer)}${override.pfizer ? ' (edited)' : ''}</span>
      ${note.title || note.text ? `<span class="shift-line">● ${esc(note.title || '')} ${esc(note.text || '')}</span>` : ''}
    </div>
    <form class="editor" id="dayEditor">
      <div class="cols">
        <label>${esc(state.settings.intelName)} override<select name="intel">${options(override.intel)}</select></label>
        <label>${esc(state.settings.pfizerName)} override<select name="pfizer">${options(override.pfizer)}</select></label>
      </div>
      <label>Note title<input name="title" value="${esc(note.title || '')}" placeholder="e.g. Annual leave"></label>
      <label>Note<textarea name="text" rows="2" placeholder="Optional details">${esc(note.text || '')}</textarea></label>
      <div><button type="submit">Save day</button> <button type="button" id="clearDay">Clear edits</button></div>
    </form>`;
  $('#dayEditor').onsubmit = event => {
    event.preventDefault();
    const data = new FormData(event.target);
    const next = {};
    if (data.get('intel')) next.intel = data.get('intel');
    if (data.get('pfizer')) next.pfizer = data.get('pfizer');
    if (Object.keys(next).length) state.overrides[key] = next; else delete state.overrides[key];
    const title = String(data.get('title') || '').trim();
    const text = String(data.get('text') || '').trim();
    if (title || text) state.notes[key] = { ...(state.notes[key] || {}), title, text }; else delete state.notes[key];
    saveCloudState();
    render();
  };
  $('#clearDay').onclick = () => { delete state.overrides[key]; delete state.notes[key]; saveCloudState(); render(); };
}

let summaryExpanded = false;
function renderSummary(start) {
  const daysInMonth = utcDate(start.getUTCFullYear(), start.getUTCMonth() + 2, 0).getUTCDate();
  const bothOffDays = [], bothWorkDays = [];
  for (let i = 0; i < daysInMonth; i++) {
    const date = addDays(start, i); const s = shiftsFor(date);
    if (bothOff(s)) bothOffDays.push(date);
    if (bothWorking(s)) bothWorkDays.push(date);
  }
  let nextBothOff = null;
  for (let i = 0; i < 120 && !nextBothOff; i++) { const date = addDays(today(), i); if (bothOff(shiftsFor(date))) nextBothOff = date; }
  const monthName = fmt(start, { month: 'long' });
  const rows = bothOffDays.map(d => `<div class="bd-row"><span>${fmt(d, { weekday: 'short', day: 'numeric', month: 'short' })}</span><b>Both off</b></div>`).join('')
    || '<div class="bd-row"><span>No days off together</span><b>—</b></div>';
  $('#summaryCards').innerHTML = `
    <button type="button" class="summary-card" id="summaryCard" aria-expanded="${summaryExpanded}">
      <small>DAYS OFF TOGETHER · ${monthName.toUpperCase()}</small>
      <b>${bothOffDays.length}</b>
      <span>${bothWorkDays.length} both-working · next both off ${nextBothOff ? fmt(nextBothOff, { weekday: 'short', day: 'numeric', month: 'short' }) : '—'} · tap for breakdown</span>
      ${summaryExpanded ? `<span class="summary-breakdown">${rows}</span>` : ''}
    </button>`;
  $('#summaryCard').onclick = () => { summaryExpanded = !summaryExpanded; render(); };
}

function render() {
  document.querySelectorAll('nav[aria-label="Main"] .nav').forEach(b => b.classList.toggle('active', b.dataset.view === state.view));
  const start = monthStart(state.cursor);
  $('#rangeLabel').textContent = state.view === 'week'
    ? `${fmt(weekStart(state.cursor), { day: 'numeric', month: 'short' })} – ${fmt(addDays(weekStart(state.cursor), 6), { day: 'numeric', month: 'short', year: 'numeric' })}`
    : fmt(state.view === 'day' ? state.selected : start, { month: 'long', year: 'numeric' });
  renderSummary(start);
  $('#calendar').innerHTML = state.view === 'month' ? renderMonth()
    : state.view === 'week' ? renderWeek()
    : state.view === 'schedule' ? renderSchedule() : '';
  document.querySelectorAll('[data-date]').forEach(el => el.onclick = () => {
    state.selected = parseKey(el.dataset.date);
    state.cursor = state.selected;
    render();
  });
  renderDayPanel();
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
$('#todayBtn').onclick = () => { state.cursor = today(); state.selected = today(); render(); };
document.querySelectorAll('nav[aria-label="Main"] .nav').forEach(b => b.onclick = () => { state.view = b.dataset.view; render(); });
const openPanel = () => { $('#intelNameInput').value = state.settings.intelName; $('#pfizerNameInput').value = state.settings.pfizerName; $('#accountPanel').classList.remove('hidden'); $('#panelClose').focus(); };
const closePanel = () => { $('#accountPanel').classList.add('hidden'); $('#avatarBtn').focus(); };
$('#avatarBtn').onclick = openPanel;
$('#panelClose').onclick = closePanel;
$('#panelShade').onclick = closePanel;
document.addEventListener('keydown', e => { if (e.key === 'Escape') closePanel(); });
$('#saveNames').onclick = () => {
  state.settings.intelName = $('#intelNameInput').value.trim() || 'Intel';
  state.settings.pfizerName = $('#pfizerNameInput').value.trim() || 'Pfizer';
  saveCloudState(); render(); closePanel();
};
$('#googleSignIn').onclick = signInWithGoogle;
$('#signOutButton').onclick = signOutUser;
render();
initializeCloudSync();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
