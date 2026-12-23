// Run once on the server PC to create your own account
const readline = require('node:readline/promises');
const { Writable } = require('node:stream');
const { db, MIN_PASSWORD, hasOwner, createUser, verifyLogin } = require('./db');

let hidden = false;
const output = new Writable({
  write(chunk, encoding, done) {
    if (!hidden) process.stdout.write(chunk, encoding);
    done();
  },
});
const rl = readline.createInterface({ input: process.stdin, output, terminal: true });

async function askHidden(label) {
  process.stdout.write(label);
  hidden = true;
  const answer = await rl.question('');
  hidden = false;
  process.stdout.write('\n');
  return answer;
}

async function main() {
  if (hasOwner()) return console.log('An owner account already exists.');

  const username = (await rl.question('Username: ')).trim();
  const name = (await rl.question('Your name: ')).trim();
  const email = (await rl.question('Email: ')).trim();
  if (!username || !name || !email) return console.log('All fields are required. Run it again.');

  const password = await askHidden(`Password (${MIN_PASSWORD}+ characters, not shown): `);
  if (password.length < MIN_PASSWORD) return console.log('Password too short. Run it again.');
  if (password !== await askHidden('Repeat password: ')) return console.log('Passwords differ. Run it again.');

  await createUser({ username, name, email, password, status: 'active', isOwner: true });
  const ok = await verifyLogin(username, password);
  console.log(ok ? 'Owner account created and login check passed.' : 'Login check FAILED.');
}

main()
  .catch(err => { console.error(err.message); process.exitCode = 1; })
  .finally(() => { rl.close(); db.close(); });
