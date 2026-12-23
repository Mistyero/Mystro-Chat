// Checks owner approval against the running server, then removes its test accounts
const { randomBytes } = require('node:crypto');
const WebSocket = require('ws');
const { db, createUser } = require('./db');

const stamp = Date.now() % 1e8;
const [boss, carol, dave] = ['testo', 'testc', 'testd'].map(p => `${p}_${stamp}`);
const password = randomBytes(12).toString('base64url');
const ip = `203.0.113.${stamp % 250 + 1}`; // a made-up address, so reruns are not rate limited
let failed = 0;

function check(label, pass) {
  if (!pass) failed++;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}`);
}

async function call(path, body, token) {
  const res = await fetch(`http://127.0.0.1:3000${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      'X-Forwarded-For': ip,
      ...(body && { 'Content-Type': 'application/json' }),
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    body: body && JSON.stringify(body),
  });
  return { ...(await res.json()), status: res.status };
}

const account = username => ({ username, name: 'Test', email: 'test@example.com', password });
const login = username => call('/login', { username, password });

async function main() {
  await createUser({ ...account(boss), status: 'active', isOwner: true });
  const { token } = await login(boss);

  const ws = new WebSocket('ws://127.0.0.1:3000/ws');
  const inbox = [];
  ws.on('message', raw => inbox.push(JSON.parse(raw)));
  ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token })));
  const wait = async match => {
    for (let i = 0; i < 100; i++) {
      if (inbox.some(match)) return true;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    return false;
  };
  await wait(m => m.type === 'ready');

  const signup = await call('/signup', account(carol));
  if (signup.status !== 201) throw new Error(`signup failed: ${signup.error}`);
  check('owner is told about a new signup', await wait(m => m.type === 'pending' && m.username === carol));
  await call('/signup', account(dave));
  check('new accounts cannot sign in yet', (await login(carol)).status === 403);

  const list = (await call('/pending', null, token)).accounts || [];
  check('owner sees waiting accounts', [carol, dave].every(u => list.some(a => a.username === u)));
  check('signed-out visitor refused', (await call('/pending')).status === 401);

  check('owner approves', (await call('/approve', { username: carol }, token)).status === 200);
  const member = await login(carol);
  check('approved account signs in', member.status === 200);
  check('regular user cannot see the list', (await call('/pending', null, member.token)).status === 403);
  check('regular user cannot approve', (await call('/approve', { username: dave }, member.token)).status === 403);

  check('owner rejects', (await call('/reject', { username: dave }, token)).status === 200);
  check('rejected account is gone', (await login(dave)).status === 401);
  check('active account cannot be rejected', (await call('/reject', { username: carol }, token)).status === 404);
  ws.close();

  console.log(failed ? `${failed} check(s) FAILED.` : 'All checks passed.');
  process.exitCode = failed ? 1 : 0;
}

main()
  .catch(err => { console.error('Is the server running?', err.message); process.exitCode = 1; })
  .finally(() => {
    db.prepare('DELETE FROM users WHERE username IN (?, ?, ?)').run(boss, carol, dave);
    db.close();
  });
