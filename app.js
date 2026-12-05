'use strict';
// MediPass front end. Plain JavaScript, no build step.
// Sections: state · rendering · API client · uploads + offline queue · clinic review · email updates · booking
//           · heat advisory (Open-Meteo) · voice input · network/install/service worker

/* ===================== STATE ===================== */
const DOCS = ['Medical certificate', 'Vaccination card', 'Blood test result', 'Chest X-ray', 'Dental certificate'];
const SLOTS = ['8:00 AM', '8:30 AM', '9:00 AM', '9:30 AM', '1:00 PM', '1:30 PM'];
const STATUSES = ['Queued', 'Checking', 'Review', 'Approved', 'Rejected'];
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const EMAIL_RE = /^[^\s@<>()",;:]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;
const normEmail = v => { const e = String(v || '').trim().toLowerCase(); return e.length <= 254 && EMAIL_RE.test(e) ? e : null; };
const mask = e => { if (!e) return ''; const [u, d] = e.split('@'); return u.slice(0, 2) + '•••@' + d; };

const load = () => { try { return JSON.parse(localStorage.getItem('mp')) || {}; } catch { return {}; } };

// Never trust what comes out of localStorage: whitelist statuses, cap lengths, check types.
function clean(o) {
  const r = { docs: {}, booking: null, admin: false, note: null, mail: null, profile: { name: '' }, inbox: [], cleared: null, slots: { timesOff: [], datesOff: [] }, clinic: { location: '' } };
  try {
    for (const d of DOCS) {
      const x = o.docs && o.docs[d];
      if (!x || !STATUSES.includes(x.status)) continue;
      const doc = { name: String(x.name || '').slice(0, 100), status: x.status === 'Checking' ? 'Queued' : x.status };
      for (const k of ['reason', 'note', 'mailLine']) if (x[k]) doc[k] = String(x[k]).slice(0, 220);
      if (x.source === 'auto' || x.source === 'staff') doc.source = x.source;
      if (x.ocr && typeof x.ocr === 'object') doc.ocr = {
        words: Math.max(0, Math.min(99999, Number(x.ocr.words) || 0)),
        confidence: typeof x.ocr.confidence === 'number' ? Math.max(0, Math.min(1, x.ocr.confidence)) : null,
        matched: Array.isArray(x.ocr.matched) ? x.ocr.matched.slice(0, 6).map(m => String(m).slice(0, 20)) : [],
        engine: [2, 3].includes(x.ocr.engine) ? x.ocr.engine : null,
      };
      r.docs[d] = doc;
    }
    if (o.booking && typeof o.booking.date === 'string' && SLOTS.includes(o.booking.time))
      r.booking = { date: o.booking.date.slice(0, 30), label: String(o.booking.label || o.booking.date).slice(0, 40), time: o.booking.time };
    if (o.note && typeof o.note.text === 'string') r.note = { text: o.note.text.slice(0, 1000), at: Number(o.note.at) || Date.now() };
    if (o.mail && normEmail(o.mail.email) && o.mail.consent === true) r.mail = { email: normEmail(o.mail.email), consent: true };
    r.admin = !!o.admin;
    const txt = (v, n) => String(v || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, n);
    if (o.profile) r.profile.name = txt(o.profile.name, 60);
    if (o.clinic) r.clinic.location = txt(o.clinic.location, 60);
    if (Array.isArray(o.inbox)) r.inbox = o.inbox.slice(0, 40).filter(n => n && typeof n.t === 'string')
      .map(n => ({ t: n.t.slice(0, 200), k: ['ok', 'err', 'warn', 'info'].includes(n.k) ? n.k : 'info', at: Number(n.at) || Date.now(), read: !!n.read }));
    if (o.cleared && Number(o.cleared.at)) r.cleared = { at: Number(o.cleared.at) };
    if (o.slots) {
      if (Array.isArray(o.slots.timesOff)) r.slots.timesOff = o.slots.timesOff.filter(t => SLOTS.includes(t));
      if (Array.isArray(o.slots.datesOff)) r.slots.datesOff = o.slots.datesOff.filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).slice(0, 60);
    }
  } catch { /* fall back to empty state */ }
  return r;
}
let S = clean(load());
// Cloud staff mode: S holds the student being reviewed, so don't cache other students' data on the staff device.
const save = () => { try { localStorage.setItem('mp', JSON.stringify(typeof CLOUD !== 'undefined' && CLOUD && S.admin ? { admin: true, slots: S.slots, clinic: S.clinic } : S)); } catch { toast('Could not save on this device (storage full or blocked).', 'err'); } };
const st = d => S.docs[d] ? S.docs[d].status : 'Missing';
const approved = () => DOCS.filter(d => st(d) === 'Approved').length;
const submitted = () => DOCS.filter(d => st(d) !== 'Missing').length;
const staffCode = () => { try { return sessionStorage.getItem('mpStaff') || ''; } catch { return ''; } };

