# MediPass: Digital Clinic Pre-Clearance & Appointment System

Final Project · Application Development & Emerging Technologies · BSIT 302-WMT · LPU Cavite

MediPass is an installable, offline-capable web app (PWA) that lets students submit their clinic clearance documents, get them checked automatically, receive SMS updates, and book a clinic slot.

- **OCR.space API** reads every uploaded document (OCR) so MediPass can decide whether it is clearly OK, clearly unusable, or needs a staff check.
- **Twilio API** texts the student the result (accepted / please resubmit / approved by clinic staff).
- **Voice input** (Web Speech API) for the health notes field.
- **Offline mode**: the app opens without internet, and uploads made offline are saved and verified automatically when the connection comes back.

> Deployed app: **https://YOUR-PROJECT.vercel.app** *(replace after deploying, see step 4)*
> Repository: **https://github.com/gwvc/medipass-final**

---

## 1. Features

| Feature | What it does |
|---|---|
| Document upload + OCR check | Student uploads 5 required documents (JPG, PNG or PDF). Photos are compressed in the browser to fit the 1 MB limit, then the server sends them to OCR.space. Clear documents are auto-accepted; blank or clearly wrong ones are sent back with a reason; borderline and mostly handwritten ones go to clinic staff. Photo tips are shown on the upload screen. |
| SMS updates | Student opts in with a PH mobile number. Twilio sends a text after each automatic check and after each staff decision. |
| Clinic staff review | Staff sign in with a staff code (checked on the server), see the OCR results, and approve or reject. Rejections include a reason that is also texted to the student. |
| Slot booking | Unlocks once all 5 documents are approved. |
| Health notes with voice input | Tap **Speak**, talk, edit the text, then save. Typing always works too. |
| Campus heat advisory | Live temperature for LPU Cavite from Open-Meteo (extra public API, no key), with the last reading shown offline. |
| Offline + install | Service worker caches the app; installable on Android, iOS, Windows, macOS and ChromeOS. |
| Privacy controls | "Delete all my data" wipes everything stored on the device. |

## 2. Architecture

```
 Browser / installed PWA                     Vercel (HTTPS)                         Third-party APIs
 ┌──────────────────────────┐   HTTPS/JSON   ┌───────────────────────────┐  HTTPS   ┌──────────────────────┐
 │ index.html, app.js, CSS  │ ─────────────▶ │ /api/verify   (OCR + SMS) │ ───────▶ │ OCR.space            │
 │ service worker (sw.js)   │                │ /api/notify   (staff SMS) │ ───────▶ │ Twilio Messaging     │
 │ localStorage + IndexedDB │ ◀───────────── │ /api/staff    (staff code)│          └──────────────────────┘
 │ Web Speech API (voice)   │                │ /api/status   (config)    │
 └──────────────────────────┘                └───────────────────────────┘
          │  HTTPS (no key)                      API keys live ONLY here, as
          └──────────────▶ Open-Meteo            Vercel environment variables
```

The API keys never reach the browser. The front end only talks to our own `/api/*` functions, and those call OCR.space and Twilio.

## 3. APIs and how they are accessed

### OCR.space API (document reading)
- **Endpoint:** `POST https://api.ocr.space/parse/image`
- **Request:** form fields `base64Image` (`data:<type>;base64,…`), `filetype` (`JPG`/`PNG`/`PDF`), `OCREngine`, `scale=true`, `detectOrientation=true`.
- **Engines:** MediPass tries **Engine 3** first (better with handwriting, more languages, smaller free quota). If it fails or reads fewer than 20 words, **Engine 2** is tried and the result that read more is kept. Set `OCR_ENGINE=2` to always use Engine 2.
- **Access method:** API key (`OCR_SPACE_API_KEY`) sent in the `apikey` HTTP header on every request. The key lives only on the server.
- **Free plan:** no credit card; 25,000 requests/month (plus a smaller Engine 3 quota), 500/day per IP, 1 MB per file, 3 pages per PDF.
- **Response used:** `ParsedResults[].ParsedText`. Errors are read from `IsErroredOnProcessing` / `ErrorMessage` (OCR.space often reports errors inside a 200 response).
- **Why not Google Cloud Vision (the API in the original proposal)?** Vision requires a billing account with a credit/debit card, and the free trial does not accept prepaid cards. OCR.space does the same job (image/PDF → text) with a free key.

