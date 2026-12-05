// Server-side input validation. The browser checks the same things, but the server never trusts it.

export const DOC_TYPES = [
  'Medical certificate',
  'Vaccination card',
  'Blood test result',
  'Chest X-ray',
  'Dental certificate',
];

export const MIME_TYPES = ['image/jpeg', 'image/png', 'application/pdf'];

// The OCR.space free plan accepts files up to 1 MB (the browser compresses photos to fit).
export const MAX_FILE_BYTES = 1024 * 1024;

/** Decode base64 and confirm the bytes really are a JPEG, PNG or PDF (checks the file "magic number"). */
export function checkFile(mimeType, content) {
  if (!MIME_TYPES.includes(mimeType)) return { ok: false, error: 'BAD_TYPE', message: 'Only JPG, PNG or PDF files are accepted.' };
  if (typeof content !== 'string' || !content.length) return { ok: false, error: 'NO_FILE', message: 'No file was received.' };
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(content)) return { ok: false, error: 'BAD_ENCODING', message: 'The file could not be read. Please try again.' };
  const buf = Buffer.from(content, 'base64');
  if (buf.length > MAX_FILE_BYTES) return { ok: false, error: 'TOO_LARGE', message: 'File is too large. The limit is 1 MB.' };
  const sig = {
    'image/jpeg': b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
    'image/png': b => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
    'application/pdf': b => b.subarray(0, 5).toString('latin1') === '%PDF-',
  }[mimeType];
  if (!sig(buf)) return { ok: false, error: 'TYPE_MISMATCH', message: 'The file content does not match its type. Upload a real JPG, PNG or PDF.' };
  return { ok: true, bytes: buf.length };
}

/**
 * Check and normalise an email address (trimmed, lower-case, max 254 chars).
 * Deliberately simple: one @, a dot in the domain, no spaces or angle brackets. Returns null when invalid.
 */
export function normalizeEmail(input) {
  if (typeof input !== 'string') return null;
  const e = input.trim().toLowerCase();
  if (e.length > 254) return null;
  return /^[^\s@<>()",;:]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(e) ? e : null;
}

/** Hide most of the address (used in replies and on screen): juan.delacruz@gmail.com -> ju•••@gmail.com */
export function maskEmail(email) {
  if (!email) return '';
  const [user, domain] = email.split('@');
  return user.slice(0, 2) + '•••@' + domain;
}

/** Strip control characters and limit length for any free text that ends up in an email. */
export function cleanText(s, max) {
  return String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
