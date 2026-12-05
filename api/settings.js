// PUT /api/settings  (clinic staff only, header X-Staff-Code; cloud accounts only)
// Body: { slots: { timesOff: [...], datesOff: [...] }, clinic: { location } }
// Clinic-wide settings that every student sees (closed booking dates/times, clinic location).
import { send, fail, originAllowed, rateLimited, readJson, staffCheck, failStaff } from '../lib/http.js';
import { cloudReady } from '../lib/auth.js';
import { saveSettings } from '../lib/store.js';

export default async function handler(req, res) {
  if (req.method !== 'PUT') return fail(res, 405, 'METHOD', 'Use PUT.');
  if (!originAllowed(req)) return fail(res, 403, 'ORIGIN', 'Requests are only accepted from the MediPass app.');
  if (rateLimited(req, 'settings', 120, 10 * 60_000)) return fail(res, 429, 'RATE_LIMIT', 'Too many requests. Please wait a few minutes.');
  const err = staffCheck(req);
  if (err) return failStaff(res, err);
  if (!cloudReady()) return fail(res, 503, 'CLOUD_OFF', 'Cloud accounts are not set up on the server.');
  let body;
  try { body = await readJson(req, 10_000); } catch { return fail(res, 400, 'BAD_JSON', 'Invalid request.'); }
  try {
    return send(res, 200, { settings: await saveSettings(body || {}) });
  } catch (e) {
    console.error('settings: db error', e.code || e.name);
    return fail(res, 503, 'DB', 'The MediPass database is not reachable right now. Try again in a moment.');
  }
}