/* ===================== SMALL UI HELPERS ===================== */
function toast(msg, type = '') {
  const el = document.createElement('div');
  el.textContent = msg;
  if (type) el.className = type;
  $('#toast').appendChild(el);
  setTimeout(() => el.remove(), 5000);
}
function msg(sel, text, type) { const el = $(sel); el.textContent = text || ''; el.className = 'msg ' + (text ? type : ''); }
const $$ = s => document.querySelectorAll(s);
const icon = (id, cls = '') => `<svg class="ic ${cls}"><use href="#i-${id}"/></svg>`;
const PILL = { Missing: ['gray', 'Missing'], Queued: ['blue', 'Waiting'], Checking: ['purple', 'Checking…'], Review: ['amber', 'Staff review'], Approved: ['green', 'Approved'], Rejected: ['red', 'Resubmit'] };
const pill = t => `<span class="pill ${PILL[t][0]}">${PILL[t][1]}</span>`;
const HINT = { 'Medical certificate': 'From a licensed physician', 'Vaccination card': 'COVID-19 + other vaccines', 'Blood test result': 'CBC, urinalysis', 'Chest X-ray': 'PA view, within 6 months', 'Dental certificate': 'From a licensed dentist' };
const wordsTxt = n => n + (n === 1 ? ' word' : ' words');
const count = s => DOCS.filter(d => st(d) === s).length;
const fmtDate = iso => new Date(iso + 'T00:00:00').toLocaleDateString('en-PH', { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' });

/* ===================== NAVIGATION ===================== */
const NAV = {
  student: [[null, [['dash', 'grid', 'Dashboard'], ['docs', 'upload', 'Submit documents'], ['clearance', 'clip', 'My clearance'], ['book', 'cal', 'Book slot'], ['appt', 'qr', 'My appointment'], ['notif', 'bell', 'Notifications'], ['profile', 'user', 'My profile']]]],
  staff: [['Main', [['sdash', 'grid', 'Dashboard'], ['students', 'users', 'All students'], ['admin', 'review', 'Document review']]],
          ['Schedule', [['appts', 'cal', 'Appointments'], ['slots', 'clock', 'Manage slots']]],
          ['Records', [['clearances', 'award', 'Clearances'], ['settings', 'gear', 'Settings']]],
          ['Account', [['sprofile', 'user', 'My profile']]]],
};
const BOTTOM = { student: ['dash', 'docs', 'book', 'notif', 'more'], staff: ['sdash', 'admin', 'appts', 'more'] };
const SHORT = { docs: 'Documents', book: 'Book slot', notif: 'Alerts', admin: 'Review', appts: 'Appointments', more: 'More', dash: 'Dashboard', sdash: 'Dashboard' };
const VIEWS = {
  dash: ['Dashboard', 'Your clinic pre-clearance at a glance'],
  docs: ['Submit documents', 'Upload the clinic-required health documents for your enrollment clearance'],
  clearance: ['My clearance', 'Everything you need to finish your clinic pre-clearance'],
  book: ['Book a clinic slot', 'Choose your preferred date and time for final verification'],
  appt: ['My appointment', 'Show this at the clinic on the day of your visit'],
  notif: ['Notifications', 'Updates about your documents and appointment'],
  profile: ['My profile', 'View and manage your personal, academic and medical information'],
  sdash: ['Dashboard', 'Clinic overview for today'],
  students: ['All students', 'Students and their clearance progress'],
  admin: ['Document review', 'Check the documents the automatic OCR check couldn\'t decide on'],
  appts: ['Appointments', 'Booked clinic visits'],
  slots: ['Manage slots', 'Open or close booking dates and times'],
  clearances: ['Clearances', 'Mark students as cleared after their clinic visit'],
  settings: ['Settings', 'Clinic details and server status'],
  sprofile: ['My profile', 'Your staff details and session'],
  more: ['More', 'All pages'],
};
const role = () => (S.admin ? 'staff' : 'student');
const allowed = v => v === 'more' || NAV[role()].some(([, items]) => items.some(i => i[0] === v));
const home = () => (S.admin ? 'sdash' : 'dash');
const unread = () => S.inbox.filter(n => !n.read).length;

function buildNav() {
  const r = role(), u = unread();
  const badge = v => (v === 'notif' && u ? `<span class="badge">${u > 9 ? '9+' : u}</span>` : '');
  $('#sideNav').innerHTML = NAV[r].map(([sec, items]) => (sec ? `<div class="nav-sec">${sec}</div>` : '') +
    items.map(([v, ic, t]) => `<button type="button" data-v="${v}" class="${v === view ? 'on' : ''}"${v === view ? ' aria-current="page"' : ''}>${icon(ic)}<span>${t}</span>${badge(v)}</button>`).join('')).join('');
  $('#bNav').innerHTML = BOTTOM[r].map(v => {
    const it = NAV[r].flatMap(([, items]) => items).find(i => i[0] === v) || ['more', 'more', 'More'];
    return `<button type="button" data-v="${v}" class="${v === view ? 'on' : ''}"${v === view ? ' aria-current="page"' : ''}>${icon(it[1])}${SHORT[v] || it[2]}${badge(v)}</button>`;
  }).join('');
  $('#moreList').innerHTML = NAV[r].map(([sec, items]) => (sec ? `<div class="nav-sec dark">${sec}</div>` : '') +
    items.map(([v, ic, t]) => `<button type="button" data-v="${v}">${icon(ic)}<span>${t}</span>${badge(v)}${icon('chev-r', 'go')}</button>`).join('')).join('') +
    `<button type="button" class="js-logout">${icon('logout')}<span>Logout</span>${icon('chev-r', 'go')}</button>`;
}

let view = 'dash';
function show(v) {
  if (!VIEWS[v] || !allowed(v)) v = home();
  view = v;
  $$('.view').forEach(x => x.classList.toggle('on', x.id === v));
  $('#pageTitle').textContent = VIEWS[v][0];
  $('#pageSub').textContent = VIEWS[v][1];
  if (v === 'notif' && unread()) { render(); S.inbox.forEach(n => { n.read = true; }); save(); buildNav(); if (CLOUD && !S.admin) cloudPatch({ action: 'read' }); }
  else buildNav();
  bannerUI();
  window.scrollTo(0, 0);
}

/* ===================== RENDERING ===================== */
let selDoc = null;               // document chosen in "Upload a document"
let rejecting = null;            // document whose inline rejection box is open (staff)
let cal = null, selDate = null, selTime = null;   // booking calendar state
const LOC = () => S.clinic.location || 'LPU Cavite Clinic';
const studentName = () => (A ? `${A.first} ${A.last}` : 'Student');
const initials = n => n.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || 'ST';
const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : new Date(t).toLocaleDateString('en-PH', { month: 'short', day: 'numeric' }); };
const KIND_IC = { ok: 'check-c', err: 'alert', warn: 'alert', info: 'info' };

function render() {
  const a = approved(), s = submitted(), rej = count('Rejected');

  // --- stepper ---
  const done = [!!S.note, s === 5, a === 5, !!S.booking, !!S.cleared];
  const now = done.indexOf(false);
  $('#steps').innerHTML = ['Health form', 'Upload docs', 'Clinic review', 'Book slot', 'Cleared'].map((t, i) =>
    `<li class="${done[i] ? 'done' : i === now ? 'now' : ''}"><span class="c">${done[i] ? icon('check') : i + 1}</span>${t}</li>`).join('');

  // --- stats ---
  $('#stats').innerHTML = `
    <div class="stat"><small>Documents submitted</small><b>${s} / 5</b>${s === 5 ? '<span class="pill green">Complete</span>' : s ? '<span class="pill amber">In progress</span>' : '<span class="pill gray">Not started</span>'}</div>
    <div class="stat"><small>Approved</small><b>${a}</b>${a ? '<span class="pill green">Verified</span>' : '<span class="pill gray">None yet</span>'}</div>
    <div class="stat"><small>Action needed</small><b>${rej}</b>${rej ? '<span class="pill red">Resubmit</span>' : '<span class="pill green">All good</span>'}</div>`;

  // --- dashboard checklist ---
  $('#checklist').innerHTML = DOCS.map(d => {
    const x = S.docs[d];
    return `<div class="li"><div class="li-main"><div class="li-t">${esc(d)}</div><div class="li-s">${x ? esc(x.name) : 'Not yet uploaded'}</div></div>${pill(st(d))}</div>`;
  }).join('');

  // --- action required ---
  const acts = [];
  if (S.cleared) acts.push(`<div class="alert ok">${icon('award')}<span>You're cleared! Clinic staff completed your pre-clearance.</span></div>`);
  for (const d of DOCS) {
    const x = S.docs[d], t = st(d);
    if (t === 'Rejected') acts.push(`<div class="alert warn">${icon('alert')}<span>Your ${esc(d.toLowerCase())} needs to be resubmitted${x.reason ? ': ' + esc(x.reason) : '.'}</span></div>`);
    if (t === 'Queued') acts.push(`<div class="alert info">${icon('clock')}<span>Your ${esc(d.toLowerCase())} is waiting to be checked. ${x.note ? esc(x.note) : ''}</span></div>`);
  }
  const inReview = count('Review');
  if (inReview) acts.push(`<div class="alert plain">${icon('info')}<span>${inReview} document${inReview > 1 ? 's are' : ' is'} with clinic staff for a quick check.</span></div>`);
  if (!acts.length) acts.push(s === 0
    ? `<div class="alert plain">${icon('info')}<span>Start by uploading your 5 clinic documents.</span></div><button class="btn sm" type="button" data-v="docs">Upload documents</button>`
    : `<div class="alert ok">${icon('check-c')}<span>Nothing to do right now.</span></div>`);
  $('#actions').innerHTML = acts.join('');

  // --- clinic slot summary ---
  $('#slotCard').innerHTML = S.booking
    ? `<div class="kv"><div class="r"><span>Date</span><span>${esc(S.booking.label)}</span></div><div class="r"><span>Time</span><span>${esc(S.booking.time)}</span></div><div class="r"><span>Location</span><span>${esc(LOC())}</span></div></div><div class="row"><button class="btn ghost sm" type="button" data-v="appt">${icon('qr')}View my appointment</button></div>`
    : a === 5
      ? `<p class="muted">All documents are approved. You can book your clinic slot now.</p><button class="btn sm" type="button" data-v="book">Book a slot</button>`
      : `<p class="muted">Slot booking is available once all documents are approved by the clinic.</p><div class="note">${icon('info')}<span>${5 - a} document${5 - a === 1 ? '' : 's'} remaining</span></div>`;

  // --- notifications (dashboard preview + full list) ---
  const item = n => `<div class="ib${n.read ? '' : ' new'}"><span class="ib-ic ${n.k}">${icon(KIND_IC[n.k] || 'info')}</span><div class="li-main"><div class="ib-t">${esc(n.t)}</div><div class="li-s">${ago(n.at)}</div></div></div>`;
  $('#dashInbox').innerHTML = S.inbox.slice(0, 3).map(item).join('') || `<p class="muted">No updates yet. You'll see document results and booking updates here.</p>`;
  $('#inboxList').innerHTML = S.inbox.map(item).join('') || `<div class="alert plain">${icon('bell')}<span>No notifications yet.</span></div>`;
  $('#clearInbox').hidden = !S.inbox.length;

  // --- upload card ---
  if (!DOCS.includes(selDoc)) selDoc = DOCS.find(d => st(d) !== 'Approved') || DOCS[0];
  $('#docType').innerHTML = DOCS.map(d => `<option value="${esc(d)}"${d === selDoc ? ' selected' : ''}>${esc(d)} (${PILL[st(d)][1]})</option>`).join('');
  $('#typeTag').innerHTML = pill(st(selDoc));

  // --- required documents list ---
  $('#docList').innerHTML = DOCS.map((d, i) => {
    const x = S.docs[d], t = st(d);
    const sub = [`<div class="li-s">${x ? esc(x.name) : HINT[d]}</div>`];
    if (x && x.reason) sub.push(`<div class="li-s bad">${t === 'Rejected' ? 'Resubmit: ' : ''}${esc(x.reason)}</div>`);
    if (x && x.note) sub.push(`<div class="li-s">${esc(x.note)}</div>`);
    if (x && x.ocr) sub.push(`<div class="li-s">OCR: ${wordsTxt(x.ocr.words)} read${x.source === 'staff' ? ' · decided by clinic staff' : x.source === 'auto' ? ' · automatic check' : ''}</div>`);
    if (x && x.mailLine) sub.push(`<div class="li-s${/not sent/.test(x.mailLine) ? ' bad' : ' ok'}">${esc(x.mailLine)}</div>`);
    return `<div class="li"><div class="li-main"><div class="li-t">${esc(d)} ${pill(t)}</div>${sub.join('')}</div>
      <div class="li-acts"><button class="btn ghost sm" type="button" data-up="${i}" ${t === 'Checking' ? 'disabled' : ''}>${t === 'Rejected' ? 'Resubmit' : x ? 'Replace' : 'Upload'}</button>${x ? `<button class="btn soft-red sm icon-only" type="button" data-rm="${i}" aria-label="Remove ${esc(d)}" title="Remove file" ${t === 'Checking' ? 'disabled' : ''}>${icon('trash')}</button>` : ''}</div></div>`;
  }).join('');
  $('#retryRow').hidden = !DOCS.some(d => st(d) === 'Queued');

  renderClearance(a, s);
  renderAppt();
  renderAdmin(a, s);
  renderBook(a);
  renderStaff(a, s);
  renderProfile();
  renderStaffProfile();
  userUI();
  buildNav(); bannerUI();
}

function renderClearance(a, s) {
  $('#clrStatus').innerHTML = S.cleared
    ? `<div class="hero ok">${icon('award')}<div><b>You're cleared!</b><span>Clinic staff marked your pre-clearance as complete on ${esc(new Date(S.cleared.at).toLocaleDateString('en-PH', { month: 'long', day: 'numeric', year: 'numeric' }))}.</span></div></div>`
    : `<div class="hero">${icon('clip')}<div><b>Not cleared yet</b><span>${[!!S.note, s === 5, a === 5, !!S.booking].filter(Boolean).length} of 5 requirements done. Finish the steps below.</span></div></div>`;
  const steps = [
    ['Health notes for the clinic', !!S.note, S.note ? 'Saved' : 'Describe symptoms, allergies or medications (below)', null],
    ['Upload all 5 documents', s === 5, `${s} of 5 uploaded`, 'docs'],
    ['Documents approved', a === 5, `${a} of 5 approved`, 'docs'],
    ['Clinic slot booked', !!S.booking, S.booking ? `${S.booking.label}, ${S.booking.time}` : a === 5 ? 'Ready to book' : 'Unlocks when all documents are approved', a === 5 && !S.booking ? 'book' : null],
    ['Clinic visit and clearance', !!S.cleared, S.cleared ? 'Cleared by clinic staff' : 'Done by clinic staff at your visit', null],
  ];
  $('#clrSteps').innerHTML = steps.map(([t, ok, sub, go]) => `<div class="li"><span class="ib-ic ${ok ? 'ok' : 'gray'}">${icon(ok ? 'check' : 'clock')}</span><div class="li-main"><div class="li-t">${t}</div><div class="li-s">${esc(sub)}</div></div>${go && !ok ? `<button class="btn ghost sm" type="button" data-v="${go}">Go</button>` : ''}</div>`).join('');
}

// Side cards that fill the Book slot / My appointment pages before a visit is booked
function stepsCard() {
  const s = submitted(), ap = approved(), b = S.booking;
  const rows = [['Upload all 5 documents', `${s} of 5 uploaded`, s === 5], ['Get them approved', `${ap} of 5 approved`, ap === 5],
    ['Pick a date and time', b ? `${b.label}, ${b.time}` : 'Opens after approval', !!b], ['Show your pass at the clinic', 'Works even offline', !!S.cleared]];
  return `<div class="card"><div class="card-h"><h2>${icon('clip')}How booking works</h2></div><div class="list">${rows.map(([t, sub, ok], i) =>
    `<div class="li"><span class="step-n ${ok ? 'done' : ''}">${ok ? icon('check') : i + 1}</span><div class="li-main"><div class="li-t">${t}</div><div class="li-s">${esc(sub)}</div></div><span class="pill ${ok ? 'green' : 'gray'}">${ok ? 'Done' : 'To do'}</span></div>`).join('')}</div></div>`;
}
function bringCard() {
  const items = [['user', 'Your school ID', 'The clinic checks it against your account'], ['qr', 'Your MediPass pass', 'Open My appointment on your phone'],
    ['files', 'Original documents', 'In case the clinic asks to see them'], ['clock', 'Arrive 10 minutes early', 'Late arrivals may be moved to the next slot']];
  return `<div class="card"><div class="card-h"><h2>${icon('info')}What to bring on your visit</h2></div><div class="list">${items.map(([ic, t, sub]) =>
    `<div class="li"><span class="li-ic">${icon(ic)}</span><div class="li-main"><div class="li-t">${t}</div><div class="li-s">${sub}</div></div></div>`).join('')}</div></div>`;
}

function renderAppt() {
  const b = S.booking;
  $('#apptBody').innerHTML = !b
    ? `<div class="grid g-cal"><div class="stack"><div class="card"><div class="alert plain">${icon('qr')}<span>You don't have an appointment yet.${approved() === 5 ? '' : ' Booking unlocks once all 5 documents are approved.'}</span></div><div class="row"><button class="btn" type="button" data-v="${approved() === 5 ? 'book' : 'docs'}">${approved() === 5 ? 'Book a slot' : 'Go to documents'}</button></div></div>${stepsCard()}</div>${bringCard()}</div>`
    : `<div class="grid g-cal"><div class="card pass">
        <div class="pass-h"><div class="brand-ic">${icon('shield')}</div><div><b>MediPass clinic visit</b><span>${esc(LOC())}</span></div>${S.cleared ? '<span class="pill green">Cleared</span>' : '<span class="pill blue">Upcoming</span>'}</div>
        <div class="pass-big">${esc(b.label)}</div><div class="pass-time">${esc(b.time)}</div>
        <div class="pass-ref"><small>Reference code</small><b>${esc(refCode(b))}</b></div>
        <div class="kv"><div class="r"><span>Name</span><span>${esc(studentName())}</span></div><div class="r"><span>Documents</span><span>${approved()} of 5 approved</span></div><div class="r"><span>Bring</span><span>School ID</span></div></div>
      </div>
      <div class="stack"><div class="card"><div class="card-h"><h2>${icon('info')}Before your visit</h2></div><p class="muted">Arrive 10 minutes early and show this page (it works offline). If you can't make it, cancel so the slot opens up for other students.</p>
        <div class="row"><button class="btn ghost" type="button" data-v="book">Change date or time</button><button class="btn soft-red" type="button" id="cancel">Cancel appointment</button></div></div></div></div>`;
}
const refCode = b => 'MP-' + b.date.replace(/-/g, '').slice(2) + '-' + b.time.replace(/[^0-9]/g, '').padStart(4, '0') + (b.time.includes('PM') ? 'P' : 'A');

function renderStaff(a, s) {
  if (CLOUD && S.admin) renderStaffCloud(); else renderStaffLocal(a, s);
  renderSlotsAndStatus();
}
function renderStaffLocal(a, s) {
  const rv = count('Review'), rej = count('Rejected');
  $('#sStats').innerHTML = `
    <div class="stat"><small>Waiting for review</small><b>${rv}</b>${rv ? '<span class="pill amber">Needs action</span>' : '<span class="pill green">All clear</span>'}</div>
    <div class="stat"><small>Documents approved</small><b>${a} / 5</b><span class="pill ${a === 5 ? 'green' : 'gray'}">${a === 5 ? 'Complete' : 'In progress'}</span></div>
    <div class="stat"><small>Resubmissions requested</small><b>${rej}</b><span class="pill ${rej ? 'red' : 'gray'}">${rej ? 'Waiting for student' : 'None'}</span></div>
    <div class="stat"><small>Appointments</small><b>${S.booking ? 1 : 0}</b><span class="pill ${S.booking ? 'blue' : 'gray'}">${S.booking ? 'Booked' : 'None'}</span></div>`;
  const needs = DOCS.filter(d => st(d) === 'Review');
  $('#sNeeds').innerHTML = needs.length
    ? `<div class="list">${needs.map(d => `<div class="li"><span class="rv-ic amber">${icon('file')}</span><div class="li-main"><div class="li-t">${esc(d)}</div><div class="li-s">${esc(studentName())} · ${esc(S.docs[d].reason || '')}</div></div><button class="btn ghost sm" type="button" data-v="admin">Review</button></div>`).join('')}</div>`
    : `<div class="alert ok">${icon('check-c')}<span>No documents are waiting for your decision.</span></div>`;
  $('#sNext').innerHTML = S.booking
    ? `<div class="kv"><div class="r"><span>Student</span><span>${esc(studentName())}</span></div><div class="r"><span>Date</span><span>${esc(S.booking.label)}</span></div><div class="r"><span>Time</span><span>${esc(S.booking.time)}</span></div><div class="r"><span>Status</span><span>${S.cleared ? '<span class="pill green">Cleared</span>' : '<span class="pill blue">Upcoming</span>'}</span></div></div>`
    : `<p class="muted">No appointments booked yet.</p>`;

  const status = S.cleared ? '<span class="pill green">Cleared</span>' : a === 5 ? '<span class="pill blue">Documents approved</span>' : rej ? '<span class="pill red">Resubmission requested</span>' : rv ? '<span class="pill amber">Under review</span>' : s ? '<span class="pill gray">In progress</span>' : '<span class="pill gray">Not started</span>';
  $('#studentTable').innerHTML = `<div class="tbl"><div class="tr th"><span>Student</span><span>Documents</span><span>Status</span><span>Appointment</span><span></span></div>
    <div class="tr"><span class="who"><span class="av soft">${esc(initials(studentName()))}</span><span>${esc(studentName())}<small class="li-s">${A ? esc(A.no + ' · ' + A.course) : ''}</small></span></span><span>${s} of 5 · ${a} approved</span><span>${status}</span><span>${S.booking ? esc(S.booking.label + ', ' + S.booking.time) : '—'}</span><span><button class="btn ghost sm" type="button" data-v="admin">Review</button></span></div></div>`;

  $('#apptsList').innerHTML = S.booking
    ? `<div class="rv"><div class="rv-top"><span class="av soft">${esc(initials(studentName()))}</span><div class="li-main"><div class="li-t">${esc(studentName())} ${S.cleared ? '<span class="pill green">Cleared</span>' : '<span class="pill blue">Upcoming</span>'}</div><div class="li-s">${esc(S.booking.label)} · ${esc(S.booking.time)} · Ref ${esc(refCode(S.booking))}</div></div>
       <div class="li-acts">${S.cleared ? '' : `<button class="btn ghost sm" type="button" data-v="clearances">Clear student</button>`}<button class="btn soft-red sm" type="button" id="staffCancelAppt">Cancel</button></div></div></div>`
    : `<div class="alert plain">${icon('cal')}<span>No appointments booked yet.</span></div>`;
  renderClearLocal(a);
}
function renderSlotsAndStatus() {
  const dates = nextWeekdays(10);
  $('#slotTimes').innerHTML = SLOTS.map(t => { const off = S.slots.timesOff.includes(t); return `<button type="button" data-slot-t="${t}" class="${off ? 'closed' : 'open'}" aria-pressed="${!off}">${t}<small>${off ? 'Closed' : 'Open'}</small></button>`; }).join('');
  $('#slotDays').innerHTML = dates.map(d => { const off = S.slots.datesOff.includes(d); return `<button type="button" data-slot-d="${d}" class="${off ? 'closed' : 'open'}" aria-pressed="${!off}">${new Date(d + 'T00:00:00').toLocaleDateString('en-PH', { weekday: 'short', month: 'short', day: 'numeric' })}<small>${off ? 'Closed' : 'Open'}</small></button>`; }).join('');

  const svc = services;
  $('#svcList').innerHTML = svc
    ? [['Document OCR (OCR.space)', svc.ocr], ['Email updates (Brevo)', svc.email], ['Staff sign-in code', svc.staff], ['Cloud accounts (Auth0)', svc.authSetup], ['Database (Neon Postgres)', svc.database]].map(([t, ok]) => `<div class="r"><span>${t}</span><span><span class="pill ${ok ? 'green' : 'red'}">${ok ? 'Configured' : 'Not configured'}</span></span></div>`).join('')
    : `<p class="muted">Status not checked yet (needs internet).</p>`;
}
function renderClearLocal(a) {
  const ready = a === 5 && !!S.booking;
  const req = [['Health notes saved', !!S.note], ['All 5 documents approved', a === 5], ['Clinic visit booked', !!S.booking]];
  $('#clrList').innerHTML = `<div class="rv"><div class="rv-top"><span class="av soft">${esc(initials(studentName()))}</span><div class="li-main"><div class="li-t">${esc(studentName())} ${S.cleared ? '<span class="pill green">Cleared</span>' : '<span class="pill gray">Not cleared</span>'}</div>
      <div class="li-s">${req.map(([t, ok]) => `${ok ? '✓' : '○'} ${t}`).join(' · ')}</div></div>
      <div class="li-acts">${S.cleared ? `<button class="btn ghost sm" type="button" id="unclear">Undo</button>` : `<button class="btn soft-green sm" type="button" id="clearBtn" ${ready ? '' : 'disabled'}>${icon('award')}Mark as cleared</button>`}</div></div>
      ${S.cleared ? `<div class="rv-bar green">${icon('check-c')}Cleared on ${esc(new Date(S.cleared.at).toLocaleString())}</div>` : ready ? `<div class="rv-bar amber">${icon('info')}Ready: mark as cleared after the student's clinic visit.</div>` : `<div class="rv-bar">${icon('clock')}Can be cleared once all documents are approved and a visit is booked.</div>`}</div>`;
}

function userUI() {
  const a = !!S.admin;
  const sName = SP.name || SP.staffId || 'Clinic Staff';
  $$('.js-av').forEach(x => { x.textContent = initials(a ? sName : studentName()); });
  $$('.js-uname').forEach(x => { x.textContent = a ? sName : studentName(); });
  $$('.js-usub').forEach(x => { x.textContent = a ? `${SP.position} · LPU Cavite` : (A ? A.no : 'On this device'); });
}

/* --- notifications --- */
function notify(t, k = 'info') {
  S.inbox.unshift({ t: String(t).slice(0, 200), k, at: Date.now(), read: view === 'notif' });
  S.inbox = S.inbox.slice(0, 40);
  save();
}

/* --- booking --- */
function nextWeekdays(n) { const out = [], d = new Date(); d.setHours(0, 0, 0, 0); while (out.length < n) { d.setDate(d.getDate() + 1); if (d.getDay() % 6) out.push(iso(d)); } return out; }
function bookDates() { return nextWeekdays(10).filter(d => !S.slots.datesOff.includes(d)); }
function iso(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }

function renderAdmin(a, s) {
  const overall = a === 5 ? '<span class="pill green">All approved</span>' : count('Rejected') ? '<span class="pill red">Resubmission requested</span>' : count('Review') ? '<span class="pill amber">Under review</span>' : s ? '<span class="pill blue">In progress</span>' : '<span class="pill gray">Nothing yet</span>';
  $('#adminSummary').innerHTML = (CLOUD && S.admin ? `<div class="pick">${pickerHtml()}</div>` : '') + `
    <div class="r"><span>Documents submitted</span><span>${s} of 5</span></div>
    <div class="r"><span>Approved</span><span>${a}</span></div>
    <div class="r"><span>Waiting for your decision</span><span>${count('Review')}</span></div>
    <div class="r"><span>Overall status</span><span>${overall}</span></div>
    <div class="r"><span>Student</span><span>${esc(studentName())}</span></div>
    <div class="r"><span>Student number</span><span>${A ? esc(A.no) : '—'}</span></div>
    <div class="r"><span>Program</span><span>${A ? esc(A.course + ' · ' + A.year) : '—'}</span></div>
    <div class="r"><span>Blood type</span><span>${A && A.blood ? esc(A.blood) : '—'}</span></div>
    <div class="r"><span>Allergies</span><span>${A && A.allergies ? esc(A.allergies) : '—'}</span></div>
    <div class="r"><span>Conditions / medications</span><span>${A && (A.conditions || A.meds) ? esc([A.conditions, A.meds].filter(Boolean).join(' · ')) : '—'}</span></div>
    <div class="r"><span>Booked slot</span><span>${S.booking ? esc(S.booking.label + ', ' + S.booking.time) : 'Not yet booked'}</span></div>
    <div class="r"><span>Email updates</span><span>${S.mail ? esc(mask(S.mail.email)) : 'Off'}</span></div>`;

  const items = DOCS.filter(d => st(d) !== 'Missing');
  $('#adminList').innerHTML = items.map(d => {
    const i = DOCS.indexOf(d), x = S.docs[d], t = st(d);
    const tone = { Approved: 'green', Rejected: 'red', Review: 'amber' }[t] || '';
    const meta = [esc(x.name)];
    if (x.ocr) meta.push(wordsTxt(x.ocr.words) + ' read' + (x.ocr.engine ? ' (engine ' + x.ocr.engine + ')' : ''));
    if (x.ocr && x.ocr.matched.length) meta.push('found: ' + esc(x.ocr.matched.join(', ')));
    const busy = t === 'Queued' || t === 'Checking';
    const acts = busy ? pill(t) : `${t !== 'Approved' ? `<button class="btn soft-green sm" type="button" data-ap="${i}">${icon('check')}Approve</button>` : ''}${t !== 'Rejected' ? `<button class="btn soft-red sm" type="button" data-rj="${i}">${icon('x')}Reject</button>` : ''}`;
    let bar = '';
    if (t === 'Approved') bar = `<div class="rv-bar green">${icon('check-c')}${x.source === 'staff' ? 'Approved by clinic staff' : 'Auto-approved by the OCR check'}</div>`;
    if (t === 'Rejected') bar = `<div class="rv-bar red">${icon('alert')}Resubmission requested${x.reason ? ': ' + esc(x.reason) : ''}</div>`;
    if (t === 'Review') bar = `<div class="rv-bar amber">${icon('info')}Needs your decision${x.reason ? ': ' + esc(x.reason) : ''}</div>`;
    if (busy) bar = `<div class="rv-bar">${icon('clock')}Waiting for the automatic OCR check</div>`;
    const box = rejecting === d ? `<div class="rv-rej"><label for="rejReason">${icon('alert')}Write rejection reason (shown to the student and sent by email):</label>
        <textarea id="rejReason" maxlength="120">Document is blurry and unreadable. Please resubmit a clearer scan.</textarea>
        <div class="row"><button class="btn sm" type="button" data-rjsend="${i}">Send rejection</button><button class="btn ghost sm" type="button" data-rjcancel="1">Cancel</button></div></div>` : '';
    return `<div class="rv"><div class="rv-top"><div class="rv-ic ${tone}">${icon('file')}</div>
      <div class="li-main"><div class="li-t">${esc(d)}</div><div class="li-s">${meta.join(' · ')}</div></div>
      <div class="li-acts">${acts}</div></div>${box || bar}</div>`;
  }).join('') || `<div class="alert plain">${icon('info')}<span>No documents submitted yet.</span></div>`;
}

function renderBook(a) {
  const el = $('#bookBody');
  if (S.booking) {
    el.innerHTML = `<div class="grid g-cal"><div class="card">
      <div class="ticket">${icon('check-c')}<div><div class="muted">You're booked for your clinic visit</div><div class="big">${esc(S.booking.label)}</div><div>${esc(S.booking.time)} · ${esc(LOC())}</div></div></div>
      <div class="row"><button class="btn" type="button" data-v="appt">${icon('qr')}View my appointment</button><button class="btn ghost" type="button" id="rebook">Change date or time</button><button class="btn soft-red" type="button" id="cancel">Cancel</button></div></div></div>`;
    return;
  }
  if (a < 5) {
    const missing = DOCS.filter(d => st(d) !== 'Approved');
    el.innerHTML = `<div class="grid g-cal"><div class="card"><div class="card-h"><h2>${icon('lock')}Booking is locked</h2></div>
      <div class="alert warn">${icon('alert')}<span>Booking unlocks once all 5 documents are approved (${a}/5 approved so far).</span></div>
      <div class="list">${missing.map(d => `<div class="li"><div class="li-main"><div class="li-t">${esc(d)}</div></div>${pill(st(d))}</div>`).join('')}</div>
      <div class="row"><button class="btn" type="button" data-v="docs">Go to documents</button></div></div><div class="stack">${stepsCard()}${bringCard()}</div></div>`;
    return;
  }
  const dates = bookDates();
  const times = SLOTS.filter(t => !S.slots.timesOff.includes(t));
  if (!dates.length || !times.length) {
    el.innerHTML = `<div class="card"><div class="alert warn">${icon('alert')}<span>The clinic has no open slots in the next two weeks. Please check again later.</span></div></div>`;
    return;
  }
  if (selDate && !dates.includes(selDate)) selDate = null;
  if (selTime && !times.includes(selTime)) selTime = null;
  if (!cal) { const f = new Date(dates[0] + 'T00:00:00'); cal = { y: f.getFullYear(), m: f.getMonth() }; }
  const first = new Date(cal.y, cal.m, 1), days = new Date(cal.y, cal.m + 1, 0).getDate(), today = iso(new Date());
  const minYM = dates[0].slice(0, 7), maxYM = dates[dates.length - 1].slice(0, 7), ym = `${cal.y}-${String(cal.m + 1).padStart(2, '0')}`;
  let cells = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map(x => `<div class="dow">${x}</div>`).join('');
  cells += '<div></div>'.repeat(first.getDay());
  for (let n = 1; n <= days; n++) {
    const id = `${ym}-${String(n).padStart(2, '0')}`, avail = dates.includes(id);
    cells += `<button type="button" class="d${avail ? ' av' : ''}${id === selDate ? ' sel' : ''}${id === today ? ' today' : ''}" ${avail ? `data-d="${id}" aria-label="${fmtDate(id)}"` : 'disabled'}${id === selDate ? ' aria-pressed="true"' : ''}>${n}</button>`;
  }
  const label = selDate ? new Date(selDate + 'T00:00:00').toLocaleDateString('en-PH', { month: 'long', day: 'numeric' }) : '';
  el.innerHTML = `<div class="grid g-cal">
    <div class="card"><div class="card-h"><h2>${icon('cal')}Select a date</h2></div>
      <div class="alert ok">${icon('check-c')}<span>All your documents have been approved. You may now book your clinic slot for final verification.</span></div>
      <div class="cal-h"><button class="icon-btn" type="button" data-cal="-1" aria-label="Previous month" ${ym <= minYM ? 'disabled' : ''}>${icon('chev-l')}</button>
        <b>${first.toLocaleDateString('en-PH', { month: 'long', year: 'numeric' })}</b>
        <button class="icon-btn" type="button" data-cal="1" aria-label="Next month" ${ym >= maxYM ? 'disabled' : ''}>${icon('chev-r')}</button></div>
      <div class="cal">${cells}</div>
      <div class="legend"><span><i class="lg-av"></i>Available</span><span><i class="lg-sel"></i>Selected</span><span><i class="lg-un"></i>Unavailable</span></div>
    </div>
    <div class="stack">
      <div class="card"><div class="card-h"><h2>${icon('clock')}Select a time${label ? ' — ' + esc(label) : ''}</h2></div>
        ${selDate ? `<div class="slots" role="group" aria-label="Time slot">${SLOTS.map(t => S.slots.timesOff.includes(t)
          ? `<button type="button" class="closed" disabled>${t}</button>`
          : `<button type="button" data-t="${t}" class="${t === selTime ? 'sel' : ''}" aria-pressed="${t === selTime}">${t}</button>`).join('')}</div>
          ${S.slots.timesOff.length ? '<p class="muted tiny">Crossed-out times are closed by the clinic.</p>' : ''}` : '<p class="muted">Pick a date first.</p>'}
      </div>
      <div class="card"><div class="card-h"><h2>${icon('file')}Booking summary</h2></div>
        <div class="kv"><div class="r"><span>Student</span><span>${esc(studentName())}</span></div><div class="r"><span>Date</span><span>${selDate ? esc(fmtDate(selDate)) : '—'}</span></div><div class="r"><span>Time</span><span>${selTime || '—'}</span></div><div class="r"><span>Location</span><span>${esc(LOC())}</span></div></div>
        <button class="btn block" type="button" id="confirm" ${selDate && selTime ? '' : 'disabled'}>${icon('check')}Confirm booking</button>
      </div>
    </div></div>`;
}

/* ===================== API CLIENT ===================== */
class NetError extends Error { constructor(kind, message) { super(message); this.kind = kind; } }

// Calls our own /api functions. Throws NetError for offline/timeouts; returns { status, data } otherwise.
async function api(path, { method = 'POST', body, headers = {}, timeout = 65000, auth = false } = {}) {
  if (!navigator.onLine) throw new NetError('offline', 'You are offline.');
  // Cloud accounts: attach the Auth0 access token (refreshed automatically when it expires).
  if (auth && CLOUD) {
    try { headers = { ...headers, Authorization: 'Bearer ' + await cloudToken() }; }
    catch { throw new NetError('auth', 'Your sign-in expired. Please sign in again.'); }
  }
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeout);
  try {
    const r = await fetch(path, {
      method, signal: ac.signal, cache: 'no-store',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await r.json().catch(() => ({}));
    if (data && data.offline) throw new NetError('offline', 'You are offline.'); // reply made by the service worker
    return { status: r.status, data };
  } catch (e) {
    if (e instanceof NetError) throw e;
    throw new NetError(e.name === 'AbortError' ? 'timeout' : 'network', e.name === 'AbortError' ? 'The server took too long to respond.' : 'Could not reach the MediPass server.');
  } finally { clearTimeout(t); }
}

let services = null; // what the server has configured (from /api/status)
async function checkServices() {
  try {
    const { status, data } = await api('/api/status', { method: 'GET', timeout: 10000 });
    if (status !== 200) throw new Error();
    services = data;
    const warn = [];
    if (!data.ocr) warn.push('Document verification (OCR.space) is not configured on the server yet, so uploads will wait in the queue.');
    $('#svcWarn').textContent = warn.join(' ');
    $('#svcWarn').hidden = !warn.length;
    if (!data.email) msg('#mailStat', 'Email sending is not configured on the server yet. You can still save your address.', 'warn');
    render();
  } catch { /* offline or server unreachable: leave the UI as is */ }
}

/* ===================== UPLOADS + OFFLINE QUEUE (IndexedDB) ===================== */
// Files wait in IndexedDB until the server has checked them, so an upload made offline is not lost.
const idb = (() => {
  let p;
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open('medipass', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('queue', { keyPath: 'docType' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const tx = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => {
    const t = db.transaction('queue', mode); const req = fn(t.objectStore('queue'));
    t.oncomplete = () => res(req && req.result); t.onerror = () => rej(t.error); }); };
  return {
    put: v => tx('readwrite', s => s.put(v)),
    get: k => tx('readonly', s => s.get(k)),
    all: () => tx('readonly', s => s.getAll()),
    del: k => tx('readwrite', s => s.delete(k)),
    clear: () => tx('readwrite', s => s.clear()),
  };
})();

// The OCR service accepts files up to 1 MB, so photos are compressed until they fit.
const MAX_FILE = 1024 * 1024, TARGET = 950 * 1024, MAX_IMG_IN = 15 * 1024 * 1024, MAX_SIDE = 1800;

const blobToB64 = b => new Promise((res, rej) => {
  const fr = new FileReader();
  fr.onload = () => res(String(fr.result).split(',')[1]);
  fr.onerror = () => rej(fr.error);
  fr.readAsDataURL(b);
});

// Photos are shrunk (max 1800px, then lower quality/size if needed) to fit under 1 MB but stay sharp enough for OCR.
async function prepare(file) {
  if (file.type === 'application/pdf') {
    if (file.size > MAX_FILE) throw new Error('PDF is too large. The limit is 1 MB. Try a photo of the page instead.');
    return { mimeType: 'application/pdf', content: await blobToB64(file) };
  }
  if (file.size > MAX_IMG_IN) throw new Error('Image is too large (max 15 MB before resizing).');
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error('This image could not be opened. It may be damaged; try another photo.'); }
  let side = Math.min(MAX_SIDE, Math.max(bmp.width, bmp.height)), q = 0.85, blob = null;
  const c = document.createElement('canvas');
  for (let i = 0; i < 8; i++) {
    const k = side / Math.max(bmp.width, bmp.height);
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    blob = await new Promise(r => c.toBlob(r, 'image/jpeg', q));
    if (!blob) throw new Error('Could not process this image.');
    if (blob.size <= TARGET) break;
    if (q > 0.6) q -= 0.1; else side = Math.round(side * 0.8);
  }
  bmp.close && bmp.close();
  if (blob.size > MAX_FILE) throw new Error('Image is still too large after compressing. Try cropping it to just the document.');
  return { mimeType: 'image/jpeg', content: await blobToB64(blob) };
}

async function onFile(file, docType) {
  const okType = ['application/pdf', 'image/jpeg', 'image/png'].includes(file.type);
  if (!okType) return toast('Only JPG, PNG or PDF files are accepted.', 'err');
  let prepared;
  try { prepared = await prepare(file); } catch (e) { return toast(e.message, 'err'); }
  try { await idb.put({ docType, name: file.name.slice(0, 100), ...prepared, at: Date.now() }); }
  catch { return toast('Could not save the file on this device. Check that storage is allowed for this site.', 'err'); }
  S.docs[docType] = { name: file.name.slice(0, 100), status: 'Queued', note: navigator.onLine ? 'Uploading…' : 'Saved offline. It will be verified automatically when you are back online.' };
  save(); render();
  if (!navigator.onLine) toast('You are offline. The file is saved and will be checked when you reconnect.');
  processQueue();
}

let processing = false;
async function processQueue() {
  if (processing || !navigator.onLine) return;
  processing = true;
  try {
    const items = await idb.all();
    for (const item of items) {
      if (!navigator.onLine) break;
      const d = item.docType;
      if (!DOCS.includes(d)) { await idb.del(d); continue; }
      S.docs[d] = { ...(S.docs[d] || {}), name: item.name, status: 'Checking', note: 'Reading your document (OCR)…' };
      delete S.docs[d].reason; delete S.docs[d].mailLine;
      render();
      let r;
      try {
        r = await api('/api/verify', { auth: !!CLOUD, body: { docType: d, name: item.name, mimeType: item.mimeType, content: item.content, email: S.mail ? S.mail.email : undefined } });
      } catch (e) {
        // Offline / network / timeout: keep it in the queue and try again later.
        S.docs[d] = { name: item.name, status: 'Queued', note: e.kind === 'offline' ? 'Saved offline. It will be verified automatically when you are back online.' : e.message + ' It will be retried automatically.' };
        save(); render();
        break;
      }
      const { status, data } = r;
      if (status === 200 && data.verdict) {
        await idb.del(d);
        applyVerdict(d, item.name, data);
      } else if (status === 401 || status === 403) {
        // Cloud accounts: signed out or profile not finished. Keep the file and retry after signing in.
        S.docs[d] = { name: item.name, status: 'Queued', note: (data.message || 'Please sign in again.') + ' Your file is saved.' };
        save(); render();
        toast(data.message || 'Please sign in again. Your file is saved.', 'err');
        break;
      } else if (status >= 500 || status === 429) {
        // Server-side or temporary problem (e.g. service not configured, quota): keep the file and retry later.
        S.docs[d] = { name: item.name, status: 'Queued', note: (data.message || 'The verification service is unavailable.') + ' Waiting to retry.' };
        save(); render();
        toast(data.message || 'Verification service unavailable. Your file is saved and will be retried.', 'err');
        break;
      } else {
        // The file itself was refused (wrong type, too large, unreadable…): ask for a new file.
        await idb.del(d);
        S.docs[d] = { name: item.name, status: 'Rejected', source: 'auto', reason: data.message || 'The file was not accepted. Please upload a different file.' };
        notify(`Your ${d.toLowerCase()} was not accepted: ${S.docs[d].reason}`, 'err');
        save(); render();
        toast(data.message || 'The file was not accepted.', 'err');
      }
    }
  } catch { toast('Something went wrong with the upload queue. Try again.', 'err'); }
  finally { processing = false; render(); }
}

function applyVerdict(d, name, data) {
  const status = { accepted: 'Approved', rejected: 'Rejected', review: 'Review' }[data.verdict];
  const doc = { name, status, source: 'auto', ocr: { words: data.words, confidence: data.confidence, matched: data.matched || [], engine: [2, 3].includes(data.engine) ? data.engine : null } };
  if (data.verdict !== 'accepted' && data.reason) doc.reason = data.reason;
  if (data.notify && data.notify.requested) doc.mailLine = data.notify.sent ? `Email sent to ${data.notify.to}` : `Email not sent: ${data.notify.message}`;
  S.docs[d] = doc;
  notify({ accepted: `Your ${d.toLowerCase()} was verified and accepted.`, rejected: `Please resubmit your ${d.toLowerCase()}: ${data.reason}`, review: `Your ${d.toLowerCase()} was received and is waiting for a quick check by clinic staff.` }[data.verdict],
    { accepted: 'ok', rejected: 'err', review: 'info' }[data.verdict]);
  if (CLOUD && data.state) cloudApply(data.state);   // the server saved it; use its copy
  save(); render();
  const t = { accepted: [`${d} verified and accepted.`, 'ok'], rejected: [`${d} needs to be resubmitted: ${data.reason}`, 'err'], review: [`${d} received. Clinic staff will check it.`, ''] }[data.verdict];
  toast(t[0], t[1]);
}

// Remove an uploaded file (also drops it from the offline queue). Booking stays, but clearance is undone.
async function removeDoc(d) {
  if (!S.docs[d] || st(d) === 'Checking') return;
  if (!confirm(`Remove your ${d.toLowerCase()}? You'll need to upload it again.`)) return;
  try { await idb.del(d); } catch { /* not in the queue */ }
  if (CLOUD) {
    if (['Queued', 'Checking'].includes(st(d))) { delete S.docs[d]; save(); render(); return toast(`${d} removed.`); }
    return cloudPatch({ action: 'remove', doc: d }, `${d} removed.`);
  }
  delete S.docs[d];
  if (S.cleared) S.cleared = null;
  notify(`You removed your ${d.toLowerCase()}.`, 'info');
  save(); render(); toast(`${d} removed.`);
}

/* ===================== CLINIC STAFF REVIEW ===================== */
function signOutStaff() { try { sessionStorage.removeItem('mpStaff'); } catch { /* ignore */ } S.admin = false; save(); }

async function staffDecision(d, event, reason) {
  if (CLOUD) {
    const r = await staffReview(PICK, event === 'approved' ? 'approve' : 'reject', { doc: d, reason });
    if (r) { SP.stats[event === 'approved' ? 'approved' : 'rejected']++; saveSP(); toast(`${d} ${event}.${emailNote(r.email)}`, r.email && r.email.requested && !r.email.sent ? 'err' : 'ok'); }
    return;
  }
  const doc = S.docs[d];
  doc.status = event === 'approved' ? 'Approved' : 'Rejected';
  doc.source = 'staff';
  if (event === 'approved') delete doc.reason; else doc.reason = reason;
  delete doc.mailLine;
  SP.stats[event === 'approved' ? 'approved' : 'rejected']++; saveSP();
  if (event === 'approved') notify(`Clinic staff approved your ${d.toLowerCase()}.`, 'ok');
  else { notify(`Clinic staff asked you to resubmit your ${d.toLowerCase()}: ${reason}`, 'err'); S.cleared = null; }
  save(); render();
  if (!S.mail) return toast(`${d} ${event}. (Student has no email address saved.)`, 'ok');
  try {
    const { status, data } = await api('/api/notify', {
      body: { email: S.mail.email, docType: d, event, reason }, headers: { 'X-Staff-Code': staffCode() }, timeout: 20000 });
    if (status === 200 && data.sent) { doc.mailLine = `Email sent to ${data.to}`; toast(`${d} ${event}. Email sent to ${data.to}.`, 'ok'); }
    else {
      doc.mailLine = `Email not sent: ${data.message || 'unknown error'}`;
      toast(`${d} ${event}, but the email was not sent: ${data.message || 'unknown error'}`, 'err');
      if (status === 401) signOutStaff();
    }
  } catch (e) { doc.mailLine = 'Email not sent: ' + e.message; toast(`${d} ${event}, but the email was not sent: ${e.message}`, 'err'); }
  save(); render();
}

async function sendCleared() {
  if (!S.mail) return toast('Student marked as cleared. (No email address saved.)', 'ok');
  try {
    const { status, data } = await api('/api/notify', { body: { email: S.mail.email, event: 'cleared' }, headers: { 'X-Staff-Code': staffCode() }, timeout: 20000 });
    if (status === 200 && data.sent) toast(`Student marked as cleared. Email sent to ${data.to}.`, 'ok');
    else { toast(`Marked as cleared, but the email was not sent: ${data.message || 'unknown error'}`, 'err'); if (status === 401) signOutStaff(); }
  } catch (e) { toast(`Marked as cleared, but the email was not sent: ${e.message}`, 'err'); }
}

/* ===================== EMAIL UPDATES ===================== */
function mailUI() {
  if (S.mail) { $('#email').value = S.mail.email; $('#consent').checked = true; }
  $('#mailOff').hidden = !S.mail;
  if (S.mail && !$('#mailStat').textContent) msg('#mailStat', `Email updates are on for ${mask(S.mail.email)}.`, 'ok');
}
function saveMail(e) {
  e.preventDefault();
  const m = normEmail($('#email').value);
  if (!m) return msg('#mailStat', 'Enter a valid email address, e.g. juan.delacruz@gmail.com.', 'err');
  if (!$('#consent').checked) return msg('#mailStat', 'Tick the box to agree to receive emails, or use Turn off.', 'err');
  if (CLOUD) { cloudPatch({ action: 'mail', email: m, consent: true }).then(ok => { if (ok) { mailUI(); msg('#mailStat', `Saved. Email updates are on for ${mask(m)}. Check your spam folder if they don't arrive.`, 'ok'); } }); return; }
  S.mail = { email: m, consent: true }; save(); mailUI();
  msg('#mailStat', `Saved. Email updates are on for ${mask(m)}. Check your spam folder if they don't arrive.${services && !services.email ? ' (Email is not configured on the server yet.)' : ''}`, 'ok');
}

/* ===================== ACCOUNTS & SIGN-IN ===================== */
// Student accounts live on this device (no server database in this project).
// The password is never stored: only a PBKDF2-SHA256 hash (150,000 iterations, random 16-byte salt).
// Student number: a 4-digit year then 1–3 dash-separated groups (e.g. 2020-0-00000, 2024-00123-CV-0), or 6–12 plain digits
const NO_RE = /^(\d{4}(-[A-Z0-9]{1,6}){1,3}|\d{6,12})$/;
const PH_RE = /^(?:\+?63|0)9\d{9}$/;
const ACCT_FIELDS = ['first', 'last', 'no', 'campus', 'course', 'year', 'email', 'phone', 'dob', 'sex', 'blood', 'allergies', 'conditions', 'meds', 'ecName', 'ecRel', 'ecPhone'];
const txt = (v, n) => String(v || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, n);
const normPhone = v => { const d = String(v || '').replace(/[\s\-().]/g, ''); return PH_RE.test(d) ? d.replace(/^\+?63/, '0') : null; };
const fmtPhone = p => (p ? p.replace(/^(\d{4})(\d{3})(\d{4})$/, '$1 $2 $3') : '');

function loadAcct() {
  try {
    const a = JSON.parse(localStorage.getItem('mpAcct'));
    if (!a || !NO_RE.test(a.no) || !a.hash || !a.salt) return null;
    const out = { salt: String(a.salt), hash: String(a.hash), iter: Number(a.iter) || 150000, created: Number(a.created) || Date.now() };
    for (const k of ACCT_FIELDS) out[k] = txt(a[k], k === 'email' ? 254 : 100);
    return out;
  } catch { return null; }
}
let A = loadAcct();
const saveAcct = () => { try { localStorage.setItem('mpAcct', JSON.stringify(A)); } catch { toast('Could not save your account on this device.', 'err'); } };
const loadStaffProf = () => { try { const p = JSON.parse(localStorage.getItem('mpStaffProf')) || {}; return { staffId: txt(p.staffId, 30), name: txt(p.name, 60), position: txt(p.position, 30) || 'Clinic Nurse', email: txt(p.email, 254), phone: txt(p.phone, 20), since: Number(p.since) || 0, stats: { approved: Number(p.stats?.approved) || 0, rejected: Number(p.stats?.rejected) || 0, cleared: Number(p.stats?.cleared) || 0 } }; } catch { return { staffId: '', name: '', position: 'Clinic Nurse', email: '', phone: '', since: 0, stats: { approved: 0, rejected: 0, cleared: 0 } }; } };
let SP = loadStaffProf();
const saveSP = () => { try { localStorage.setItem('mpStaffProf', JSON.stringify(SP)); } catch { /* ignore */ } };
const studentSignedIn = () => { try { return !!A && localStorage.getItem('mpSess') === A.no; } catch { return false; } };

const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function hashPw(pw, saltB64, iter) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64(saltB64), iterations: iter }, key, 256);
  return b64(bits);
}
const newSalt = () => b64(crypto.getRandomValues(new Uint8Array(16)));
const sameStr = (x, y) => { if (x.length !== y.length) return false; let d = 0; for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i); return d === 0; };
function pwScore(pw) { let n = 0; if (pw.length >= 8) n++; if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) n++; if (/\d/.test(pw) && /[a-z]/i.test(pw)) n++; if (/[^a-z0-9]/i.test(pw) || pw.length >= 12) n++; return n; }
// Same rule as Auth0's default password policy: 8+ characters with lowercase, uppercase and a number.
const pwOk = pw => pw.length >= 8 && /\d/.test(pw) && /[a-z]/.test(pw) && /[A-Z]/.test(pw);

