// POST /api/verify
// Body: { docType, mimeType, content (base64), email? }   (email is only used on a local copy without cloud accounts)
// 1) OCR.space reads the document (OCR).
// 2) The rules in lib/rules.js decide: accepted / rejected / review.
// 3) If the student opted in with an email address, Brevo sends the matching email.
// The file and its text are NOT stored anywhere by MediPass; only the verdict is returned.
// Cloud accounts: with "Authorization: Bearer <Auth0 token>", the verdict is also saved to the student's
// record (and the email address comes from their saved opt-in, not from the request).
import { send, fail, originAllowed, rateLimited, readJson } from '../lib/http.js';
import { DOC_TYPES, checkFile, normalizeEmail, maskEmail } from '../lib/validate.js';
import { ocr, OcrError } from '../lib/ocr.js';
import { evaluate } from '../lib/rules.js';
import { sendEmail, buildMessage, EmailError } from '../lib/email.js';
import { hasBearer, requireUser, AuthError, cloudReady } from '../lib/auth.js';
import { getStudent, updateState } from '../lib/store.js';
import { addInbox } from '../lib/state.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return fail(res, 405, 'METHOD', 'Use POST.');
  if (!originAllowed(req)) return fail(res, 403, 'ORIGIN', 'Requests are only accepted from the MediPass app.');
  if (rateLimited(req, 'verify', 20, 10 * 60_000)) return fail(res, 429, 'RATE_LIMIT', 'Too many uploads. Please wait a few minutes and try again.');

  let body;
  try { body = await readJson(req, 2_000_000); }
  catch (e) { return fail(res, e.code === 'TOO_LARGE' ? 413 : 400, e.code === 'TOO_LARGE' ? 'TOO_LARGE' : 'BAD_JSON', e.code === 'TOO_LARGE' ? 'File is too large. The limit is 1 MB.' : 'Invalid request.'); }

  const { docType, mimeType, content, email } = body || {};
  if (!DOC_TYPES.includes(docType)) return fail(res, 400, 'BAD_DOC', 'Unknown document type.');
  const file = checkFile(mimeType, content);
  if (!file.ok) return fail(res, 400, file.error, file.message);

  // Security fix (Final Lab 3): once cloud accounts are on, every upload must come from a signed-in student.
  // Before this, a request without a token could still name ANY email address and make MediPass send mail to it
  // (and use up the OCR.space and Brevo quotas). Anonymous uploads now only work on a local test copy without Auth0.
  if (!hasBearer(req) && cloudReady()) return fail(res, 401, 'AUTH_REQUIRED', 'Please sign in again before uploading.');

  // Cloud accounts: check the sign-in and load the student's record first.
  let user = null, student = null;
  if (hasBearer(req)) {
    try { user = await requireUser(req); }
    catch (e) { if (e instanceof AuthError) return fail(res, e.code === 'CLOUD_OFF' ? 503 : 401, 'AUTH_' + e.code, e.message); throw e; }
    try { student = await getStudent(user.sub); }
    catch { return fail(res, 503, 'DB', 'The MediPass database is not reachable right now. Your file is saved and will be retried.'); }
    if (!student || !student.profile) return fail(res, 403, 'NO_PROFILE', 'Finish your profile before uploading documents.');
  }

  let to = null;
  if (student) to = student.state.mail ? student.state.mail.email : null;
  else if (email) {
    to = normalizeEmail(email);
    if (!to) return fail(res, 400, 'BAD_EMAIL', 'Enter a valid email address.');
  }

  // --- API 1: OCR.space ---
  let result;
  try {
    const { text, confidence, engine } = await ocr(mimeType, content);
    result = { ...evaluate(docType, text, confidence), engine };
  } catch (e) {
    if (e instanceof OcrError) {
      const status = { NOT_CONFIGURED: 503, AUTH: 502, QUOTA: 503, TIMEOUT: 504, NETWORK: 502, UPSTREAM: 502, TOO_LARGE: 413, UNREADABLE: 422 }[e.code] || 502;
      console.error('verify: ocr error', e.code);
      return fail(res, status, 'OCR_' + e.code, e.message);
    }
    console.error('verify: unexpected', e?.name);
    return fail(res, 500, 'SERVER', 'Something went wrong while checking the document.');
  }

  // --- API 2: Brevo email (only if the student opted in) ---
  let notify = { requested: Boolean(to), sent: false };
  if (to) {
    try {
      await sendEmail(to, buildMessage(result.verdict, docType, result.short));
      notify = { requested: true, sent: true, to: maskEmail(to) };
    } catch (e) {
      console.error('verify: email error', e.code);
      notify = { requested: true, sent: false, to: maskEmail(to), error: e instanceof EmailError ? e.code : 'SERVER', message: e.message };
    }
  }

  const { short, ...publicResult } = result;

  // Cloud accounts: save the verdict to the student's record.
  if (student) {
    const status = { accepted: 'Approved', rejected: 'Rejected', review: 'Review' }[result.verdict];
    const name = String(body.name || docType).replace(/[\u0000-\u001f\u007f<>]/g, '').slice(0, 100);
    try {
      const r = await updateState(user.sub, s => {
        const doc = { name, status, source: 'auto', at: Date.now(), ocr: { words: result.words, confidence: result.confidence, matched: result.matched || [], engine: result.engine } };
        if (result.verdict !== 'accepted' && result.reason) doc.reason = result.reason;
        if (notify.requested) doc.mailLine = notify.sent ? `Email sent to ${notify.to}` : `Email not sent: ${notify.message}`;
        s.docs[docType] = doc;
        if (status !== 'Approved') s.cleared = null;
        const d = docType.toLowerCase();
        addInbox(s, { accepted: `Your ${d} was verified and accepted.`, rejected: `Please resubmit your ${d}: ${result.reason}`, review: `Your ${d} was received and is waiting for a quick check by clinic staff.` }[result.verdict],
          { accepted: 'ok', rejected: 'err', review: 'info' }[result.verdict]);
        return '';
      });
      return send(res, 200, { ...publicResult, notify, state: r.student ? r.student.state : undefined });
    } catch (e) {
      console.error('verify: db error', e.code || e.name);
      return fail(res, 503, 'DB', 'The document was checked, but the result could not be saved. It will be retried.');
    }
  }
  return send(res, 200, { ...publicResult, notify });
}
