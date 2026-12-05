// GET /api/students  (clinic staff only, header X-Staff-Code)
// Every student who finished registration, with their documents, booking and clearance (cloud accounts only).
// Notifications are left out: staff don't need a student's inbox.
import { send, fail, rateLimited, staffCheck, failStaff } from '../lib/http.js';
import { cloudReady } from '../lib/auth.js';
import { listStudents, getSettings } from '../lib/store.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return fail(res, 405, 'METHOD', 'Use GET.');
  if (rateLimited(req, 'students', 120, 10 * 60_000)) return fail(res, 429, 'RATE_LIMIT', 'Too many requests. Please wait a few minutes.');
  const err = staffCheck(req);
  if (err) return failStaff(res, err);
  if (!cloudReady()) return fail(res, 503, 'CLOUD_OFF', 'Cloud accounts are not set up on the server.');
  try {
    const [list, settings] = await Promise.all([listStudents(), getSettings()]);
    const students = list.map(({ id, profile, state, created }) => {
      const { inbox, ...rest } = state;
      return { id, profile, state: rest, created };
    });
    return send(res, 200, { students, settings });
  } catch (e) {
    console.error('students: db error', e.code || e.name);
    return fail(res, 503, 'DB', 'The MediPass database is not reachable right now. Try again in a moment.');
  }
}
