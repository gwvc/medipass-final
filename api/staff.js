// POST /api/staff   Body: { code }
// Checks the clinic staff code on the server (the code is never in the website's source).
import { send, fail, originAllowed, rateLimited, readJson, safeEqual } from '../lib/http.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return fail(res, 405, 'METHOD', 'Use POST.');
  if (!originAllowed(req)) return fail(res, 403, 'ORIGIN', 'Requests are only accepted from the MediPass app.');
  if (rateLimited(req, 'staff', 5, 60_000)) return fail(res, 429, 'RATE_LIMIT', 'Too many attempts. Wait a minute and try again.');

  const code = process.env.STAFF_CODE;
  if (!code) return fail(res, 503, 'STAFF_NOT_CONFIGURED', 'Staff access is not set up on the server.');
  let body;
  try { body = await readJson(req, 2_000); } catch { return fail(res, 400, 'BAD_JSON', 'Invalid request.'); }
  if (typeof body?.code !== 'string' || !body.code || body.code.length > 100) return fail(res, 400, 'BAD_CODE', 'Enter the staff code.');
  if (!safeEqual(body.code, code)) return fail(res, 401, 'STAFF_AUTH', 'Incorrect staff code.');
  return send(res, 200, { ok: true });
}
