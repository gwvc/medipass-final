# MediPass: Digital Clinic Pre-Clearance & Appointment System

Final Project · Application Development & Emerging Technologies · BSIT 302-WMT · LPU Cavite

MediPass is an installable, offline-capable web app (PWA) that lets students submit their clinic clearance documents, get them checked automatically, receive email updates, and book a clinic slot.

- **OCR.space API** reads every uploaded document (OCR) so MediPass can decide whether it is clearly OK, clearly unusable, or needs a staff check.
- **Brevo Transactional Email API** emails the student the result (accepted / please resubmit / approved by clinic staff).
- **Voice input** (Web Speech API) for the health notes field.
- **Offline mode**: the app opens without internet, and uploads made offline are saved and verified automatically when the connection comes back.

> Deployed app: **https://medipass-final.vercel.app**
> Repository: **https://github.com/gwvc/medipass-final**

---

## 1. Features

| Feature | What it does |
|---|---|
| Sign in / register | Separate **Student login** and **Clinic staff** sign-in screens. Students register with their name, student number (a 4-digit year plus dash-separated groups, e.g. `2020-0-00000` or `2024-00123-CV-0`), campus, course, year level, email, contact number and a password (strength meter, terms consent). Passwords are hashed with PBKDF2-SHA256 (150,000 rounds, random salt); 5 wrong tries locks sign-in for 30 seconds. Logout is in the sidebar, the mobile header and the More menu. |
| Document upload + OCR check | Student uploads 5 required documents (JPG, PNG or PDF), and can **remove** an attached file with the trash button (asks to confirm first). Photos are compressed in the browser to fit the 1 MB limit, then the server sends them to OCR.space. Clear documents are auto-accepted; blank or clearly wrong ones are sent back with a reason; borderline and mostly handwritten ones go to clinic staff. Photo tips are shown on the upload screen. |
| Email updates | Student opts in with an email address. Brevo sends an email after each automatic check and after each staff decision. |
| Clinic staff review | Staff sign in with a Staff ID + staff code (the code is checked on the server), see the OCR results, and approve or reject. Rejections include a reason that is also emailed to the student. |
| Slot booking | Month calendar and time slots; unlocks once all 5 documents are approved. Dates/times closed by staff are crossed out. |
| My clearance | The 5 clearance requirements and the health notes (voice input). |
| My appointment | Booking pass with a reference code to show at the clinic (works offline). |
| Notifications | In-app history of every result and booking update (unread badge), plus email update settings. |
| My profile (student) | Academic info, personal & medical overview (birthday, sex, blood type, allergies, conditions, maintenance meds) with medical flags, emergency contact, Edit details, change password, install button, and "Delete my account and data". Staff see these details in Document review. |
| My profile (staff) | Name, Staff ID, position, work email, contact number, session info, Logout, and activity counts (approved / sent back / cleared). |
| Clinic staff pages | Dashboard, All students, Document review, Appointments, Manage slots (open/close dates and times), Clearances (Mark as cleared → email to the student), Settings (clinic location, server status). |
| Health notes with voice input | Tap **Speak**, talk, edit the text, then save. Typing always works too. |
| Campus heat advisory | Live temperature for LPU Cavite from Open-Meteo (extra public API, no key), with the last reading shown offline. |
| Offline + install | Service worker caches the app; installable on Android, iOS, Windows, macOS and ChromeOS. |
| Privacy controls | "Delete my account and data" wipes the account and everything stored on the device. |

## 2. Architecture

```
 Browser / installed PWA                     Vercel (HTTPS)                         Third-party APIs
 ┌──────────────────────────┐   HTTPS/JSON   ┌───────────────────────────┐  HTTPS   ┌──────────────────────┐
 │ index.html, app.js, CSS  │ ─────────────▶ │ /api/verify (OCR + email) │ ───────▶ │ OCR.space            │
 │ service worker (sw.js)   │                │ /api/notify (staff email) │ ───────▶ │ Brevo email          │
 │ localStorage + IndexedDB │ ◀───────────── │ /api/staff    (staff code)│          └──────────────────────┘
 │ Web Speech API (voice)   │                │ /api/status   (config)    │
 └──────────────────────────┘                └───────────────────────────┘
          │  HTTPS (no key)                      API keys live ONLY here, as
          └──────────────▶ Open-Meteo            Vercel environment variables
```

The API keys never reach the browser. The front end only talks to our own `/api/*` functions, and those call OCR.space and Brevo.

## 3. APIs and how they are accessed

