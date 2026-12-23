// Checks signup and login against the running server, then removes its test account
const { db } = require('./db');

const BASE = 'http://127.0.0.1:3000';
const username = `test_${Date.now() % 1e8}`;
const password = 'abc123';
let failed = 0;

async function check(label, expected, path, body, token) {
  const res = await fetch(BASE + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(body && { 'Content-Type': 'application/json' }),
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    body: body && JSON.stringify(body),
  });
  const pass = res.status === expected;
  if (!pass) failed++;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label} (${res.status})`);
  return res.json();
}

async function main() {
  const account = { username, name: 'Test', email: 'test@example.com', password };
  await check('5-character password refused', 400, '/signup', { ...account, password: 'abc12' });
  await check('6-character signup accepted', 201, '/signup', account);
  await check('duplicate username refused', 409, '/signup', account);
  await check('wrong password refused', 401, '/login', { username, password: 'nope99' });
  await check('unapproved account blocked', 403, '/login', { username, password });
  db.prepare("UPDATE users SET status = 'active' WHERE username = ?").run(username);
  const { token } = await check('approved account signs in', 200, '/login', { username, password });
  await check('token works', 200, '/me', null, token);
  await check('sign out', 200, '/logout', {}, token);
  await check('old token refused', 401, '/me', null, token);
  for (let i = 0; i < 5; i++) await check('wrong guess', 401, '/login', { username, password: 'nope99' });
  await check('repeated guessing blocked', 429, '/login', { username, password: 'nope99' });
  console.log(failed ? `${failed} check(s) FAILED.` : 'All checks passed.');
  process.exitCode = failed ? 1 : 0;
}

main()
  .catch(err => { console.error('Is the server running?', err.message); process.exitCode = 1; })
  .finally(() => {
    db.prepare('DELETE FROM users WHERE username = ?').run(username);
    db.close();
  });