/* --- screens --- */
const brand = (sub, ic = 'shield') => `<div class="as-brand"><span class="as-mark">${icon(ic)}</span><span><b>MediPass</b><small>${sub}</small></span></div>`;
const floater = (cls, dot, ic, t, s) => `<div class="as-float ${cls}"><span class="dot ${dot}">${icon(ic)}</span><div><b>${t}</b><small>${s}</small></div></div>`;
const feats = list => `<ul class="as-feats">${list.map(([ic, t, s]) => `<li>${icon(ic)}<div><b>${t}</b><span>${s}</span></div></li>`).join('')}</ul>`;
const SIDE = {
  student: `${brand('LPU Cavite · Health Clearance Portal')}
    <div class="as-mid"><h2>Get health-cleared for enrollment, <em>without the clinic line.</em></h2>
      <p>Upload your 5 clinic documents, get them checked in seconds, and book your clinic visit, all from your phone.</p>
      <div class="as-visual"><div class="as-art">${ILLO.clip}</div>
        ${floater('f1', 'green', 'check', 'Medical certificate', 'Approved automatically')}
        ${floater('f2', 'amber', 'cal', 'Clinic visit booked', 'Mon, 9:00 AM · LPU Cavite Clinic')}
        ${floater('f3', 'red', 'mail', 'Email update sent', 'Your chest X-ray was accepted')}</div></div>
    ${feats([['check-c', 'Auto-checked', 'Each file is read by OCR'], ['mail', 'Email updates', 'Know as soon as it\'s checked'], ['download', 'Works offline', 'Install it like an app']])}`,
  register: `${brand('LPU Cavite · Student registration')}
    <div class="as-mid"><h2>Create your account, <em>then you're 3 steps away.</em></h2>
      <p>Use your official student number. Your account and health details stay on this device.</p>
      <ol class="as-steps"><li><i>1</i><div><b>Register</b><span>Fill in your student details and create your account</span></div></li>
        <li><i>2</i><div><b>Submit documents</b><span>Upload your 5 required health documents online</span></div></li>
        <li><i>3</i><div><b>Get cleared</b><span>Book your clinic slot once everything is approved</span></div></li></ol></div>
    ${feats([['lock', 'Private', 'Password stored as a hash'], ['check-c', 'Fast', 'Most files checked in seconds'], ['bell', 'Updates', 'In-app and by email']])}`,
  registerCloud: `${brand('LPU Cavite · Student registration')}
    <div class="as-mid"><h2>Almost there, <em>then you're 3 steps away.</em></h2>
      <p>Your MediPass account works on any device. Use your official student number so the clinic can match your records.</p>
      <ol class="as-steps"><li><i>1</i><div><b>Complete your profile</b><span>Tell the clinic who you are (one time only)</span></div></li>
        <li><i>2</i><div><b>Submit documents</b><span>Upload your 5 required health documents online</span></div></li>
        <li><i>3</i><div><b>Get cleared</b><span>Book your clinic slot once everything is approved</span></div></li></ol></div>
    ${feats([['lock', 'Secure sign-in', 'Handled by Auth0'], ['check-c', 'Fast', 'Most files checked in seconds'], ['users', 'Any device', 'Phone, laptop or tablet']])}`,
  staff: `${brand('Clinic Staff Portal · LPU Cavite', 'chip')}
    <div class="as-mid"><h2>Review, schedule and clear, <em>all in one place.</em></h2>
      <p>Only the documents the automatic check can't decide on reach you, so the clinic line stays short.</p>
      <div class="as-visual"><div class="as-art">${ILLO.clinic}</div>
        ${floater('f1', 'amber', 'review', 'Dental certificate', 'Needs your review')}
        ${floater('f2', 'green', 'award', 'Juan D. is cleared', 'Email sent to the student')}
        ${floater('f3', 'blue', 'cal', 'Slots updated', 'Dec 24 closed for the holiday')}</div></div>
    ${feats([['file', 'Document review', 'Approve or send back'], ['cal', 'Schedules', 'Open or close slots'], ['shield', 'Clearance', 'Issue the final OK']])}`,
};
function showAuth(mode = 'login') {
  document.body.classList.add('signed-out'); $('#splash').hidden = true;
  $('#auth').hidden = false; $('#shell').hidden = true; $('#bNav').hidden = true;
  $('#auth').dataset.mode = mode;
  ['login', 'register', 'staff', 'forgot'].forEach(m => { $('#a' + m[0].toUpperCase() + m.slice(1)).hidden = m !== mode; });
  $('#authSide').innerHTML = SIDE[mode === 'staff' ? 'staff' : mode === 'register' ? (CLOUD ? 'registerCloud' : 'register') : 'student'];
  $('#authSide').classList.toggle('dark', mode === 'staff');
  document.querySelector('meta[name=theme-color]').setAttribute('content', mode === 'staff' ? '#1c1d2e' : '#8b0000');
  if (mode === 'register') regModeUI();
  if (mode === 'register' && !CLOUD) { $('#regWarn').hidden = !A; if (A) $('#regWarn').innerHTML = `${icon('alert')}<span>This device already has an account (${esc(A.no)}). Creating a new account replaces it and deletes its saved data on this device.</span>`; }
  if (mode === 'login' && A) $('#lNo').value = A.no;
  if (mode === 'staff' && SP.staffId) $('#sId').value = SP.staffId;
  ['#loginMsg', '#regMsg', '#sLoginMsg'].forEach(x => msg(x, '', ''));
  window.scrollTo(0, 0);
}
function enterApp() {
  document.body.classList.remove('signed-out'); $('#splash').hidden = true; SETUP = false;
  if (CLOUD && !S.admin) cloudAccountText();
  $('#auth').hidden = true; $('#shell').hidden = false; $('#bNav').hidden = false;
  if (!S.mail && A && A.email && !$('#email').value) $('#email').value = A.email;
  if (S.admin) fillStaffForm();
  render(); roleUI(); show(home()); mailUI();
  if (navigator.onLine) { checkServices(); processQueue(); }
}

