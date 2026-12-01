// Local stand-in for Supabase Auth + the `records` table, for testing sync without a real project.
// Mirrors supabase/schema.sql: per-user rows, last-write-wins on client_updated, monotonic seq.
// Usage: node tools/mock-supabase.mjs [port]   → URL http://127.0.0.1:54321, any anon key of 20+ chars.
import http from 'node:http';
import { randomUUID } from 'node:crypto';

const PORT = +process.argv[2] || 54321;
const users = new Map();   // email → { id, password }
const tokens = new Map();  // access/refresh token → user id
const rows = new Map();    // `${userId}|${id}` → row
let seq = 0;

const send = (res, status, body) => {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'apikey, authorization, content-type, prefer',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(body === undefined ? '' : JSON.stringify(body));
};
const session = userId => {
  const access = randomUUID(), refresh = randomUUID();
  tokens.set(access, userId); tokens.set(refresh, userId);
  const email = [...users].find(([, u]) => u.id === userId)[0];
  return { access_token: access, refresh_token: refresh, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: userId, email } };
};

http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204);
  const url = new URL(req.url, 'http://x');
  let body = '';
  for await (const chunk of req) body += chunk;
  const json = body ? JSON.parse(body) : null;
  if (!req.headers.apikey) return send(res, 401, { message: 'No API key found in request' });

  if (url.pathname === '/auth/v1/signup') {
    if (users.has(json.email)) return send(res, 422, { msg: 'User already registered' });
    const id = randomUUID();
    users.set(json.email, { id, password: json.password });
    return send(res, 200, session(id));
  }
  if (url.pathname === '/auth/v1/token') {
    const g = url.searchParams.get('grant_type');
    if (g === 'password') {
      const u = users.get(json.email);
      if (!u || u.password !== json.password) return send(res, 400, { error_description: 'Invalid login credentials' });
      return send(res, 200, session(u.id));
    }
    const uidFromRefresh = tokens.get(json.refresh_token);
    if (!uidFromRefresh) return send(res, 400, { error_description: 'Invalid Refresh Token' });
    return send(res, 200, session(uidFromRefresh));
  }

  const userId = tokens.get((req.headers.authorization || '').replace('Bearer ', ''));
  if (!userId) return send(res, 401, { message: 'JWT expired' });
  if (url.pathname === '/auth/v1/logout') return send(res, 204);

  if (url.pathname === '/rest/v1/records' && req.method === 'GET') {
    let list = [...rows.values()].filter(r => r.user_id === userId);
    const gt = url.searchParams.get('seq'), idEq = url.searchParams.get('id');
    if (gt) list = list.filter(r => r.seq > +gt.replace('gt.', ''));
    if (idEq) list = list.filter(r => r.id === idEq.replace('eq.', ''));
    list.sort((a, b) => a.seq - b.seq);
    const limit = +url.searchParams.get('limit') || 1000;
    return send(res, 200, list.slice(0, limit).map(({ user_id, ...r }) => r));
  }
  if (url.pathname === '/rest/v1/records' && req.method === 'POST') {
    for (const r of json) {
      const key = `${userId}|${r.id}`, old = rows.get(key);
      if (old && r.client_updated < old.client_updated) continue; // last write wins
      rows.set(key, { ...r, user_id: userId, seq: ++seq });
    }
    return send(res, 201);
  }
  send(res, 404, { message: 'not found' });
}).listen(PORT, '127.0.0.1', () => console.log(`mock supabase on http://127.0.0.1:${PORT}`));
