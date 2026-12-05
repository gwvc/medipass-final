'use strict';
/* MediPass cloud accounts: Auth0 sign-in + the MediPass database.
   Turned on automatically when the server reports that Auth0 and the database are set up (/api/status → cloud).
   Otherwise MediPass keeps working with on-device accounts (app.js).
   - Students sign in on Auth0's page (email + password or Google). Their record lives in Postgres, so it
     follows them to any device. A copy is cached on the device so the app still opens offline.
   - Clinic staff still sign in with the staff code, and now see every registered student. */

let CLOUD = null;        // { domain, clientId, audience } when cloud accounts are on
let auth0c = null;       // Auth0 client (auth0-spa-js)
let ROSTER = [];         // clinic staff: all students from /api/students
let PICK = null;         // clinic staff: id of the student shown in Document review
let PWLOGIN = false;     // email + password on MediPass's own form (server has the Auth0 server app set up)
let SETUP = false;       // signed in, but the MediPass profile isn't finished yet
const CFG_KEY = 'mpCloud', ACCT_KEY = 'mpCloudAcct', SUB_KEY = 'mpCloudSub', TOK_KEY = 'mpTok';
const lsGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* storage blocked */ } };

/* ---------- configuration ---------- */
async function fetchCloudConfig() {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 6000);
  try {
    const r = await fetch('/api/status', { cache: 'no-store', signal: ac.signal });
    const d = await r.json();
    if (d.offline) throw new Error('offline');
    services = d;
    const cfg = d.cloud && d.auth && d.auth.domain && d.auth.clientId ? { domain: String(d.auth.domain), clientId: String(d.auth.clientId), audience: String(d.auth.audience), password: d.auth.password === true } : null;
    lsSet(CFG_KEY, cfg ? JSON.stringify(cfg) : null);
    return { cfg, fresh: true };
  } finally { clearTimeout(t); }
}
/** Use the saved config right away (fast start, works offline); fetch it the first time. */
async function loadCloudConfig() {
  let cached = null; try { cached = JSON.parse(lsGet(CFG_KEY)); } catch { /* ignore */ }
  if (cached && cached.domain) { fetchCloudConfig().catch(() => {}); return cached; }
  try { return (await fetchCloudConfig()).cfg; } catch { return null; }
}

/* ---------- Auth0 ---------- */
async function a0() {
  if (auth0c) return auth0c;
  if (!window.auth0 || !window.auth0.createAuth0Client) throw new Error('The sign-in service could not be loaded. Check your connection and reload the page.');
  auth0c = await window.auth0.createAuth0Client({
    domain: CLOUD.domain,
    clientId: CLOUD.clientId,
    authorizationParams: { redirect_uri: location.origin + '/', audience: CLOUD.audience, scope: 'openid profile email offline_access' },
    cacheLocation: 'localstorage',   // stay signed in after closing the app
    useRefreshTokens: true,          // no third-party cookies needed (works in Safari/Firefox)
    useRefreshTokensFallback: false,
  });
  return auth0c;
}
/* Email + password sessions (MediPass's own form): tokens come from /api/auth and are kept on this device,
   like the Auth0 library does for Google sign-in. They refresh through the server, which holds the app secret. */
const pwSession = () => { try { const t = JSON.parse(lsGet(TOK_KEY)); return t && t.access ? t : null; } catch { return null; } };
function savePwSession(d, email) {
  const old = pwSession() || {};
  lsSet(TOK_KEY, JSON.stringify({ access: d.access_token, refresh: d.refresh_token || old.refresh || null, exp: Date.now() + (Number(d.expires_in) || 3600) * 1000 - 60_000, email: email || old.email || '' }));
}
const jwtSub = t => { try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub || null; } catch { return null; } };
async function authCall(body) {
  const r = await fetch('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' });
  const data = await r.json().catch(() => ({}));
  if (data.offline) throw new Error('You are offline. Signing in needs an internet connection.');
  return { status: r.status, data };
}
async function cloudToken() {
  const t = pwSession();
  if (t) {
    if (Date.now() < t.exp) return t.access;
    if (!t.refresh) throw new Error('expired');
    const { status, data } = await authCall({ action: 'refresh', refresh_token: t.refresh });
    if (status !== 200) { lsSet(TOK_KEY, null); throw new Error(data.message || 'expired'); }
    savePwSession(data);
    return data.access_token;
  }
  return (await a0()).getTokenSilently();
}