/* --- student register / login / logout --- */
async function register(e) {
  e.preventDefault();
  const v = id => $('#' + id).value;
  const first = txt(v('rFirst'), 40), last = txt(v('rLast'), 40), no = txt(v('rNo'), 20).toUpperCase();
  const email = normEmail(v('rEmail')), phone = normPhone(v('rPhone')), pw = v('rPw');
  const err = !first || !last ? 'Enter your first and last name.'
    : !NO_RE.test(no) ? 'Enter your student number as shown on your school ID, e.g. 2020-0-00000.'
    : !email ? 'Enter a valid email address.'
    : !phone ? 'Enter a valid PH mobile number, e.g. 0917 123 4567.'
    : CLOUD && (SETUP || !PWLOGIN) ? (!$('#rAgree').checked ? 'Please agree to the terms and privacy notice to continue.' : '')
    : !pwOk(pw) ? 'Use a password with at least 8 characters, including uppercase, lowercase and a number.'
    : pw !== v('rPw2') ? 'The two passwords do not match.'
    : !$('#rAgree').checked ? 'Please agree to the terms and privacy notice to continue.' : '';
  if (err) return msg('#regMsg', err, 'err');
  if (CLOUD) {
    const profile = { first, last, no, campus: txt(v('rCampus'), 40) || 'LPU Cavite', course: txt(v('rCourse'), 60), year: txt(v('rYear'), 30), email, phone };
    return SETUP || !PWLOGIN ? cloudRegister(profile) : cloudSignup(profile, pw);
  }
  if (A && A.no !== no && !confirm(`Replace the account ${A.no} on this device? Its saved data will be deleted.`)) return;
  if (A && A.no !== no) wipeLocal();
  const salt = newSalt(), iter = 150000;
  msg('#regMsg', 'Creating your account…', 'info');
  A = { first, last, no, campus: 'LPU Cavite', course: txt(v('rCourse'), 60), year: txt(v('rYear'), 30), email, phone, dob: '', sex: '', blood: '', allergies: '', conditions: '', meds: '', ecName: '', ecRel: '', ecPhone: '', salt, iter, hash: await hashPw(pw, salt, iter), created: Date.now() };
  saveAcct();
  try { localStorage.setItem('mpSess', A.no); } catch { /* ignore */ }
  $('#regForm').reset();
  notify(`Welcome to MediPass, ${first}! Start by uploading your 5 clinic documents.`, 'ok');
  enterApp();
  toast('Account created. Welcome!', 'ok');
}
async function login(e) {
  e.preventDefault();
  const lock = Number(sessionStorage.getItem('mpLock') || 0);
  if (Date.now() < lock) return msg('#loginMsg', `Too many attempts. Try again in ${Math.ceil((lock - Date.now()) / 1000)} seconds.`, 'err');
  const no = txt($('#lNo').value, 20).toUpperCase(), pw = $('#lPw').value;
  if (!no || !pw) return msg('#loginMsg', 'Enter your student number and password.', 'err');
  if (!A) return msg('#loginMsg', 'No account found on this device yet. Tap "Register here" below to create one.', 'err');
  msg('#loginMsg', 'Signing in…', 'info');
  const ok = A.no === no && sameStr(await hashPw(pw, A.salt, A.iter), A.hash);
  if (!ok) {
    const n = Number(sessionStorage.getItem('mpFails') || 0) + 1;
    sessionStorage.setItem('mpFails', String(n));
    if (n >= 5) { sessionStorage.setItem('mpLock', String(Date.now() + 30000)); sessionStorage.setItem('mpFails', '0'); }
    return msg('#loginMsg', n >= 5 ? 'Too many attempts. Wait 30 seconds and try again.' : 'Incorrect student number or password.', 'err');
  }
  sessionStorage.removeItem('mpFails');
  try { localStorage.setItem('mpSess', A.no); } catch { /* ignore */ }
  $('#lPw').value = '';
  S.admin = false; save();
  enterApp();
  toast(`Welcome back, ${A.first}!`, 'ok');
}
function logout() {
  if (S.admin) { signOutStaff(); if (CLOUD) { ROSTER = []; PICK = null; S = clean({}); A = loadCloudAcct(); } toast('Signed out of clinic staff mode.'); return showAuth('staff'); }
  if (CLOUD) { toast('Signing you out…'); return cloudLogout(); }
  try { localStorage.removeItem('mpSess'); } catch { /* ignore */ }
  toast('You are signed out.');
  showAuth('login');
}