### Twilio Programmable Messaging API (SMS)
- **Endpoint:** `POST https://api.twilio.com/2010-04-01/Accounts/{AccountSid}/Messages.json`
- **Access method:** HTTP Basic authentication on every request, with `TWILIO_ACCOUNT_SID` as the username and `TWILIO_AUTH_TOKEN` as the password (or an API Key SID/secret pair).
- **Sender:** `TWILIO_FROM_NUMBER` or `TWILIO_MESSAGING_SERVICE_SID`.
- The server only sends fixed message templates (`accepted`, `review`, `rejected`, `approved`), so the endpoint can't be used to send arbitrary texts.

### How they work together
Upload → **OCR.space** reads the text → rules decide *accepted / rejected / review* → **Twilio** texts the student the result. Staff decisions on "review" documents also trigger a **Twilio** text.

## 4. Setup and deployment

You need free accounts on **OCR.space**, **Twilio** and **Vercel**. None of them need a credit card.

### 4.1 OCR.space
1. Go to https://ocr.space/ocrapi → **Register for free API key**.
2. Enter your email; the key is emailed to you (starts with `K…`). This is `OCR_SPACE_API_KEY`.

### 4.2 Twilio
1. Sign up at https://www.twilio.com/try-twilio (trial is fine).
2. From the Console home, copy **Account SID** and **Auth Token**.
3. **Phone Numbers → Buy a number** (trial credit covers it) → copy it in `+1…` format → `TWILIO_FROM_NUMBER`.
4. **Trial accounts can only text verified numbers:** Phone Numbers → **Verified Caller IDs** → add each group member's PH number.
5. **Messaging → Settings → Geo permissions →** make sure **Philippines** is enabled.

### 4.3 Deploy on Vercel
1. Go to https://vercel.com → sign in with GitHub → **Add New → Project → Import** `gwvc/medipass-final`.
2. Framework preset: **Other**. No build command needed.
3. Open **Environment Variables** and add:

   | Name | Value |
   |---|---|
   | `OCR_SPACE_API_KEY` | from 4.1 |
   | `TWILIO_ACCOUNT_SID` | from 4.2 |
   | `TWILIO_AUTH_TOKEN` | from 4.2 |
   | `TWILIO_FROM_NUMBER` | from 4.2 |
   | `STAFF_CODE` | any code you choose, 8+ characters (used for the Review screen) |

4. **Deploy.** Your URL looks like `https://medipass-final.vercel.app`. Put it at the top of this README.
5. Open `https://YOUR-URL/api/status`. It should show `"ocr":true,"twilio":true,"staff":true`.

If you change environment variables later, redeploy (Deployments → ⋯ → Redeploy).

### 4.4 Run locally (optional)
```bash
cp .env.example .env      # fill in your keys
npm run dev               # http://localhost:3000
npm test                  # automated API tests (no real keys or SMS needed)
```
Requires Node.js 20+. There are no npm dependencies.

## 5. Installing the app

| Device | Steps |
|---|---|
| Android (Chrome) | Open the site → tap **Install app** on the dashboard card, or ⋮ menu → **Install app / Add to Home screen**. |
| iPhone / iPad (Safari) | Open the site → **Share** → **Add to Home Screen**. |
| Windows / macOS (Chrome or Edge) | Click the install icon in the address bar, or the **Install app** card. |

After installing, MediPass opens in its own window without the browser bar.

## 6. How to test it

### Online tests
1. **Status:** `/api/status` shows all three services as `true`.
2. **SMS opt-in:** Dashboard → SMS updates → enter a *verified* number → tick consent → Save.
3. **Accepted document:** Documents → Medical certificate → Upload a clear photo of a real or sample medical certificate. Expect **Approved**, an OCR line ("… words read · …% confidence") and **SMS sent**. Check the phone.
4. **Rejected document:** Upload a blank or very blurry photo. Expect **Rejected** with a reason, plus an SMS asking to resubmit.
   **Handwritten document:** Upload a mostly handwritten certificate. Expect **Staff review** (not rejected).
