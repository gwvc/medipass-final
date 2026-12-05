// Automated tests for the serverless API. Run with: npm test
// Google Cloud Vision and Twilio are replaced by a fake local server, so no real keys or SMS are needed.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { generateKeyPairSync } from 'node:crypto';

import verify from '../api/verify.js';
import notify from '../api/notify.js';
import staff from '../api/staff.js';
import status from '../api/status.js';
import { evaluate } from '../lib/vision.js';
import { normalizePhone, checkFile } from '../lib/validate.js';
import { buildMessage } from '../lib/twilio.js';
import { _resetRateLimits } from '../lib/http.js';
import { _resetTokenCache } from '../lib/vision.js';

// ---------- fake upstream (Vision + OAuth token + Twilio) ----------
let upstream, calls = [], mode = {};
const GOOD_TEXT = 'REPUBLIC OF THE PHILIPPINES MEDICAL CERTIFICATE This is to certify that the patient named below was examined by the undersigned physician and is fit to attend classes. Diagnosis: none. Physician signature over printed name, PRC license number 0123456, M.D.';

before(async () => {
  upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      calls.push({ url: req.url, headers: req.headers, body });
      const json = (s, o) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/token') return json(200, { access_token: 'ya29.fake', expires_in: 3600 });
      if (req.url.startsWith('/v1/images:annotate') || req.url.startsWith('/v1/files:annotate')) {
        if (mode.vision === 'auth') return json(403, { error: { status: 'PERMISSION_DENIED' } });
        const fta = { text: mode.text ?? GOOD_TEXT, pages: [{ blocks: [{ confidence: mode.conf ?? 0.95 }, { confidence: mode.conf ?? 0.95 }] }] };
        if (req.url.startsWith('/v1/files')) return json(200, { responses: [{ responses: [{ fullTextAnnotation: fta }] }] });
        return json(200, { responses: [{ fullTextAnnotation: fta }] });
      }
      if (req.url.includes('/Messages.json')) {
        if (mode.twilio === 'unverified') return json(400, { code: 21608, message: 'unverified', status: 400 });
        return json(201, { sid: 'SMfake', status: 'queued' });
      }
      json(404, {});
    });
  });
  await new Promise(r => upstream.listen(0, r));
  const base = 'http://127.0.0.1:' + upstream.address().port;
  Object.assign(process.env, {
    GOOGLE_VISION_BASE_URL: base, GOOGLE_TOKEN_URL: base + '/token', TWILIO_BASE_URL: base,
    TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: 'secret-token', TWILIO_FROM_NUMBER: '+15005550006',
    STAFF_CODE: 'clinic-2026',
  });
});
after(() => upstream.close());
beforeEach(() => {
  calls = []; mode = {}; _resetRateLimits(); _resetTokenCache();
  process.env.GOOGLE_VISION_API_KEY = 'AIzaFakeKey';
  delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
});

// ---------- helpers ----------
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString('base64');
const PDF = Buffer.from('%PDF-1.4 fake').toString('base64');
function call(handler, { method = 'POST', body, headers = {} } = {}) {
  return new Promise(resolve => {
    const req = { method, body, headers: { host: 'medipass.test', origin: 'https://medipass.test', ...headers }, socket: { remoteAddress: '1.2.3.4' } };
    const res = {
      statusCode: 200, h: {}, setHeader(k, v) { this.h[k.toLowerCase()] = v; },
      end(s) { resolve({ status: this.statusCode, data: JSON.parse(s), headers: this.h }); },
    };
    handler(req, res);
  });
}

// ---------- unit tests ----------
test('phone numbers are normalised to +63 format', () => {
  assert.equal(normalizePhone('0917 123 4567'), '+639171234567');
  assert.equal(normalizePhone('+63-917-123-4567'), '+639171234567');
  assert.equal(normalizePhone('9171234567'), '+639171234567');
  assert.equal(normalizePhone('12345'), null);
  assert.equal(normalizePhone('+1 415 555 0100'), null);
});

test('file check rejects fake types and accepts real signatures', () => {
  assert.equal(checkFile('image/jpeg', JPEG).ok, true);
  assert.equal(checkFile('application/pdf', PDF).ok, true);
  assert.equal(checkFile('image/jpeg', PDF).error, 'TYPE_MISMATCH');
  assert.equal(checkFile('text/html', JPEG).error, 'BAD_TYPE');
  assert.equal(checkFile('image/jpeg', '<script>').error, 'BAD_ENCODING');
  assert.equal(checkFile('image/jpeg', Buffer.alloc(3.5 * 1024 * 1024, 0xff).toString('base64')).error, 'TOO_LARGE');
});

test('verdict rules: accepted / rejected / review', () => {
  assert.equal(evaluate('Medical certificate', GOOD_TEXT, 0.95).verdict, 'accepted');
  assert.equal(evaluate('Medical certificate', 'blur', 0.9).verdict, 'rejected');
  assert.equal(evaluate('Medical certificate', GOOD_TEXT, 0.4).verdict, 'rejected');
  assert.equal(evaluate('Chest X-ray', GOOD_TEXT.replace(/chest|x-ray|lung|heart|findings|impression/gi, ''), 0.95).verdict, 'rejected');
  assert.equal(evaluate('Medical certificate', GOOD_TEXT, 0.7).verdict, 'review');
});

test('SMS templates only exist for known events', () => {
  assert.match(buildMessage('accepted', 'Chest X-ray'), /chest x-ray was verified/);
  assert.equal(buildMessage('free-text', 'Chest X-ray'), null);
});

