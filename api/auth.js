// POST /api/auth: email + password sign-in on MediPass's own form (cloud accounts).
// The password goes over HTTPS to this function, which passes it straight to Auth0 and forgets it:
// MediPass never stores passwords; Auth0 keeps them (hashed with bcrypt).
//   { action: 'login',   email, password }            -> Auth0 tokens
//   { action: 'signup',  email, password, profile }   -> creates the Auth0 user + MediPass profile, returns tokens
//   { action: 'refresh', refresh_token }               -> new tokens
//   { action: 'reset',   email }                       -> Auth0 sends a password reset email
//   { action: 'revoke',  refresh_token }               -> signs the refresh token out (logout)
// Uses a second Auth0 application ("MediPass Server", Regular Web App) whose secret lives only in Vercel.
import { send, fail, originAllowed, rateLimited, readJson } from '../lib/http.js';
import { normalizeEmail } from '../lib/validate.js';
import { passwordLoginReady, authBase, verifyAccessToken } from '../lib/auth.js';
import { checkProfile } from '../lib/state.js';
import { getOrCreateStudent, saveProfile } from '../lib/store.js';
import { query } from '../lib/db.js';

const CONNECTION = 'Username-Password-Authentication';
const env = () => process.env;

async function auth0(path, body, ip) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 15_000);
  try {
    const r = await fetch(authBase() + path, {
      method: 'POST', signal: ac.signal,
      headers: { 'Content-Type': 'application/json', ...(ip ? { 'auth0-forwarded-for': ip } : {}) },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = { message: text }; }
    return { status: r.status, data };
  } finally { clearTimeout(t); }
}
const secret = () => ({ client_id: env().AUTH0_SERVER_CLIENT_ID, client_secret: env().AUTH0_SERVER_CLIENT_SECRET });
const tokenFields = d => ({ access_token: d.access_token, refresh_token: d.refresh_token || null, expires_in: Number(d.expires_in) || 3600 });

/** Turn Auth0 token errors into plain messages. */
function tokenError(res, status, d) {
  const code = d.error || '', desc = String(d.error_description || d.message || '');
  if (code === 'invalid_grant' && /blocked/i.test(desc)) return fail(res, 429, 'BLOCKED', 'This account is temporarily blocked after too many wrong passwords. Check your email for an unblock link, or try again later.');
  if (code === 'invalid_grant') return fail(res, 401, 'BAD_LOGIN', 'Incorrect email or password.');
  if (code === 'too_many_attempts' || status === 429) return fail(res, 429, 'BLOCKED', desc || 'Too many attempts. Please wait and try again.');
  if (code === 'unauthorized_client') return fail(res, 503, 'NOT_ENABLED', 'Email sign-in is not switched on in Auth0 yet (enable the Password grant for the MediPass Server app).');
  if (code === 'invalid_client' || code === 'access_denied') return fail(res, 503, 'AUTH0_CONFIG', 'The sign-in service is not set up correctly on the server (check AUTH0_SERVER_CLIENT_ID / SECRET and the API access policy).');
  if (code === 'mfa_required') return fail(res, 403, 'MFA', 'This account needs multi-factor sign-in. Use "Continue with Google" or ask the clinic.');
  return fail(res, 502, 'AUTH0', 'The sign-in service could not complete the request. Please try again.');
}

