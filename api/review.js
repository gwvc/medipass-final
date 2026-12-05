// POST /api/review  (clinic staff only, header X-Staff-Code; cloud accounts only)
// Body: { id, action: 'approve' | 'reject' | 'clear' | 'unclear' | 'cancelBooking', doc?, reason? }
// Updates the student's record, adds a notification for them, and emails them through Brevo if they opted in.
import { send, fail, originAllowed, rateLimited, readJson, staffCheck, failStaff } from '../lib/http.js';
import { DOC_TYPES, maskEmail, cleanText } from '../lib/validate.js';
import { cloudReady } from '../lib/auth.js';
import { updateState } from '../lib/store.js';
import { addInbox, allApproved } from '../lib/state.js';
import { sendEmail, buildMessage, EmailError } from '../lib/email.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return fail(res, 405, 'METHOD', 'Use POST.');
  if (!originAllowed(req)) return fail(res, 403, 'ORIGIN', 'Requests are only accepted from the MediPass app.');
  if (rateLimited(req, 'review', 120, 10 * 60_000)) return fail(res, 429, 'RATE_LIMIT', 'Too many requests. Please wait a few minutes.');
  const err = staffCheck(req);
  if (err) return failStaff(res, err);
  if (!cloudReady()) return fail(res, 503, 'CLOUD_OFF', 'Cloud accounts are not set up on the server.');

  let body;
  try { body = await readJson(req, 10_000); } catch { return fail(res, 400, 'BAD_JSON', 'Invalid request.'); }
  const { id, action, doc } = body || {};
  const reason = cleanText(body?.reason, 120);
  if (typeof id !== 'string' || !id || id.length > 200) return fail(res, 400, 'BAD_ID', 'Unknown student.');
  if (!['approve', 'reject', 'clear', 'unclear', 'cancelBooking'].includes(action)) return fail(res, 400, 'BAD_ACTION', 'Unknown action.');
  if ((action === 'approve' || action === 'reject') && !DOC_TYPES.includes(doc)) return fail(res, 400, 'BAD_DOC', 'Unknown document type.');
  if (action === 'reject' && !reason) return fail(res, 400, 'NO_REASON', 'Write a reason for the student.');

  let mailTo = null, event = null;
  try {
    const r = await updateState(id, (s, profile) => {
      if (!profile) return 'This student has not finished registration.';
      if (action === 'approve' || action === 'reject') {
        const d = s.docs[doc];
        if (!d) return 'The student has not uploaded this document.';
        d.status = action === 'approve' ? 'Approved' : 'Rejected';
        d.source = 'staff'; d.at = Date.now(); delete d.mailLine;
        if (action === 'approve') { delete d.reason; addInbox(s, `Clinic staff approved your ${doc.toLowerCase()}.`, 'ok'); event = 'approved'; }
        else { d.reason = reason; s.cleared = null; addInbox(s, `Clinic staff asked you to resubmit your ${doc.toLowerCase()}: ${reason}`, 'err'); event = 'rejected'; }
      } else if (action === 'clear') {
        if (s.cleared) return '';
        if (!allApproved(s) || !s.booking) return 'The student can be cleared once all documents are approved and a visit is booked.';
        s.cleared = { at: Date.now() };
        addInbox(s, 'You\'re cleared! Clinic staff completed your clinic pre-clearance.', 'ok'); event = 'cleared';
      } else if (action === 'unclear') {
        s.cleared = null;
      } else if (action === 'cancelBooking') {
        if (!s.booking) return 'This student has no booking.';
        s.booking = null; s.cleared = null;
        addInbox(s, 'Clinic staff cancelled your appointment. Please book a new slot.', 'warn');
      }
      mailTo = event && s.mail ? s.mail.email : null;
      return '';
    });
    if (r.error === 'NOT_FOUND') return fail(res, 404, 'NOT_FOUND', 'Student not found.');
    if (r.error) return fail(res, 400, 'BAD_ACTION', r.error);

    let email = { requested: Boolean(mailTo), sent: false };
    if (mailTo) {
      try {
        await sendEmail(mailTo, buildMessage(event, event === 'cleared' ? null : doc, reason));
        email = { requested: true, sent: true, to: maskEmail(mailTo) };
      } catch (e) {
        console.error('review: email error', e.code);
        email = { requested: true, sent: false, to: maskEmail(mailTo), message: e instanceof EmailError ? e.message : 'The email could not be sent.' };
      }
      if (doc && event !== 'cleared') {
        const line = email.sent ? `Email sent to ${email.to}` : `Email not sent: ${email.message}`;
        await updateState(id, s => { if (s.docs[doc]) s.docs[doc].mailLine = line; return ''; }).catch(() => {});
        if (r.student.state.docs[doc]) r.student.state.docs[doc].mailLine = line;
      }
    }
    const { inbox, ...state } = r.student.state;
    return send(res, 200, { student: { id, profile: r.student.profile, state, created: r.student.created }, email });
  } catch (e) {
    console.error('review: db error', e.code || e.name);
    return fail(res, 503, 'DB', 'The MediPass database is not reachable right now. Try again in a moment.');
  }
}