// ---------- endpoint tests ----------
test('verify: accepted image, API key sent in header, SMS sent', async () => {
  const r = await call(verify, { body: { docType: 'Medical certificate', mimeType: 'image/jpeg', content: JPEG, phone: '09171234567' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.verdict, 'accepted');
  assert.equal(r.data.notify.sent, true);
  assert.equal(r.data.notify.to, '+639•••••4567');
  assert.equal(r.headers['cache-control'], 'no-store');
  const v = calls.find(c => c.url.startsWith('/v1/images:annotate'));
  assert.equal(v.headers['x-goog-api-key'], 'AIzaFakeKey');
  assert.match(v.body, /DOCUMENT_TEXT_DETECTION/);
  const t = calls.find(c => c.url.includes('/Messages.json'));
  assert.equal(t.headers.authorization, 'Basic ' + Buffer.from('ACtest:secret-token').toString('base64'));
  assert.match(decodeURIComponent(t.body).replace(/\+/g, ' '), /medical certificate was verified/);
  assert.equal(JSON.stringify(r.data).includes('PRC license'), false, 'OCR text must not be returned');
});

test('verify: PDF uses files:annotate', async () => {
  const r = await call(verify, { body: { docType: 'Medical certificate', mimeType: 'application/pdf', content: PDF } });
  assert.equal(r.status, 200);
  assert.ok(calls.some(c => c.url.startsWith('/v1/files:annotate')));
  assert.equal(r.data.notify.requested, false);
});

test('verify: service account uses OAuth 2.0 bearer token', async () => {
  delete process.env.GOOGLE_VISION_API_KEY;
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.env.GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify({ client_email: 'svc@proj.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
  const r = await call(verify, { body: { docType: 'Medical certificate', mimeType: 'image/jpeg', content: JPEG } });
  assert.equal(r.status, 200);
  const tok = calls.find(c => c.url === '/token');
  assert.match(tok.body, /grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer/);
  assert.equal(calls.find(c => c.url.startsWith('/v1/images')).headers.authorization, 'Bearer ya29.fake');
});

test('verify: blurry upload is rejected and SMS asks for resubmission', async () => {
  mode.text = 'xx yy';
  const r = await call(verify, { body: { docType: 'Vaccination card', mimeType: 'image/jpeg', content: JPEG, phone: '09171234567' } });
  assert.equal(r.data.verdict, 'rejected');
  assert.match(decodeURIComponent(calls.find(c => c.url.includes('Messages')).body).replace(/\+/g, ' '), /Please resubmit your vaccination card/);
});

test('verify: Twilio failure does not hide the Vision result', async () => {
  mode.twilio = 'unverified';
  const r = await call(verify, { body: { docType: 'Medical certificate', mimeType: 'image/jpeg', content: JPEG, phone: '09171234567' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.verdict, 'accepted');
  assert.equal(r.data.notify.sent, false);
  assert.match(r.data.notify.message, /not verified on the Twilio trial/);
});

test('verify: bad credentials give a clear 502', async () => {
  mode.vision = 'auth';
  const r = await call(verify, { body: { docType: 'Medical certificate', mimeType: 'image/jpeg', content: JPEG } });
  assert.equal(r.status, 502);
  assert.equal(r.data.error, 'VISION_AUTH');
});

test('verify: not configured gives 503', async () => {
  delete process.env.GOOGLE_VISION_API_KEY;
  const r = await call(verify, { body: { docType: 'Medical certificate', mimeType: 'image/jpeg', content: JPEG } });
  assert.equal(r.status, 503);
  assert.equal(r.data.error, 'VISION_NOT_CONFIGURED');
});

test('verify: input validation', async () => {
  assert.equal((await call(verify, { method: 'GET' })).status, 405);
  assert.equal((await call(verify, { body: { docType: 'Passport', mimeType: 'image/jpeg', content: JPEG } })).data.error, 'BAD_DOC');
  assert.equal((await call(verify, { body: { docType: 'Chest X-ray', mimeType: 'image/jpeg', content: JPEG, phone: '123' } })).data.error, 'BAD_PHONE');
  assert.equal((await call(verify, { body: { docType: 'Chest X-ray', mimeType: 'image/jpeg', content: JPEG }, headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal(calls.length, 0, 'nothing should reach Google or Twilio');
});

test('verify: rate limit kicks in', async () => {
  let last;
  for (let i = 0; i < 21; i++) last = await call(verify, { body: { docType: 'Medical certificate', mimeType: 'image/jpeg', content: JPEG } });
  assert.equal(last.status, 429);
});

test('staff: wrong code 401, right code 200', async () => {
  assert.equal((await call(staff, { body: { code: 'nope' } })).status, 401);
  assert.equal((await call(staff, { body: { code: 'clinic-2026' } })).data.ok, true);
});

test('notify: requires staff code and only sends templates', async () => {
  assert.equal((await call(notify, { body: { phone: '09171234567', docType: 'Chest X-ray', event: 'approved' } })).status, 401);
  const h = { 'x-staff-code': 'clinic-2026' };
  assert.equal((await call(notify, { body: { phone: '09171234567', docType: 'Chest X-ray', event: 'hello' }, headers: h })).data.error, 'BAD_EVENT');
  const ok = await call(notify, { body: { phone: '09171234567', docType: 'Chest X-ray', event: 'rejected', reason: 'Wrong\u0000 file\n\nplease' }, headers: h });
  assert.equal(ok.status, 200);
  const sms = decodeURIComponent(calls.at(-1).body).replace(/\+/g, ' ');
  assert.match(sms, /Reason: Wrong file please/);
});

test('status: reports configuration without leaking secrets', async () => {
  const r = await call(status, { method: 'GET' });
  assert.deepEqual(r.data, { vision: true, visionAuth: 'api-key', twilio: true, staff: true });
  assert.equal(JSON.stringify(r.data).includes('secret'), false);
});