/* --- clinic staff sign-in (code checked by the server) --- */
async function staffLogin(e) {
  e.preventDefault();
  const id = txt($('#sId').value, 30).toUpperCase(), code = $('#sCode').value.trim();
  if (!id || !code) return msg('#sLoginMsg', 'Enter your staff ID and staff code.', 'err');
  if (!navigator.onLine) return msg('#sLoginMsg', 'Staff sign-in needs an internet connection.', 'err');
  $('#sLoginBtn').disabled = true; msg('#sLoginMsg', 'Checking…', 'info');
  try {
    const { status, data } = await api('/api/staff', { body: { code }, timeout: 15000 });
    if (status === 200 && data.ok) {
      try { sessionStorage.setItem('mpStaff', code); } catch { /* ignore */ }
      if (SP.staffId !== id) SP = { ...SP, staffId: id, name: SP.staffId === id ? SP.name : '' };
      SP.since = Date.now(); saveSP();
      S.admin = true; save(); $('#sCode').value = '';
      enterApp(); toast('Signed in as clinic staff.', 'ok');
      if (CLOUD) loadRoster();
    } else msg('#sLoginMsg', data.message || 'Sign-in failed.', 'err');
  } catch (err) { msg('#sLoginMsg', err.message, 'err'); }
  finally { $('#sLoginBtn').disabled = false; }
}

