// GET /api/status
// Tells the app which services are configured, without revealing any secret values.
import { send, fail } from '../lib/http.js';
import { ocrConfigured } from '../lib/ocr.js';
import { twilioConfigured } from '../lib/twilio.js';

export default function handler(req, res) {
  if (req.method !== 'GET') return fail(res, 405, 'METHOD', 'Use GET.');
  return send(res, 200, {
    ocr: ocrConfigured(),
    twilio: twilioConfigured(),
    staff: Boolean(process.env.STAFF_CODE),
  });
}