### OCR.space API (document reading)
- **Endpoint:** `POST https://api.ocr.space/parse/image`
- **Request:** form fields `base64Image` (`data:<type>;base64,…`), `filetype` (`JPG`/`PNG`/`PDF`), `OCREngine`, `scale=true`, `detectOrientation=true`.
- **Engines:** MediPass tries **Engine 3** first (better with handwriting, more languages, smaller free quota). If it fails or reads fewer than 20 words, **Engine 2** is tried and the result that read more is kept. Set `OCR_ENGINE=2` to always use Engine 2.
- **Access method:** API key (`OCR_SPACE_API_KEY`) sent in the `apikey` HTTP header on every request. The key lives only on the server.
- **Free plan:** no credit card; 25,000 requests/month (plus a smaller Engine 3 quota), 500/day per IP, 1 MB per file, 3 pages per PDF.
- **Response used:** `ParsedResults[].ParsedText`. Errors are read from `IsErroredOnProcessing` / `ErrorMessage` (OCR.space often reports errors inside a 200 response).
- **Why not Google Cloud Vision (the API in the original proposal)?** Vision requires a billing account with a credit/debit card, and the free trial does not accept prepaid cards. OCR.space does the same job (image/PDF → text) with a free key.

### Brevo Transactional Email API (email updates)
- **Endpoint:** `POST https://api.brevo.com/v3/smtp/email` (JSON: `sender`, `to`, `subject`, `htmlContent`, `textContent`)
- **Access method:** API key (`BREVO_API_KEY`) sent in the `api-key` HTTP header on every request. The key lives only on the server.
- **Sender:** `MAIL_FROM`, an address verified in Brevo (e.g. your Gmail). `MAIL_FROM_NAME` sets the display name.
- **Free plan:** no credit card; 300 emails per day.
- The server only sends fixed message templates (`accepted`, `review`, `rejected`, `approved`), so the endpoint can't be used to send arbitrary emails.
- **Why not Twilio SMS (the original proposal)?** Twilio's sign-up could not send its verification code to any of our PH numbers (SMS or voice), and a trial account can only text verified numbers anyway. The original proposal already allowed "SMS or email" notifications, so email keeps the same idea.

### How they work together
Upload → **OCR.space** reads the text → rules decide *accepted / rejected / review* → **Brevo** emails the student the result. Staff decisions on "review" documents also trigger a **Brevo** email.

## 4. Setup and deployment

You need free accounts on **OCR.space**, **Brevo** and **Vercel**. None of them need a credit card.

### 4.1 OCR.space
1. Go to https://ocr.space/ocrapi → **Register for free API key**.
2. Enter your email; the key is emailed to you (starts with `K…`). This is `OCR_SPACE_API_KEY`.

### 4.2 Brevo
1. Sign up at https://www.brevo.com (free plan).
2. **Senders, Domains & Dedicated IPs → Senders → Add a sender**: use the email you want messages to come from (e.g. your Gmail) and confirm the code Brevo emails you. This is `MAIL_FROM`.
3. **SMTP & API → API Keys → Generate a new API key** → copy it (starts with `xkeysib-`). This is `BREVO_API_KEY`.
4. If Brevo asks you to finish your profile or activate transactional email, complete those steps first.
5. Emails sent from a Gmail address through Brevo can land in **Spam/Promotions** the first time. Mark them "Not spam" during testing.

### 4.3 Deploy on Vercel
1. Go to https://vercel.com → sign in with GitHub → **Add New → Project → Import** `gwvc/medipass-final`.
2. Framework preset: **Other**. No build command needed.
3. Open **Environment Variables** and add:

   | Name | Value |
   |---|---|
   | `OCR_SPACE_API_KEY` | from 4.1 |
   | `BREVO_API_KEY` | from 4.2 |
   | `MAIL_FROM` | verified sender email from 4.2 |
   | `MAIL_FROM_NAME` | `MediPass` (optional) |
   | `STAFF_CODE` | any code you choose, 8+ characters (used for the Review screen) |

4. **Deploy.** Your URL looks like `https://medipass-final.vercel.app`. Put it at the top of this README.
5. Open `https://YOUR-URL/api/status`. It should show `"ocr":true,"email":true,"staff":true`.

If you change environment variables later, redeploy (Deployments → ⋯ → Redeploy).

