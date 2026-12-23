// Checks live messaging against the running server, then removes its test accounts
const WebSocket = require('ws');
const { db, createUser } = require('./db');

const stamp = Date.now() % 1e8;
const [alice, bob] = [`testa_${stamp}`, `testb_${stamp}`];
const password = 'abc123';
let failed = 0;

function check(label, pass) {
  if (!pass) failed++;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}`);
}

async function post(path, body, token) {
  const res = await fetch(`http://127.0.0.1:3000${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  });
  return res.json();
}

function connect(token) {
  const ws = new WebSocket('ws://127.0.0.1:3000/ws');
  const inbox = [];
  ws.on('message', raw => inbox.push(JSON.parse(raw)));
  ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token })));
  ws.on('error', () => {});
  ws.closed = new Promise(resolve => ws.on('close', resolve));
  ws.say = data => ws.send(JSON.stringify(data));
  // Waits up to 2 seconds for a message of this type
  ws.next = async type => {
    for (let i = 0; i < 100; i++) {
      const at = inbox.findIndex(m => m.type === type);
      if (at >= 0) return inbox.splice(at, 1)[0];
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    return {};
  };
  return ws;
}

async function main() {
  for (const username of [alice, bob]) {
    await createUser({ username, name: 'Test', email: 'test@example.com', password, status: 'active' });
  }
  const a = (await post('/login', { username: alice, password })).token;
  const b = (await post('/login', { username: bob, password })).token;

  check('bad token refused', await connect('wrong').closed === 4001);
  const first = connect(a);
  check('sign in over WebSocket', (await first.next('ready')).username === alice);

  first.say({ type: 'message', to: bob, text: 'sent while offline', clientId: 1 });
  const echo = await first.next('message');
  check('sender gets confirmation', echo.clientId === 1 && echo.id > 0);

  const second = connect(b);
  await second.next('ready');
  second.say({ type: 'sync', after: 0 });
  check('offline message delivered on sync', (await second.next('sync')).messages?.[0]?.text === 'sent while offline');

  first.say({ type: 'message', to: bob, text: 'live hello' });
  check('live message delivered', (await second.next('message')).text === 'live hello');

  second.say({ type: 'users' });
  const list = (await second.next('users')).users || [];
  check('user list shows who is online', list.find(u => u.username === alice)?.online === true);

  second.say({ type: 'message', to: 'nobody_here', text: 'x' });
  check('unknown user refused', (await second.next('error')).error === 'No such user.');

  await post('/logout', {}, a);
  check('logout closes the connection', await first.closed === 4001);
  let notice;
  do { notice = await second.next('presence'); } while (notice.type && notice.username !== alice);
  check('others see them go offline', notice.online === false);
  second.close();

  console.log(failed ? `${failed} check(s) FAILED.` : 'All checks passed.');
  process.exitCode = failed ? 1 : 0;
}

main()
  .catch(err => { console.error('Is the server running?', err.message); process.exitCode = 1; })
  .finally(() => {
    db.prepare('DELETE FROM users WHERE username IN (?, ?)').run(alice, bob);
    db.close();
  });