/** Sign in with email + password on our own form. */
async function cloudPwLogin(e) {
  e.preventDefault();
  const email = normEmail($('#cEmail').value), pw = $('#cPw').value;
  if (!email || !pw) return msg('#cloudPwMsg', 'Enter your email and password.', 'err');
  if (!navigator.onLine) return msg('#cloudPwMsg', 'Signing in needs an internet connection.', 'err');
  $('#cPwBtn').disabled = true; msg('#cloudPwMsg', 'Signing in…', 'info');
  try {
    const { status, data } = await authCall({ action: 'login', email, password: pw });
    if (status !== 200) return msg('#cloudPwMsg', data.message || 'Sign-in failed.', 'err');
    savePwSession(data, email); $('#cPw').value = '';
    await afterSignIn({ sub: jwtSub(data.access_token), email });
  } catch (err) { msg('#cloudPwMsg', err.message || 'Sign-in failed. Please try again.', 'err'); }
  finally { $('#cPwBtn').disabled = false; }
}
/** Create an account on our own form: Auth0 user + MediPass profile in one step (server checks the student number first). */
async function cloudSignup(profile, password) {
  msg('#regMsg', 'Creating your account…', 'info');
  try {
    const { status, data } = await authCall({ action: 'signup', email: profile.email, password, profile });
    if (status !== 200) return msg('#regMsg', data.message || 'Could not create your account.', 'err');
    savePwSession(data, profile.email);
    lsSet(SUB_KEY, jwtSub(data.access_token));
    setCloudAcct(data.profile, data.created);
    S = clean({}); cloudApply(data.state);
    $('#regForm').reset(); $('#meter').dataset.n = 0;
    enterApp(); toast('Account created. Welcome!', 'ok');
  } catch (err) { msg('#regMsg', err.message || 'Could not create your account.', 'err'); }
}
async function cloudForgot() {
  const email = normEmail($('#cEmail').value);
  if (!email) { msg('#cloudPwMsg', 'Type your email address above first, then tap "Forgot password?".', 'warn'); return $('#cEmail').focus(); }
  try {
    const { status, data } = await authCall({ action: 'reset', email });
    msg('#cloudPwMsg', status === 200 ? data.message : (data.message || 'Could not send the reset email.'), status === 200 ? 'ok' : 'err');
  } catch (err) { msg('#cloudPwMsg', err.message, 'err'); }
}
/** Shared by both sign-in methods: load the record, then open the app or the profile step. */
async function afterSignIn(user) {
  if (lsGet(SUB_KEY) !== user.sub) { S = clean({}); A = null; lsSet(ACCT_KEY, null); idb.clear().catch(() => {}); lsSet(SUB_KEY, user.sub); }
  if ((await cloudSync()) === 'profile') return showProfileSetup(user);
  enterApp();
}
/** Register pane: "Create your account" (with password) or "Complete your profile" (after Google / Auth0 sign-up). */
function regModeUI() {
  const setup = !!CLOUD && (SETUP || !PWLOGIN);
  $('#regCreateH').hidden = $('#regCreateP').hidden = $('#regBtnCreate').hidden = $('#regAltLogin').hidden = setup;
  $('#regSetupH').hidden = $('#regSetupP').hidden = $('#regBtnSetup').hidden = $('#regAltSwitch').hidden = !setup;
  $('#regPw').hidden = setup;
}

function cloudLogin(kind) {
  if (!navigator.onLine) return msg('#cloudMsg', 'Signing in needs an internet connection.', 'err');
  msg('#cloudMsg', 'Opening the secure sign-in page…', 'info');
  const params = kind === 'signup' ? { screen_hint: 'signup' } : kind === 'google' ? { connection: 'google-oauth2' } : {};
  a0().then(c => c.loginWithRedirect({ authorizationParams: params }))
    .catch(e => msg('#cloudMsg', (e && e.message) || 'Sign-in could not start. Try again.', 'err'));
}

