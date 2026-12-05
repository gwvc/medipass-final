// Tests for cloud accounts (Auth0 sign-in + Postgres database).
// Needs a real Postgres: set TEST_DATABASE_URL (e.g. postgres://postgres@127.0.0.1:54329/medipass_test).
// Without it these tests are skipped. Auth0 is replaced by a fake key server; OCR.space and Brevo by a fake API.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';

const DB = process.env.TEST_DATABASE_URL;
const skip = !DB && 'set TEST_DATABASE_URL to run the cloud account tests';

let me, students, review, settings, verify, status, auth, _closeDb, query, _resetRateLimits;
const users = new Map();
let upstream, keys, mode = {}, calls = [];
const AUD = 'https://medipass-final.vercel.app/api';
const GOOD = 'REPUBLIC OF THE PHILIPPINES MEDICAL CERTIFICATE This is to certify that the patient named below was examined by the undersigned physician and is fit to attend classes. Diagnosis: none. Physician signature over printed name, PRC license number 0123456, M.D.';

before(async () => {
  if (skip) return;
  keys = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  upstream = http.createServer((req, res) => {
    let body = ''; req.on('data', c => (body += c));
    req.on('end', () => {
      calls.push({ url: req.url, body });
      const json = (s, o) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/.well-known/jwks.json') return json(200, { keys: [jwk] });
      // fake Auth0 email + password endpoints
      if (req.url === '/dbconnections/signup') {
        const p = JSON.parse(body); const e = p.email.toLowerCase();
        if (!(p.password.length >= 8 && /[a-z]/.test(p.password) && /[A-Z]/.test(p.password) && /\d/.test(p.password))) return json(400, { name: 'PasswordStrengthError', code: 'invalid_password' });
        if (users.has(e)) return json(400, { code: 'invalid_signup' });
        users.set(e, { pw: p.password, sub: 'auth0|' + e.split('@')[0] }); return json(200, { email: e });
      }
      if (req.url === '/oauth/token') {
        const p = JSON.parse(body);
        if (p.client_secret !== 'srv-secret') return json(401, { error: 'access_denied', error_description: 'Unauthorized' });
        const sign = sub => token(sub).then(t => json(200, { access_token: t, refresh_token: 'rt-' + sub, expires_in: 86400 }));
        if (p.grant_type === 'refresh_token') return p.refresh_token.startsWith('rt-') ? sign(p.refresh_token.slice(3)) : json(403, { error: 'invalid_grant' });
        const u = users.get(String(p.username).toLowerCase());
        if (!u || u.pw !== p.password || p.realm !== 'Username-Password-Authentication') return json(403, { error: 'invalid_grant', error_description: 'Wrong email or password.' });
        return sign(u.sub);
      }
      if (req.url === '/oauth/revoke' || req.url === '/dbconnections/change_password') return json(200, {});
      if (req.url === '/parse/image') return json(200, { OCRExitCode: 1, IsErroredOnProcessing: false, ParsedResults: [{ ParsedText: mode.text ?? GOOD }] });
      if (req.url === '/v3/smtp/email') return json(201, { messageId: '<x@y>' });
      json(404, {});
    });
  });
  await new Promise(r => upstream.listen(0, r));
  const base = 'http://127.0.0.1:' + upstream.address().port;
  Object.assign(process.env, {
    DATABASE_URL: DB, AUTH0_DOMAIN: 'medipass-test.jp.auth0.com', AUTH0_CLIENT_ID: 'client123', AUTH0_AUDIENCE: AUD, AUTH0_BASE_URL: base,
    AUTH0_SERVER_CLIENT_ID: 'srv-client', AUTH0_SERVER_CLIENT_SECRET: 'srv-secret',
    OCR_SPACE_BASE_URL: base, OCR_SPACE_API_KEY: 'K8fake', BREVO_BASE_URL: base, BREVO_API_KEY: 'xkeysib-fake', MAIL_FROM: 'demo@gmail.com', STAFF_CODE: 'clinic-2026',
  });
  ({ default: me } = await import('../api/me.js'));
  ({ default: students } = await import('../api/students.js'));
  ({ default: review } = await import('../api/review.js'));
  ({ default: settings } = await import('../api/settings.js'));
  ({ default: verify } = await import('../api/verify.js'));
  ({ default: status } = await import('../api/status.js'));
  ({ default: auth } = await import('../api/auth.js'));
  ({ _closeDb, query } = await import('../lib/db.js'));
  ({ _resetRateLimits } = await import('../lib/http.js'));
  await query('DROP TABLE IF EXISTS students, settings');
  await _closeDb();
});
after(async () => { if (skip) return; upstream.close(); await _closeDb(); });
beforeEach(() => { mode = {}; calls = []; if (_resetRateLimits) _resetRateLimits(); });

