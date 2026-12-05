// Local development server: serves the PWA and runs the /api functions the same way Vercel does.
// Usage: npm run dev   (then open http://localhost:3000)
// Reads secrets from .env in the project root. Applies the same security headers as vercel.json.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 3000;

// Minimal .env loader (no dependencies).
const envFile = path.join(root, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env) && m[2] !== '') process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const vercel = JSON.parse(readFileSync(path.join(root, 'vercel.json'), 'utf8'));
// Tests can point the app at a fake Auth0 on http://127.0.0.1 (DEV_CSP_CONNECT), which the real CSP would block.
const extraConnect = process.env.DEV_CSP_CONNECT || '';
const headerRules = vercel.headers.map(r => ({
  re: new RegExp('^' + r.source.replace(/\./g, '\\.') + '$'),
  headers: r.headers.map(h => (extraConnect && h.key === 'Content-Security-Policy'
    ? { ...h, value: h.value.replace("connect-src 'self'", "connect-src 'self' " + extraConnect).replace('; upgrade-insecure-requests', '') } : h)),
}));

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.json': 'application/json', '.svg': 'image/svg+xml',
};
const PUBLIC = new Set(['/index.html', '/app.js', '/banner.js', '/cloud.js', '/vendor/auth0-spa-js.production.js', '/styles.css', '/sw.js', '/manifest.webmanifest']);

function applyHeaders(pathname, res) {
  for (const rule of headerRules) if (rule.re.test(pathname)) for (const h of rule.headers) res.setHeader(h.key, h.value);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  applyHeaders(url.pathname, res);

  // API routes -> api/<name>.js
  const api = url.pathname.match(/^\/api\/([a-z]+)$/);
  if (api) {
    const file = path.join(root, 'api', api[1] + '.js');
    if (!existsSync(file)) { res.statusCode = 404; return res.end('{"error":"NOT_FOUND"}'); }
    if (req.headers['content-type']?.includes('application/json')) {
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size > 4_500_000) { res.statusCode = 413; return res.end('{"error":"TOO_LARGE","message":"File is too large. The limit is 1 MB."}'); } chunks.push(c); }
      try { req.body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; }
      catch { res.statusCode = 400; return res.end('{"error":"BAD_JSON","message":"Invalid request."}'); }
    }
    const mod = await import(pathToFileURL(file).href);
    try { return await mod.default(req, res); }
    catch (e) { console.error(e); res.statusCode = 500; return res.end('{"error":"SERVER"}'); }
  }

  // Static files (only the app's own files and icons are served)
  let p = url.pathname === '/' ? '/index.html' : url.pathname;
  if (!PUBLIC.has(p) && !/^\/icons\/[a-z0-9-]+\.png$/.test(p)) { res.statusCode = 404; return res.end('Not found'); }
  try {
    const full = path.join(root, p);
    await stat(full);
    res.setHeader('Content-Type', TYPES[path.extname(full)] || 'application/octet-stream');
    let data = await readFile(full);
    if (extraConnect && p === '/index.html') data = data.toString('utf8').replace("connect-src 'self'", "connect-src 'self' " + extraConnect); // the <meta> CSP too
    res.end(data);
  } catch { res.statusCode = 404; res.end('Not found'); }
});

server.listen(PORT, () => console.log(`MediPass dev server: http://localhost:${PORT}`));
