// POST /api/notify  (clinic staff only)
// Header: X-Staff-Code: <code>
// Body:   { phone, docType, event: "approved" | "rejected", reason? }
// Sends the SMS for a decision made by clinic staff in the Review screen.
import { send, fail, originAllowed, rateLimited, readJson, safeEqual } from '../lib/http.js';
import { DOC_TYPES, normalizePhone, maskPhone, cleanText } from '../lib/validate.js';
import { sendSms, buildMessage, TwilioError } from '../lib/twilio.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return fail(res, 405, 'METHOD', 'Use POST.');
  if (!originAllowed(req)) return fail(res, 403, 'ORIGIN', 'Requests are only accepted from the MediPass app.');
  if (rateLimited(req, 'notify', 30, 10 * 60_000)) return fail(res, 429, 'RATE_LIMIT', 'Too many messages. Please wait a few minutes.');

  const code = process.env.STAFF_CODE;
  if (!code) return fail(res, 503, 'STAFF_NOT_CONFIGURED', 'Staff access is not set up on the server.');
  if (!safeEqual(req.headers['x-staff-code'] || '', code)) return fail(res, 401, 'STAFF_AUTH', 'Staff sign-in expired or is invalid. Switch to Admin again.');

  let body;
  try { body = await readJson(req, 10_000); } catch { return fail(res, 400, 'BAD_JSON', 'Invalid request.'); }
  const { phone, docType, event, reason } = body || {};
  if (!DOC_TYPES.includes(docType)) return fail(res, 400, 'BAD_DOC', 'Unknown document type.');
  if (!['approved', 'rejected'].includes(event)) return fail(res, 400, 'BAD_EVENT', 'Unknown notification type.');
  const to = normalizePhone(phone);
  if (!to) return fail(res, 400, 'BAD_PHONE', 'The student\'s phone number is not a valid PH mobile number.');

  try {
    const r = await sendSms(to, buildMessage(event, docType, cleanText(reason, 120)));
    return send(res, 200, { sent: true, to: maskPhone(to), status: r.status });
  } catch (e) {
    console.error('notify: sms error', e.code, e.twilioCode || '');
    const status = e.code === 'NOT_CONFIGURED' ? 503 : 502;
    return fail(res, status, 'SMS_' + (e instanceof TwilioError ? e.code : 'SERVER'), e.message);
  }
}