const token = (sub, o = {}) => new SignJWT({ scope: 'openid profile email' })
  .setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setSubject(sub).setIssuer((o.iss ?? process.env.AUTH0_BASE_URL + '/'))
  .setAudience(o.aud ?? AUD).setIssuedAt().setExpirationTime(o.exp ?? '1h').sign(o.key ?? keys.privateKey);
function call(handler, { method = 'GET', body, headers = {} } = {}) {
  return new Promise(resolve => {
    const req = { method, body, headers: { host: 'medipass.test', origin: 'https://medipass.test', ...headers }, socket: { remoteAddress: '9.9.9.9' } };
    const res = { statusCode: 200, h: {}, setHeader(k, v) { this.h[k.toLowerCase()] = v; }, end(s) { resolve({ status: this.statusCode, data: JSON.parse(s) }); } };
    handler(req, res);
  });
}
const as = async (sub, handler, opts = {}) => call(handler, { ...opts, headers: { authorization: 'Bearer ' + await token(sub), ...(opts.headers || {}) } });
const staffH = { 'x-staff-code': 'clinic-2026' };
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString('base64');
const PROFILE = { first: 'Kenji', last: 'Wakabayashi', no: '2020-0-00000', campus: 'LPU Cavite', course: 'BS Information Technology', year: '2nd Year', email: 'kenji@lpu.edu.ph', phone: '0917 123 4567' };
const DOCS = ['Medical certificate', 'Vaccination card', 'Blood test result', 'Chest X-ray', 'Dental certificate'];

test('status: cloud is on and only public Auth0 values are shared', { skip }, async () => {
  const r = await call(status);
  assert.equal(r.data.cloud, true);
  assert.deepEqual(Object.keys(r.data.auth).sort(), ['audience', 'clientId', 'domain', 'password']);
  assert.equal(JSON.stringify(r.data).includes('xkeysib'), false);
  assert.equal(JSON.stringify(r.data).includes(DB), false);
});

test('auth: no token, bad signature, wrong audience, expired token and foreign issuer are refused', { skip }, async () => {
  assert.equal((await call(me)).status, 401);
  const other = await generateKeyPair('RS256');
  for (const t of [await token('auth0|x', { key: other.privateKey }), await token('auth0|x', { aud: 'https://evil.example/api' }),
    await token('auth0|x', { exp: Math.floor(Date.now() / 1000) - 3600 }), await token('auth0|x', { iss: 'https://evil.auth0.com/' })]) {
    const r = await call(me, { headers: { authorization: 'Bearer ' + t } });
    assert.equal(r.status, 401, JSON.stringify(r.data));
  }
});

test('me: first sign-in creates an empty record; profile is validated and saved', { skip }, async () => {
  let r = await as('auth0|kenji', me);
  assert.equal(r.status, 200);
  assert.equal(r.data.profile, null);
  r = await as('auth0|kenji', me, { method: 'PUT', body: { profile: { ...PROFILE, no: '12' } } });
  assert.equal(r.status, 400);
  r = await as('auth0|kenji', me, { method: 'PUT', body: { profile: { ...PROFILE, first: '<b>Kenji</b>' } } });
  assert.equal(r.status, 200);
  assert.equal(r.data.profile.first, 'bKenji/b');
  assert.equal(r.data.isNew, true);
  assert.match(r.data.state.inbox[0].t, /Welcome to MediPass/);
  r = await as('auth0|kenji', me);
  assert.equal(r.data.profile.no, '2020-0-00000');
  assert.equal(r.data.profile.phone, '09171234567');
});