function clearCloudCache() {
  ['mp', ACCT_KEY, TOK_KEY].forEach(k => lsSet(k, null));
  SETUP = false;
  idb.clear().catch(() => {});
  S = clean({}); A = null; selDate = selTime = null;
}
async function cloudLogout() {
  const t = pwSession();
  if (t) {   // email + password session: sign the refresh token out on Auth0, no redirect needed
    if (t.refresh && navigator.onLine) authCall({ action: 'revoke', refresh_token: t.refresh }).catch(() => {});
    clearCloudCache(); showAuth('login'); return;
  }
  clearCloudCache();
  try {
    const c = await a0();
    await c.logout({ logoutParams: { returnTo: location.origin + '/' } });   // ends the Auth0 session too
  } catch { showAuth('login'); }
}

/* ---------- account + state ---------- */
function setCloudAcct(p, created) {
  A = { created: Number(created) || Date.now(), cloud: true };
  for (const k of ACCT_FIELDS) A[k] = txt(p && p[k], k === 'email' ? 254 : 100);
  lsSet(ACCT_KEY, JSON.stringify(A));
}
function loadCloudAcct() {
  try {
    const a = JSON.parse(lsGet(ACCT_KEY));
    if (!a || !a.no) return null;
    const out = { created: Number(a.created) || Date.now(), cloud: true };
    for (const k of ACCT_FIELDS) out[k] = txt(a[k], k === 'email' ? 254 : 100);
    return out;
  } catch { return null; }
}

/** Replace local data with the server's copy, keeping uploads that are still waiting in this device's queue. */
function cloudApply(state, settings) {
  const pending = {};
  for (const d of DOCS) if (S.docs[d] && (S.docs[d].status === 'Queued' || S.docs[d].status === 'Checking')) pending[d] = S.docs[d];
  const next = clean({ ...(state || {}), slots: settings ? settings.slots : S.slots, clinic: settings ? settings.clinic : S.clinic });
  next.docs = { ...next.docs, ...pending };
  next.admin = false;
  S = next;
  save();
}

/** Load the signed-in student's record. Returns 'ok' or 'profile' (registration not finished yet). */
async function cloudSync() {
  const { status, data } = await api('/api/me', { method: 'GET', auth: true, timeout: 15000 });
  if (status === 401) throw Object.assign(new Error(data.message || 'Your sign-in expired. Please sign in again.'), { auth: true });
  if (status !== 200) throw new Error(data.message || 'Could not load your MediPass account.');
  if (!data.profile) { cloudApply(data.state, data.settings); return 'profile'; }
  setCloudAcct(data.profile, data.created);
  cloudApply(data.state, data.settings);
  return 'ok';
}

/** Small student changes (note, email, booking…). The server checks the rules and returns the new record. */
async function cloudPatch(body, okText) {
  try {
    const { status, data } = await api('/api/me', { method: 'PATCH', body, auth: true, timeout: 15000 });
    if (status === 200) { cloudApply(data.state, data.settings); render(); if (okText) toast(okText, 'ok'); return true; }
    if (status === 401) { toast('Your sign-in expired. Please sign in again.', 'err'); cloudLogout(); return false; }
    toast(data.message || 'Could not save. Please try again.', 'err');
  } catch (e) { toast(e.kind === 'offline' ? 'You are offline. This change needs an internet connection.' : e.message, 'err'); }
  return false;
}

function showProfileSetup(user) {
  SETUP = true;
  showAuth('register');
  $('#a0Who').textContent = user && user.email ? `Signed in as ${user.email}.` : '';
  if (user && user.email && !$('#rEmail').value) $('#rEmail').value = user.email;
  if (user && user.given_name && !$('#rFirst').value) $('#rFirst').value = txt(user.given_name, 40);
  if (user && user.family_name && !$('#rLast').value) $('#rLast').value = txt(user.family_name, 40);
}

