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

// ---------- Rendering (v2: previous Shiftly layout, iOS-first) ----------
function badge(letter, who, shift) { return `<i class="badge ${who} ${shift}" title="${label(shift)}">${letter}</i>`; }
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
  const classes = ['cell', otherMonth ? 'other' : '', bothWorking(shifts) ? 'both' : '',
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
  return `<button type="button" class="day-row ${bothWorking(shifts) ? 'both' : ''} ${key === dayKey(today()) ? 'today' : ''} ${key === dayKey(state.selected) ? 'selected' : ''}" data-date="${key}">
    <span class="when">${whenHtml}</span>${badges(shifts)}
    <span class="what">${label(shifts.intel)} / ${label(shifts.pfizer)}</span>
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

let summaryExpanded = false;
function renderHero() {
  const date = state.selected;
  const key = dayKey(date);
  const shifts = shiftsFor(date);
  const override = state.overrides[key] || {};
  const note = state.notes[key] || {};
  const start = monthStart(state.cursor);
  const daysInMonth = utcDate(start.getUTCFullYear(), start.getUTCMonth() + 2, 0).getUTCDate();
  const bothOffDays = [];
  let bothWorkCount = 0;
  for (let i = 0; i < daysInMonth; i++) {
    const d = addDays(start, i); const s = shiftsFor(d);
    if (bothOff(s)) bothOffDays.push(d);
    if (bothWorking(s)) bothWorkCount++;
  }
  let nextBothOff = null;
  for (let i = 0; i < 120 && !nextBothOff; i++) { const d = addDays(today(), i); if (bothOff(shiftsFor(d))) nextBothOff = d; }
  const statusCls = bothOff(shifts) ? 'both-off' : bothWorking(shifts) ? 'both-work' : '';
  const noteText = [note.title, note.time, note.location, note.text].filter(Boolean).join(' · ');
  const breakdown = summaryExpanded
    ? `<div class="hero-breakdown">${bothOffDays.map(d =>
        `<div class="bd-row"><span>${fmt(d, { weekday: 'short', day: 'numeric', month: 'short' })}</span><b>Both off</b></div>`).join('')
        || '<div class="bd-row"><span>No days off together this month</span><b>—</b></div>'}</div>` : '';
  $('#hero').innerHTML = `
    <div class="hero-top">
      <div>
        <p class="hero-date">${key === dayKey(today()) ? 'Today · ' : ''}${fmt(date, { weekday: 'short', day: 'numeric', month: 'short' })}</p>
        <p class="hero-meta">${fmt(date, { year: 'numeric' })}${pfizerIsProjection(date) ? ' · Pfizer is a pattern projection' : ''}</p>
      </div>
      <span class="hero-status ${statusCls}">${statusText(shifts)}</span>
    </div>
    <div class="hero-shifts">
      <button type="button" class="hero-shift ${shifts.intel}" data-edit-day aria-label="Edit ${esc(state.settings.intelName)}">
        ${badge('I', 'intel', shifts.intel)}<span><b>${esc(state.settings.intelName)}</b><span>${label(shifts.intel)}${override.intel ? ' · edited' : ''}</span></span>
      </button>
      <button type="button" class="hero-shift ${shifts.pfizer}" data-edit-day aria-label="Edit ${esc(state.settings.pfizerName)}">
        ${badge('P', 'pfizer', shifts.pfizer)}<span><b>${esc(state.settings.pfizerName)}</b><span>${label(shifts.pfizer)}${override.pfizer ? ' · edited' : ''}</span></span>
      </button>
    </div>
    ${noteText ? `<p class="hero-note"><strong>NOTE</strong>${esc(noteText)}</p>` : ''}
    <button type="button" class="hero-summary" id="heroSummary" aria-expanded="${summaryExpanded}">
      <span><b>${bothOffDays.length}</b> off together · ${bothWorkCount} both-working</span>
      <span>Next both off <b>${nextBothOff ? fmt(nextBothOff, { weekday: 'short', day: 'numeric', month: 'short' }) : '—'}</b> ${summaryExpanded ? '▾' : '▸'}</span>
    </button>${breakdown}`;
  $('#heroSummary').onclick = () => { summaryExpanded = !summaryExpanded; render(); };
  document.querySelectorAll('[data-edit-day]').forEach(el => el.onclick = () => openDaySheet(state.selected));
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
        <label>Time (optional)<input id="noteTime" type="time" value="${esc(note.time || '')}"></label>
        <label>Location<input id="noteLocation" type="text" placeholder="Optional" value="${esc(note.location || '')}"></label>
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
    const next = {};
    if (sheetDraft.intel) next.intel = sheetDraft.intel;
    if (sheetDraft.pfizer) next.pfizer = sheetDraft.pfizer;
    if (Object.keys(next).length) state.overrides[key] = next; else delete state.overrides[key];
    const title = $('#noteTitle').value.trim(), time = $('#noteTime').value,
      location = $('#noteLocation').value.trim(), text = $('#noteText').value.trim();
    if (title || time || location || text) {
      const noteData = { ...(state.notes[key] || {}), title, location, text };
      if (time) noteData.time = time; else delete noteData.time; // time is optional; omit when empty
      state.notes[key] = noteData;
    } else delete state.notes[key];
    saveCloudState();
    closeDaySheet();
    render();
  };
  $('#sheetClear').onclick = () => {
    delete state.overrides[key]; delete state.notes[key];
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
const openPanel = () => { $('#intelNameInput').value = state.settings.intelName; $('#pfizerNameInput').value = state.settings.pfizerName; $('#accountPanel').classList.remove('hidden'); $('#panelClose').focus(); };
const closePanel = () => { $('#accountPanel').classList.add('hidden'); $('#avatarBtn').focus(); };
$('#avatarBtn').onclick = openPanel;
$('#panelClose').onclick = closePanel;
$('#panelShade').onclick = closePanel;
document.addEventListener('keydown', e => { if (e.key === 'Escape') { closePanel(); closeDaySheet(); } });
$('#saveNames').onclick = () => {
  state.settings.intelName = $('#intelNameInput').value.trim() || 'Intel';
  state.settings.pfizerName = $('#pfizerNameInput').value.trim() || 'Pfizer';
  saveCloudState(); render(); closePanel();
};
$('#googleSignIn').onclick = signInWithGoogle;
$('#signOutButton').onclick = signOutUser;
updateAuthStatus(null);
render();
initializeCloudSync();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
