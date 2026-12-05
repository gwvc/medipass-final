// /api/me: the signed-in student's own record (cloud accounts only).
// Every request needs "Authorization: Bearer <Auth0 access token>".
//   GET    -> { profile, state, settings, created }
//   PUT    { profile }                     -> save profile (first save = registration)
//   PATCH  { action: 'note', text }        -> health note
//          { action: 'mail', email|null }  -> email updates on/off (consent given in the app)
//          { action: 'book', date, time }  -> book a clinic slot (server checks approval + open slots)
//          { action: 'cancel' }            -> cancel the booking
//          { action: 'remove', doc }       -> remove an uploaded document
//          { action: 'read' | 'clearInbox' }
//   DELETE -> delete the student's MediPass record
import { send, fail, originAllowed, rateLimited, readJson } from '../lib/http.js';
import { DOC_TYPES, normalizeEmail } from '../lib/validate.js';
import { requireUser, AuthError } from '../lib/auth.js';
import { getOrCreateStudent, updateState, saveProfile, deleteStudent, getSettings } from '../lib/store.js';
import { checkProfile, addInbox, bookingError, dateLabel, txt } from '../lib/state.js';

export default async function handler(req, res) {
  if (!['GET', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return fail(res, 405, 'METHOD', 'Use GET, PUT, PATCH or DELETE.');
  if (req.method !== 'GET' && !originAllowed(req)) return fail(res, 403, 'ORIGIN', 'Requests are only accepted from the MediPass app.');
  if (rateLimited(req, 'me', 120, 10 * 60_000)) return fail(res, 429, 'RATE_LIMIT', 'Too many requests. Please wait a few minutes.');

  let user;
  try { user = await requireUser(req); }
  catch (e) {
    if (e instanceof AuthError) return fail(res, e.code === 'CLOUD_OFF' ? 503 : 401, 'AUTH_' + e.code, e.message);
    throw e;
  }

  try {
    if (req.method === 'GET') {
      const [st, settings] = await Promise.all([getOrCreateStudent(user.sub), getSettings()]);
      return send(res, 200, { profile: st.profile, state: st.state, settings, created: st.created });
    }
    if (req.method === 'DELETE') {
      await deleteStudent(user.sub);
      return send(res, 200, { deleted: true });
    }

    let body;
    try { body = await readJson(req, 20_000); } catch { return fail(res, 400, 'BAD_JSON', 'Invalid request.'); }

    if (req.method === 'PUT') {
      await getOrCreateStudent(user.sub);
      const { profile, error } = checkProfile(body?.profile);
      if (error) return fail(res, 400, 'BAD_PROFILE', error);
      const r = await saveProfile(user.sub, profile);
      if (r.error === 'TAKEN') return fail(res, 409, 'NO_TAKEN', 'This student number is already registered to another account. Sign in with that account, or ask the clinic for help.');
      if (r.error) return fail(res, 404, 'NOT_FOUND', 'Account not found. Please sign in again.');
      return send(res, 200, { profile: r.student.profile, state: r.student.state, isNew: r.isNew });
    }

    // PATCH: small changes the student is allowed to make
    const action = body?.action;
    const settings = action === 'book' ? await getSettings() : null;
    const r = await updateState(user.sub, (s, profile) => {
      if (!profile) return 'Finish your profile first.';
      switch (action) {
        case 'note': {
          const t = txt(body.text, 1000);
          s.note = t ? { text: t, at: Date.now() } : null;
          return '';
        }
        case 'mail': {
          if (body.email === null || body.email === '') { s.mail = null; return ''; }
          const m = normalizeEmail(body.email);
          if (!m) return 'Enter a valid email address.';
          if (body.consent !== true) return 'Tick the box to agree to receive emails.';
          s.mail = { email: m, consent: true };
          return '';
        }
        case 'book': {
          const err = bookingError(s, settings, body.date, body.time);
          if (err) return err;
          s.booking = { date: body.date, label: dateLabel(body.date), time: body.time };
          addInbox(s, `Your clinic visit is booked: ${s.booking.label}, ${s.booking.time} at ${settings.clinic.location || 'LPU Cavite Clinic'}.`, 'ok');
          return '';
        }
        case 'cancel':
          if (!s.booking) return 'You have no booking to cancel.';
          s.booking = null; s.cleared = null;
          addInbox(s, 'You cancelled your clinic appointment.', 'info');
          return '';
        case 'remove': {
          if (!DOC_TYPES.includes(body.doc)) return 'Unknown document type.';
          if (!s.docs[body.doc]) return '';
          delete s.docs[body.doc]; s.cleared = null;
          addInbox(s, `You removed your ${body.doc.toLowerCase()}.`, 'info');
          return '';
        }
        case 'read': s.inbox.forEach(n => { n.read = true; }); return '';
        case 'clearInbox': s.inbox = []; return '';
        default: return 'Unknown action.';
      }
    });
    if (r.error === 'NOT_FOUND') return fail(res, 404, 'NOT_FOUND', 'Account not found. Please sign in again.');
    if (r.error) return fail(res, 400, 'BAD_ACTION', r.error);
    return send(res, 200, { state: r.student.state, ...(settings ? { settings } : {}) });
  } catch (e) {
    console.error('me: db error', e.code || e.name);
    return fail(res, 503, 'DB', 'The MediPass database is not reachable right now. Try again in a moment.');
  }
}
