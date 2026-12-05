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
const LABEL = { Review: 'Staff review', Queued: 'Waiting', Checking: 'Checking…' };
const wordsTxt = n => n + (n === 1 ? ' word' : ' words');

/* ===================== RENDERING ===================== */
function render() {
  const a = approved(), s = submitted();
  const stage = S.booking ? 5 : a === 5 ? 4 : s === 5 ? 3 : s > 0 ? 2 : 1;
  $('#steps').innerHTML = ['Health form', 'Upload docs', 'Clinic review', 'Book slot', 'Cleared']
    .map((t, i) => `<li class="${i < stage ? 'on' : ''}"><b>${i + 1}</b>${t}</li>`).join('');
  $('#sSub').textContent = s + '/5';
  $('#sApp').textContent = a;
  $('#sBook').textContent = S.booking ? S.booking.time : '—';

  $('#docList').innerHTML = DOCS.map((d, i) => {
    const x = S.docs[d], t = st(d);
    const busy = t === 'Checking';
    const ocr = x && x.ocr ? `<small class="ocr">OCR: ${wordsTxt(x.ocr.words)} read${x.ocr.confidence !== null ? ' · ' + Math.round(x.ocr.confidence * 100) + '% confidence' : ''}${x.source === 'staff' ? ' · decided by clinic staff' : x.source === 'auto' ? ' · automatic check' : ''}</small>` : '';
    return `<div class="doc"><div class="info">${esc(d)}
        <small>${x ? esc(x.name) : 'Not yet uploaded'}</small>
        ${x && x.reason ? `<small class="reason">${t === 'Rejected' ? 'Resubmit: ' : ''}${esc(x.reason)}</small>` : ''}
        ${x && x.note ? `<small>${esc(x.note)}</small>` : ''}
        ${ocr}
        ${x && x.mailLine ? `<small>${esc(x.mailLine)}</small>` : ''}</div>
      <span class="tag ${t}">${LABEL[t] || t}</span>
      <div class="acts"><button class="ghost" type="button" data-up="${i}" ${busy ? 'disabled' : ''}>${t === 'Rejected' ? 'Resubmit' : x ? 'Replace' : 'Upload'}</button></div></div>`;
  }).join('');
  $('#retryRow').hidden = !DOCS.some(d => st(d) === 'Queued');

  const reviewable = DOCS.filter(d => ['Review', 'Approved', 'Rejected'].includes(st(d)));
  $('#adminList').innerHTML = reviewable.map(d => {
    const i = DOCS.indexOf(d), x = S.docs[d], t = st(d);
    const info = x.ocr ? `${wordsTxt(x.ocr.words)} read${x.ocr.engine ? ' (engine ' + x.ocr.engine + ')' : ''}${x.ocr.confidence !== null ? ' · ' + Math.round(x.ocr.confidence * 100) + '% conf.' : ''}${x.ocr.matched.length ? ' · found: ' + esc(x.ocr.matched.join(', ')) : ''}` : '';
    return `<div class="doc"><div class="info">${esc(d)}<small>Student file · ${esc(x.name)}</small>${info ? `<small class="ocr">${info}</small>` : ''}${x.reason ? `<small class="reason">${esc(x.reason)}</small>` : ''}</div>
      <span class="tag ${t}">${LABEL[t] || t}</span>
      <div class="acts">${t !== 'Approved' ? `<button type="button" data-ap="${i}">Approve</button>` : ''}${t !== 'Rejected' ? `<button class="ghost" type="button" data-rj="${i}">Reject</button>` : ''}</div></div>`;
  }).join('') || '<p class="muted">No documents to review yet.</p>';

  const ok = a === 5;
  if (S.booking) {
    $('#bookBody').innerHTML = `<p>✅ Booked: <b>${esc(S.booking.label)}</b> at <b>${esc(S.booking.time)}</b> · LPU Cavite Clinic</p>
      <p class="muted">Bring your ID. Your approved documents are already on file.</p><button class="ghost" type="button" id="cancel">Cancel booking</button>`;
  } else if (!ok) {
    $('#bookBody').innerHTML = `<p class="muted">🔒 Booking unlocks once all 5 documents are approved (${a}/5 approved so far).</p>`;
  } else {
    const days = [1, 2, 3, 4, 5].map(n => { const d = new Date(); d.setDate(d.getDate() + n);
      return { v: d.toISOString().slice(0, 10), l: d.toLocaleDateString('en-PH', { weekday: 'short', month: 'short', day: 'numeric' }) }; });
    $('#bookBody').innerHTML = `<label for="date">Date</label><select id="date">${days.map(d => `<option value="${d.v}">${d.l}</option>`).join('')}</select>
      <div class="slots" role="group" aria-label="Time slot">${SLOTS.map(t => `<button type="button" data-t="${t}" aria-pressed="false">${t}</button>`).join('')}</div>
      <button id="confirm" type="button" class="mt" disabled>Confirm booking</button>`;
  }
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
  if (data.notify && data.notify.requested) doc.mailLine = data.notify.sent ? `✉️ Email sent to ${data.notify.to}` : `✉️ Email not sent: ${data.notify.message}`;
  S.docs[d] = doc;
  save(); render();
  const t = { accepted: [`✅ ${d} verified and accepted.`, 'ok'], rejected: [`${d} needs to be resubmitted: ${data.reason}`, 'err'], review: [`${d} received. Clinic staff will check it.`, ''] }[data.verdict];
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
      document.querySelector('nav [data-v=admin]').click();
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
    if (status === 200 && data.sent) { doc.mailLine = `✉️ Email sent to ${data.to}`; toast(`${d} ${event}. Email sent to ${data.to}.`, 'ok'); }
    else {
      doc.mailLine = `✉️ Email not sent: ${data.message || 'unknown error'}`;
      toast(`${d} ${event}, but the email was not sent: ${data.message || 'unknown error'}`, 'err');
      if (status === 401) signOutStaff();
    }
  } catch (e) { doc.mailLine = '✉️ Email not sent: ' + e.message; toast(`${d} ${event}, but the email was not sent: ${e.message}`, 'err'); }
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