async function cloudBoot() {
  document.body.classList.add('cloud');
  PWLOGIN = !!CLOUD.password;
  document.body.classList.toggle('pwlogin', PWLOGIN);
  // Our own email + password form when the server supports it; Auth0's page button only as a fallback.
  $('#cloudPwForm').hidden = !PWLOGIN;
  $('#a0Login').hidden = PWLOGIN;
  if (S.admin && staffCode()) { enterApp(); loadRoster(); return; }
  if (S.admin) { S.admin = false; save(); }
  const cached = loadCloudAcct();
  const qs = location.search;
  if (!navigator.onLine) { if (cached) { A = cached; enterApp(); } else { showAuth('login'); msg('#cloudMsg', 'You are offline. Connect to the internet to sign in.', 'warn'); } return; }
  const t = pwSession();
  if (t && !/[?&](code|error)=/.test(qs)) {   // signed in with email + password earlier
    try { await afterSignIn({ sub: jwtSub(t.access), email: t.email }); }
    catch (e) {
      if (e && e.auth) { clearCloudCache(); showAuth('login'); return msg('#cloudPwMsg', e.message, 'err'); }
      if (cached) { A = cached; enterApp(); toast('Could not reach MediPass right now. Showing your saved data.', 'err'); }
      else { clearCloudCache(); showAuth('login'); msg('#cloudPwMsg', (e && e.message) || 'Please sign in again.', 'err'); }
    }
    return;
  }
  try {
    const c = await a0();
    if (/[?&]error=/.test(qs)) {
      const p = new URLSearchParams(qs); history.replaceState(null, '', location.pathname);
      showAuth('login'); return msg('#cloudMsg', p.get('error_description') || 'Sign-in was cancelled.', 'err');
    }
    if (/[?&]code=/.test(qs) && /[?&]state=/.test(qs)) {
      try { await c.handleRedirectCallback(); } finally { history.replaceState(null, '', location.pathname); }
    }
    if (!(await c.isAuthenticated())) { if (cached) clearCloudCache(); return showAuth('login'); }
    await afterSignIn(await c.getUser());
  } catch (e) {
    if (e && e.auth) { clearCloudCache(); showAuth('login'); return msg('#cloudMsg', e.message, 'err'); }
    if (cached) { A = cached; enterApp(); toast('Could not reach MediPass right now. Showing your saved data.', 'err'); }
    else { showAuth('login'); msg('#cloudMsg', (e && e.message) || 'Sign-in failed. Please try again.', 'err'); }
  }
}

/** Registration step 2 (after Auth0 sign-up): save the student's profile. */
async function cloudRegister(profile) {
  msg('#regMsg', 'Saving your profile…', 'info');
  try {
    const { status, data } = await api('/api/me', { method: 'PUT', body: { profile }, auth: true, timeout: 15000 });
    if (status !== 200) return msg('#regMsg', data.message || 'Could not save your profile.', 'err');
    setCloudAcct(data.profile, Date.now());
    cloudApply(data.state);
    $('#regForm').reset();
    enterApp();
    toast(data.isNew ? 'Account created. Welcome!' : 'Profile saved.', 'ok');
  } catch (e) { msg('#regMsg', e.message, 'err'); }
}

async function cloudSaveProfile(profile) {
  try {
    const { status, data } = await api('/api/me', { method: 'PUT', body: { profile }, auth: true, timeout: 15000 });
    if (status !== 200) { msg('#profMsg', data.message || 'Could not save your profile.', 'err'); return false; }
    setCloudAcct(data.profile, A && A.created);
    return true;
  } catch (e) { msg('#profMsg', e.kind === 'offline' ? 'You are offline. Profile changes need an internet connection.' : e.message, 'err'); return false; }
}

/** Password reset email (only for email + password accounts; Google accounts change it at Google). */
async function cloudResetPassword() {
  const t = pwSession();
  if (t) {
    try { await authCall({ action: 'reset', email: t.email }); return msg('#a0ResetMsg', `We sent a password reset link to ${mask(t.email)}.`, 'ok'); }
    catch { return msg('#a0ResetMsg', 'Could not send the reset email. Try again later.', 'err'); }
  }
  const c = await a0().catch(() => null);
  const u = c ? await c.getUser().catch(() => null) : null;
  if (!u || !String(u.sub || '').startsWith('auth0|')) return msg('#a0ResetMsg', 'You sign in with Google, so your password is managed by your Google account.', 'info');
  try {
    const base = /^https?:\/\//.test(CLOUD.domain) ? CLOUD.domain : 'https://' + CLOUD.domain;
    const r = await fetch(base + '/dbconnections/change_password', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: CLOUD.clientId, email: u.email, connection: 'Username-Password-Authentication' }) });
    if (!r.ok) throw new Error();
    msg('#a0ResetMsg', `We sent a password reset link to ${mask(u.email)}.`, 'ok');
  } catch { msg('#a0ResetMsg', 'Could not send the reset email. Try again later.', 'err'); }
}
async function cloudAccountText() {
  const t = pwSession();
  if (t) { $('#a0AcctTxt').textContent = `You sign in with your email and password (${t.email}). Auth0 keeps your password; MediPass never stores it.`; $('#a0Reset').hidden = false; return; }
  const c = await a0().catch(() => null);
  const u = c ? await c.getUser().catch(() => null) : null;
  if (!u) return;
  const google = String(u.sub || '').startsWith('google-oauth2|');
  $('#a0AcctTxt').textContent = google ? `You sign in with Google (${u.email || ''}).` : `You sign in with your email and password (${u.email || ''}). Auth0 keeps your password; MediPass never sees it.`;
  $('#a0Reset').hidden = google;
}

