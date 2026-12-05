// The rules that decide what happens to a document after OCR has read it.

// Words we expect to see on each kind of document. Lower-case, matched as substrings.
export const KEYWORDS = {
  'Medical certificate': ['medical', 'certif', 'physician', 'doctor', 'm.d', 'clinic', 'diagnos', 'fit to', 'patient', 'prc', 'license'],
  'Vaccination card': ['vaccin', 'dose', 'covid', 'immuni', 'booster', 'lot', 'card', 'brand', 'manufacturer', 'bakuna'],
  'Blood test result': ['blood', 'hemoglobin', 'hematocrit', 'cbc', 'wbc', 'rbc', 'platelet', 'laboratory', 'result', 'reference'],
  'Chest X-ray': ['chest', 'x-ray', 'xray', 'radiolog', 'pa view', 'lung', 'findings', 'impression', 'heart', 'diaphragm'],
  'Dental certificate': ['dental', 'dentist', 'teeth', 'tooth', 'oral', 'd.m.d', 'dmd', 'certif', 'gum', 'prophylaxis'],
};

/**
 * Decide what happens to a document after OCR.
 *   accepted - clearly readable and clearly the right document  -> auto-approved
 *   rejected - almost no text read, or clearly the wrong document -> resubmission requested
 *   review   - anything in between (incl. handwritten documents where little is read) -> clinic staff decide
 * `confidence` (0-1) is optional: OCR.space does not return one, so it is null and that check is skipped.
 */
export function evaluate(docType, text, confidence = null) {
  const clean = String(text || '').toLowerCase();
  const words = (clean.match(/[a-z0-9]{2,}/g) || []).length;
  const hits = (KEYWORDS[docType] || []).filter(k => clean.includes(k));
  const conf = typeof confidence === 'number' ? Math.round(confidence * 100) / 100 : null;
  const base = { words, confidence: conf, matched: hits.slice(0, 6) };

  // Almost nothing read: blank, very blurry, or not a document.
  if (words < 3) return { ...base, verdict: 'rejected', short: 'the text could not be read', reason: 'We could not read any text. Please upload a clearer, well-lit photo or scan of the whole document.' };
  if (conf !== null && conf < 0.6) return { ...base, verdict: 'rejected', short: 'the file looks blurry', reason: 'The document looks blurry. Please upload a sharper photo or scan.' };
  if (words >= 20 && hits.length === 0) return { ...base, verdict: 'rejected', short: 'it does not look like the right document', reason: `This doesn't look like a ${docType.toLowerCase()}. Please check you uploaded the right file.` };
  if (words >= 20 && hits.length >= 2 && (conf === null || conf >= 0.8)) return { ...base, verdict: 'accepted', reason: '' };
  // A little text only (often handwritten documents): let a person decide instead of rejecting it.
  if (words < 20) return { ...base, verdict: 'review', reason: 'Only part of the text could be read (handwriting is hard for OCR). Clinic staff will check it.' };
  return { ...base, verdict: 'review', reason: 'Readable, but needs a quick check by clinic staff.' };
}
