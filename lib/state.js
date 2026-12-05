// Student record rules for cloud accounts (server side).
// The server owns document statuses, clearance and notifications: a student can't approve their own
// documents or book a slot early by editing data in the browser.
import { DOC_TYPES, normalizeEmail } from './validate.js';

export const SLOTS = ['8:00 AM', '8:30 AM', '9:00 AM', '9:30 AM', '1:00 PM', '1:30 PM'];
const STATUSES = ['Review', 'Approved', 'Rejected'];
export const NO_RE = /^(\d{4}(-[A-Z0-9]{1,6}){1,3}|\d{6,12})$/;
const PH_RE = /^(?:\+?63|0)9\d{9}$/;

export const txt = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, n);
const normPhone = v => { const d = String(v || '').replace(/[\s\-().]/g, ''); return PH_RE.test(d) ? d.replace(/^\+?63/, '0') : null; };

/** Clean a stored state object (never trust old rows either). */
export function cleanState(o) {
  const s = { docs: {}, booking: null, note: null, mail: null, inbox: [], cleared: null };
  if (!o || typeof o !== 'object') return s;
  for (const d of DOC_TYPES) {
    const x = o.docs && o.docs[d];
    if (!x || !STATUSES.includes(x.status)) continue;
    const doc = { name: txt(x.name, 100), status: x.status, source: x.source === 'staff' ? 'staff' : 'auto', at: Number(x.at) || Date.now() };
    if (x.reason) doc.reason = txt(x.reason, 220);
    if (x.mailLine) doc.mailLine = txt(x.mailLine, 220);
    if (x.ocr && typeof x.ocr === 'object') doc.ocr = {
      words: Math.max(0, Math.min(99999, Number(x.ocr.words) || 0)),
      confidence: typeof x.ocr.confidence === 'number' ? Math.max(0, Math.min(1, x.ocr.confidence)) : null,
      matched: Array.isArray(x.ocr.matched) ? x.ocr.matched.slice(0, 6).map(m => txt(m, 20)) : [],
      engine: [2, 3].includes(x.ocr.engine) ? x.ocr.engine : null,
    };
    s.docs[d] = doc;
  }
  if (o.booking && /^\d{4}-\d{2}-\d{2}$/.test(o.booking.date) && SLOTS.includes(o.booking.time))
    s.booking = { date: o.booking.date, label: txt(o.booking.label, 40) || o.booking.date, time: o.booking.time };
  if (o.note && typeof o.note.text === 'string') s.note = { text: txt(o.note.text, 1000), at: Number(o.note.at) || Date.now() };
  if (o.mail && normalizeEmail(o.mail.email)) s.mail = { email: normalizeEmail(o.mail.email), consent: true };
  if (Array.isArray(o.inbox)) s.inbox = o.inbox.slice(0, 40).filter(n => n && typeof n.t === 'string')
    .map(n => ({ t: txt(n.t, 200), k: ['ok', 'err', 'warn', 'info'].includes(n.k) ? n.k : 'info', at: Number(n.at) || Date.now(), read: !!n.read }));
  if (o.cleared && Number(o.cleared.at)) s.cleared = { at: Number(o.cleared.at) };
  return s;
}

/** Add a notification (newest first, max 40). */
export function addInbox(s, t, k = 'info') {
  s.inbox.unshift({ t: txt(t, 200), k, at: Date.now(), read: false });
  s.inbox = s.inbox.slice(0, 40);
}

/** Validate a profile sent by the student. Returns { profile } or { error }. */
export function checkProfile(p, fallbackEmail) {
  if (!p || typeof p !== 'object') return { error: 'Missing profile.' };
  const first = txt(p.first, 40), last = txt(p.last, 40), no = txt(p.no, 20).toUpperCase();
  const email = normalizeEmail(p.email || fallbackEmail || ''), phone = normPhone(p.phone);
  const ecPhone = String(p.ecPhone || '').trim() ? normPhone(p.ecPhone) : '';
  const today = new Date().toISOString().slice(0, 10);
  const dob = /^\d{4}-\d{2}-\d{2}$/.test(p.dob || '') && p.dob < today ? p.dob : '';
  if (!first || !last) return { error: 'Enter your first and last name.' };
  if (!NO_RE.test(no)) return { error: 'Enter your student number as shown on your school ID, e.g. 2020-0-00000.' };
  if (!email) return { error: 'Enter a valid email address.' };
  if (!phone) return { error: 'Enter a valid PH mobile number, e.g. 0917 123 4567.' };
  if (ecPhone === null) return { error: 'The emergency contact number is not a valid PH mobile number.' };
  if (p.dob && !dob) return { error: 'Enter a valid date of birth.' };
  return {
    profile: {
      first, last, no, email, phone, dob, ecPhone: ecPhone || '',
      campus: txt(p.campus, 40) || 'LPU Cavite', course: txt(p.course, 60), year: txt(p.year, 30),
      sex: txt(p.sex, 20), blood: txt(p.blood, 12), allergies: txt(p.allergies, 100), conditions: txt(p.conditions, 100),
      meds: txt(p.meds, 100), ecName: txt(p.ecName, 60), ecRel: txt(p.ecRel, 30),
    },
  };
}

/** Clinic-wide settings (closed slots, clinic location). */
export function cleanSettings(o) {
  const out = { slots: { timesOff: [], datesOff: [] }, clinic: { location: '' } };
  if (o && o.slots) {
    if (Array.isArray(o.slots.timesOff)) out.slots.timesOff = [...new Set(o.slots.timesOff.filter(t => SLOTS.includes(t)))];
    if (Array.isArray(o.slots.datesOff)) out.slots.datesOff = [...new Set(o.slots.datesOff.filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)))].slice(0, 60);
  }
  if (o && o.clinic) out.clinic.location = txt(o.clinic.location, 60);
  return out;
}

const manilaToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date()); // YYYY-MM-DD
export const dateLabel = iso => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-PH', { timeZone: 'UTC', weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' });

/** Check a booking request against the rules. Returns an error message or ''. */
export function bookingError(state, settings, date, time) {
  if (!DOC_TYPES.every(d => state.docs[d]?.status === 'Approved')) return 'Booking opens once all 5 documents are approved.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !SLOTS.includes(time)) return 'Pick a valid date and time.';
  const today = manilaToday();
  const max = new Date(today + 'T00:00:00Z'); max.setUTCDate(max.getUTCDate() + 21);
  const day = new Date(date + 'T00:00:00Z').getUTCDay();
  if (date <= today || date > max.toISOString().slice(0, 10) || day === 0 || day === 6) return 'That date is not available. Pick a weekday in the next two weeks.';
  if (settings.slots.datesOff.includes(date)) return 'The clinic is closed on that date. Pick another one.';
  if (settings.slots.timesOff.includes(time)) return 'That time is closed by the clinic. Pick another one.';
  return '';
}

export const allApproved = s => DOC_TYPES.every(d => s.docs[d]?.status === 'Approved');
