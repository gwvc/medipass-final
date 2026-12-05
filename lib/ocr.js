// OCR.space API: reads the text in an uploaded document (OCR).
//
// Access method: API key sent in the "apikey" HTTP header on every request.
// The key is stored only on the server (environment variable OCR_SPACE_API_KEY), never in the browser.
// Free key: register at https://ocr.space/ocrapi (no credit card). Free plan: 1 MB per file, 3 PDF pages.

const BASE = () => process.env.OCR_SPACE_BASE_URL || 'https://api.ocr.space';
const TIMEOUT_MS = 25_000;
// Engine 3 is better with handwriting and supports more languages, but has a smaller free monthly quota.
// We try it first and fall back to Engine 2. Set OCR_ENGINE=2 to always use Engine 2.
const wordCount = t => (String(t || '').toLowerCase().match(/[a-z0-9]{2,}/g) || []).length;

export function ocrConfigured() {
  return Boolean(process.env.OCR_SPACE_API_KEY);
}

export class OcrError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/**
 * Run OCR on one file (JPG, PNG or PDF, already base64 encoded).
 * Tries Engine 3 first, then Engine 2 if Engine 3 fails or reads very little.
 * Returns { text, confidence: null, engine } (OCR.space does not report a confidence score).
 */
export async function ocr(mimeType, base64) {
  if (!process.env.OCR_SPACE_API_KEY) throw new OcrError('NOT_CONFIGURED', 'Document verification is not set up on the server yet.');
  if (process.env.OCR_ENGINE === '2') return { ...(await ocrOnce(mimeType, base64, '2')), engine: 2 };

  let first;
  try { first = await ocrOnce(mimeType, base64, '3'); }
  catch (e) {
    // Problems that Engine 2 can't fix either: stop here.
    if (['AUTH', 'NOT_CONFIGURED', 'TOO_LARGE'].includes(e.code)) throw e;
    return { ...(await ocrOnce(mimeType, base64, '2')), engine: 2 };
  }
  if (wordCount(first.text) >= 20) return { ...first, engine: 3 };

  // Engine 3 read little: give Engine 2 a try and keep whichever read more.
  try {
    const second = await ocrOnce(mimeType, base64, '2');
    if (wordCount(second.text) > wordCount(first.text)) return { ...second, engine: 2 };
  } catch { /* keep Engine 3's result */ }
  return { ...first, engine: 3 };
}

async function ocrOnce(mimeType, base64, engine) {
  const key = process.env.OCR_SPACE_API_KEY;

  const form = new URLSearchParams({
    base64Image: `data:${mimeType};base64,${base64}`,
    filetype: { 'image/jpeg': 'JPG', 'image/png': 'PNG', 'application/pdf': 'PDF' }[mimeType],
    OCREngine: engine,
    scale: 'true',           // upscale small text before reading
    detectOrientation: 'true',
    isOverlayRequired: 'false',
  });

  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), TIMEOUT_MS);
  let r;
  try {
    r = await fetch(BASE() + '/parse/image', {
      method: 'POST',
      headers: { apikey: key, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
      signal: ac.signal,
    });
  } catch (e) {
    throw new OcrError(e.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK',
      e.name === 'AbortError' ? 'The OCR service took too long to respond.' : 'Could not reach the OCR service.');
  } finally { clearTimeout(t); }

  const raw = await r.text();
  let data = null;
  try { data = JSON.parse(raw); } catch { /* OCR.space sometimes answers errors as plain text */ }
  const msgOf = d => [].concat(d?.ErrorMessage || []).join(' ') || (typeof d === 'string' ? d : '') || raw.slice(0, 200);

  if (!r.ok || !data || typeof data !== 'object') {
    const m = msgOf(data);
    if (/maximum|limit|times within|too many/i.test(m) || r.status === 429) throw new OcrError('QUOTA', 'The OCR service limit was reached. Try again later.');
    if (r.status === 401 || r.status === 403 || /api ?key|invalid key|unauthori/i.test(m)) throw new OcrError('AUTH', 'The server\'s OCR.space API key was rejected. Check OCR_SPACE_API_KEY.');
    throw new OcrError('UPSTREAM', 'The OCR service returned an error (' + r.status + ').');
  }

  // OCR.space reports most failures inside a 200 response.
  if (data.IsErroredOnProcessing || data.OCRExitCode >= 3) {
    const m = msgOf(data);
    if (/size|too large|exceed/i.test(m)) throw new OcrError('TOO_LARGE', 'The file is larger than the OCR service allows (1 MB). Try a smaller photo or scan.');
    if (/page/i.test(m) && /pdf/i.test(m)) throw new OcrError('UNREADABLE', 'The PDF has too many pages (max 3). Upload only the needed page.');
    if (/timed out|timeout/i.test(m)) throw new OcrError('TIMEOUT', 'The OCR service took too long to respond.');
    throw new OcrError('UNREADABLE', 'The OCR service could not process this file: ' + (m || 'unknown error'));
  }

  const text = (data.ParsedResults || []).map(p => p.ParsedText || '').join('\n');
  return { text, confidence: null };
}