/* --- delete everything on this device --- */
function wipeLocal() {
  try { ['mp', 'mpAdv', 'mpAcct', 'mpSess'].forEach(k => localStorage.removeItem(k)); sessionStorage.removeItem('mpStaff'); } catch { /* ignore */ }
  idb.clear().catch(() => {});
  S = clean({}); A = null; selDate = selTime = null;
  $('#note').value = ''; $('#email').value = ''; $('#consent').checked = false;
  say('', ''); msg('#mailStat', '', ''); showNote();
}

/* --- student profile --- */
let editing = false;
function renderProfile() {
  if (!A) return;
  const name = `${A.first} ${A.last}`;
  $('#profHead').innerHTML = `<span class="av big">${esc(initials(name))}</span><div class="li-main"><div class="prof-name">${esc(name)}</div><div class="li-s">${esc(A.no)} · ${esc(A.course)} · ${esc(A.year)}</div><span class="pill green"><span class="dot"></span>Account active</span></div>
    <button class="btn ghost sm" type="button" id="profEditBtn" ${editing ? 'hidden' : ''}>${icon('note')}Edit details</button>`;
  const f = (l, v) => `<div><small>${l}</small><b>${v ? esc(v) : '<span class="muted">Not set</span>'}</b></div>`;
  const flags = [A.allergies && !/^none$/i.test(A.allergies) ? `Allergy: ${A.allergies}` : '', A.conditions && !/^none$/i.test(A.conditions) ? `Condition: ${A.conditions}` : '', A.meds && !/^none$/i.test(A.meds) ? `Medication: ${A.meds}` : ''].filter(Boolean);
  $('#profView').hidden = editing;
  $('#profView').innerHTML = `
    <div class="card"><div class="card-h"><h2>${icon('cap')}Academic information</h2></div><div class="fgrid">
      ${f('Full name', name)}${f('Student number', A.no)}${f('Campus', A.campus)}${f('Year level', A.year)}${f('Program', A.course)}${f('Account created', new Date(A.created).toLocaleDateString('en-PH', { month: 'long', day: 'numeric', year: 'numeric' }))}</div></div>
    <div class="card"><div class="card-h"><h2>${icon('heart')}Personal &amp; medical overview</h2></div><div class="fgrid">
      ${f('Date of birth', A.dob ? new Date(A.dob + 'T00:00:00').toLocaleDateString('en-PH', { month: 'long', day: 'numeric', year: 'numeric' }) : '')}${f('Sex', A.sex)}${f('Blood type', A.blood)}${f('Contact number', fmtPhone(A.phone))}${f('Email address', A.email)}${f('Allergies', A.allergies)}${f('Existing conditions', A.conditions)}${f('Maintenance medications', A.meds)}</div>
      <div class="flags"><small>Medical flags</small>${flags.length ? flags.map(x => `<span class="pill amber">${esc(x)}</span>`).join(' ') : '<span class="pill gray">None recorded</span>'}</div></div>
    <div class="card"><div class="card-h"><h2>${icon('phone')}Emergency contact</h2></div><div class="fgrid">${f('Full name', A.ecName)}${f('Relationship', A.ecRel)}${f('Contact number', fmtPhone(A.ecPhone))}</div></div>`;
  $('#profEdit').hidden = !editing;
}
function openEdit() {
  const m = { pFirst: 'first', pLast: 'last', pCourse: 'course', pYear: 'year', pDob: 'dob', pSex: 'sex', pBlood: 'blood', pPhone: 'phone', pEmail: 'email', pAllergy: 'allergies', pCond: 'conditions', pMeds: 'meds', pEcName: 'ecName', pEcRel: 'ecRel', pEcPhone: 'ecPhone' };
  for (const [id, k] of Object.entries(m)) $('#' + id).value = A[k] || '';
  editing = true; msg('#profMsg', '', ''); renderProfile(); $('#pFirst').focus();
}
async function saveProfile(e) {
  e.preventDefault();
  const v = id => $('#' + id).value;
  const first = txt(v('pFirst'), 40), last = txt(v('pLast'), 40), email = normEmail(v('pEmail')), phone = normPhone(v('pPhone'));
  const ecPhone = v('pEcPhone').trim() ? normPhone(v('pEcPhone')) : '';
  const dob = /^\d{4}-\d{2}-\d{2}$/.test(v('pDob')) && v('pDob') < iso(new Date()) ? v('pDob') : '';
  const err = !first || !last ? 'Enter your first and last name.' : !email ? 'Enter a valid email address.' : !phone ? 'Enter a valid PH mobile number.' : ecPhone === null ? 'The emergency contact number is not a valid PH mobile number.' : v('pDob') && !dob ? 'Enter a valid date of birth.' : '';
  if (err) return msg('#profMsg', err, 'err');
  const changes = { first, last, email, phone, dob, course: txt(v('pCourse'), 60), year: txt(v('pYear'), 30), sex: txt(v('pSex'), 20), blood: txt(v('pBlood'), 12), allergies: txt(v('pAllergy'), 100), conditions: txt(v('pCond'), 100), meds: txt(v('pMeds'), 100), ecName: txt(v('pEcName'), 60), ecRel: txt(v('pEcRel'), 30), ecPhone: ecPhone || '' };
  if (CLOUD) { msg('#profMsg', 'Saving…', 'info'); if (!(await cloudSaveProfile({ ...A, ...changes }))) return; editing = false; render(); return toast('Profile saved.', 'ok'); }
  Object.assign(A, changes);
  saveAcct(); editing = false; render(); toast('Profile saved.', 'ok');
}
async function changePw(e) {
  e.preventDefault();
  const old = $('#pwOld').value, nw = $('#pwNew').value;
  if (!sameStr(await hashPw(old, A.salt, A.iter), A.hash)) return msg('#pwMsg', 'Your current password is incorrect.', 'err');
  if (!pwOk(nw)) return msg('#pwMsg', 'Use at least 8 characters, including uppercase, lowercase and a number.', 'err');
  if (nw !== $('#pwNew2').value) return msg('#pwMsg', 'The new passwords do not match.', 'err');
  A.salt = newSalt(); A.iter = 150000; A.hash = await hashPw(nw, A.salt, A.iter); saveAcct();
  $('#pwForm').reset(); msg('#pwMsg', 'Password changed.', 'ok');
}