async function cloudDeleteAccount() {
  try {
    const { status, data } = await api('/api/me', { method: 'DELETE', auth: true, timeout: 15000 });
    if (status !== 200) return toast(data.message || 'Could not delete your account.', 'err');
    toast('Your MediPass data was deleted.', 'ok');
    lsSet(SUB_KEY, null);
    cloudLogout();
  } catch (e) { toast(e.kind === 'offline' ? 'You are offline. Deleting your account needs an internet connection.' : e.message, 'err'); }
}

/* ---------- clinic staff ---------- */
const staffH = () => ({ 'X-Staff-Code': staffCode() });
function staffExpired() { signOutStaff(); showAuth('staff'); msg('#sLoginMsg', 'Your staff session expired. Please sign in again.', 'err'); }

async function loadRoster() {
  try {
    const { status, data } = await api('/api/students', { method: 'GET', headers: staffH(), timeout: 15000 });
    if (status === 401) return staffExpired();
    if (status !== 200) return toast(data.message || 'Could not load the student list.', 'err');
    ROSTER = Array.isArray(data.students) ? data.students : [];
    S.slots = clean({ slots: data.settings.slots }).slots; S.clinic = clean({ clinic: data.settings.clinic }).clinic;
    $('#cloc').value = LOC();
    if (!ROSTER.some(s => s.id === PICK)) {
      const needs = ROSTER.find(s => DOCS.some(d => s.state.docs[d] && s.state.docs[d].status === 'Review'));
      PICK = (needs || ROSTER[0] || {}).id || null;
    }
    pickStudent(PICK);
  } catch (e) { toast(e.kind === 'offline' ? 'You are offline. The student list needs an internet connection.' : e.message, 'err'); }
}
/** Show one student in Document review (the review screens read S and A). */
function pickStudent(id) {
  PICK = id;
  const s = ROSTER.find(x => x.id === id);
  const keep = { admin: true, slots: S.slots, clinic: S.clinic };
  S = { ...clean(s ? s.state : {}), ...keep };
  A = s ? { ...s.profile, created: s.created, cloud: true } : null;
  rejecting = null;
  render();
}
async function staffReview(id, action, extra = {}) {
  try {
    const { status, data } = await api('/api/review', { body: { id, action, ...extra }, headers: staffH(), timeout: 20000 });
    if (status === 401) { staffExpired(); return null; }
    if (status !== 200) { toast(data.message || 'Could not save the decision.', 'err'); return null; }
    const i = ROSTER.findIndex(x => x.id === id);
    if (i >= 0) ROSTER[i] = data.student;
    pickStudent(PICK);
    return data;
  } catch (e) { toast(e.kind === 'offline' ? 'You are offline. Decisions need an internet connection.' : e.message, 'err'); return null; }
}
async function saveCloudSettings(next) {
  try {
    const { status, data } = await api('/api/settings', { method: 'PUT', body: next, headers: staffH(), timeout: 15000 });
    if (status === 401) { staffExpired(); return false; }
    if (status !== 200) { toast(data.message || 'Could not save the clinic settings.', 'err'); return false; }
    S.slots = data.settings.slots; S.clinic = data.settings.clinic; render();
    return true;
  } catch (e) { toast(e.kind === 'offline' ? 'You are offline. Settings need an internet connection.' : e.message, 'err'); return false; }
}

