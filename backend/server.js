// Mystro Chat backend: signup, login and chat (this PC only)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { db, MIN_PASSWORD, sha256, findSession, createUser, verifyLogin } = require('./db');
const attachChat = require('./chat');

const HOST = '127.0.0.1'; // this PC only; Caddy will forward to it later
const PORT = 3000;
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;

// Optional data\config.json: { "instantSignupIps": ["your.public.ip"], "storeMessages": true }
let config = { instantSignupIps: [], storeMessages: true };
try {
  const file = path.join(__dirname, '..', 'data', 'config.json');
  Object.assign(config, JSON.parse(fs.readFileSync(file, 'utf8')));
} catch (err) {
  if (err.code !== 'ENOENT') throw err;
}

// Attempt limits, kept in memory (restarting the server clears them)
const hits = new Map();
function allow(key, max, windowMs) {
  const now = Date.now();
  let entry = hits.get(key);
  if (!entry || entry.reset <= now) hits.set(key, entry = { count: 0, reset: now + windowMs });
  return ++entry.count <= max;
}
setInterval(() => {
  for (const [key, entry] of hits) if (entry.reset <= Date.now()) hits.delete(key);
}, 10 * MINUTE).unref();

// Only Caddy (on this PC) can reach us, so the last forwarded address is the visitor
function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  return forwarded ? forwarded.split(',').pop().trim() : req.socket.remoteAddress;
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const fail = (status, message) => Object.assign(new Error(message), { status });

async function readJson(req) {
  if (!(req.headers['content-type'] || '').startsWith('application/json')) throw fail(415, 'Send JSON.');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    if ((size += chunk.length) > 4096) throw fail(413, 'Request too large.');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body && typeof body === 'object') return body;
  } catch {}
  throw fail(400, 'Invalid JSON.');
}

const text = value => (typeof value === 'string' ? value.trim() : '');

async function signup(req, res) {
  const body = await readJson(req);
  const username = text(body.username);
  const name = text(body.name);
  const email = text(body.email);
  const password = typeof body.password === 'string' ? body.password : '';

  if (!/^[A-Za-z0-9_.-]{3,24}$/.test(username)) throw fail(400, 'Username must be 3-24 letters, numbers, _ . or -');
  if (!name || name.length > 60) throw fail(400, 'Enter your name (up to 60 characters).');
  if (email.length > 120 || !/^\S+@\S+\.\S+$/.test(email)) throw fail(400, 'Enter a valid email.');
  if (password.length < MIN_PASSWORD || password.length > 200) {
    throw fail(400, `Password must be ${MIN_PASSWORD}-200 characters.`);
  }

  const ip = clientIp(req);
  const instant = config.instantSignupIps.includes(ip);
  if (!allow(`signup:${ip}`, instant ? 60 : 5, 60 * MINUTE)) throw fail(429, 'Too many signups. Try later.');
  if (!instant && db.prepare("SELECT COUNT(*) AS n FROM users WHERE status = 'pending'").get().n >= 50) {
    throw fail(429, 'Too many accounts are waiting for approval.');
  }

  const status = instant ? 'active' : 'pending';
  try {
    await createUser({ username, name, email, password, status });
  } catch (err) {
    if (/UNIQUE/.test(err.message)) throw fail(409, 'That username is taken.');
    throw err;
  }
  if (status === 'pending') chat.notifyOwners({ type: 'pending', username });
  send(res, 201, { ok: true, status });
}

async function login(req, res) {
  const body = await readJson(req);
  const username = text(body.username);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!username || !password || username.length > 24 || password.length > 200) {
    throw fail(401, 'Wrong username or password.');
  }

  const ip = clientIp(req);
  const who = username.toLowerCase();
  const pair = `login:${ip}:${who}`;
  // Counted before the slow password check so parallel guesses cannot slip through
  if (!allow(`ip:${ip}`, 50, 15 * MINUTE) || !allow(pair, 5, 15 * MINUTE) || !allow(`user:${who}`, 30, 60 * MINUTE)) {
    throw fail(429, 'Too many attempts. Wait and try again.');
  }

  const user = await verifyLogin(username, password);
  if (!user) throw fail(401, 'Wrong username or password.');
  hits.delete(pair);
  if (user.status !== 'active') throw fail(403, 'Your account is waiting for approval.');

  const token = randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .run(sha256(token), user.id, Date.now() + SESSION_MS);
  send(res, 200, { ok: true, token, username: user.username, isOwner: user.isOwner });
}

function session(req) {
  const match = /^Bearer (\S+)$/.exec(req.headers.authorization || '');
  const tokenHash = match && sha256(match[1]);
  const user = tokenHash && findSession(tokenHash);
  if (!user) throw fail(401, 'Not signed in.');
  return { tokenHash, username: user.username, isOwner: !!user.is_owner };
}

function requireOwner(req) {
  if (!session(req).isOwner) throw fail(403, 'Only the owner can do that.');
}

// Approve or reject one account that is still waiting
async function decide(req, res, sql) {
  requireOwner(req);
  const username = text((await readJson(req)).username);
  if (!db.prepare(sql).run(username).changes) throw fail(404, 'No pending account with that username.');
  send(res, 200, { ok: true });
}

const routes = {
  'GET /pending': (req, res) => {
    requireOwner(req);
    const accounts = db.prepare(`SELECT username, name, email, created_at AS createdAt
      FROM users WHERE status = 'pending' ORDER BY created_at`).all();
    send(res, 200, { ok: true, accounts });
  },
  'POST /approve': (req, res) => decide(req, res, "UPDATE users SET status = 'active' WHERE username = ? AND status = 'pending'"),
  'POST /reject': (req, res) => decide(req, res, "DELETE FROM users WHERE username = ? AND status = 'pending'"),
  'GET /health': (req, res) => send(res, 200, { ok: true, app: 'Mystro Chat' }),
  'POST /signup': signup,
  'POST /login': login,
  'GET /me': (req, res) => {
    const { username, isOwner } = session(req);
    send(res, 200, { ok: true, username, isOwner });
  },
  'POST /logout': (req, res) => {
    const { tokenHash } = session(req);
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    chat.disconnect(tokenHash);
    send(res, 200, { ok: true });
  },
};

// The only files the server will hand out, so no request can reach anything else
const PAGES = {
  '/': ['index.html', 'text/html'],
  '/index.html': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/app.js': ['app.js', 'text/javascript'],
};

async function sendPage(res, [file, type]) {
  const content = await fs.promises.readFile(path.join(__dirname, '..', 'frontend', file));
  res.writeHead(200, {
    'Content-Type': `${type}; charset=utf-8`,
    'Cache-Control': 'no-cache',
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(content);
}

const server = http.createServer(async (req, res) => {
  try {
    const page = req.method === 'GET' && PAGES[req.url.split('?')[0]];
    if (page) return await sendPage(res, page);
    const route = routes[`${req.method} ${req.url}`];
    if (!route) throw fail(404, 'Not found.');
    await route(req, res);
  } catch (err) {
    if (!err.status) console.error(err);
    send(res, err.status || 500, { ok: false, error: err.status ? err.message : 'Server error.' });
  }
});

const chat = attachChat(server, config);

server.on('error', err => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${PORT} is already in use.` : err);
  process.exit(1);
});

server.listen(PORT, HOST, () => console.log(`Listening on http://${HOST}:${PORT}`));
