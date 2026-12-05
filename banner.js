/* MediPass page banners: a coloured header block with an illustration at the top of each page.
   Illustrations are original flat SVGs (no external images), so they work offline and pass the CSP. */
'use strict';

const W = '#fff';
const ILLO = {
  // clipboard with a checklist and a medical badge
  clip: `<svg viewBox="0 0 220 150" aria-hidden="true">
    <ellipse cx="110" cy="138" rx="78" ry="8" fill="${W}" fill-opacity=".12"/>
    <rect x="62" y="22" width="96" height="114" rx="12" fill="${W}" fill-opacity=".22"/>
    <rect x="70" y="30" width="80" height="100" rx="8" fill="${W}"/>
    <rect x="90" y="16" width="40" height="16" rx="6" fill="${W}" fill-opacity=".85"/>
    <g fill="#16a34a"><circle cx="84" cy="56" r="6"/><circle cx="84" cy="78" r="6"/></g>
    <circle cx="84" cy="100" r="6" fill="none" stroke="#d1d5db" stroke-width="2"/>
    <path d="M81 56l2 2 4-4M81 78l2 2 4-4" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round"/>
    <g fill="#e5e7eb"><rect x="96" y="52" width="40" height="5" rx="2.5"/><rect x="96" y="60" width="26" height="4" rx="2"/>
    <rect x="96" y="74" width="44" height="5" rx="2.5"/><rect x="96" y="82" width="22" height="4" rx="2"/>
    <rect x="96" y="96" width="36" height="5" rx="2.5"/><rect x="96" y="104" width="28" height="4" rx="2"/></g>
    <circle cx="160" cy="44" r="20" fill="#fbbf24"/><path d="M160 34v20M150 44h20" stroke="#fff" stroke-width="5" stroke-linecap="round"/>
    <circle cx="44" cy="40" r="5" fill="${W}" fill-opacity=".4"/><circle cx="184" cy="104" r="7" fill="${W}" fill-opacity=".25"/></svg>`,
  // stacked documents with an upload arrow
  docs: `<svg viewBox="0 0 220 150" aria-hidden="true">
    <ellipse cx="110" cy="138" rx="80" ry="8" fill="${W}" fill-opacity=".12"/>
    <rect x="58" y="34" width="70" height="92" rx="8" fill="${W}" fill-opacity=".3" transform="rotate(-10 93 80)"/>
    <rect x="76" y="24" width="74" height="98" rx="8" fill="${W}"/>
    <path d="M132 24h10l8 8v10h-18z" fill="#f3f4f6"/>
    <g fill="#e5e7eb"><rect x="86" y="40" width="38" height="5" rx="2.5"/><rect x="86" y="52" width="52" height="4" rx="2"/>
    <rect x="86" y="62" width="48" height="4" rx="2"/><rect x="86" y="72" width="52" height="4" rx="2"/><rect x="86" y="82" width="30" height="4" rx="2"/></g>
    <rect x="86" y="96" width="26" height="12" rx="6" fill="#d1fae5"/><circle cx="93" cy="102" r="3" fill="#16a34a"/>
    <circle cx="160" cy="98" r="24" fill="#16a34a"/><path d="M150 98l7 7 13-14" stroke="#fff" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="52" cy="34" r="16" fill="${W}" fill-opacity=".22"/><path d="M52 42V27m-6 6l6-6 6 6" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="186" cy="40" r="6" fill="${W}" fill-opacity=".35"/></svg>`,
  // calendar with a booked date and a clock
  cal: `<svg viewBox="0 0 220 150" aria-hidden="true">
    <ellipse cx="110" cy="138" rx="80" ry="8" fill="${W}" fill-opacity=".12"/>
    <rect x="52" y="28" width="104" height="100" rx="12" fill="${W}"/>
    <path d="M52 40a12 12 0 0 1 12-12h80a12 12 0 0 1 12 12v12H52z" fill="#fca5a5"/>
    <g stroke="#fff" stroke-width="5" stroke-linecap="round"><path d="M76 20v16M132 20v16"/></g>
    <g fill="#e5e7eb">${[0, 1, 2, 3].map(r => [0, 1, 2, 3, 4].map(c => `<rect x="${62 + c * 18}" y="${62 + r * 15}" width="12" height="9" rx="2"/>`).join('')).join('')}</g>
    <rect x="96" y="75" width="16" height="13" rx="3" fill="#8b0000"/>
    <circle cx="162" cy="100" r="26" fill="#fbbf24"/><circle cx="162" cy="100" r="19" fill="#fff"/>
    <path d="M162 88v12l8 6" stroke="#1c1d2e" stroke-width="3.5" fill="none" stroke-linecap="round"/>
    <circle cx="40" cy="56" r="6" fill="${W}" fill-opacity=".35"/><circle cx="186" cy="44" r="9" fill="${W}" fill-opacity=".2"/></svg>`,
  // bell with an envelope
  bell: `<svg viewBox="0 0 220 150" aria-hidden="true">
    <ellipse cx="110" cy="138" rx="76" ry="8" fill="${W}" fill-opacity=".12"/>
    <path d="M110 22c-22 0-36 17-36 38v26l-10 14h92l-10-14V60c0-21-14-38-36-38z" fill="${W}"/>
    <path d="M98 108a12 12 0 0 0 24 0z" fill="${W}" fill-opacity=".8"/>
    <rect x="104" y="12" width="12" height="14" rx="6" fill="${W}"/>
    <circle cx="140" cy="36" r="13" fill="#fbbf24"/><text x="140" y="41" text-anchor="middle" font-size="14" font-weight="700" fill="#fff" font-family="Arial">1</text>
    <rect x="148" y="78" width="52" height="36" rx="6" fill="${W}" fill-opacity=".9"/><path d="M150 82l24 16 24-16" stroke="#fca5a5" stroke-width="3" fill="none"/>
    <path d="M44 56c-6 8-6 22 0 30M32 50c-10 13-10 29 0 42" stroke="#fff" stroke-opacity=".45" stroke-width="3" fill="none" stroke-linecap="round"/></svg>`,
  // ID card with an avatar
  id: `<svg viewBox="0 0 220 150" aria-hidden="true">
    <ellipse cx="110" cy="138" rx="80" ry="8" fill="${W}" fill-opacity=".12"/>
    <rect x="40" y="34" width="140" height="92" rx="12" fill="${W}"/>
    <path d="M40 46a12 12 0 0 1 12-12h116a12 12 0 0 1 12 12v8H40z" fill="#fca5a5"/>
    <circle cx="78" cy="88" r="20" fill="#fee2e2"/><circle cx="78" cy="82" r="8" fill="#8b0000"/><path d="M64 102a14 12 0 0 1 28 0z" fill="#8b0000"/>
    <g fill="#e5e7eb"><rect x="108" y="70" width="56" height="6" rx="3"/><rect x="108" y="82" width="40" height="5" rx="2.5"/><rect x="108" y="93" width="50" height="5" rx="2.5"/></g>
    <rect x="108" y="104" width="30" height="10" rx="5" fill="#d1fae5"/>
    <rect x="96" y="22" width="28" height="16" rx="5" fill="${W}" fill-opacity=".7"/>
    <circle cx="190" cy="40" r="8" fill="${W}" fill-opacity=".3"/><circle cx="30" cy="110" r="6" fill="${W}" fill-opacity=".3"/></svg>`,
  // shield with a check and ribbon (clearance)
  award: `<svg viewBox="0 0 220 150" aria-hidden="true">
    <ellipse cx="110" cy="138" rx="70" ry="8" fill="${W}" fill-opacity=".12"/>
    <path d="M96 100l-12 34 14-6 8 12 8-30zM124 100l12 34-14-6-8 12-8-30z" fill="#fbbf24"/>
    <path d="M110 14l44 16v34c0 28-19 46-44 56-25-10-44-28-44-56V30z" fill="${W}"/>
    <path d="M110 26l32 12v26c0 20-13 34-32 42-19-8-32-22-32-42V38z" fill="#16a34a"/>
    <path d="M95 66l10 10 20-22" stroke="#fff" stroke-width="7" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    <g fill="${W}" fill-opacity=".45"><circle cx="48" cy="44" r="4"/><circle cx="176" cy="36" r="5"/><circle cx="182" cy="96" r="3.5"/><circle cx="40" cy="96" r="6"/></g>
    <path d="M58 70h-12M52 64v12M172 66h-12M166 60v12" stroke="#fff" stroke-opacity=".6" stroke-width="3" stroke-linecap="round"/></svg>`,
  // clinic building
  clinic: `<svg viewBox="0 0 220 150" aria-hidden="true">
    <ellipse cx="110" cy="138" rx="86" ry="8" fill="${W}" fill-opacity=".12"/>
    <rect x="44" y="62" width="132" height="70" rx="6" fill="${W}" fill-opacity=".85"/>
    <rect x="78" y="34" width="64" height="98" rx="6" fill="${W}"/>
    <rect x="96" y="44" width="28" height="28" rx="6" fill="#8b0000"/><path d="M110 50v16M102 58h16" stroke="#fff" stroke-width="5" stroke-linecap="round"/>
    <rect x="98" y="106" width="24" height="26" rx="3" fill="#fca5a5"/>
    <g fill="#e5e7eb"><rect x="54" y="74" width="14" height="12" rx="2"/><rect x="54" y="96" width="14" height="12" rx="2"/>
    <rect x="152" y="74" width="14" height="12" rx="2"/><rect x="152" y="96" width="14" height="12" rx="2"/>
    <rect x="88" y="82" width="12" height="12" rx="2"/><rect x="120" y="82" width="12" height="12" rx="2"/></g>
    <circle cx="180" cy="40" r="14" fill="#fbbf24"/><circle cx="36" cy="44" r="6" fill="${W}" fill-opacity=".35"/>
    <path d="M24 132h172" stroke="#fff" stroke-opacity=".5" stroke-width="3" stroke-linecap="round"/></svg>`,
};