test('me: one account per student number', { skip }, async () => {
  const r = await as('google-oauth2|someone', me, { method: 'PUT', body: { profile: { ...PROFILE, email: 'other@gmail.com' } } });
  assert.equal(r.status, 409);
  assert.equal(r.data.error, 'NO_TAKEN');
});

test('verify (signed in): verdict saved to the record, email goes to the saved address', { skip }, async () => {
  let r = await as('auth0|kenji', me, { method: 'PATCH', body: { action: 'mail', email: 'Kenji.W@Gmail.com', consent: true } });
  assert.equal(r.status, 200);
  r = await as('auth0|kenji', verify, { method: 'POST', body: { docType: 'Medical certificate', mimeType: 'image/jpeg', content: JPEG, name: 'medcert.jpg', email: 'attacker@evil.com' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.verdict, 'accepted');
  assert.equal(r.data.state.docs['Medical certificate'].status, 'Approved');
  assert.equal(r.data.state.docs['Medical certificate'].name, 'medcert.jpg');
  const mail = calls.find(c => c.url === '/v3/smtp/email');
  assert.equal(JSON.parse(mail.body).to[0].email, 'kenji.w@gmail.com');
  r = await as('auth0|kenji', me);
  assert.equal(r.data.state.docs['Medical certificate'].status, 'Approved');
});

test('verify: with cloud accounts on, an upload without a sign-in is refused and no email is sent', { skip }, async () => {
  const r = await call(verify, { method: 'POST', body: { docType: 'Medical certificate', mimeType: 'image/jpeg', content: JPEG, email: 'someone.else@gmail.com' } });
  assert.equal(r.status, 401); assert.equal(r.data.error, 'AUTH_REQUIRED');
  assert.equal(calls.length, 0, 'no OCR or email call was made');
});

test('verify (signed in) needs a finished profile', { skip }, async () => {
  await as('auth0|newbie', me);
  const r = await as('auth0|newbie', verify, { method: 'POST', body: { docType: 'Medical certificate', mimeType: 'image/jpeg', content: JPEG } });
  assert.equal(r.status, 403);
});

test('me: student cannot book before all 5 documents are approved', { skip }, async () => {
  const r = await as('auth0|kenji', me, { method: 'PATCH', body: { action: 'book', date: '2099-01-05', time: '9:00 AM' } });
  assert.equal(r.status, 400);
  assert.match(r.data.message, /all 5 documents/);
});

test('staff: list students needs the code, then shows the student without their inbox', { skip }, async () => {
  assert.equal((await call(students)).status, 401);
  const r = await call(students, { headers: staffH });
  assert.equal(r.status, 200);
  const k = r.data.students.find(s => s.id === 'auth0|kenji');
  assert.equal(k.profile.last, 'Wakabayashi');
  assert.equal(k.state.inbox, undefined);
  assert.equal(r.data.students.some(s => s.id === 'auth0|newbie'), false); // no profile yet -> hidden
});

test('staff review: reject with reason, approve, notifications + emails', { skip }, async () => {
  mode.text = 'some handwritten words here';
  for (const d of DOCS.slice(1)) {
    const r = await as('auth0|kenji', verify, { method: 'POST', body: { docType: d, mimeType: 'image/jpeg', content: JPEG } });
    assert.equal(r.data.state.docs[d].status, 'Review');
  }
  let r = await call(review, { method: 'POST', headers: staffH, body: { id: 'auth0|kenji', action: 'reject', doc: 'Chest X-ray' } });
  assert.equal(r.status, 400); // reason required
  calls = [];
  r = await call(review, { method: 'POST', headers: staffH, body: { id: 'auth0|kenji', action: 'reject', doc: 'Chest X-ray', reason: 'Too dark, retake in bright light' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.student.state.docs['Chest X-ray'].status, 'Rejected');
  assert.equal(r.data.email.sent, true);
  assert.match(JSON.parse(calls.find(c => c.url === '/v3/smtp/email').body).textContent, /Too dark/);
  for (const d of DOCS.slice(1)) {
    r = await call(review, { method: 'POST', headers: staffH, body: { id: 'auth0|kenji', action: 'approve', doc: d } });
    assert.equal(r.status, 200);
  }
  r = await as('auth0|kenji', me);
  assert.ok(DOCS.every(d => r.data.state.docs[d].status === 'Approved'));
  assert.match(r.data.state.inbox.map(n => n.t).join('|'), /asked you to resubmit your chest x-ray/);
  assert.equal(r.data.state.docs['Vaccination card'].source, 'staff');
});

test('booking rules: closed dates/times are refused, weekends refused, valid slot saved', { skip }, async () => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
  const days = []; const d = new Date(today + 'T00:00:00Z');
  while (days.length < 3) { d.setUTCDate(d.getUTCDate() + 1); if (d.getUTCDay() % 6) days.push(d.toISOString().slice(0, 10)); }
  const sat = new Date(today + 'T00:00:00Z'); do sat.setUTCDate(sat.getUTCDate() + 1); while (sat.getUTCDay() !== 6);
  let r = await call(settings, { method: 'PUT', headers: staffH, body: { slots: { timesOff: ['8:00 AM'], datesOff: [days[0]] }, clinic: { location: 'LPU Cavite Clinic, Room 101' } } });
  assert.equal(r.status, 200);
  const book = (date, time) => as('auth0|kenji', me, { method: 'PATCH', body: { action: 'book', date, time } });
  assert.equal((await book(days[0], '9:00 AM')).status, 400);                  // closed date
  assert.equal((await book(days[1], '8:00 AM')).status, 400);                  // closed time
  assert.equal((await book(sat.toISOString().slice(0, 10), '9:00 AM')).status, 400); // weekend
  assert.equal((await book('2099-01-05', '9:00 AM')).status, 400);              // too far
  r = await book(days[1], '9:00 AM');
  assert.equal(r.status, 200);
  assert.equal(r.data.state.booking.date, days[1]);
  assert.match(r.data.state.inbox[0].t, /Room 101/);
});

test('staff: clear, undo, cancel booking; students cannot change statuses themselves', { skip }, async () => {
  let r = await call(review, { method: 'POST', headers: staffH, body: { id: 'auth0|kenji', action: 'clear' } });
  assert.equal(r.status, 200);
  assert.ok(r.data.student.state.cleared);
  // A student trying to sneak status changes through PATCH gets "Unknown action".
  r = await as('auth0|kenji', me, { method: 'PATCH', body: { action: 'approve', doc: 'Chest X-ray' } });
  assert.equal(r.status, 400);
  r = await call(review, { method: 'POST', headers: staffH, body: { id: 'auth0|kenji', action: 'cancelBooking' } });
  assert.equal(r.data.student.state.booking, null);
  assert.equal(r.data.student.state.cleared, null);
});

test('me: note, remove document, read and clear notifications, delete account', { skip }, async () => {
  let r = await as('auth0|kenji', me, { method: 'PATCH', body: { action: 'note', text: 'Allergic to penicillin' } });
  assert.equal(r.data.state.note.text, 'Allergic to penicillin');
  r = await as('auth0|kenji', me, { method: 'PATCH', body: { action: 'remove', doc: 'Dental certificate' } });
  assert.equal(r.data.state.docs['Dental certificate'], undefined);
  r = await as('auth0|kenji', me, { method: 'PATCH', body: { action: 'read' } });
  assert.ok(r.data.state.inbox.every(n => n.read));
  r = await as('auth0|kenji', me, { method: 'PATCH', body: { action: 'clearInbox' } });
  assert.equal(r.data.state.inbox.length, 0);
  r = await as('auth0|kenji', me, { method: 'DELETE' });
  assert.equal(r.data.deleted, true);
  r = await call(students, { headers: staffH });
  assert.equal(r.data.students.some(s => s.id === 'auth0|kenji'), false);
});

test('me: requests from other websites are refused', { skip }, async () => {
  const r = await as('auth0|kenji', me, { method: 'PATCH', body: { action: 'read' }, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
});

test('auth (own form): status says password sign-in is on; the server secret is never shared', { skip }, async () => {
  const r = await call(status);
  assert.equal(r.data.auth.password, true);
  assert.equal(JSON.stringify(r.data).includes('srv-secret'), false);
});

test('auth signup: checks profile and password, creates Auth0 user + MediPass profile in one step', { skip }, async () => {
  const P = { first: 'Ana', last: 'Reyes', no: '2022-0-12345', course: 'BS Nursing', year: '1st Year', phone: '09171234567' };
  let r = await call(auth, { method: 'POST', body: { action: 'signup', email: 'ana@lpu.edu.ph', password: 'Strong2026', profile: { ...P, no: 'x' } } });
  assert.equal(r.status, 400); assert.equal(calls.some(c => c.url === '/dbconnections/signup'), false); // refused before Auth0
  r = await call(auth, { method: 'POST', body: { action: 'signup', email: 'ana@lpu.edu.ph', password: 'weakpass1', profile: P } });
  assert.equal(r.status, 400); assert.equal(r.data.error, 'WEAK_PASSWORD');
  r = await call(auth, { method: 'POST', body: { action: 'signup', email: 'ana@lpu.edu.ph', password: 'Strong2026', profile: P } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.access_token && r.data.refresh_token);
  assert.equal(r.data.profile.no, '2022-0-12345');
  assert.equal(r.data.profile.email, 'ana@lpu.edu.ph');
  const me1 = await call(me, { headers: { authorization: 'Bearer ' + r.data.access_token } });
  assert.equal(me1.data.profile.first, 'Ana');
});

test('auth signup: same student number or same email is refused', { skip }, async () => {
  calls = [];
  let r = await call(auth, { method: 'POST', body: { action: 'signup', email: 'other@lpu.edu.ph', password: 'Strong2026', profile: { first: 'O', last: 'T', no: '2022-0-12345', phone: '09171234567' } } });
  assert.equal(r.status, 409); assert.equal(r.data.error, 'NO_TAKEN');
  assert.equal(calls.some(c => c.url === '/dbconnections/signup'), false);
  r = await call(auth, { method: 'POST', body: { action: 'signup', email: 'ana@lpu.edu.ph', password: 'Strong2026', profile: { first: 'A', last: 'R', no: '2022-0-99999', phone: '09171234567' } } });
  assert.equal(r.status, 409); assert.equal(r.data.error, 'EMAIL_TAKEN');
});

test('auth login: wrong password 401, right password gives working tokens; refresh, revoke, reset', { skip }, async () => {
  let r = await call(auth, { method: 'POST', body: { action: 'login', email: 'ana@lpu.edu.ph', password: 'nope' } });
  assert.equal(r.status, 401); assert.equal(r.data.message, 'Incorrect email or password.');
  r = await call(auth, { method: 'POST', body: { action: 'login', email: 'ANA@lpu.edu.ph', password: 'Strong2026' } });
  assert.equal(r.status, 200);
  const sent = JSON.parse(calls.filter(c => c.url === '/oauth/token').pop().body);
  assert.equal(sent.grant_type, 'http://auth0.com/oauth/grant-type/password-realm');
  assert.equal(sent.audience, AUD);
  r = await call(auth, { method: 'POST', body: { action: 'refresh', refresh_token: r.data.refresh_token } });
  assert.equal(r.status, 200);
  assert.equal((await call(me, { headers: { authorization: 'Bearer ' + r.data.access_token } })).data.profile.last, 'Reyes');
  assert.equal((await call(auth, { method: 'POST', body: { action: 'revoke', refresh_token: r.data.refresh_token } })).status, 200);
  r = await call(auth, { method: 'POST', body: { action: 'reset', email: 'nobody@lpu.edu.ph' } });
  assert.equal(r.status, 200); assert.match(r.data.message, /If an account exists/);
});

test('auth: login is rate limited and needs the server app to be configured', { skip }, async () => {
  for (let i = 0; i < 10; i++) await call(auth, { method: 'POST', body: { action: 'login', email: 'ana@lpu.edu.ph', password: 'x' } });
  assert.equal((await call(auth, { method: 'POST', body: { action: 'login', email: 'ana@lpu.edu.ph', password: 'x' } })).status, 429);
  const keep = process.env.AUTH0_SERVER_CLIENT_SECRET; delete process.env.AUTH0_SERVER_CLIENT_SECRET;
  assert.equal((await call(auth, { method: 'POST', body: { action: 'login', email: 'a@b.co', password: 'x' } })).status, 503);
  process.env.AUTH0_SERVER_CLIENT_SECRET = keep;
});
