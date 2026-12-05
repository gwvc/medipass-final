// Auth0 sign-in check. The browser signs in on Auth0's page and gets an access token (a signed JWT).
// Every cloud request sends it as "Authorization: Bearer <token>"; here we verify the signature with
// Auth0's public keys (JWKS), plus the issuer, audience and expiry. No Auth0 secret is needed for this.
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { dbConfigured } from './db.js';

const env = () => process.env;
export const authConfigured = () => Boolean(env().AUTH0_DOMAIN && env().AUTH0_CLIENT_ID && env().AUTH0_AUDIENCE);
/** Cloud accounts are on only when both Auth0 and the database are set up. */
export const cloudReady = () => authConfigured() && dbConfigured();

// AUTH0_BASE_URL lets the automated tests point at a fake Auth0; normally it is https://<AUTH0_DOMAIN>.
export const authBase = () => base();
const base = () => (env().AUTH0_BASE_URL || 'https://' + String(env().AUTH0_DOMAIN).replace(/^https?:\/\//, '').replace(/\/$/, ''));

/** Email + password sign-in on MediPass's own form needs a second Auth0 app with a secret (server only). */
export const passwordLoginReady = () => cloudReady() && Boolean(env().AUTH0_SERVER_CLIENT_ID && env().AUTH0_SERVER_CLIENT_SECRET);

/** Public values the browser needs to start the Auth0 sign-in (these are not secrets). */
export function publicAuthConfig() {
  if (!cloudReady()) return null;
  return { domain: env().AUTH0_BASE_URL || String(env().AUTH0_DOMAIN).replace(/^https?:\/\//, ''), clientId: env().AUTH0_CLIENT_ID, audience: env().AUTH0_AUDIENCE, password: passwordLoginReady() };
}

let jwks = null, jwksFor = '';
function keys() {
  const url = base() + '/.well-known/jwks.json';
  if (!jwks || jwksFor !== url) { jwks = createRemoteJWKSet(new URL(url), { timeoutDuration: 8000, cooldownDuration: 30_000 }); jwksFor = url; }
  return jwks;
}

export class AuthError extends Error { constructor(code, message) { super(message); this.code = code; } }

/** Verify the Bearer token on a request. Returns { sub } or throws AuthError. */
export async function requireUser(req) {
  if (!cloudReady()) throw new AuthError('CLOUD_OFF', 'Cloud accounts are not set up on the server.');
  const h = String(req.headers.authorization || '');
  const m = h.match(/^Bearer\s+([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$/);
  if (!m) throw new AuthError('NO_TOKEN', 'Please sign in again.');
  return verifyAccessToken(m[1]);
}

/** Verify an Auth0 access token (signature, issuer, audience, expiry). Returns { sub }. */
export async function verifyAccessToken(token) {
  try {
    const { payload } = await jwtVerify(token, keys(), {
      issuer: base() + '/',
      audience: env().AUTH0_AUDIENCE,
      algorithms: ['RS256'],
      clockTolerance: 30,
    });
    if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 200) throw new Error('no sub');
    return { sub: payload.sub };
  } catch (e) {
    if (e instanceof AuthError) throw e;
    throw new AuthError('BAD_TOKEN', 'Your sign-in expired. Please sign in again.');
  }
}

/** True when the request carries a Bearer token (used by /api/verify, which also works without sign-in). */
export const hasBearer = req => /^Bearer\s+/.test(String(req.headers.authorization || ''));

export function _resetJwks() { jwks = null; jwksFor = ''; }