/* --- staff profile --- */
function renderStaffProfile() {
  const name = SP.name || SP.staffId || 'Clinic Staff';
  $('#sprofHead').innerHTML = `<span class="av big navy">${esc(initials(name))}</span><div class="li-main"><div class="prof-name">${esc(name)}</div><div class="li-s">${esc(SP.position)} · LPU Cavite Clinic${SP.staffId ? ' · ' + esc(SP.staffId) : ''}</div><span class="pill green"><span class="dot"></span>Signed in</span></div>`;
  $('#sprofSession').innerHTML = `<div class="r"><span>Signed in</span><span>${SP.since ? esc(new Date(SP.since).toLocaleString()) : '—'}</span></div>
    <div class="r"><span>Sign-in method</span><span>Staff code checked by the server</span></div><div class="r"><span>Session ends</span><span>When you log out or close the app</span></div>`;
  $('#sprofStats').innerHTML = `<div class="stat"><small>Approved</small><b>${SP.stats.approved}</b></div><div class="stat"><small>Sent back</small><b>${SP.stats.rejected}</b></div><div class="stat"><small>Cleared</small><b>${SP.stats.cleared}</b></div>`;
}
function fillStaffForm() { $('#spName').value = SP.name; $('#spId').value = SP.staffId; $('#spPos').value = SP.position; $('#spEmail').value = SP.email; $('#spPhone').value = SP.phone; }
function saveStaffProf(e) {
  e.preventDefault();
  const email = $('#spEmail').value.trim() ? normEmail($('#spEmail').value) : '';
  if (email === null) return msg('#spMsg', 'Enter a valid work email or leave it empty.', 'err');
  Object.assign(SP, { name: txt($('#spName').value, 60), staffId: txt($('#spId').value, 30).toUpperCase(), position: txt($('#spPos').value, 30), email: email || '', phone: txt($('#spPhone').value, 20) });
  saveSP(); render(); msg('#spMsg', 'Saved.', 'ok');
}

/* ===================== CLICKS & FORMS ===================== */
document.addEventListener('click', e => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.v) show(t.dataset.v);
  if (t.dataset.up !== undefined) { selDoc = DOCS[t.dataset.up]; render(); $('#file').click(); }
  if (t.id === 'choose') $('#file').click();
  if (t.dataset.rm !== undefined) removeDoc(DOCS[t.dataset.rm]);
  // booking
  if (t.dataset.cal) { cal.m += Number(t.dataset.cal); if (cal.m < 0) { cal.m = 11; cal.y--; } if (cal.m > 11) { cal.m = 0; cal.y++; } render(); }
  if (t.dataset.d) { selDate = t.dataset.d; render(); }
  if (t.dataset.t) { selTime = t.dataset.t; render(); }
  if (t.id === 'confirm') {
    if (!selDate || !selTime) return toast('Pick a date and a time first.', 'err');
    if (CLOUD) { t.disabled = true; cloudPatch({ action: 'book', date: selDate, time: selTime }, 'Booking confirmed.').then(ok => { if (ok) show('appt'); else t.disabled = false; }); return; }
    S.booking = { date: selDate, label: fmtDate(selDate), time: selTime };
    notify(`Your clinic visit is booked: ${S.booking.label}, ${S.booking.time} at ${LOC()}.`, 'ok');
    save(); render(); toast('Booking confirmed.', 'ok'); show('appt');
  }
  if (t.id === 'cancel' && CLOUD) { if (confirm('Cancel your clinic appointment?')) { selTime = null; cloudPatch({ action: 'cancel' }, 'Appointment cancelled.'); } return; }
  if (t.id === 'cancel' && confirm('Cancel your clinic appointment?')) { S.booking = null; S.cleared = null; selTime = null; notify('You cancelled your clinic appointment.', 'info'); save(); render(); toast('Appointment cancelled.'); }
  if (t.id === 'rebook') { selDate = S.booking ? S.booking.date : null; selTime = S.booking ? S.booking.time : null; S.booking = null; save(); render(); }
  // clinic staff: schedule & records
  if (CLOUD && (t.dataset.slotT || t.dataset.slotD)) {
    const sl = { timesOff: [...S.slots.timesOff], datesOff: [...S.slots.datesOff] }, k = t.dataset.slotT ? 'timesOff' : 'datesOff', v = t.dataset.slotT || t.dataset.slotD;
    sl[k] = sl[k].includes(v) ? sl[k].filter(y => y !== v) : [...sl[k], v];
    return saveCloudSettings({ slots: sl, clinic: S.clinic });
  }
  if (t.dataset.pick) pickStudent(t.dataset.pick);
  if (t.dataset.clr) { staffReview(t.dataset.clr, 'clear').then(r => { if (r) { SP.stats.cleared++; saveSP(); toast(`Student marked as cleared.${emailNote(r.email)}`, 'ok'); } }); return; }
  if (t.dataset.unclr) { staffReview(t.dataset.unclr, 'unclear').then(r => { if (r) toast('Clearance undone.'); }); return; }
  if (t.dataset.cnl) { if (confirm('Cancel this appointment? The student will be notified in the app.')) staffReview(t.dataset.cnl, 'cancelBooking').then(r => { if (r) toast('Appointment cancelled.'); }); return; }
  if (t.id === 'a0Login') return cloudLogin('login');
  if (t.id === 'a0Google') return cloudLogin('google');
  if (t.id === 'a0Reset') return cloudResetPassword();
  if (CLOUD && !PWLOGIN && t.dataset.auth === 'register' && !$('#aLogin').hidden) return cloudLogin('signup');
  if (t.id === 'cForgot') return cloudForgot();
  if (t.dataset.slotT) { const x = S.slots.timesOff, v = t.dataset.slotT; S.slots.timesOff = x.includes(v) ? x.filter(y => y !== v) : [...x, v]; save(); render(); }
  if (t.dataset.slotD) { const x = S.slots.datesOff, v = t.dataset.slotD; S.slots.datesOff = x.includes(v) ? x.filter(y => y !== v) : [...x, v]; save(); render(); }
  if (t.id === 'staffCancelAppt' && confirm('Cancel this appointment? The student will be notified in the app.')) {
    S.booking = null; S.cleared = null; notify('Clinic staff cancelled your appointment. Please book a new slot.', 'warn'); save(); render(); toast('Appointment cancelled.');
  }
  if (t.id === 'clearBtn') { S.cleared = { at: Date.now() }; SP.stats.cleared++; saveSP(); notify('You\'re cleared! Clinic staff completed your clinic pre-clearance.', 'ok'); save(); render(); sendCleared(); }
  if (t.id === 'unclear') { S.cleared = null; save(); render(); toast('Clearance undone.'); }
  if (t.id === 'recheck') checkServices().then(render);
  if (t.id === 'clearInbox') { if (CLOUD) return cloudPatch({ action: 'clearInbox' }); S.inbox = []; save(); render(); }
  if (t.id === 'installBtn2') { if (deferredPrompt) installApp(); else msgInstall(); }
  // clinic staff
  if (t.dataset.ap !== undefined) { rejecting = null; staffDecision(DOCS[t.dataset.ap], 'approved'); }
  if (t.dataset.rj !== undefined) { rejecting = DOCS[t.dataset.rj]; render(); const r = $('#rejReason'); if (r) { r.focus(); r.select(); } }
  if (t.dataset.rjcancel) { rejecting = null; render(); }
  if (t.dataset.rjsend !== undefined) {
    const r = ($('#rejReason').value || '').trim().slice(0, 120);
    if (!r) { toast('Write a reason first.', 'err'); return $('#rejReason').focus(); }
    const d = DOCS[t.dataset.rjsend]; rejecting = null; staffDecision(d, 'rejected', r);
  }
  if (t.classList.contains('js-logout')) logout();
  if (t.dataset.auth) showAuth(t.dataset.auth);
  if (t.dataset.eye) { const i = $('#' + t.dataset.eye); i.type = i.type === 'password' ? 'text' : 'password'; }
  if (t.id === 'profEditBtn') openEdit();
  if (t.id === 'profCancel') { editing = false; render(); }
  if (t.id === 'resetDevice' && confirm('Reset MediPass on this device? Your account and saved data on this device will be deleted.')) { wipeLocal(); showAuth('login'); toast('MediPass was reset on this device.'); }
  // dashboard
  if (t.id === 'refresh') loadAdvisory();
  if (t.id === 'retry') processQueue();
  if (t.id === 'mic') toggleVoice();
  if (t.id === 'mailOff' && CLOUD) { cloudPatch({ action: 'mail', email: null }).then(ok => { if (ok) { $('#email').value = ''; $('#consent').checked = false; mailUI(); msg('#mailStat', 'Email updates turned off and your address was removed.', 'info'); } }); return; }
  if (t.id === 'mailOff') { S.mail = null; save(); $('#email').value = ''; $('#consent').checked = false; mailUI(); msg('#mailStat', 'Email updates turned off and your address was removed from this device.', 'info'); }
  if (t.id === 'wipe' && CLOUD) { if (confirm('Delete your MediPass account data (profile, document results, booking, notes, notifications) from the MediPass database? This cannot be undone.')) cloudDeleteAccount(); return; }
  if (t.id === 'wipe' && confirm('Delete your MediPass account and all its data on this device (documents, waiting uploads, booking, notes, notifications)?')) {
    wipeLocal(); showAuth('login'); toast('Your account and data were deleted from this device.', 'ok');
  }
  if (t.id === 'saveNote') {
    const v = $('#note').value.trim().slice(0, 1000);
    if (!v) return say('Nothing to save yet. Type or speak your note first.', 'warn');
    if (CLOUD) { cloudPatch({ action: 'note', text: v }).then(ok => { if (ok) { showNote(); say('Note saved to your account.', 'ok'); } }); return; }
    S.note = { text: v, at: Date.now() }; save(); showNote(); render(); say('Note saved.', 'ok');
  }
  if (t.id === 'clearNote' && CLOUD) { $('#note').value = ''; cloudPatch({ action: 'note', text: '' }).then(() => { showNote(); say('', ''); }); return; }
  if (t.id === 'clearNote') { $('#note').value = ''; S.note = null; save(); showNote(); render(); say('', ''); }
  if (t.id === 'installBtn') installApp();
  if (t.id === 'installLater') { $('#installCard').hidden = true; try { localStorage.setItem('mpInstallLater', '1'); } catch { /* ignore */ } }
});
$('#docType').addEventListener('change', e => { selDoc = e.target.value; render(); });
$('#file').addEventListener('change', e => {
  const f = e.target.files[0]; e.target.value = '';
  if (f && DOCS.includes(selDoc)) onFile(f, selDoc);
});
// Drag & drop onto the upload area
const drop = $('#drop');
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, () => drop.classList.remove('over')));
drop.addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) onFile(f, selDoc); });
$('#mailForm').addEventListener('submit', saveMail);
$('#loginForm').addEventListener('submit', login);
$('#cloudPwForm').addEventListener('submit', cloudPwLogin);
$('#regForm').addEventListener('submit', register);
$('#staffLoginForm').addEventListener('submit', staffLogin);
$('#profEdit').addEventListener('submit', saveProfile);
$('#pwForm').addEventListener('submit', changePw);
$('#sprofForm').addEventListener('submit', saveStaffProf);
$('#rPw').addEventListener('input', e => {
  const n = pwScore(e.target.value);
  $('#meter').dataset.n = e.target.value ? n : 0;
  $('#meterTxt').textContent = !e.target.value ? 'At least 8 characters with uppercase, lowercase and a number' : !pwOk(e.target.value) ? 'Too weak: use 8+ characters with uppercase, lowercase and a number' : ['Weak', 'Weak', 'Fair', 'Good', 'Strong password'][n];
});
$('#clinicForm').addEventListener('submit', e => {
  e.preventDefault();
  const loc = $('#cloc').value.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 60);
  if (CLOUD) { saveCloudSettings({ slots: S.slots, clinic: { location: loc } }).then(ok => { if (ok) msg('#clinicStat', `Saved. Students will see "${LOC()}".`, 'ok'); }); return; }
  S.clinic.location = loc; save(); render();
  msg('#clinicStat', `Saved. Students will see "${LOC()}".`, 'ok');
});
function msgInstall() {
  $('#installHint').textContent = standalone() ? 'MediPass is already installed on this device.'
    : /iphone|ipad|ipod/i.test(navigator.userAgent) ? 'On iPhone/iPad: tap the Share button in Safari, then “Add to Home Screen”.'
    : 'Your browser hasn\'t offered the install yet. Use the browser menu: “Install app” or “Add to Home Screen”.';
}

