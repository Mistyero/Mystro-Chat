// Checks that the running server hands out the pages and nothing else
let failed = 0;

async function check(path, expected, type) {
  const res = await fetch(`http://127.0.0.1:3000${path}`);
  const pass = res.status === expected && (!type || res.headers.get('content-type').startsWith(type));
  if (!pass) failed++;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${path} (${res.status})`);
}

async function main() {
  await check('/', 200, 'text/html');
  await check('/style.css', 200, 'text/css');
  await check('/app.js', 200, 'text/javascript');
  await check('/health', 200, 'application/json');
  await check('/server.js', 404);
  await check('/data/mystro.db', 404);
  console.log(failed ? `${failed} check(s) FAILED.` : 'All checks passed.');
  process.exitCode = failed ? 1 : 0;
}

main().catch(err => { console.error('Is the server running?', err.message); process.exitCode = 1; });
