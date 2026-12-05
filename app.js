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
  const r = { docs: {}, booking: null, admin: false, note: null, mail: null };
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
  } catch { /* fall back to empty state */ }
  return r;
}
let S = clean(load());
const save = () => { try { localStorage.setItem('mp', JSON.stringify(S)); } catch { toast('Could not save on this device (storage full or blocked).', 'err'); } };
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

/* ===================== VIEWS ===================== */
const VIEWS = {
  dash: ['Dashboard', 'Your clinic pre-clearance at a glance'],
  docs: ['Submit documents', 'Upload the clinic-required health documents for your enrollment clearance'],
  book: ['Book a clinic slot', 'Choose your preferred date and time for final verification'],
  admin: ['Document review', 'Check the documents the automatic OCR check couldn\'t decide on'],
};
let view = 'dash';
function show(v) {
  if (!VIEWS[v] || (v === 'admin' && !S.admin)) v = 'dash';
  view = v;
  $$('.view').forEach(x => x.classList.toggle('on', x.id === v));
  $$('[data-v]').forEach(b => {
    if (!b.closest('nav')) return;
    const on = b.dataset.v === v;
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  $('#pageTitle').textContent = VIEWS[v][0];
  $('#pageSub').textContent = VIEWS[v][1];
  window.scrollTo(0, 0);
}

/* ===================== RENDERING ===================== */
let selDoc = null;               // document chosen in "Upload a document"
let rejecting = null;            // document whose inline rejection box is open (staff)
let cal = null, selDate = null, selTime = null;   // booking calendar state

function render() {
  const a = approved(), s = submitted(), rej = count('Rejected');

  // --- stepper ---
  const done = [!!S.note, s === 5, a === 5, !!S.booking, !!S.booking && a === 5];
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
    ? `<div class="kv"><div class="r"><span>Date</span><span>${esc(S.booking.label)}</span></div><div class="r"><span>Time</span><span>${esc(S.booking.time)}</span></div><div class="r"><span>Location</span><span>LPU Cavite Clinic</span></div></div>`
    : a === 5
      ? `<p class="muted">All documents are approved. You can book your clinic slot now.</p><button class="btn sm" type="button" data-v="book">Book a slot</button>`
      : `<p class="muted">Slot booking is available once all documents are approved by the clinic.</p><div class="note">${icon('info')}<span>${5 - a} document${5 - a === 1 ? '' : 's'} remaining</span></div>`;

  // --- upload card ---
  if (!DOCS.includes(selDoc)) selDoc = DOCS.find(d => st(d) !== 'Approved') || DOCS[0];
  $('#docType').innerHTML = DOCS.map(d => `<option value="${esc(d)}"${d === selDoc ? ' selected' : ''}>${esc(d)} (${PILL[st(d)][1]})</option>`).join('');
  $('#typeTag').innerHTML = pill(st(selDoc));

  // --- required documents list ---
  $('#docList').innerHTML = DOCS.map((d, i) => {
    const x = S.docs[d], t = st(d);
    const lines = [x ? esc(x.name) : HINT[d]];
    const sub = [`<div class="li-s">${lines[0]}</div>`];
    if (x && x.reason) sub.push(`<div class="li-s bad">${t === 'Rejected' ? 'Resubmit: ' : ''}${esc(x.reason)}</div>`);
    if (x && x.note) sub.push(`<div class="li-s">${esc(x.note)}</div>`);
    if (x && x.ocr) sub.push(`<div class="li-s">OCR: ${wordsTxt(x.ocr.words)} read${x.source === 'staff' ? ' · decided by clinic staff' : x.source === 'auto' ? ' · automatic check' : ''}</div>`);
    if (x && x.mailLine) sub.push(`<div class="li-s${/not sent/.test(x.mailLine) ? ' bad' : ' ok'}">${esc(x.mailLine)}</div>`);
    return `<div class="li"><div class="li-main"><div class="li-t">${esc(d)} ${pill(t)}</div>${sub.join('')}</div>
      <div class="li-acts"><button class="btn ghost sm" type="button" data-up="${i}" ${t === 'Checking' ? 'disabled' : ''}>${t === 'Rejected' ? 'Resubmit' : x ? 'Replace' : 'Upload'}</button></div></div>`;
  }).join('');
  $('#retryRow').hidden = !DOCS.some(d => st(d) === 'Queued');

  renderAdmin(a, s);
  renderBook(a);
}

function renderAdmin(a, s) {
  const overall = a === 5 ? '<span class="pill green">All approved</span>' : count('Rejected') ? '<span class="pill red">Resubmission requested</span>' : count('Review') ? '<span class="pill amber">Under review</span>' : s ? '<span class="pill blue">In progress</span>' : '<span class="pill gray">Nothing yet</span>';
  $('#adminSummary').innerHTML = `
    <div class="r"><span>Documents submitted</span><span>${s} of 5</span></div>
    <div class="r"><span>Approved</span><span>${a}</span></div>
    <div class="r"><span>Waiting for your decision</span><span>${count('Review')}</span></div>
    <div class="r"><span>Overall status</span><span>${overall}</span></div>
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

/* --- booking --- */
function bookDates() { // next 10 weekdays, starting tomorrow
  const out = [], d = new Date(); d.setHours(0, 0, 0, 0);
  while (out.length < 10) { d.setDate(d.getDate() + 1); if (d.getDay() % 6) out.push(iso(d)); }
  return out;
}
function iso(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }

function renderBook(a) {
  const el = $('#bookBody');
  if (S.booking) {
    el.innerHTML = `<div class="grid g-cal"><div class="card">
      <div class="ticket">${icon('check-c')}<div><div class="muted">You're booked for your clinic visit</div><div class="big">${esc(S.booking.label)}</div><div>${esc(S.booking.time)} · LPU Cavite Clinic</div></div></div>
      <div class="kv"><div class="r"><span>Bring</span><span>School ID</span></div><div class="r"><span>Documents</span><span>All 5 approved and on file</span></div><div class="r"><span>Location</span><span>LPU Cavite Clinic</span></div></div>
      <div class="row"><button class="btn ghost" type="button" id="cancel">Cancel booking</button></div></div>
      <div class="card"><div class="card-h"><h2>${icon('info')}Before your visit</h2></div><p class="muted">Arrive 10 minutes early. If you can't make it, cancel here so the slot opens up for other students.</p></div></div>`;
    return;
  }
  if (a < 5) {
    const missing = DOCS.filter(d => st(d) !== 'Approved');
    el.innerHTML = `<div class="grid g-cal"><div class="card"><div class="card-h"><h2>${icon('lock')}Booking is locked</h2></div>
      <div class="alert warn">${icon('alert')}<span>Booking unlocks once all 5 documents are approved (${a}/5 approved so far).</span></div>
      <div class="list">${missing.map(d => `<div class="li"><div class="li-main"><div class="li-t">${esc(d)}</div></div>${pill(st(d))}</div>`).join('')}</div>
      <div class="row"><button class="btn" type="button" data-v="docs">Go to documents</button></div></div></div>`;
    return;
  }
  const dates = bookDates();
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
        ${selDate ? `<div class="slots" role="group" aria-label="Time slot">${SLOTS.map(t => `<button type="button" data-t="${t}" class="${t === selTime ? 'sel' : ''}" aria-pressed="${t === selTime}">${t}</button>`).join('')}</div>` : '<p class="muted">Pick a date first.</p>'}
      </div>
      <div class="card"><div class="card-h"><h2>${icon('file')}Booking summary</h2></div>
        <div class="kv"><div class="r"><span>Date</span><span>${selDate ? esc(fmtDate(selDate)) : '—'}</span></div><div class="r"><span>Time</span><span>${selTime || '—'}</span></div><div class="r"><span>Location</span><span>LPU Cavite Clinic</span></div></div>
        <button class="btn block" type="button" id="confirm" ${selDate && selTime ? '' : 'disabled'}>${icon('check')}Confirm booking</button>
      </div>
    </div></div>`;
}

/* ===================== API CLIENT ===================== */
class NetError extends Error { constructor(kind, message) { super(message); this.kind = kind; } }

// Calls our own /api functions. Throws NetError for offline/timeouts; returns { status, data } otherwise.
async function api(path, { method = 'POST', body, headers = {}, timeout = 65000 } = {}) {
  if (!navigator.onLine) throw new NetError('offline', 'You are offline.');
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
        r = await api('/api/verify', { body: { docType: d, mimeType: item.mimeType, content: item.content, email: S.mail ? S.mail.email : undefined } });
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
  save(); render();
  const t = { accepted: [`${d} verified and accepted.`, 'ok'], rejected: [`${d} needs to be resubmitted: ${data.reason}`, 'err'], review: [`${d} received. Clinic staff will check it.`, ''] }[data.verdict];
  toast(t[0], t[1]);
}

/* ===================== CLINIC STAFF REVIEW ===================== */
function openStaff() {
  if (!navigator.onLine) return toast('Staff sign-in needs an internet connection.', 'err');
  $('#staffCode').value = ''; msg('#staffMsg', '', '');
  $('#staffDlg').showModal(); $('#staffCode').focus();
}
async function staffSignIn(e) {
  e.preventDefault();
  const code = $('#staffCode').value.trim();
  if (!code) return msg('#staffMsg', 'Enter the staff code.', 'err');
  $('#staffGo').disabled = true; msg('#staffMsg', 'Checking…', 'info');
  try {
    const { status, data } = await api('/api/staff', { body: { code }, timeout: 15000 });
    if (status === 200 && data.ok) {
      try { sessionStorage.setItem('mpStaff', code); } catch { /* ignore */ }
      S.admin = true; save(); roleUI(); $('#staffDlg').close();
      show('admin');
      toast('Signed in as clinic staff.', 'ok');
    } else msg('#staffMsg', data.message || 'Sign-in failed.', 'err');
  } catch (err) { msg('#staffMsg', err.message, 'err'); }
  finally { $('#staffGo').disabled = false; }
}
function signOutStaff() { try { sessionStorage.removeItem('mpStaff'); } catch { /* ignore */ } S.admin = false; save(); roleUI(); }

async function staffDecision(d, event, reason) {
  const doc = S.docs[d];
  doc.status = event === 'approved' ? 'Approved' : 'Rejected';
  doc.source = 'staff';
  if (event === 'approved') delete doc.reason; else doc.reason = reason;
  delete doc.mailLine;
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
  S.mail = { email: m, consent: true }; save(); mailUI();
  msg('#mailStat', `Saved. Email updates are on for ${mask(m)}. Check your spam folder if they don't arrive.${services && !services.email ? ' (Email is not configured on the server yet.)' : ''}`, 'ok');
}

/* ===================== CLICKS & FORMS ===================== */
document.addEventListener('click', e => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.v) show(t.dataset.v);
  if (t.dataset.up !== undefined) { selDoc = DOCS[t.dataset.up]; render(); $('#file').click(); }
  if (t.id === 'choose') $('#file').click();
  // booking
  if (t.dataset.cal) { cal.m += Number(t.dataset.cal); if (cal.m < 0) { cal.m = 11; cal.y--; } if (cal.m > 11) { cal.m = 0; cal.y++; } render(); }
  if (t.dataset.d) { selDate = t.dataset.d; render(); }
  if (t.dataset.t) { selTime = t.dataset.t; render(); }
  if (t.id === 'confirm') {
    if (!selDate || !selTime) return toast('Pick a date and a time first.', 'err');
    S.booking = { date: selDate, label: fmtDate(selDate), time: selTime };
    save(); render(); toast('Booking confirmed.', 'ok');
  }
  if (t.id === 'cancel') { S.booking = null; selTime = null; save(); render(); toast('Booking cancelled.'); }
  // clinic staff
  if (t.dataset.ap !== undefined) { rejecting = null; staffDecision(DOCS[t.dataset.ap], 'approved'); }
  if (t.dataset.rj !== undefined) { rejecting = DOCS[t.dataset.rj]; render(); const r = $('#rejReason'); if (r) { r.focus(); r.select(); } }
  if (t.dataset.rjcancel) { rejecting = null; render(); }
  if (t.dataset.rjsend !== undefined) {
    const r = ($('#rejReason').value || '').trim().slice(0, 120);
    if (!r) { toast('Write a reason first.', 'err'); return $('#rejReason').focus(); }
    const d = DOCS[t.dataset.rjsend]; rejecting = null; staffDecision(d, 'rejected', r);
  }
  if (t.classList.contains('js-role')) { if (S.admin) { signOutStaff(); toast('Switched to student view.'); } else openStaff(); }
  if (t.id === 'staffCancel') $('#staffDlg').close();
  // dashboard
  if (t.id === 'refresh') loadAdvisory();
  if (t.id === 'retry') processQueue();
  if (t.id === 'mic') toggleVoice();
  if (t.id === 'mailOff') { S.mail = null; save(); $('#email').value = ''; $('#consent').checked = false; mailUI(); msg('#mailStat', 'Email updates turned off and your address was removed from this device.', 'info'); }
  if (t.id === 'wipe' && confirm('Delete all MediPass data stored on this device (documents, waiting uploads, booking, notes, email address)?')) {
    try { localStorage.removeItem('mp'); localStorage.removeItem('mpAdv'); sessionStorage.removeItem('mpStaff'); } catch { /* ignore */ }
    idb.clear().catch(() => {});
    S = clean({}); selDate = selTime = null; $('#note').value = ''; $('#email').value = ''; $('#consent').checked = false;
    say('', ''); msg('#mailStat', '', ''); showNote(); render(); roleUI(); mailUI(); loadAdvisory();
    toast('All MediPass data on this device was deleted.', 'ok');
  }
  if (t.id === 'saveNote') {
    const v = $('#note').value.trim().slice(0, 1000);
    if (!v) return say('Nothing to save yet. Type or speak your note first.', 'warn');
    S.note = { text: v, at: Date.now() }; save(); showNote(); render(); say('Note saved.', 'ok');
  }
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
$('#staffForm').addEventListener('submit', staffSignIn);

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
function say(m, type) { msg('#vstat', m, type); }
function showNote() { $('#saved').innerHTML = S.note ? `<b>Saved note</b> (${esc(new Date(S.note.at).toLocaleString())}):<br>${esc(S.note.text)}` : ''; }
function resetMic() { listening = false; $('#micTxt').textContent = 'Speak'; $('#mic').classList.remove('rec'); }
function toggleVoice() {
  if (!SR) return say('⚠️ Voice input is not supported in this browser. Please type your note instead (try Chrome or Edge for voice).', 'warn');
  if (listening) { rec.stop(); return; }
  if (!navigator.onLine) return say('📴 You are offline. Voice recognition needs an internet connection. You can still type your note.', 'warn');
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
      'not-allowed': '🚫 Microphone permission was denied. Allow it via the lock icon in the address bar (Site permissions → Microphone), then try again. You can still type.',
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
  if (S.admin && !staffCode()) { S.admin = false; save(); } // staff session ends when the tab/app is closed
  const a = !!S.admin;
  $('#shell').dataset.role = a ? 'staff' : 'student';
  $$('.js-brand-sub').forEach(x => { x.textContent = a ? 'Clinic Staff Portal' : 'LPU Cavite'; });
  $$('.js-role-txt').forEach(x => { x.textContent = a ? 'Student view' : 'Clinic staff sign-in'; });
  $$('.js-role-short').forEach(x => { x.textContent = a ? 'Student view' : 'Staff sign-in'; });
  $$('.js-av').forEach(x => { x.textContent = a ? 'CS' : 'ST'; });
  $$('.js-uname').forEach(x => { x.textContent = a ? 'Clinic staff' : 'Student'; });
  $$('.staff-only').forEach(x => { x.hidden = !a; });
  document.querySelector('meta[name=theme-color]').setAttribute('content', a ? '#1c1d2e' : '#8b0000');
  if (!a && view === 'admin') show('dash');
}
function net() {
  const on = navigator.onLine;
  $$('.js-net').forEach(x => { x.textContent = on ? 'Online' : 'Offline'; x.classList.toggle('off', !on); x.classList.toggle('green', on && x.classList.contains('pill')); });
  $$('.js-net-txt').forEach(x => { x.textContent = on ? 'Online' : 'Offline'; });
  $$('.js-dot').forEach(x => x.classList.toggle('off', !on));
  $('#banner').hidden = on;
}
addEventListener('online', () => { net(); loadAdvisory(); checkServices(); processQueue(); toast('Back online.', 'ok'); });
addEventListener('offline', () => { net(); loadAdvisory(); toast('You are offline. Saved data still works.'); });

let deferredPrompt = null;
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const later = () => { try { return localStorage.getItem('mpInstallLater') === '1'; } catch { return false; } };
addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); deferredPrompt = e;
  if (!standalone() && !later()) $('#installCard').hidden = false;
});
addEventListener('appinstalled', () => { $('#installCard').hidden = true; deferredPrompt = null; toast('MediPass installed.', 'ok'); });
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

net(); render(); roleUI(); show('dash'); showNote(); mailUI();
if (!SR) say('Voice input is not available in this browser. You can type your note instead.', 'warn');
loadAdvisory();
if (navigator.onLine) { checkServices(); processQueue(); }
