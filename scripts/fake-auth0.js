// Fake Auth0 for local browser tests only (never used in production).
// Implements just enough of Auth0 for auth0-spa-js: /authorize (redirects straight back with a code),
// /oauth/token (code + PKCE, refresh tokens), /.well-known/jwks.json, /v2/logout, /dbconnections/change_password.
// Choose who "signs in" next with:  POST /_as  {"sub":"auth0|kenji","email":"kenji@lpu.edu.ph"}
// Email + password (MediPass's own form): /dbconnections/signup and the password-realm grant (server secret "server-secret").
// Usage: PORT=4011 AUDIENCE=https://medipass-final.vercel.app/api node scripts/fake-auth0.js
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';

const PORT = Number(process.env.PORT) || 4011;
const AUD = process.env.AUDIENCE || 'https://medipass-final.vercel.app/api';
const BASE = `http://127.0.0.1:${PORT}`;
const { publicKey, privateKey } = await generateKeyPair('RS256');
const JWK = { ...(await exportJWK(publicKey)), kid: 'fake1', alg: 'RS256', use: 'sig' };
let nextUser = { sub: 'auth0|student1', email: 'student1@lpu.edu.ph' };
const codes = new Map(), refresh = new Map(), users = new Map();
const strong = pw => pw.length >= 8 && [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9]/].filter(r => r.test(pw)).length >= 3;
const b64url = b => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function tokens(user, clientId, nonce) {
  const now = Math.floor(Date.now() / 1000);
  const access = await new SignJWT({ scope: 'openid profile email offline_access', azp: clientId })
    .setProtectedHeader({ alg: 'RS256', kid: 'fake1', typ: 'JWT' }).setIssuer(BASE + '/').setSubject(user.sub)
    .setAudience([AUD, BASE + '/userinfo']).setIssuedAt(now).setExpirationTime(now + 3600).sign(privateKey);
  const idClaims = { email: user.email, email_verified: true, name: user.name || user.email, nickname: user.email.split('@')[0] };
  if (user.given_name) idClaims.given_name = user.given_name;
  if (user.family_name) idClaims.family_name = user.family_name;
  if (nonce) idClaims.nonce = nonce;
  const id = await new SignJWT(idClaims).setProtectedHeader({ alg: 'RS256', kid: 'fake1', typ: 'JWT' }).setIssuer(BASE + '/')
    .setSubject(user.sub).setAudience(clientId).setIssuedAt(now).setExpirationTime(now + 36000).sign(privateKey);
  const rt = b64url(randomBytes(24));
  refresh.set(rt, { user, clientId });
  return { access_token: access, id_token: id, refresh_token: rt, token_type: 'Bearer', expires_in: 3600, scope: 'openid profile email offline_access' };
}

http.createServer((req, res) => {
  let body = ''; req.on('data', c => (body += c));
  req.on('end', async () => {
    const url = new URL(req.url, BASE);
    const cors = { 'Access-Control-Allow-Origin': req.headers.origin || '*', 'Access-Control-Allow-Headers': 'content-type, auth0-client', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', Vary: 'Origin' };
    const json = (s, o) => { res.writeHead(s, { 'Content-Type': 'application/json', ...cors }); res.end(JSON.stringify(o)); };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    if (url.pathname === '/.well-known/jwks.json') return json(200, { keys: [JWK] });
    if (url.pathname === '/_as') { nextUser = JSON.parse(body); console.log('next user', nextUser.sub); return json(200, { ok: true }); }
    if (url.pathname === '/authorize') {
      const q = url.searchParams, code = b64url(randomBytes(16));
      codes.set(code, { user: nextUser, clientId: q.get('client_id'), nonce: q.get('nonce'), challenge: q.get('code_challenge'), redirect: q.get('redirect_uri') });
      console.log('authorize', q.get('screen_hint') || q.get('connection') || 'login', '->', nextUser.sub);
      const back = new URL(q.get('redirect_uri')); back.searchParams.set('code', code); back.searchParams.set('state', q.get('state'));
      res.writeHead(302, { Location: back.toString() }); return res.end();
    }
    if (url.pathname === '/oauth/token') {
      const p = req.headers['content-type']?.includes('json') ? JSON.parse(body || '{}') : Object.fromEntries(new URLSearchParams(body));
      if (p.grant_type === 'authorization_code') {
        const c = codes.get(p.code); codes.delete(p.code);
        if (!c) return json(403, { error: 'invalid_grant', error_description: 'Invalid authorization code' });
        if (b64url(createHash('sha256').update(p.code_verifier || '').digest()) !== c.challenge) return json(403, { error: 'invalid_grant', error_description: 'PKCE failed' });
        return json(200, await tokens(c.user, c.clientId, c.nonce));
      }
      if (p.grant_type === 'http://auth0.com/oauth/grant-type/password-realm') {
        if (p.client_secret !== 'server-secret') return json(401, { error: 'access_denied', error_description: 'Unauthorized' });
        const u = users.get(String(p.username).toLowerCase());
        if (!u || u.password !== p.password) return json(403, { error: 'invalid_grant', error_description: 'Wrong email or password.' });
        return json(200, await tokens(u.user, p.client_id, null));
      }
      if (p.grant_type === 'refresh_token') {
        const r = refresh.get(p.refresh_token);
        if (!r) return json(403, { error: 'invalid_grant', error_description: 'Unknown or invalid refresh token.' });
        refresh.delete(p.refresh_token);
        return json(200, await tokens(r.user, r.clientId, null));
      }
      return json(400, { error: 'unsupported_grant_type' });
    }
    if (url.pathname === '/dbconnections/signup') {
      const p = JSON.parse(body || '{}'), email = String(p.email || '').toLowerCase();
      if (!strong(p.password || '')) return json(400, { name: 'PasswordStrengthError', code: 'invalid_password', message: 'Password is too weak' });
      if (users.has(email)) return json(400, { name: 'BadRequestError', code: 'invalid_signup', description: 'Invalid sign up' });
      const user = { sub: 'auth0|' + b64url(randomBytes(9)), email, given_name: p.given_name, family_name: p.family_name, name: p.name };
      users.set(email, { password: p.password, user });
      console.log('signup', email, user.sub);
      return json(200, { _id: user.sub.slice(6), email, email_verified: false });
    }
    if (url.pathname === '/oauth/revoke') { const p = JSON.parse(body || '{}'); refresh.delete(p.token); return json(200, {}); }
    if (url.pathname === '/v2/logout') { res.writeHead(302, { Location: url.searchParams.get('returnTo') || '/' }); return res.end(); }
    if (url.pathname === '/dbconnections/change_password') { res.writeHead(200, { 'Content-Type': 'text/plain', ...cors }); return res.end("We've just sent you an email to reset your password."); }
    json(404, { error: 'not_found' });
  });
}).listen(PORT, () => console.log('fake Auth0 on ' + BASE));