const greet = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };
const meter = (n, of, label) => `<div class="pb-meter"><div class="pb-track"><i class="w${Math.round((n / of) * 10)}"></i></div><span>${label}</span></div>`;
const cta = (v, ic, t) => `<button type="button" class="btn light" data-v="${v}">${icon(ic)}${t}</button>`;

// eslint-disable-next-line no-unused-vars
function bannerUI() {
  const el = $('#pbanner');
  if (!el) return;
  if (view === 'more') { el.hidden = true; return; }
  el.hidden = false;
  const s = submitted(), a = approved(), rev = count('Review'), rej = count('Rejected'), b = S.booking;
  const first = A ? A.first : 'there';
  const staffFirst = (SP.name || '').split(/[\s,]+/)[0] || 'Clinic team';
  const closed = S.slots.timesOff.length + S.slots.datesOff.length;
  const step = [!!S.note, s === 5, a === 5, !!b, !!S.cleared].filter(Boolean).length;
  // Cloud accounts: staff numbers cover every student, not just the one being reviewed.
  const many = CLOUD && S.admin;
  const allRev = many ? rosterWaiting() : rev, nBooked = many ? rosterBooked().length : (b ? 1 : 0);
  const nCleared = many ? ROSTER.filter(x => x.state.cleared).length : (S.cleared ? 1 : 0);
  const B = {
    dash: ['Student portal · ' + (A ? A.campus : 'LPU Cavite'), `${greet()}, ${first}!`,
      S.cleared ? 'You\'re cleared by the clinic. You\'re all set for enrollment.'
        : s < 5 ? `You've submitted ${s} of 5 documents. Let's get you cleared before enrollment day.`
          : a < 5 ? `All 5 documents are in. ${a} approved so far${rej ? `, ${rej} need${rej > 1 ? '' : 's'} a new upload` : ''}.`
            : b ? `Your clinic visit is on ${b.label} at ${b.time}.` : 'All documents approved. You can now book your clinic visit.',
      meter(step, 5, `${step} of 5 steps done`),
      S.cleared ? cta('clearance', 'award', 'View clearance') : s < 5 || rej ? cta('docs', 'upload', 'Upload documents') : a === 5 && !b ? cta('book', 'cal', 'Book your slot') : b ? cta('appt', 'qr', 'View my pass') : '', 'clip'],
    docs: ['Submit documents', 'Your health documents', 'Upload a clear photo or PDF of each one. Most are checked automatically within seconds.',
      meter(s, 5, `${s} of 5 uploaded · ${a} approved`), '', 'docs'],
    clearance: ['My clearance', 'Your clearance checklist', 'Finish every requirement and the clinic will mark you as cleared.',
      meter(step, 5, `${step} of 5 requirements done`), '', 'award'],
    book: ['Book slot', a === 5 ? 'Book your clinic visit' : 'Booking unlocks soon', a === 5 ? (b ? `You're booked for ${b.label}, ${b.time}. You can still change it.` : 'Pick a date and time that works for you. It only takes a minute.') : `Booking opens once all 5 documents are approved (${a} of 5 so far).`,
      '', a === 5 ? '' : cta('docs', 'upload', 'Go to documents'), 'cal'],
    appt: ['My appointment', b ? 'Your clinic visit' : 'No visit booked yet', b ? `${b.label} at ${b.time} · ${LOC()}. Show your pass at the clinic.` : 'Once your documents are approved, book a slot and your pass will show up here.',
      '', b ? '' : cta(a === 5 ? 'book' : 'docs', a === 5 ? 'cal' : 'upload', a === 5 ? 'Book a slot' : 'Upload documents'), 'cal'],
    notif: ['Notifications', 'Stay in the loop', 'Every result and booking update shows up here. Turn on email updates so you don\'t miss one.', '', '', 'bell'],
    profile: ['My profile', `Hi, ${first}`, 'Keep your details up to date so the clinic knows who to call and what to watch out for.', '', '', 'id'],
    sdash: ['Clinic staff portal · LPU Cavite', `${greet()}, ${staffFirst}!`,
      allRev ? `${allRev} document${allRev > 1 ? 's are' : ' is'} waiting for your review.` : 'No documents are waiting for review right now. Nice work!', '',
      allRev ? cta('admin', 'review', 'Open document review') : cta('appts', 'cal', 'View appointments'), 'clinic'],
    students: ['All students', 'Student records', many ? `${ROSTER.length} registered student${ROSTER.length === 1 ? '' : 's'}. Tap Review to open anyone's documents.` : 'See each student\'s documents, status and booked visit at a glance.', '', '', 'id'],
    admin: ['Document review', rev ? `${rev} waiting for you` : 'All caught up', 'Check the documents the automatic OCR check couldn\'t decide on, then approve or send them back.',
      meter(a, 5, `${a} of 5 documents approved for this student`), '', 'docs'],
    appts: ['Appointments', 'Clinic visits', nBooked ? `${nBooked} visit${nBooked > 1 ? 's' : ''} booked. Students show their pass and reference code at the clinic.` : 'No visits booked yet.', '', '', 'cal'],
    slots: ['Manage slots', 'Clinic schedule', closed ? `${closed} date${closed > 1 ? 's/times are' : '/time is'} closed. Tap any slot to open or close it.` : 'Every date and time is open. Close slots for holidays or busy days.', '', '', 'cal'],
    clearances: ['Clearances', 'Clearance records', many ? `${nCleared} of ${ROSTER.length} students cleared. Mark students as cleared after their visit; they get an email right away.` : S.cleared ? 'This student has been cleared.' : 'Mark students as cleared after their clinic visit. They get an email right away.', '', '', 'award'],
    settings: ['Settings', 'Clinic settings', `Clinic location: ${LOC()}.`, '', '', 'clinic'],
    sprofile: ['My profile', `Hi, ${staffFirst}`, `${SP.position} · LPU Cavite Clinic`, '', '', 'id'],
  }[view];
  if (!B) { el.hidden = true; return; }
  const [eyebrow, title, text, extra, button, art] = B;
  el.innerHTML = `<div class="pb-text"><span class="pb-eyebrow">${esc(eyebrow)}</span><h2>${esc(title)}</h2><p>${esc(text)}</p>${extra}${button ? `<div class="pb-act">${button}</div>` : ''}</div><div class="pb-art">${ILLO[art]}</div>`;
}
