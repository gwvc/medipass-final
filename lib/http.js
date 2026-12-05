// Shared helpers for the serverless API: JSON replies, origin check, rate limiting.
import { timingSafeEqual, createHash } from 'node:crypto';

/** Send a JSON reply with no-store caching (API answers must never be cached). */
export function send(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

/** Standard error shape used by every endpoint: { error: CODE, message: "human text" }. */
export function fail(res, status, error, message) {
  send(res, status, { error, message });
}

/**
 * Only accept requests coming from our own site (basic CSRF / hot-link protection).
 * Allowed: same host as the request, or any origin listed in ALLOWED_ORIGINS (comma separated).
 * This is not authentication; it just stops other websites from using our API through a visitor's browser.
 */
export function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const extra = (process.env.ALLOWED_ORIGINS || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  try {
    const o = new URL(origin);
    if (o.host === host) return true;
  } catch { return false; }
  return extra.includes(origin);
}

// Best-effort in-memory rate limiter. Each serverless instance keeps its own counters,
// so this slows down abuse but is not a hard global limit (documented as a limitation).
const buckets = new Map();
export function rateLimited(req, key, max, windowMs) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
    .split(',')[0].trim();
  const id = key + ':' + ip;
  const now = Date.now();
  const b = buckets.get(id);
  if (!b || now - b.start > windowMs) {
    buckets.set(id, { start: now, count: 1 });
    return false;
  }
  b.count += 1;
  return b.count > max;
}
export function _resetRateLimits() { buckets.clear(); }

/**
 * Read a JSON body. Vercel already parses JSON into req.body; the local dev server does too.
 * Falls back to reading the stream so the handlers also work on plain Node.
 */
export async function readJson(req, limitBytes = 4_500_000) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body);
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limitBytes) throw Object.assign(new Error('too large'), { code: 'TOO_LARGE' });
    chunks.push(c);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

/** Constant-time string compare so the staff code can't be guessed by timing. */
export function safeEqual(a, b) {
  const ha = createHash('sha256').update(String(a)).digest();
  const hb = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

/** Check the X-Staff-Code header. Returns '' when OK, or an error code ('STAFF_NOT_CONFIGURED' / 'STAFF_AUTH'). */
export function staffCheck(req) {
  const code = process.env.STAFF_CODE;
  if (!code) return 'STAFF_NOT_CONFIGURED';
  return safeEqual(req.headers['x-staff-code'] || '', code) ? '' : 'STAFF_AUTH';
}
export function failStaff(res, err) {
  return err === 'STAFF_NOT_CONFIGURED'
    ? fail(res, 503, err, 'Staff access is not set up on the server.')
    : fail(res, 401, 'STAFF_AUTH', 'Staff sign-in expired or is invalid. Please sign in again.');
}
