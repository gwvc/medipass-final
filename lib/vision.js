// Google Cloud Vision API: OCR (DOCUMENT_TEXT_DETECTION) + the rules that decide if a document passes.
//
// Access methods supported (set ONE in the server environment, never in the browser):
//   1. GOOGLE_SERVICE_ACCOUNT_JSON - the service-account key file contents. The server signs a JWT and
//      exchanges it for an OAuth 2.0 access token, sent as "Authorization: Bearer <token>".
//   2. GOOGLE_VISION_API_KEY      - a restricted API key, sent in the "X-Goog-Api-Key" header.
import { createSign } from 'node:crypto';

const BASE = () => process.env.GOOGLE_VISION_BASE_URL || 'https://vision.googleapis.com';
const TOKEN_URL = () => process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/cloud-vision';
const TIMEOUT_MS = 20_000;

export function visionConfigured() {
  return Boolean(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || process.env.GOOGLE_VISION_API_KEY);
}

export function visionAuthMode() {
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) return 'service-account';
  if (process.env.GOOGLE_VISION_API_KEY) return 'api-key';
  return 'none';
}

// ---- OAuth 2.0 with a service account (JWT bearer grant) ----
let cached = { token: null, exp: 0 };
export function _resetTokenCache() { cached = { token: null, exp: 0 }; }

const b64url = obj => Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj)).toString('base64url');

async function serviceAccountToken() {
  if (cached.token && Date.now() < cached.exp - 60_000) return cached.token;
  let sa;
  try { sa = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON); }
  catch { throw new VisionError('CONFIG', 'GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON.'); }
  if (!sa.client_email || !sa.private_key) throw new VisionError('CONFIG', 'Service account JSON is missing client_email or private_key.');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b64url({ alg: 'RS256', typ: 'JWT' }) + '.' +
    b64url({ iss: sa.client_email, scope: SCOPE, aud: TOKEN_URL(), iat: now, exp: now + 3600 });
  const signature = createSign('RSA-SHA256').update(unsigned).sign(sa.private_key.replace(/\\n/g, '\n'), 'base64url');
  const r = await timedFetch(TOKEN_URL(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + signature }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.access_token) throw new VisionError('AUTH', 'Google rejected the service account credentials.');
  cached = { token: data.access_token, exp: Date.now() + (data.expires_in || 3600) * 1000 };
  return cached.token;
}

async function authHeaders() {
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) return { Authorization: 'Bearer ' + await serviceAccountToken() };
  if (process.env.GOOGLE_VISION_API_KEY) return { 'X-Goog-Api-Key': process.env.GOOGLE_VISION_API_KEY };
  throw new VisionError('NOT_CONFIGURED', 'Document verification is not set up on the server yet.');
}

export class VisionError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

async function timedFetch(url, opts) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try { return await fetch(url, { ...opts, signal: ac.signal }); }
  catch (e) {
    throw new VisionError(e.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK',
      e.name === 'AbortError' ? 'Google Cloud Vision took too long to respond.' : 'Could not reach Google Cloud Vision.');
  }
  finally { clearTimeout(t); }
}

/**
 * Run OCR on one file. Images use images:annotate; PDFs use files:annotate (first 5 pages, inline content).
 * Returns { text, confidence } where confidence is the average block confidence (0-1) or null.
 */
