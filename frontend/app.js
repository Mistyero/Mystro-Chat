// Mystro Chat: sign in, create account, sign out
const API = ''; // same address as the page for now; changes at internet deployment
const TOKEN_KEY = 'mystro.token';

const $ = id => document.getElementById(id);

function notify(message, isError = false) {
  $('notice').textContent = message;
  $('notice').classList.toggle('error', isError);
  $('notice').hidden = !message;
}

function show(view) {
  for (const id of ['login', 'signup', 'home']) $(id).hidden = id !== view;
  $('retry').hidden = true;
}

async function api(path, body, token) {
  let res, data;
  try {
    res = await fetch(API + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(body && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      body: body && JSON.stringify(body),
    });
    data = await res.json();
  } catch {
    throw Object.assign(new Error('Cannot reach the server. Try again in a moment.'), { status: 0 });
  }
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong.'), { status: res.status });
  return data;
}

function signedIn(username) {
  $('who').textContent = username;
  notify('');
  show('home');
}

// Runs a form or button action once at a time and shows any error
async function run(element, action) {
  const buttons = element.matches('button') ? [element] : element.querySelectorAll('button');
  buttons.forEach(b => { b.disabled = true; });
  notify('');
  try {
    await action();
  } catch (err) {
    notify(err.message, true);
  } finally {
    buttons.forEach(b => { b.disabled = false; });
  }
}

$('login').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.target;
  run(form, async () => {
    const { username, password } = Object.fromEntries(new FormData(form));
    const data = await api('/login', { username, password });
    localStorage.setItem(TOKEN_KEY, data.token);
    form.reset();
    signedIn(data.username);
  });
});

$('signup').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.target;
  run(form, async () => {
    const { repeat, ...account } = Object.fromEntries(new FormData(form));
    if (account.password !== repeat) throw new Error('The passwords do not match.');
    const { status } = await api('/signup', account);
    form.reset();
    show('login');
    $('login').elements.username.value = account.username.trim();
    notify(status === 'active'
      ? 'Account created. You can sign in now.'
      : 'Account created. You can sign in once the owner approves it.');
  });
});

$('logout').addEventListener('click', event => run(event.target, async () => {
  try {
    await api('/logout', {}, localStorage.getItem(TOKEN_KEY));
  } catch (err) {
    if (err.status !== 401) throw err; // 401: the session had already ended
  }
  localStorage.removeItem(TOKEN_KEY);
  show('login');
}));

document.querySelectorAll('[data-show]').forEach(button => button.addEventListener('click', () => {
  notify('');
  show(button.dataset.show);
}));

// On page load: stay signed in if the saved token still works
async function start() {
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) return show('login');
  try {
    signedIn((await api('/me', null, token)).username);
  } catch (err) {
    if (err.status === 401) {
      localStorage.removeItem(TOKEN_KEY);
      return show('login');
    }
    notify(err.message, true); // keep the token; the server may just be restarting
    $('retry').hidden = false;
  }
}

$('retry').addEventListener('click', () => { $('retry').hidden = true; notify(''); start(); });
start();
