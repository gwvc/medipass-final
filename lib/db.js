// Postgres database (Neon on Vercel). Used only when DATABASE_URL is set ("cloud accounts" mode).
// Tables are created automatically the first time the API runs, so no manual SQL setup is needed.
import pg from 'pg';

let pool = null;
let ready = null;

export const dbUrl = () => process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
export const dbConfigured = () => Boolean(dbUrl());

function getPool() {
  if (!pool) {
    const url = dbUrl();
    const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url) || /host=\/|localhost/.test(url);
    pool = new pg.Pool({
      connectionString: url,
      // Neon requires TLS; a local test database does not.
      ssl: local ? false : { rejectUnauthorized: true },
      max: 3,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
    });
    pool.on('error', () => { /* idle client errors: the next query reconnects */ });
  }
  return pool;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS students (
  sub         text PRIMARY KEY,                      -- Auth0 user id, e.g. "auth0|abc" or "google-oauth2|123"
  student_no  text UNIQUE,                           -- one account per student number
  email       text,
  profile     jsonb,                                 -- name, course, medical overview, emergency contact
  state       jsonb NOT NULL DEFAULT '{}'::jsonb,    -- documents, booking, health note, email opt-in, notifications
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS settings (
  id    int PRIMARY KEY DEFAULT 1 CHECK (id = 1),     -- single row: clinic-wide settings
  data  jsonb NOT NULL DEFAULT '{}'::jsonb
);
INSERT INTO settings (id) VALUES (1) ON CONFLICT DO NOTHING;`;

/** Run a query (creates the tables on first use). */
export async function query(text, params) {
  const p = getPool();
  if (!ready) ready = p.query(SCHEMA).catch(e => { ready = null; throw e; });
  await ready;
  return p.query(text, params);
}

/** Run fn(client) inside a transaction. */
export async function tx(fn) {
  await query('SELECT 1');
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { c.release(); }
}

export async function _closeDb() { if (pool) { await pool.end(); pool = null; ready = null; } }