export async function ocr(mimeType, base64) {
  const headers = { 'Content-Type': 'application/json', ...(await authHeaders()) };
  const feature = [{ type: 'DOCUMENT_TEXT_DETECTION' }];
  const imageContext = { languageHints: ['en', 'fil'] };
  const isPdf = mimeType === 'application/pdf';
  const url = BASE() + (isPdf ? '/v1/files:annotate' : '/v1/images:annotate');
  const body = isPdf
    ? { requests: [{ inputConfig: { content: base64, mimeType }, features: feature, imageContext }] }
    : { requests: [{ image: { content: base64 }, features: feature, imageContext }] };

  const r = await timedFetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const status = data?.error?.status || '';
    if (r.status === 401 || r.status === 403 || status === 'PERMISSION_DENIED' || status === 'UNAUTHENTICATED')
      throw new VisionError('AUTH', 'The server\'s Google Cloud credentials were rejected (check the key, billing, and that the Vision API is enabled).');
    if (r.status === 429) throw new VisionError('QUOTA', 'Google Cloud Vision quota reached. Try again later.');
    throw new VisionError('UPSTREAM', 'Google Cloud Vision returned an error (' + r.status + ').');
  }

  // Collect fullTextAnnotation objects from either response shape.
  const top = data.responses?.[0] || {};
  const annotations = isPdf ? (top.responses || []) : [top];
  const err = annotations.find(a => a.error)?.error || top.error;
  if (err) throw new VisionError('UNREADABLE', 'Google Cloud Vision could not process this file: ' + (err.message || 'unknown error'));

  const texts = [];
  const confs = [];
  for (const a of annotations) {
    const f = a.fullTextAnnotation;
    if (!f) continue;
    if (f.text) texts.push(f.text);
    for (const p of f.pages || []) for (const b of p.blocks || []) if (typeof b.confidence === 'number') confs.push(b.confidence);
  }
  const confidence = confs.length ? confs.reduce((s, x) => s + x, 0) / confs.length : null;
  return { text: texts.join('\n'), confidence };
}

// Words we expect to see on each kind of document. Lower-case, matched as substrings.
export const KEYWORDS = {
  'Medical certificate': ['medical', 'certif', 'physician', 'doctor', 'm.d', 'clinic', 'diagnos', 'fit to', 'patient', 'prc', 'license'],
  'Vaccination card': ['vaccin', 'dose', 'covid', 'immuni', 'booster', 'lot', 'card', 'brand', 'manufacturer', 'bakuna'],
  'Blood test result': ['blood', 'hemoglobin', 'hematocrit', 'cbc', 'wbc', 'rbc', 'platelet', 'laboratory', 'result', 'reference'],
  'Chest X-ray': ['chest', 'x-ray', 'xray', 'radiolog', 'pa view', 'lung', 'findings', 'impression', 'heart', 'diaphragm'],
  'Dental certificate': ['dental', 'dentist', 'teeth', 'tooth', 'oral', 'd.m.d', 'dmd', 'certif', 'gum', 'prophylaxis'],
};

/**
 * Decide what happens to a document after OCR.
 *   accepted - clearly readable and clearly the right document  -> auto-approved
 *   rejected - clearly unreadable, blurry, or clearly the wrong document -> resubmission requested
 *   review   - anything in between -> clinic staff decide
 */
export function evaluate(docType, text, confidence) {
  const clean = String(text || '').toLowerCase();
  const words = (clean.match(/[a-z0-9]{2,}/g) || []).length;
  const hits = (KEYWORDS[docType] || []).filter(k => clean.includes(k));
  const conf = typeof confidence === 'number' ? Math.round(confidence * 100) / 100 : null;
  const base = { words, confidence: conf, matched: hits.slice(0, 6) };

  if (words < 8) return { ...base, verdict: 'rejected', short: 'the text could not be read', reason: 'We could not read enough text. Please upload a clearer, well-lit photo or scan of the whole document.' };
  if (conf !== null && conf < 0.6) return { ...base, verdict: 'rejected', short: 'the file looks blurry', reason: 'The document looks blurry. Please upload a sharper photo or scan.' };
  if (words >= 20 && hits.length === 0) return { ...base, verdict: 'rejected', short: 'it does not look like the right document', reason: `This doesn't look like a ${docType.toLowerCase()}. Please check you uploaded the right file.` };
  if (words >= 20 && hits.length >= 2 && (conf === null || conf >= 0.8)) return { ...base, verdict: 'accepted', reason: '' };
  return { ...base, verdict: 'review', reason: 'Readable, but needs a quick check by clinic staff.' };
}