/* ===================== CLICKS ===================== */
let rejecting = null;
document.addEventListener('click', e => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.v) {
    document.querySelectorAll('.view').forEach(x => x.classList.remove('on'));
    document.querySelectorAll('nav button').forEach(x => { x.classList.remove('on'); x.removeAttribute('aria-current'); });
    $('#' + t.dataset.v).classList.add('on'); t.classList.add('on'); t.setAttribute('aria-current', 'page');
    window.scrollTo(0, 0);
  }
  if (t.dataset.up !== undefined) { $('#file').dataset.i = t.dataset.up; $('#file').click(); }
  if (t.dataset.t) {
    document.querySelectorAll('.slots button').forEach(b => { b.classList.remove('sel'); b.setAttribute('aria-pressed', 'false'); });
    t.classList.add('sel'); t.setAttribute('aria-pressed', 'true'); $('#confirm').disabled = false;
  }
  if (t.id === 'confirm') {
    const sel = $('#date'); const slot = document.querySelector('.slots .sel');
    if (!slot) return toast('Pick a time slot first.', 'err');
    S.booking = { date: sel.value, label: sel.options[sel.selectedIndex].text, time: slot.dataset.t };
    save(); render(); toast('Booking confirmed.', 'ok');
  }
  if (t.id === 'cancel') { S.booking = null; save(); render(); toast('Booking cancelled.'); }
  if (t.dataset.ap !== undefined) staffDecision(DOCS[t.dataset.ap], 'approved');
  if (t.dataset.rj !== undefined) { rejecting = DOCS[t.dataset.rj]; $('#rejDlg').showModal(); $('#rejReason').focus(); }
  if (t.id === 'rejCancel') $('#rejDlg').close();
  if (t.id === 'role') { if (S.admin) { signOutStaff(); toast('Switched to Student view.'); } else openStaff(); }
  if (t.id === 'staffCancel') $('#staffDlg').close();
  if (t.id === 'refresh') loadAdvisory();
  if (t.id === 'retry') processQueue();
  if (t.id === 'mic') toggleVoice();
  if (t.id === 'mailOff') { S.mail = null; save(); $('#email').value = ''; $('#consent').checked = false; mailUI(); msg('#mailStat', 'Email updates turned off and your address was removed from this device.', 'info'); }
  if (t.id === 'wipe' && confirm('Delete all MediPass data stored on this device (documents, waiting uploads, booking, notes, email address)?')) {
    try { localStorage.removeItem('mp'); localStorage.removeItem('mpAdv'); sessionStorage.removeItem('mpStaff'); } catch { /* ignore */ }
    idb.clear().catch(() => {});
    S = clean({}); $('#note').value = ''; $('#email').value = ''; $('#consent').checked = false;
    say('', ''); msg('#mailStat', '', ''); showNote(); render(); roleUI(); mailUI(); loadAdvisory();
    toast('All MediPass data on this device was deleted.', 'ok');
  }
  if (t.id === 'saveNote') {
    const v = $('#note').value.trim().slice(0, 1000);
    if (!v) return say('Nothing to save yet. Type or speak your note first.', 'warn');
    S.note = { text: v, at: Date.now() }; save(); showNote(); say('✅ Note saved.', 'ok');
  }
  if (t.id === 'clearNote') { $('#note').value = ''; S.note = null; save(); showNote(); say('', ''); }
  if (t.id === 'installBtn') installApp();
  if (t.id === 'installLater') { $('#installCard').hidden = true; try { localStorage.setItem('mpInstallLater', '1'); } catch { /* ignore */ } }
});
$('#file').addEventListener('change', e => {
  const f = e.target.files[0]; const i = Number(e.target.dataset.i); e.target.value = '';
  if (f && DOCS[i]) onFile(f, DOCS[i]);
});
$('#mailForm').addEventListener('submit', saveMail);
$('#staffForm').addEventListener('submit', staffSignIn);
$('#rejForm').addEventListener('submit', e => {
  e.preventDefault();
  const r = $('#rejReason').value.trim().slice(0, 120);
  if (!r) return $('#rejReason').focus();
  $('#rejDlg').close();
  if (rejecting) staffDecision(rejecting, 'rejected', r);
  rejecting = null;
});

