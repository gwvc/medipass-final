// Twilio Programmable Messaging API: sends the SMS updates.
//
// Access method: HTTP Basic authentication on every request.
//   username = TWILIO_ACCOUNT_SID (or TWILIO_API_KEY_SID), password = TWILIO_AUTH_TOKEN (or TWILIO_API_KEY_SECRET)
// Sender: TWILIO_FROM_NUMBER (a Twilio phone number) or TWILIO_MESSAGING_SERVICE_SID.
// The server only ever sends the fixed message templates below, so the endpoint can't be used to send arbitrary texts.

const BASE = () => process.env.TWILIO_BASE_URL || 'https://api.twilio.com';
const TIMEOUT_MS = 15_000;

export function twilioConfigured() {
  const e = process.env;
  const auth = e.TWILIO_ACCOUNT_SID && (e.TWILIO_AUTH_TOKEN || (e.TWILIO_API_KEY_SID && e.TWILIO_API_KEY_SECRET));
  return Boolean(auth && (e.TWILIO_FROM_NUMBER || e.TWILIO_MESSAGING_SERVICE_SID));
}

export class TwilioError extends Error {
  constructor(code, message, twilioCode) { super(message); this.code = code; this.twilioCode = twilioCode; }
}

/** Build the SMS text. Only these events exist; anything else is refused. */
export function buildMessage(event, docType, reason) {
  const doc = docType.toLowerCase();
  switch (event) {
    case 'accepted': return `MediPass: Your ${doc} was verified and accepted. Open MediPass to see your clearance progress.`;
    case 'review': return `MediPass: Your ${doc} was received and is waiting for a quick check by clinic staff.`;
    case 'rejected': return `MediPass: Please resubmit your ${doc}.${reason ? ' Reason: ' + reason : ''} Open MediPass to upload a new file.`;
    case 'approved': return `MediPass: Clinic staff approved your ${doc}. Open MediPass to see your clearance progress.`;
    default: return null;
  }
}

// Friendly text for the Twilio error codes students are most likely to hit.
const FRIENDLY = {
  21608: 'This number is not verified on the Twilio trial account. Add it under Verified Caller IDs in the Twilio Console.',
  21211: 'The phone number is not valid.',
  21408: 'SMS to the Philippines is not enabled. Turn it on in Twilio Console > Messaging > Geo permissions.',
  21610: 'This number has opted out of SMS (replied STOP). Reply START to opt back in.',
  21614: 'This number cannot receive SMS.',
  20003: 'The server\'s Twilio credentials were rejected.',
  21606: 'The Twilio sender number cannot send SMS.',
};

export async function sendSms(to, body) {
  const e = process.env;
  if (!twilioConfigured()) throw new TwilioError('NOT_CONFIGURED', 'SMS notifications are not set up on the server yet.');
  const user = e.TWILIO_API_KEY_SID || e.TWILIO_ACCOUNT_SID;
  const pass = e.TWILIO_API_KEY_SID ? e.TWILIO_API_KEY_SECRET : e.TWILIO_AUTH_TOKEN;
  const form = new URLSearchParams({ To: to, Body: body });
  if (e.TWILIO_MESSAGING_SERVICE_SID) form.set('MessagingServiceSid', e.TWILIO_MESSAGING_SERVICE_SID);
  else form.set('From', e.TWILIO_FROM_NUMBER);

  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), TIMEOUT_MS);
  let r;
  try {
    r = await fetch(`${BASE()}/2010-04-01/Accounts/${encodeURIComponent(e.TWILIO_ACCOUNT_SID)}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(user + ':' + pass).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form,
      signal: ac.signal,
    });
  } catch (err) {
    throw new TwilioError(err.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK', 'Could not reach Twilio.');
  } finally { clearTimeout(t); }

  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = FRIENDLY[data.code] || `Twilio could not send the SMS (error ${data.code || r.status}).`;
    throw new TwilioError(r.status === 401 ? 'AUTH' : 'UPSTREAM', msg, data.code);
  }
  return { sid: data.sid, status: data.status };
}