/* ===================== HEAT ADVISORY (Open-Meteo, public, no key) ===================== */
const WEATHER = 'https://api.open-meteo.com/v1/forecast?latitude=14.38&longitude=120.88&current=temperature_2m,apparent_temperature,relative_humidity_2m&timezone=Asia%2FManila';
function showAdv(d, stale) {
  const c = d.current, f = Number(c.apparent_temperature);
  const tip = f >= 41 ? 'Danger heat: avoid long outdoor queues, drink water, and see the clinic if you feel dizzy.' : f >= 33 ? 'Hot: bring water to your clinic appointment.' : 'Comfortable conditions for your clinic visit.';
  $('#adv').innerHTML = `<div class="adv-temp">${esc(c.temperature_2m)}°C</div><div class="muted">Feels like ${esc(f)}°C · Humidity ${esc(c.relative_humidity_2m)}% · LPU Cavite</div><p class="adv-tip">${tip}</p>
    <p class="muted tiny">${stale ? 'Offline: showing the last saved reading from ' : 'Updated '}${esc(new Date(d.savedAt).toLocaleString())}</p>`;
}
async function loadAdvisory() {
  $('#adv').textContent = 'Loading…';
  try {
    if (!navigator.onLine) throw new Error('offline');
    const r = await fetch(WEATHER);
    if (!r.ok) throw new Error('bad');
    const d = await r.json();
    if (!d.current || typeof d.current.temperature_2m !== 'number') throw new Error('bad');
    d.savedAt = Date.now();
    try { localStorage.setItem('mpAdv', JSON.stringify({ current: d.current, savedAt: d.savedAt })); } catch { /* ignore */ }
    showAdv(d, false);
  } catch {
    let d = null; try { d = JSON.parse(localStorage.getItem('mpAdv')); } catch { /* ignore */ }
    if (d && d.current) showAdv(d, true);
    else $('#adv').innerHTML = navigator.onLine ? 'The weather service could not be reached. Tap Refresh to try again.' : '<b>You are offline.</b> Live campus advisory data can’t be retrieved right now. Reconnect and tap Refresh.';
  }
}

/* ===================== VOICE INPUT (Web Speech API) ===================== */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, listening = false, base = '', heard = false, failed = false;
// Microphone permission state, read WITHOUT asking (Permissions API). The browser prompt only appears when the
// student taps Speak; if they blocked the mic before, we say so right away instead of starting and failing.
let micState = 'prompt';
const MIC_DENIED = '🚫 Microphone permission was denied. Allow it via the lock icon in the address bar (Site permissions → Microphone), then try again. You can still type.';
try {
  navigator.permissions?.query({ name: 'microphone' }).then(p => {
    micState = p.state;
    p.onchange = () => { micState = p.state; if (p.state !== 'denied' && $('#vstat').textContent.startsWith('🚫')) say('Microphone allowed. Tap Speak to try again.', 'ok'); };
  }).catch(() => {});
} catch { /* Permissions API not available: the error handler below still covers a denied mic */ }
function say(m, type) { msg('#vstat', m, type); }
function showNote() { $('#saved').innerHTML = S.note ? `<b>Saved note</b> (${esc(new Date(S.note.at).toLocaleString())}):<br>${esc(S.note.text)}` : ''; }
function resetMic() { listening = false; $('#micTxt').textContent = 'Speak'; $('#mic').classList.remove('rec'); }
function toggleVoice() {
  if (!SR) return say('⚠️ Voice input is not supported in this browser. Please type your note instead (try Chrome or Edge for voice).', 'warn');
  if (listening) { rec.stop(); return; }
  if (!navigator.onLine) return say('📴 You are offline. Voice recognition needs an internet connection. You can still type your note.', 'warn');
  if (micState === 'denied') return say(MIC_DENIED, 'err');
  rec = new SR(); rec.lang = 'en-PH'; rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
  base = $('#note').value.trim(); heard = false; failed = false;
  rec.onstart = () => { listening = true; $('#micTxt').textContent = 'Stop'; $('#mic').classList.add('rec'); say('🎙️ Listening… speak now.', 'info'); };
  rec.onresult = e => {
    const txt = Array.from(e.results).map(r => r[0].transcript).join('').trim();
    if (txt) { heard = true; $('#note').value = ((base ? base + ' ' : '') + txt).slice(0, 1000); }
  };
  rec.onerror = e => {
    failed = true;
    const m = {
      'not-allowed': MIC_DENIED,
      'service-not-allowed': '🚫 Microphone or speech service is blocked. Allow microphone access in your browser settings. You can still type.',
      'no-speech': '🔇 No speech was detected. Tap Speak and try again, or type your note.',
      'audio-capture': '🎤 No microphone was found. Connect one, or type your note.',
      'network': '📴 Speech recognition needs an internet connection. Check your connection or type your note.',
      'aborted': 'Voice input was cancelled.',
    }[e.error] || ('❌ Voice input error (' + e.error + '). Please try again or type your note.');
    say(m, e.error === 'aborted' ? 'warn' : 'err');
  };
  rec.onend = () => {
    resetMic(); if (failed) return;
    if (heard) say('Voice captured. Review and edit the text, then tap Save note.', 'ok');
    else say('🔇 No speech was detected. Tap Speak and try again, or type your note.', 'warn');
  };
  try { rec.start(); } catch { resetMic(); say('❌ Could not start voice input. Please try again or type your note.', 'err'); }
}

/* ===================== ROLE, NETWORK, INSTALL, SERVICE WORKER ===================== */
function roleUI() {
  const a = !!S.admin;
  $('#shell').dataset.role = a ? 'staff' : 'student';
  $$('.js-brand-sub').forEach(x => { x.textContent = a ? 'Clinic Staff Portal' : 'LPU Cavite'; });
  document.querySelector('meta[name=theme-color]').setAttribute('content', a ? '#1c1d2e' : '#8b0000');
  userUI();
  if (!allowed(view)) show(home()); else buildNav();
}
function net() {
  const on = navigator.onLine;
  $$('.js-net').forEach(x => { x.textContent = on ? 'Online' : 'Offline'; x.classList.toggle('off', !on); x.classList.toggle('green', on && x.classList.contains('pill')); });
  $$('.js-net-txt').forEach(x => { x.textContent = on ? 'Online' : 'Offline'; });
  $$('.js-dot').forEach(x => x.classList.toggle('off', !on));
  $('#banner').hidden = on;
}
addEventListener('online', () => { net(); loadAdvisory(); checkServices(); processQueue(); cloudRefresh(); toast('Back online.', 'ok'); });
addEventListener('offline', () => { net(); loadAdvisory(); toast('You are offline. Saved data still works.'); });

let deferredPrompt = null;
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const later = () => { try { return localStorage.getItem('mpInstallLater') === '1'; } catch { return false; } };
addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); deferredPrompt = e;
  if (!standalone() && !later()) $('#installCard').hidden = false;
});
addEventListener('appinstalled', () => { $('#installCard').hidden = true; deferredPrompt = null; msgInstall(); toast('MediPass installed.', 'ok'); });
async function installApp() {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice.catch(() => {});
  deferredPrompt = null; $('#installCard').hidden = true;
}
// iPhone/iPad Safari has no install prompt, so show instructions instead.
if (/iphone|ipad|ipod/i.test(navigator.userAgent) && !standalone() && !later()) {
  $('#installText').textContent = 'On iPhone/iPad: tap the Share button in Safari, then “Add to Home Screen”.';
  $('#installBtn').hidden = true; $('#installCard').hidden = false;
}

if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => toast('Offline mode could not be enabled in this browser.', 'err')));

net(); $('#cloc').value = LOC(); fillStaffForm(); msgInstall(); showNote();
// Start: cloud accounts if the server has Auth0 + the database set up, otherwise on-device accounts.
(async () => {
  CLOUD = await loadCloudConfig();
  if (CLOUD) return cloudBoot();
  if (S.admin && staffCode()) enterApp();
  else { if (S.admin) { S.admin = false; save(); } if (studentSignedIn()) enterApp(); else showAuth('login'); }
})();
if (!SR) say('Voice input is not available in this browser. You can type your note instead.', 'warn');
loadAdvisory();