const emailNote = e => (!e || !e.requested ? ' (Student has no email address saved.)' : e.sent ? ` Email sent to ${e.to}.` : ` Email not sent: ${e.message}`);
const rosterDocs = (s, t) => DOCS.filter(d => s.state.docs[d] && s.state.docs[d].status === t).length;
const rosterName = s => (s.profile ? `${s.profile.first} ${s.profile.last}` : 'Student');
const rosterWaiting = () => ROSTER.reduce((n, s) => n + rosterDocs(s, 'Review'), 0);
const rosterBooked = () => ROSTER.filter(s => s.state.booking);

/** Clinic staff pages built from every student (cloud accounts). */
function renderStaffCloud() {
  const n = ROSTER.length, rv = rosterWaiting(), ap = ROSTER.reduce((x, s) => x + rosterDocs(s, 'Approved'), 0);
  const rej = ROSTER.reduce((x, s) => x + rosterDocs(s, 'Rejected'), 0), booked = rosterBooked();
  $('#sStats').innerHTML = `
    <div class="stat"><small>Waiting for review</small><b>${rv}</b>${rv ? '<span class="pill amber">Needs action</span>' : '<span class="pill green">All clear</span>'}</div>
    <div class="stat"><small>Registered students</small><b>${n}</b><span class="pill ${n ? 'blue' : 'gray'}">${ap} of ${n * 5} docs approved</span></div>
    <div class="stat"><small>Resubmissions requested</small><b>${rej}</b><span class="pill ${rej ? 'red' : 'gray'}">${rej ? 'Waiting for students' : 'None'}</span></div>
    <div class="stat"><small>Appointments</small><b>${booked.length}</b><span class="pill ${booked.length ? 'blue' : 'gray'}">${booked.length ? 'Booked' : 'None'}</span></div>`;
  const needs = [];
  for (const s of ROSTER) for (const d of DOCS) if (s.state.docs[d] && s.state.docs[d].status === 'Review') needs.push([s, d]);
  $('#sNeeds').innerHTML = needs.length
    ? `<div class="list">${needs.slice(0, 8).map(([s, d]) => `<div class="li"><span class="rv-ic amber">${icon('file')}</span><div class="li-main"><div class="li-t">${esc(d)}</div><div class="li-s">${esc(rosterName(s))} · ${esc(s.state.docs[d].reason || '')}</div></div><button class="btn ghost sm" type="button" data-pick="${esc(s.id)}" data-v="admin">Review</button></div>`).join('')}</div>`
    : `<div class="alert ok">${icon('check-c')}<span>No documents are waiting for your decision.</span></div>`;
  const next = booked.slice().sort((a, b) => (a.state.booking.date + a.state.booking.time).localeCompare(b.state.booking.date + b.state.booking.time));
  $('#sNext').innerHTML = next.length
    ? `<div class="list">${next.slice(0, 4).map(s => `<div class="li"><span class="av soft">${esc(initials(rosterName(s)))}</span><div class="li-main"><div class="li-t">${esc(rosterName(s))}</div><div class="li-s">${esc(s.state.booking.label)} · ${esc(s.state.booking.time)}</div></div>${s.state.cleared ? '<span class="pill green">Cleared</span>' : '<span class="pill blue">Upcoming</span>'}</div>`).join('')}</div>`
    : `<p class="muted">No appointments booked yet.</p>`;

  const statusOf = s => { const a = rosterDocs(s, 'Approved'), sub = DOCS.filter(d => s.state.docs[d]).length;
    return s.state.cleared ? '<span class="pill green">Cleared</span>' : a === 5 ? '<span class="pill blue">Documents approved</span>' : rosterDocs(s, 'Rejected') ? '<span class="pill red">Resubmission requested</span>' : rosterDocs(s, 'Review') ? '<span class="pill amber">Under review</span>' : sub ? '<span class="pill gray">In progress</span>' : '<span class="pill gray">Not started</span>'; };
  $('#studentTable').innerHTML = n
    ? `<div class="tbl"><div class="tr th"><span>Student</span><span>Documents</span><span>Status</span><span>Appointment</span><span></span></div>${ROSTER.map(s => {
      const sub = DOCS.filter(d => s.state.docs[d]).length, b = s.state.booking;
      return `<div class="tr"><span class="who"><span class="av soft">${esc(initials(rosterName(s)))}</span><span>${esc(rosterName(s))}<small class="li-s">${esc(s.profile.no + ' · ' + s.profile.course)}</small></span></span><span>${sub} of 5 · ${rosterDocs(s, 'Approved')} approved</span><span>${statusOf(s)}</span><span>${b ? esc(b.label + ', ' + b.time) : '—'}</span><span><button class="btn ghost sm" type="button" data-pick="${esc(s.id)}" data-v="admin">Review</button></span></div>`; }).join('')}</div>`
    : `<div class="alert plain">${icon('users')}<span>No students have registered yet. They appear here as soon as they finish their profile.</span></div>`;

  $('#apptsList').innerHTML = next.length
    ? next.map(s => `<div class="rv"><div class="rv-top"><span class="av soft">${esc(initials(rosterName(s)))}</span><div class="li-main"><div class="li-t">${esc(rosterName(s))} ${s.state.cleared ? '<span class="pill green">Cleared</span>' : '<span class="pill blue">Upcoming</span>'}</div><div class="li-s">${esc(s.state.booking.label)} · ${esc(s.state.booking.time)} · Ref ${esc(refCode(s.state.booking))}</div></div>
       <div class="li-acts">${s.state.cleared ? '' : `<button class="btn ghost sm" type="button" data-v="clearances">Clear student</button>`}<button class="btn soft-red sm" type="button" data-cnl="${esc(s.id)}">Cancel</button></div></div></div>`).join('')
    : `<div class="alert plain">${icon('cal')}<span>No appointments booked yet.</span></div>`;

  $('#clrList').innerHTML = n ? ROSTER.map(s => {
    const a = rosterDocs(s, 'Approved'), ready = a === 5 && !!s.state.booking;
    const req = [['Health notes saved', !!s.state.note], ['All 5 documents approved', a === 5], ['Clinic visit booked', !!s.state.booking]];
    return `<div class="rv"><div class="rv-top"><span class="av soft">${esc(initials(rosterName(s)))}</span><div class="li-main"><div class="li-t">${esc(rosterName(s))} ${s.state.cleared ? '<span class="pill green">Cleared</span>' : '<span class="pill gray">Not cleared</span>'}</div>
      <div class="li-s">${req.map(([t, ok]) => `${ok ? '✓' : '○'} ${t}`).join(' · ')}</div></div>
      <div class="li-acts">${s.state.cleared ? `<button class="btn ghost sm" type="button" data-unclr="${esc(s.id)}">Undo</button>` : `<button class="btn soft-green sm" type="button" data-clr="${esc(s.id)}" ${ready ? '' : 'disabled'}>${icon('award')}Mark as cleared</button>`}</div></div>
      ${s.state.cleared ? `<div class="rv-bar green">${icon('check-c')}Cleared on ${esc(new Date(s.state.cleared.at).toLocaleString())}</div>` : ready ? `<div class="rv-bar amber">${icon('info')}Ready: mark as cleared after the student's clinic visit.</div>` : `<div class="rv-bar">${icon('clock')}Can be cleared once all documents are approved and a visit is booked.</div>`}</div>`; }).join('')
    : `<div class="alert plain">${icon('award')}<span>No students yet.</span></div>`;
}

/** Student picker shown at the top of Document review (cloud accounts). */
function pickerHtml() {
  if (!ROSTER.length) return `<div class="alert plain">${icon('users')}<span>No students have registered yet.</span></div>`;
  return `<label for="pickSel" class="pick-lbl">Reviewing</label><select id="pickSel">${ROSTER.map(s => {
    const w = rosterDocs(s, 'Review');
    return `<option value="${esc(s.id)}"${s.id === PICK ? ' selected' : ''}>${esc(rosterName(s))} · ${esc(s.profile.no)}${w ? ` (${w} to review)` : ''}</option>`; }).join('')}</select>`;
}

/* Keep data fresh: when the app comes back to the screen, and every minute while it is open. */
async function cloudRefresh() {
  if (!CLOUD || !navigator.onLine || $('#shell').hidden) return;
  if (S.admin) return staffCode() ? loadRoster() : undefined;
  try { if ((await cloudSync()) === 'ok') render(); } catch { /* keep the cached copy */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') cloudRefresh(); });
setInterval(() => { if (document.visibilityState === 'visible') cloudRefresh(); }, 60_000);
document.addEventListener('change', e => { if (e.target && e.target.id === 'pickSel') pickStudent(e.target.value); });