async function passwordGrant(email, password, ip) {
  return auth0('/oauth/token', {
    grant_type: 'http://auth0.com/oauth/grant-type/password-realm', realm: CONNECTION,
    username: email, password, audience: env().AUTH0_AUDIENCE, scope: 'openid profile email offline_access', ...secret(),
  }, ip);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return fail(res, 405, 'METHOD', 'Use POST.');
  if (!originAllowed(req)) return fail(res, 403, 'ORIGIN', 'Requests are only accepted from the MediPass app.');
  if (!passwordLoginReady()) return fail(res, 503, 'NOT_CONFIGURED', 'Email sign-in is not set up on the server. Use "Continue with Google".');
  let body;
  try { body = await readJson(req, 20_000); } catch { return fail(res, 400, 'BAD_JSON', 'Invalid request.'); }
  const action = body?.action;
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
  const limits = { login: [10, 60_000], signup: [5, 10 * 60_000], refresh: [60, 10 * 60_000], reset: [3, 10 * 60_000], revoke: [30, 10 * 60_000] }[action];
  if (!limits) return fail(res, 400, 'BAD_ACTION', 'Unknown action.');
  if (rateLimited(req, 'auth-' + action, limits[0], limits[1])) return fail(res, 429, 'RATE_LIMIT', 'Too many attempts. Please wait a minute and try again.');

  try {
    if (action === 'login') {
      const email = normalizeEmail(body.email), password = String(body.password || '');
      if (!email || !password || password.length > 200) return fail(res, 400, 'BAD_INPUT', 'Enter your email and password.');
      const r = await passwordGrant(email, password, ip);
      if (r.status !== 200) return tokenError(res, r.status, r.data);
      return send(res, 200, tokenFields(r.data));
    }

    if (action === 'refresh') {
      const rt = String(body.refresh_token || '');
      if (!rt || rt.length > 2000) return fail(res, 400, 'BAD_INPUT', 'Please sign in again.');
      const r = await auth0('/oauth/token', { grant_type: 'refresh_token', refresh_token: rt, ...secret() }, ip);
      if (r.status !== 200) return fail(res, 401, 'EXPIRED', 'Your sign-in expired. Please sign in again.');
      return send(res, 200, tokenFields(r.data));
    }

    if (action === 'revoke') {
      const rt = String(body.refresh_token || '');
      if (rt && rt.length <= 2000) await auth0('/oauth/revoke', { token: rt, ...secret() }, ip).catch(() => {});
      return send(res, 200, { ok: true });
    }

    if (action === 'reset') {
      const email = normalizeEmail(body.email);
      if (!email) return fail(res, 400, 'BAD_INPUT', 'Enter the email address you signed up with.');
      await auth0('/dbconnections/change_password', { client_id: env().AUTH0_SERVER_CLIENT_ID, email, connection: CONNECTION }, ip);
      // Same answer whether or not the account exists, so the form can't be used to find out who has an account.
      return send(res, 200, { ok: true, message: 'If an account exists for that email, a password reset link is on its way.' });
    }

    // signup: check the profile and student number first, then create the Auth0 user, then save the profile.
    const email = normalizeEmail(body.email), password = String(body.password || '');
    if (!email) return fail(res, 400, 'BAD_INPUT', 'Enter a valid email address.');
    if (password.length < 8 || password.length > 200) return fail(res, 400, 'WEAK_PASSWORD', 'Use a password with at least 8 characters.');
    const { profile, error } = checkProfile({ ...(body.profile || {}), email });
    if (error) return fail(res, 400, 'BAD_PROFILE', error);
    const taken = await query('SELECT 1 FROM students WHERE student_no = $1', [profile.no]);
    if (taken.rowCount) return fail(res, 409, 'NO_TAKEN', 'This student number is already registered to another account. Sign in with that account, or ask the clinic for help.');

    const su = await auth0('/dbconnections/signup', { client_id: env().AUTH0_SERVER_CLIENT_ID, email, password, connection: CONNECTION, given_name: profile.first, family_name: profile.last, name: `${profile.first} ${profile.last}` }, ip);
    if (su.status !== 200) {
      const c = su.data.code || su.data.name || '';
      if (/password/i.test(c)) return fail(res, 400, 'WEAK_PASSWORD', 'Password is too weak. Use at least 8 characters with 3 of these: lowercase, uppercase, numbers, symbols.');
      if (/user_exists|invalid_signup/i.test(c)) return fail(res, 409, 'EMAIL_TAKEN', 'An account with this email already exists. Sign in instead, or use "Forgot password?".');
      if (su.status === 429) return fail(res, 429, 'RATE_LIMIT', 'Too many sign-ups. Please wait and try again.');
      return fail(res, 502, 'AUTH0', 'The account could not be created. Please try again.');
    }
    const r = await passwordGrant(email, password, ip);
    if (r.status !== 200) return tokenError(res, r.status, r.data);
    const { sub } = await verifyAccessToken(r.data.access_token);
    await getOrCreateStudent(sub);
    const saved = await saveProfile(sub, profile);
    if (saved.error === 'TAKEN') return fail(res, 409, 'NO_TAKEN', 'This student number was just registered by another account.');
    return send(res, 200, { ...tokenFields(r.data), profile: saved.student.profile, state: saved.student.state, created: Date.now() });
  } catch (e) {
    console.error('auth: error', e.code || e.name);
    return fail(res, 503, 'AUTH_DOWN', 'The sign-in service is not reachable right now. Please try again in a moment.');
  }
}