/* ===================== HEAT ADVISORY (Open-Meteo, public, no key) ===================== */
const WEATHER = 'https://api.open-meteo.com/v1/forecast?latitude=14.38&longitude=120.88&current=temperature_2m,apparent_temperature,relative_humidity_2m&timezone=Asia%2FManila';
function showAdv(d, stale) {
  const c = d.current, f = Number(c.apparent_temperature);
  const tip = f >= 41 ? 'Danger heat: avoid long outdoor queues, drink water, and see the clinic if you feel dizzy.' : f >= 33 ? 'Hot: bring water to your clinic appointment.' : 'Comfortable conditions for your clinic visit.';
  $('#adv').innerHTML = `<span class="big">${esc(c.temperature_2m)}°C</span> <span class="muted">feels like ${esc(f)}°C · humidity ${esc(c.relative_humidity_2m)}%</span><p>${tip}</p>
    <p class="muted">${stale ? '📴 Offline: showing the last saved reading from ' : 'Updated '}${esc(new Date(d.savedAt).toLocaleString())}</p>`;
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
    else $('#adv').innerHTML = navigator.onLine ? '⚠️ The weather service could not be reached. Tap Refresh to try again.' : '📴 <b>You are offline.</b> Live campus advisory data can’t be retrieved right now. Reconnect and tap Refresh.';
  }
}

/* ===================== VOICE INPUT (Web Speech API) ===================== */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, listening = false, base = '', heard = false, failed = false;
function say(m, type) { msg('#vstat', m, type); }
function showNote() { $('#saved').innerHTML = S.note ? `<b>Saved note</b> (${esc(new Date(S.note.at).toLocaleString())}):<br>${esc(S.note.text)}` : ''; }
function resetMic() { listening = false; $('#mic').textContent = '🎤 Speak'; $('#mic').classList.remove('rec'); }
function toggleVoice() {
  if (!SR) return say('⚠️ Voice input is not supported in this browser. Please type your note instead (try Chrome or Edge for voice).', 'warn');
  if (listening) { rec.stop(); return; }
  if (!navigator.onLine) return say('📴 You are offline. Voice recognition needs an internet connection. You can still type your note.', 'warn');
  rec = new SR(); rec.lang = 'en-PH'; rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
  base = $('#note').value.trim(); heard = false; failed = false;
  rec.onstart = () => { listening = true; $('#mic').textContent = '⏹ Stop'; $('#mic').classList.add('rec'); say('🎙️ Listening… speak now.', 'info'); };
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
    if (heard) say('✅ Voice captured. Review and edit the text, then tap Save note.', 'ok');
    else say('🔇 No speech was detected. Tap Speak and try again, or type your note.', 'warn');
  };
  try { rec.start(); } catch { resetMic(); say('❌ Could not start voice input. Please try again or type your note.', 'err'); }
}

/* ===================== ROLE, NETWORK, INSTALL, SERVICE WORKER ===================== */
function roleUI() {
  if (S.admin && !staffCode()) { S.admin = false; save(); } // staff session ends when the tab/app is closed
  const a = !!S.admin;
  $('#role').textContent = a ? 'Staff' : 'Student';
  $('#role').setAttribute('aria-label', `Switch role (currently ${a ? 'clinic staff' : 'student'})`);
  $('#adminTab').hidden = !a;
  if (!a && $('#admin').classList.contains('on')) document.querySelector('nav [data-v=dash]').click();
}
function net() {
  const on = navigator.onLine;
  $('#net').textContent = on ? 'Online' : 'Offline';
  $('#net').className = 'pill' + (on ? '' : ' off');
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

net(); render(); roleUI(); showNote(); mailUI();
if (!SR) say('ℹ️ Voice input is not available in this browser. You can type your note instead.', 'warn');
loadAdvisory();
if (navigator.onLine) { checkServices(); processQueue(); }
