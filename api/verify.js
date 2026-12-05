// POST /api/verify
// Body: { docType, mimeType, content (base64), phone? }
// 1) OCR.space reads the document (OCR).
// 2) The rules in lib/rules.js decide: accepted / rejected / review.
// 3) If the student opted in with a phone number, Twilio sends the matching SMS.
// The file and its text are NOT stored anywhere by MediPass; only the verdict is returned.
import { send, fail, originAllowed, rateLimited, readJson } from '../lib/http.js';
import { DOC_TYPES, checkFile, normalizePhone, maskPhone } from '../lib/validate.js';
import { ocr, OcrError } from '../lib/ocr.js';
import { evaluate } from '../lib/rules.js';
import { sendSms, buildMessage, TwilioError } from '../lib/twilio.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return fail(res, 405, 'METHOD', 'Use POST.');
  if (!originAllowed(req)) return fail(res, 403, 'ORIGIN', 'Requests are only accepted from the MediPass app.');
  if (rateLimited(req, 'verify', 20, 10 * 60_000)) return fail(res, 429, 'RATE_LIMIT', 'Too many uploads. Please wait a few minutes and try again.');

  let body;
  try { body = await readJson(req, 2_000_000); }
  catch (e) { return fail(res, e.code === 'TOO_LARGE' ? 413 : 400, e.code === 'TOO_LARGE' ? 'TOO_LARGE' : 'BAD_JSON', e.code === 'TOO_LARGE' ? 'File is too large. The limit is 1 MB.' : 'Invalid request.'); }

  const { docType, mimeType, content, phone } = body || {};
  if (!DOC_TYPES.includes(docType)) return fail(res, 400, 'BAD_DOC', 'Unknown document type.');
  const file = checkFile(mimeType, content);
  if (!file.ok) return fail(res, 400, file.error, file.message);

  let to = null;
  if (phone) {
    to = normalizePhone(phone);
    if (!to) return fail(res, 400, 'BAD_PHONE', 'Enter a valid PH mobile number, e.g. 0917 123 4567.');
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

  // --- API 2: Twilio (only if the student opted in) ---
  let notify = { requested: Boolean(to), sent: false };
  if (to) {
    try {
      const msg = buildMessage(result.verdict, docType, result.short);
      const r = await sendSms(to, msg);
      notify = { requested: true, sent: true, to: maskPhone(to), status: r.status };
    } catch (e) {
      console.error('verify: sms error', e.code, e.twilioCode || '');
      notify = { requested: true, sent: false, to: maskPhone(to), error: e instanceof TwilioError ? e.code : 'SERVER', message: e.message };
    }
  }

  const { short, ...publicResult } = result;
  return send(res, 200, { ...publicResult, notify });
}
