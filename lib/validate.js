// Server-side input validation. The browser checks the same things, but the server never trusts it.

export const DOC_TYPES = [
  'Medical certificate',
  'Vaccination card',
  'Blood test result',
  'Chest X-ray',
  'Dental certificate',
];

export const MIME_TYPES = ['image/jpeg', 'image/png', 'application/pdf'];

// Vercel functions accept request bodies up to 4.5 MB. Base64 adds ~33%, so the file itself must stay under ~3 MB.
export const MAX_FILE_BYTES = 3 * 1024 * 1024;

/** Decode base64 and confirm the bytes really are a JPEG, PNG or PDF (checks the file "magic number"). */
export function checkFile(mimeType, content) {
  if (!MIME_TYPES.includes(mimeType)) return { ok: false, error: 'BAD_TYPE', message: 'Only JPG, PNG or PDF files are accepted.' };
  if (typeof content !== 'string' || !content.length) return { ok: false, error: 'NO_FILE', message: 'No file was received.' };
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(content)) return { ok: false, error: 'BAD_ENCODING', message: 'The file could not be read. Please try again.' };
  const buf = Buffer.from(content, 'base64');
  if (buf.length > MAX_FILE_BYTES) return { ok: false, error: 'TOO_LARGE', message: 'File is too large. The limit is 3 MB.' };
  const sig = {
    'image/jpeg': b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
    'image/png': b => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
    'application/pdf': b => b.subarray(0, 5).toString('latin1') === '%PDF-',
  }[mimeType];
  if (!sig(buf)) return { ok: false, error: 'TYPE_MISMATCH', message: 'The file content does not match its type. Upload a real JPG, PNG or PDF.' };
  return { ok: true, bytes: buf.length };
}

/**
 * Normalise a Philippine mobile number to E.164 (+639XXXXXXXXX).
 * Accepts 09171234567, 9171234567, +639171234567, 639171234567, with spaces or dashes.
 * Returns null when it isn't a valid PH mobile number.
 */
export function normalizePhone(input) {
  if (typeof input !== 'string') return null;
  const d = input.replace(/[\s\-().]/g, '');
  let m;
  if ((m = d.match(/^\+?63(9\d{9})$/))) return '+63' + m[1];
  if ((m = d.match(/^0?(9\d{9})$/))) return '+63' + m[1];
  return null;
}

/** Show only the last 4 digits (used in logs and on screen). */
export function maskPhone(e164) {
  return e164 ? e164.slice(0, 4) + '•••••' + e164.slice(-4) : '';
}

/** Strip control characters and limit length for any free text that ends up in an SMS. */
export function cleanText(s, max) {
  return String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
