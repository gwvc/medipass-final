// Brevo Transactional Email API: sends the email updates.
//
// Access method: API key sent in the "api-key" HTTP header on every request.
//   BREVO_API_KEY  - from Brevo > SMTP & API > API Keys (free plan, no credit card)
//   MAIL_FROM      - a sender email address verified in Brevo > Senders
//   MAIL_FROM_NAME - optional display name (default "MediPass")
// The server only ever sends the fixed message templates below, so the endpoint can't be used to send arbitrary emails.

const BASE = () => process.env.BREVO_BASE_URL || 'https://api.brevo.com';
const TIMEOUT_MS = 15_000;

export function emailConfigured() {
  return Boolean(process.env.BREVO_API_KEY && process.env.MAIL_FROM);
}

export class EmailError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Build { subject, text, html } for an event. Only these events exist; anything else returns null. */
export function buildMessage(event, docType, reason) {
  const doc = docType ? docType.toLowerCase() : '';
  const t = {
    accepted: [`Your ${doc} was accepted`, `Good news! Your ${doc} was verified and accepted.`],
    review: [`Your ${doc} was received`, `Your ${doc} was received and is waiting for a quick check by clinic staff.`],
    rejected: [`Please resubmit your ${doc}`, `Please resubmit your ${doc}.${reason ? ' Reason: ' + reason + '.' : ''}`],
    approved: [`Clinic staff approved your ${doc}`, `Clinic staff approved your ${doc}.`],
    cleared: ['You\'re cleared by the clinic', 'Good news! Clinic staff marked your clinic pre-clearance as complete. You\'re cleared.'],
  }[event];
  if (!t) return null;
  const [subject, line] = t;
  const next = event === 'rejected' ? 'Open MediPass to upload a new file.' : event === 'cleared' ? 'Open MediPass to see your clearance.' : 'Open MediPass to see your clearance progress.';
  const text = `${line}\n\n${next}\n\nThis is an automatic message from MediPass (LPU Cavite Clinic pre-clearance). You get these emails because you turned on email updates in the app. Turn them off anytime under Notifications > Email updates.`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:520px;color:#1b1b1f">
<div style="background:#8b0000;color:#fff;padding:12px 16px;border-radius:8px 8px 0 0;font-weight:bold">MediPass · LPU Cavite Clinic</div>
<div style="border:1px solid #ddd;border-top:0;padding:16px;border-radius:0 0 8px 8px">
<p style="font-size:16px;margin:0 0 12px">${escHtml(line)}</p><p style="margin:0 0 16px">${escHtml(next)}</p>
<p style="font-size:12px;color:#666;margin:0">Automatic message. You get these emails because you turned on email updates in MediPass. Turn them off anytime under Notifications &gt; Email updates.</p>
</div></div>`;
  return { subject: 'MediPass: ' + subject, text, html };
}

export async function sendEmail(to, msg) {
  const e = process.env;
  if (!emailConfigured()) throw new EmailError('NOT_CONFIGURED', 'Email updates are not set up on the server yet.');
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), TIMEOUT_MS);
  let r;
  try {
    r = await fetch(BASE() + '/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': e.BREVO_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: { email: e.MAIL_FROM, name: e.MAIL_FROM_NAME || 'MediPass' },
        to: [{ email: to }],
        subject: msg.subject,
        htmlContent: msg.html,
        textContent: msg.text,
      }),
      signal: ac.signal,
    });
  } catch (err) {
    throw new EmailError(err.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK', 'Could not reach the email service.');
  } finally { clearTimeout(t); }

  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const m = String(data.message || '');
    if (r.status === 401) throw new EmailError('AUTH', 'The server\'s Brevo API key was rejected. Check BREVO_API_KEY.');
    if (r.status === 429) throw new EmailError('QUOTA', 'Too many emails right now. Try again later.');
    if (r.status === 402 || /credit|limit|quota/i.test(m)) throw new EmailError('QUOTA', 'The daily email limit was reached. Try again tomorrow.');
    if (/sender/i.test(m)) throw new EmailError('SENDER', 'The sender address is not verified in Brevo. Verify MAIL_FROM under Brevo > Senders.');
    if (/email/i.test(m) && /valid/i.test(m)) throw new EmailError('BAD_EMAIL', 'The email address was not accepted.');
    if (r.status === 403 && /activat|suspend|block/i.test(m)) throw new EmailError('ACCOUNT', 'The Brevo account is not activated yet. Check your Brevo dashboard.');
    throw new EmailError('UPSTREAM', `The email service could not send the message (error ${r.status}).`);
  }
  return { id: data.messageId || null };
}
