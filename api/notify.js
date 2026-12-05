// POST /api/notify  (clinic staff only)
// Header: X-Staff-Code: <code>
// Body:   { email, docType, event: "approved" | "rejected" | "cleared", reason? }  (docType not needed for "cleared")
// Sends the email for a decision made by clinic staff in the Review screen.
import { send, fail, originAllowed, rateLimited, readJson, safeEqual } from '../lib/http.js';
import { DOC_TYPES, normalizeEmail, maskEmail, cleanText } from '../lib/validate.js';
import { sendEmail, buildMessage, EmailError } from '../lib/email.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return fail(res, 405, 'METHOD', 'Use POST.');
  if (!originAllowed(req)) return fail(res, 403, 'ORIGIN', 'Requests are only accepted from the MediPass app.');
  if (rateLimited(req, 'notify', 30, 10 * 60_000)) return fail(res, 429, 'RATE_LIMIT', 'Too many emails. Please wait a few minutes.');

  const code = process.env.STAFF_CODE;
  if (!code) return fail(res, 503, 'STAFF_NOT_CONFIGURED', 'Staff access is not set up on the server.');
  if (!safeEqual(req.headers['x-staff-code'] || '', code)) return fail(res, 401, 'STAFF_AUTH', 'Staff sign-in expired or is invalid. Switch to Admin again.');

  let body;
  try { body = await readJson(req, 10_000); } catch { return fail(res, 400, 'BAD_JSON', 'Invalid request.'); }
  const { email, docType, event, reason } = body || {};
  if (!['approved', 'rejected', 'cleared'].includes(event)) return fail(res, 400, 'BAD_EVENT', 'Unknown notification type.');
  if (event !== 'cleared' && !DOC_TYPES.includes(docType)) return fail(res, 400, 'BAD_DOC', 'Unknown document type.');
  const to = normalizeEmail(email);
  if (!to) return fail(res, 400, 'BAD_EMAIL', 'The student\'s email address is not valid.');

  try {
    await sendEmail(to, buildMessage(event, event === 'cleared' ? null : docType, cleanText(reason, 120)));
    return send(res, 200, { sent: true, to: maskEmail(to) });
  } catch (e) {
    console.error('notify: email error', e.code);
    const status = e.code === 'NOT_CONFIGURED' ? 503 : 502;
    return fail(res, status, 'EMAIL_' + (e instanceof EmailError ? e.code : 'SERVER'), e.message);
  }
}