5. **Wrong document:** Upload a clear photo of something unrelated (e.g. a page of notes) as "Chest X-ray". Expect **Rejected: doesn't look like a chest x-ray**.
6. **Staff review:** Tap **Student** in the header → enter the staff code → **Review** tab → Approve or Reject (with reason). The student gets an SMS.
7. **Booking:** Once all 5 documents are approved, Book slot → pick date and time → Confirm.
8. **Voice:** Dashboard → Speak (Chrome/Edge) → allow the microphone → talk → edit → Save note. Block the mic to see the denied message.

### Offline tests
1. Load the app once while online (or install it).
2. Turn on airplane mode, or use DevTools → Network → **Offline**.
3. Reload. The app still opens, the yellow banner and **Offline** pill appear, and the heat advisory shows the last saved reading.
4. Upload a document. It shows **Waiting: Saved offline**.
5. Go back online. The file is verified automatically (and the SMS is sent) without re-uploading.
6. Tap **Speak** while offline. You get a message that voice needs internet, and typing still works.

### Error-handling tests
- Upload a PDF over 1 MB, or with more than 3 pages. You get a clear size/page message.
- Upload a `.txt` renamed to `.jpg`. The browser says the image can't be opened; the server also checks the file signature.
- Wrong staff code shows "Incorrect staff code" (5 attempts per minute, then rate-limited).
- Remove a Vercel env var and redeploy. The app shows that the service isn't configured, and uploads stay queued instead of being lost.

## 7. Security and privacy

- HTTPS everywhere (Vercel + HSTS); `upgrade-insecure-requests`.
- **No secrets in the repo or the browser.** Keys are Vercel environment variables; `.env` is git-ignored.
- HTTP security headers in `vercel.json`: Content-Security-Policy (no inline scripts or styles), `X-Content-Type-Options`, `Referrer-Policy: no-referrer`, `Permissions-Policy` (microphone only for this site; camera and location off), `X-Frame-Options: DENY`.
- Server-side validation: document type whitelist, file type + magic-byte check, 1 MB limit, PH phone format, fixed SMS templates, control characters stripped.
- Origin check on every POST endpoint, best-effort rate limiting, and constant-time staff-code comparison.
- All user text shown on screen is HTML-escaped; data read back from localStorage is validated.
- Microphone permission is requested only after tapping Speak; SMS needs explicit consent.
- Data minimisation: no student number, password or location. Files and OCR text are **not stored** by MediPass; only the verdict is kept on the device. Phone numbers are masked in replies and never logged.
- "Delete all my data" clears localStorage, the IndexedDB upload queue and the staff session.

## 8. Known limitations

- Student data lives on the device (localStorage/IndexedDB), so staff review works on the same device in this demo. A production version would use a database and real accounts (the proposal lists Auth0 + MySQL).
- The staff code is a shared secret, not per-user login.
- Rate limiting is per serverless instance (best-effort), not global.
- Handwriting is hard for any OCR. Mostly handwritten documents usually go to staff review instead of being auto-approved.
- OCR rules are keyword-based; staff can always overrule them. OCR.space gives no confidence score, so blurriness is judged by how much text was read.
- OCR.space free plan: 1 MB per file and 3 PDF pages; free-tier servers are in the US.
- Twilio trial accounts only send to verified numbers, and messages start with a "Sent from your Twilio trial account" prefix.
- Voice input needs Chrome, Edge or Safari plus an internet connection (Firefox has no Web Speech recognition).

## 9. Project structure

```
index.html            App shell (UI)
styles.css            Styles (responsive, dark mode)
app.js                Front-end logic: uploads, offline queue, SMS opt-in, staff review, voice, booking
sw.js                 Service worker (offline caching)
manifest.webmanifest  PWA manifest
icons/                App icons (any + maskable + Apple)
api/verify.js         POST: OCR.space → verdict → Twilio SMS
api/notify.js         POST: staff decision SMS (needs staff code)
api/staff.js          POST: checks the staff code
api/status.js         GET: which services are configured
lib/                  Shared server code (ocr.js, rules.js, twilio.js, validate.js, http.js)
scripts/dev-server.js Local server that mimics Vercel
tests/api.test.js     Automated tests (fake OCR.space/Twilio)
vercel.json           Security headers + function settings
.env.example          List of environment variables
```

## Team
Adoremos, Eyanne Francine A. · Cahapay, Gerard William V. · Gravillo, Marydel M. · Luyahan, Marie Jeremie M. · Salazar, Keit Vincent E. · Santiago, Mishay Marie C.
