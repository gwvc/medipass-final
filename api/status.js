// GET /api/status
// Tells the app which services are configured, without revealing any secret values.
// "auth" holds the public Auth0 settings the browser needs to start sign-in (domain, client ID, audience
// are not secrets); it is null until Auth0 and the database are both set up.
import { send, fail } from '../lib/http.js';
import { ocrConfigured } from '../lib/ocr.js';
import { emailConfigured } from '../lib/email.js';
import { cloudReady, authConfigured, publicAuthConfig } from '../lib/auth.js';
import { dbConfigured } from '../lib/db.js';

export default function handler(req, res) {
  if (req.method !== 'GET') return fail(res, 405, 'METHOD', 'Use GET.');
  return send(res, 200, {
    ocr: ocrConfigured(),
    email: emailConfigured(),
    staff: Boolean(process.env.STAFF_CODE),
    cloud: cloudReady(),
    authSetup: authConfigured(),
    database: dbConfigured(),
    auth: publicAuthConfig(),
  });
}
