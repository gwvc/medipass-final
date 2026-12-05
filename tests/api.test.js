// Automated tests for the serverless API. Run with: npm test
// OCR.space and Brevo are replaced by a fake local server, so no real keys or emails are needed.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import verify from '../api/verify.js';
import notify from '../api/notify.js';
import staff from '../api/staff.js';
import status from '../api/status.js';
import { evaluate } from '../lib/rules.js';
import { normalizeEmail, maskEmail, checkFile } from '../lib/validate.js';
import { buildMessage } from '../lib/email.js';
import { _resetRateLimits } from '../lib/http.js';

// ---------- fake upstream (OCR.space + Brevo) ----------
let upstream, calls = [], mode = {};
const GOOD_TEXT = 'REPUBLIC OF THE PHILIPPINES MEDICAL CERTIFICATE This is to certify that the patient named below was examined by the undersigned physician and is fit to attend classes. Diagnosis: none. Physician signature over printed name, PRC license number 0123456, M.D.';

before(async () => {
  upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      calls.push({ url: req.url, headers: req.headers, body });
      const json = (s, o) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/parse/image') {
        if (mode.ocr === 'auth') { res.writeHead(403); return res.end('The API key is invalid or not provided.'); }
        if (mode.ocr === 'quota') { res.writeHead(403); return res.end('You may only perform this action upto maximum 180 number of times within 3600 seconds'); }
        if (mode.ocr === 'toolarge') return json(200, { OCRExitCode: 99, IsErroredOnProcessing: true, ErrorMessage: ['File failed validation. File size exceeds the maximum permissible file size limit of 1024 KB'] });
        const engine = new URLSearchParams(body).get('OCREngine');
        if (engine === '3' && mode.e3 === 'error') return json(200, { OCRExitCode: 3, IsErroredOnProcessing: true, ErrorMessage: ['Engine 3 limit reached for this month'] });
        const text = engine === '3' && mode.e3 !== undefined && mode.e3 !== 'error' ? mode.e3 : (engine === '2' && mode.e2 !== undefined ? mode.e2 : (mode.text ?? GOOD_TEXT));
        return json(200, { OCRExitCode: 1, IsErroredOnProcessing: false, ParsedResults: [{ ParsedText: text, FileParseExitCode: 1 }] });
      }
      if (req.url === '/v3/smtp/email') {
        if (mode.mail === 'sender') return json(400, { code: 'invalid_parameter', message: 'sender is invalid / inactive' });
        if (mode.mail === 'auth') return json(401, { code: 'unauthorized', message: 'Key not found' });
        return json(201, { messageId: '<fake@smtp-relay.mailin.fr>' });
      }
      json(404, {});
    });
  });
  await new Promise(r => upstream.listen(0, r));
  const base = 'http://127.0.0.1:' + upstream.address().port;
  Object.assign(process.env, {
    OCR_SPACE_BASE_URL: base, BREVO_BASE_URL: base,
    BREVO_API_KEY: 'xkeysib-secret', MAIL_FROM: 'medipass.demo@gmail.com',
    STAFF_CODE: 'clinic-2026',
  });
});
after(() => upstream.close());
beforeEach(() => {
  calls = []; mode = {}; _resetRateLimits();
  process.env.OCR_SPACE_API_KEY = 'K8fakekey';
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
test('email addresses are checked and masked', () => {
  assert.equal(normalizeEmail('  Juan.DelaCruz@Gmail.com '), 'juan.delacruz@gmail.com');
  assert.equal(normalizeEmail('juan@lpu.edu.ph'), 'juan@lpu.edu.ph');
  assert.equal(normalizeEmail('juan@gmail'), null);
  assert.equal(normalizeEmail('a b@gmail.com'), null);
  assert.equal(normalizeEmail('<x>@gmail.com'), null);
  assert.equal(maskEmail('juan.delacruz@gmail.com'), 'ju•••@gmail.com');
});

test('file check rejects fake types and accepts real signatures', () => {
  assert.equal(checkFile('image/jpeg', JPEG).ok, true);
  assert.equal(checkFile('application/pdf', PDF).ok, true);
  assert.equal(checkFile('image/jpeg', PDF).error, 'TYPE_MISMATCH');
  assert.equal(checkFile('text/html', JPEG).error, 'BAD_TYPE');
  assert.equal(checkFile('image/jpeg', '<script>').error, 'BAD_ENCODING');
  assert.equal(checkFile('image/jpeg', Buffer.alloc(1.2 * 1024 * 1024, 0xff).toString('base64')).error, 'TOO_LARGE');
});

test('verdict rules: accepted / rejected / review', () => {
  assert.equal(evaluate('Medical certificate', GOOD_TEXT).verdict, 'accepted');
  assert.equal(evaluate('Medical certificate', GOOD_TEXT, 0.95).verdict, 'accepted');
  assert.equal(evaluate('Medical certificate', 'blur', 0.9).verdict, 'rejected');
  assert.equal(evaluate('Medical certificate', 'MEDICAL CERTIFICATE Dr Santos clinic', null).verdict, 'review', 'little text (handwritten) goes to staff, not rejected');
  assert.equal(evaluate('Medical certificate', GOOD_TEXT, 0.4).verdict, 'rejected');
  assert.equal(evaluate('Chest X-ray', GOOD_TEXT.replace(/chest|x-ray|lung|heart|findings|impression/gi, ''), 0.95).verdict, 'rejected');
  assert.equal(evaluate('Medical certificate', GOOD_TEXT, 0.7).verdict, 'review');
});

test('email templates only exist for known events, and escape the reason', () => {
  const m = buildMessage('accepted', 'Chest X-ray');
  assert.match(m.subject, /chest x-ray was accepted/);
  assert.match(m.text, /verified and accepted/);
  assert.equal(buildMessage('free-text', 'Chest X-ray'), null);
  assert.match(buildMessage('rejected', 'Chest X-ray', '<b>blurry</b>').html, /&lt;b&gt;blurry&lt;\/b&gt;/);
});

// ---------- endpoint tests ----------
test('verify: accepted image, OCR.space key sent in apikey header, email sent', async () => {
  const r = await call(verify, { body: { docType: 'Medical certificate', mimeType: 'image/jpeg', content: JPEG, email: 'juan.delacruz@gmail.com' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.verdict, 'accepted');
  assert.equal(r.data.notify.sent, true);
  assert.equal(r.data.notify.to, 'ju•••@gmail.com');
  assert.equal(r.headers['cache-control'], 'no-store');
  const v = calls.find(c => c.url === '/parse/image');
  assert.equal(v.headers.apikey, 'K8fakekey');
  const form = new URLSearchParams(v.body);
  assert.match(form.get('base64Image'), /^data:image\/jpeg;base64,/);
  assert.equal(form.get('filetype'), 'JPG');
  assert.equal(form.get('OCREngine'), '3', 'Engine 3 is tried first');
  assert.equal(calls.filter(c => c.url === '/parse/image').length, 1, 'no fallback needed for a clear document');
  assert.equal(r.data.engine, 3);
  const t = calls.find(c => c.url === '/v3/smtp/email');
  assert.equal(t.headers['api-key'], 'xkeysib-secret');
  const mail = JSON.parse(t.body);
  assert.deepEqual(mail.to, [{ email: 'juan.delacruz@gmail.com' }]);
  assert.equal(mail.sender.email, 'medipass.demo@gmail.com');
  assert.match(mail.subject, /medical certificate was accepted/);
  assert.equal(JSON.stringify(r.data).includes('PRC license'), false, 'OCR text must not be returned');
});

test('verify: PDF is sent with filetype PDF', async () => {
  const r = await call(verify, { body: { docType: 'Medical certificate', mimeType: 'application/pdf', content: PDF } });
  assert.equal(r.status, 200);
  const form = new URLSearchParams(calls.find(c => c.url === '/parse/image').body);
  assert.equal(form.get('filetype'), 'PDF');
  assert.match(form.get('base64Image'), /^data:application\/pdf;base64,/);
  assert.equal(r.data.notify.requested, false);
});

test('verify: Engine 3 error falls back to Engine 2', async () => {
  mode.e3 = 'error';
  const r = await call(verify, { body: { docType: 'Medical certificate', mimeType: 'image/jpeg', content: JPEG } });
  assert.equal(r.status, 200);
  assert.equal(r.data.engine, 2);
  assert.equal(r.data.verdict, 'accepted');
  assert.deepEqual(calls.filter(c => c.url === '/parse/image').map(c => new URLSearchParams(c.body).get('OCREngine')), ['3', '2']);
});

test('verify: when Engine 3 reads little, the engine that read more wins', async () => {
  mode.e3 = 'MEDICAL CERTIFICATE Dr clinic';
  let r = await call(verify, { body: { docType: 'Medical certificate', mimeType: 'image/jpeg', content: JPEG } });
  assert.equal(r.data.engine, 2); assert.equal(r.data.verdict, 'accepted');
  mode.e2 = 'xx';
  r = await call(verify, { body: { docType: 'Medical certificate', mimeType: 'image/jpeg', content: JPEG } });
  assert.equal(r.data.engine, 3); assert.equal(r.data.verdict, 'review', 'handwritten-style result goes to staff review');
});

test('verify: OCR_ENGINE=2 skips Engine 3', async () => {
  process.env.OCR_ENGINE = '2';
  const r = await call(verify, { body: { docType: 'Medical certificate', mimeType: 'image/jpeg', content: JPEG } });
  delete process.env.OCR_ENGINE;
  assert.equal(r.data.engine, 2);
  assert.equal(calls.filter(c => c.url === '/parse/image').length, 1);
});

test('verify: OCR.space quota and file-size errors are explained', async () => {
  mode.ocr = 'quota';
  let r = await call(verify, { body: { docType: 'Medical certificate', mimeType: 'image/jpeg', content: JPEG } });
  assert.equal(r.status, 503); assert.equal(r.data.error, 'OCR_QUOTA');
  mode.ocr = 'toolarge';
  r = await call(verify, { body: { docType: 'Medical certificate', mimeType: 'image/jpeg', content: JPEG } });
  assert.equal(r.status, 413); assert.equal(r.data.error, 'OCR_TOO_LARGE');
});

test('verify: blurry upload is rejected and the email asks for resubmission', async () => {
  mode.text = 'xx yy';
  const r = await call(verify, { body: { docType: 'Vaccination card', mimeType: 'image/jpeg', content: JPEG, email: 'juan.delacruz@gmail.com' } });
  assert.equal(r.data.verdict, 'rejected');
  assert.match(JSON.parse(calls.find(c => c.url === '/v3/smtp/email').body).subject, /Please resubmit your vaccination card/);
});

test('verify: email failure does not hide the OCR result', async () => {
  mode.mail = 'sender';
  const r = await call(verify, { body: { docType: 'Medical certificate', mimeType: 'image/jpeg', content: JPEG, email: 'juan.delacruz@gmail.com' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.verdict, 'accepted');
  assert.equal(r.data.notify.sent, false);
  assert.match(r.data.notify.message, /sender address is not verified in Brevo/);
});

test('verify: bad credentials give a clear 502', async () => {
  mode.ocr = 'auth';
  const r = await call(verify, { body: { docType: 'Medical certificate', mimeType: 'image/jpeg', content: JPEG } });
  assert.equal(r.status, 502);
  assert.equal(r.data.error, 'OCR_AUTH');
});

test('verify: not configured gives 503', async () => {
  delete process.env.OCR_SPACE_API_KEY;
  const r = await call(verify, { body: { docType: 'Medical certificate', mimeType: 'image/jpeg', content: JPEG } });
  assert.equal(r.status, 503);
  assert.equal(r.data.error, 'OCR_NOT_CONFIGURED');
});

test('verify: input validation', async () => {
  assert.equal((await call(verify, { method: 'GET' })).status, 405);
  assert.equal((await call(verify, { body: { docType: 'Passport', mimeType: 'image/jpeg', content: JPEG } })).data.error, 'BAD_DOC');
  assert.equal((await call(verify, { body: { docType: 'Chest X-ray', mimeType: 'image/jpeg', content: JPEG, email: 'not-an-email' } })).data.error, 'BAD_EMAIL');
  assert.equal((await call(verify, { body: { docType: 'Chest X-ray', mimeType: 'image/jpeg', content: JPEG }, headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal(calls.length, 0, 'nothing should reach OCR.space or Brevo');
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
  assert.equal((await call(notify, { body: { email: 'juan.delacruz@gmail.com', docType: 'Chest X-ray', event: 'approved' } })).status, 401);
  const h = { 'x-staff-code': 'clinic-2026' };
  assert.equal((await call(notify, { body: { email: 'juan.delacruz@gmail.com', docType: 'Chest X-ray', event: 'hello' }, headers: h })).data.error, 'BAD_EVENT');
  const ok = await call(notify, { body: { email: 'juan.delacruz@gmail.com', docType: 'Chest X-ray', event: 'rejected', reason: 'Wrong\u0000 file\n\nplease' }, headers: h });
  assert.equal(ok.status, 200);
  assert.match(JSON.parse(calls.at(-1).body).textContent, /Reason: Wrong file please/);
  const clr = await call(notify, { body: { email: 'juan.delacruz@gmail.com', event: 'cleared' }, headers: h });
  assert.equal(clr.status, 200);
  assert.match(JSON.parse(calls.at(-1).body).subject, /cleared/);
  mode.mail = 'auth';
  const bad = await call(notify, { body: { email: 'juan.delacruz@gmail.com', docType: 'Chest X-ray', event: 'approved' }, headers: h });
  assert.equal(bad.status, 502); assert.equal(bad.data.error, 'EMAIL_AUTH');
});

test('status: reports configuration without leaking secrets', async () => {
  const r = await call(status, { method: 'GET' });
  assert.deepEqual(r.data, { ocr: true, email: true, staff: true, cloud: false, authSetup: false, database: false, auth: null });
  assert.equal(JSON.stringify(r.data).includes('secret'), false);
});
