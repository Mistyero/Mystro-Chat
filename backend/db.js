// Mystro Chat: database and password handling
const path = require('node:path');
const sqlite = require('node:sqlite');
const { createHash, scrypt, randomBytes, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');

const Database = sqlite.Database || sqlite.DatabaseSync;
const scryptAsync = promisify(scrypt);
const SCRYPT = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const MIN_PASSWORD = 6;

const db = new Database(path.join(__dirname, '..', 'data', 'mystro.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name          TEXT NOT NULL,
    email         TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    status        TEXT NOT NULL CHECK (status IN ('pending', 'active')),
    is_owner      INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS messages (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body         TEXT NOT NULL,
    sent_at      INTEGER NOT NULL
  ) STRICT;
`);

async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64, SCRYPT);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

async function checkPassword(password, stored) {
  const [salt, key] = stored.split(':').map(part => Buffer.from(part, 'hex'));
  return timingSafeEqual(key, await scryptAsync(password, salt, key.length, SCRYPT));
}

const hasOwner = () => !!db.prepare('SELECT 1 FROM users WHERE is_owner = 1').get();

async function createUser({ username, name, email, password, status = 'pending', isOwner = false }) {
  const hash = await hashPassword(password);
  db.prepare(`INSERT INTO users (username, name, email, password_hash, status, is_owner, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(username, name, email, hash, status, isOwner ? 1 : 0, Date.now());
}

async function verifyLogin(username, password) {
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || !(await checkPassword(password, user.password_hash))) return null;
  return { id: user.id, username: user.username, status: user.status, isOwner: !!user.is_owner };
}

const sha256 = text => createHash('sha256').update(text).digest('hex');

// The signed-in user behind a login token, or null
function findSession(tokenHash) {
  return db.prepare(`
    SELECT users.id, users.username, users.is_owner FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE token_hash = ? AND expires_at > ? AND status = 'active'`).get(tokenHash, Date.now()) || null;
}

module.exports = { db, MIN_PASSWORD, sha256, findSession, hasOwner, createUser, verifyLogin };