### 4.4 Run locally (optional)
```bash
cp .env.example .env      # fill in your keys
npm run dev               # http://localhost:3000
npm test                  # automated API tests (no real keys or emails needed)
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
0. **Accounts:** Open the site (it starts on the login page) → **Register here** (e.g. student number `2020-0-00000`) → you land on the Dashboard. Logout → sign in with a wrong password (error) → the right one. Profile → Edit details → save; Change password → logout → sign in with the new one.
1. **Status:** `/api/status` shows all three services as `true`.
2. **Email opt-in:** Notifications → Email updates → enter your email → tick consent → Save.
3. **Accepted document:** Documents → Medical certificate → Upload a clear photo of a real or sample medical certificate. Expect **Approved**, an OCR line ("… words read") and **Email sent**. Check the inbox (and spam folder).
4. **Rejected document:** Upload a blank or very blurry photo. Expect **Rejected** with a reason, plus an email asking to resubmit.
   **Handwritten document:** Upload a mostly handwritten certificate. Expect **Staff review** (not rejected).
5. **Wrong document:** Upload a clear photo of something unrelated (e.g. a page of notes) as "Chest X-ray". Expect **Rejected: doesn't look like a chest x-ray**.
6. **Staff review:** Logout → **Clinic staff** tab → enter any Staff ID and the staff code → **Review** tab → Approve or Reject (with reason). The student gets an email.
7. **Booking:** Once all 5 documents are approved, Book slot → pick date and time → Confirm.
8. **Voice:** Dashboard → Speak (Chrome/Edge) → allow the microphone → talk → edit → Save note. Block the mic to see the denied message.

### Offline tests
1. Load the app once while online (or install it).
2. Turn on airplane mode, or use DevTools → Network → **Offline**.
3. Reload. The app still opens, the yellow banner and **Offline** pill appear, and the heat advisory shows the last saved reading.
4. Upload a document. It shows **Waiting: Saved offline**.
5. Go back online. The file is verified automatically (and the email is sent) without re-uploading.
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
- Server-side validation: document type whitelist, file type + magic-byte check, 1 MB limit, email format check, fixed email templates (reason text HTML-escaped), control characters stripped.
- Origin check on every POST endpoint, best-effort rate limiting, and constant-time staff-code comparison.
- All user text shown on screen is HTML-escaped; data read back from localStorage is validated.
- Microphone permission is requested only after tapping Speak; email updates need explicit consent.
- Data minimisation: the student number, health details and password hash stay on the device and are never sent to the server or to OCR.space/Brevo; no location. Files and OCR text are **not stored** by MediPass; only the verdict is kept on the device. Email addresses are masked in replies and never logged.
- Student passwords are never stored as plain text: PBKDF2-SHA256 (Web Crypto, 150,000 iterations, 16-byte random salt), compared without early exit; 5 failed sign-ins → 30-second lockout.
- Staff session lives in `sessionStorage` (cleared when the tab closes); the staff code itself is only checked on the server.
- "Delete my account and data" clears the account, localStorage, the IndexedDB upload queue and the staff session.

## 8. Known limitations

- Student data lives on the device (localStorage/IndexedDB), so staff review works on the same device in this demo. A production version would use a database and real accounts (the proposal lists Auth0 + MySQL).
- Student accounts are saved on the device (no server database), so you sign in on the same browser you registered on, and "Forgot password" can only reset the account on this device. A production version would use a real auth service (the proposal lists Auth0 + MySQL).
- Staff sign-in uses a shared staff code checked by the server; the Staff ID is only a label, not a per-user account.
- Rate limiting is per serverless instance (best-effort), not global.
- Handwriting is hard for any OCR. Mostly handwritten documents usually go to staff review instead of being auto-approved.
- OCR rules are keyword-based; staff can always overrule them. OCR.space gives no confidence score, so blurriness is judged by how much text was read.
- OCR.space free plan: 1 MB per file and 3 PDF pages; free-tier servers are in the US.
- Brevo free plan: 300 emails/day, and free-plan emails carry a small Brevo footer. Emails from a Gmail sender may go to spam at first.
- Voice input needs Chrome, Edge or Safari plus an internet connection (Firefox has no Web Speech recognition).

## 9. Project structure

```
index.html            App shell (UI)
styles.css            Styles (responsive, dark mode)
app.js                Front-end logic: navigation, uploads, offline queue, notifications, booking, staff pages, voice
sw.js                 Service worker (offline caching)
manifest.webmanifest  PWA manifest
icons/                App icons (any + maskable + Apple)
api/verify.js         POST: OCR.space → verdict → Brevo email
api/notify.js         POST: staff decision / cleared email (needs staff code)
api/staff.js          POST: checks the staff code
api/status.js         GET: which services are configured
lib/                  Shared server code (ocr.js, rules.js, email.js, validate.js, http.js)
scripts/dev-server.js Local server that mimics Vercel
tests/api.test.js     Automated tests (fake OCR.space/Brevo)
vercel.json           Security headers + function settings
.env.example          List of environment variables
```

## Team
Adoremos, Eyanne Francine A. · Cahapay, Gerard William V. · Gravillo, Marydel M. · Luyahan, Marie Jeremie M. · Salazar, Keit Vincent E. · Santiago, Mishay Marie C. · Wakabayashi, Kenji A.
