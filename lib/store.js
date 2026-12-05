// Reading and writing student records and clinic settings in Postgres.
import { query, tx } from './db.js';
import { cleanState, cleanSettings, addInbox } from './state.js';

const toStudent = r => r && ({ id: r.sub, profile: r.profile || null, state: cleanState(r.state), created: new Date(r.created_at).getTime() });

/** Get a student's record, creating an empty one on first sign-in. */
export async function getOrCreateStudent(sub) {
  const r = await query(
    `INSERT INTO students (sub) VALUES ($1) ON CONFLICT (sub) DO UPDATE SET sub = EXCLUDED.sub
     RETURNING sub, profile, state, created_at`, [sub]);
  return toStudent(r.rows[0]);
}

export async function getStudent(sub) {
  const r = await query('SELECT sub, profile, state, created_at FROM students WHERE sub = $1', [sub]);
  return toStudent(r.rows[0]);
}

/**
 * Change a student's state safely (row is locked so two requests can't overwrite each other).
 * fn(state, profile) edits the state in place and may return an error string to cancel.
 */
export async function updateState(sub, fn) {
  return tx(async c => {
    const r = await c.query('SELECT sub, profile, state, created_at FROM students WHERE sub = $1 FOR UPDATE', [sub]);
    if (!r.rows[0]) return { error: 'NOT_FOUND' };
    const st = toStudent(r.rows[0]);
    const err = await fn(st.state, st.profile);
    if (err) return { error: err, student: st };
    await c.query('UPDATE students SET state = $2, updated_at = now() WHERE sub = $1', [sub, JSON.stringify(st.state)]);
    return { student: st };
  });
}

/** Save the profile. Returns { student } or { error: 'TAKEN' } if the student number is already used. */
export async function saveProfile(sub, profile) {
  try {
    return await tx(async c => {
      const r = await c.query('SELECT sub, profile, state, created_at FROM students WHERE sub = $1 FOR UPDATE', [sub]);
      if (!r.rows[0]) return { error: 'NOT_FOUND' };
      const st = toStudent(r.rows[0]);
      const isNew = !st.profile;
      if (isNew) addInbox(st.state, `Welcome to MediPass, ${profile.first}! Start by uploading your 5 clinic documents.`, 'ok');
      await c.query('UPDATE students SET profile = $2, student_no = $3, email = $4, state = $5, updated_at = now() WHERE sub = $1',
        [sub, JSON.stringify(profile), profile.no, profile.email, JSON.stringify(st.state)]);
      return { student: { ...st, profile }, isNew };
    });
  } catch (e) {
    if (e.code === '23505') return { error: 'TAKEN' };
    throw e;
  }
}

export async function deleteStudent(sub) {
  await query('DELETE FROM students WHERE sub = $1', [sub]);
}

/** All students who finished their profile (for clinic staff). */
export async function listStudents() {
  const r = await query('SELECT sub, profile, state, created_at FROM students WHERE profile IS NOT NULL ORDER BY created_at ASC LIMIT 500');
  return r.rows.map(toStudent);
}

export async function getSettings() {
  const r = await query('SELECT data FROM settings WHERE id = 1');
  return cleanSettings(r.rows[0]?.data);
}

export async function saveSettings(data) {
  const clean = cleanSettings(data);
  await query('UPDATE settings SET data = $1 WHERE id = 1', [JSON.stringify(clean)]);
  return clean;
}
