// Holds the chosen files for this tab and hands them to sw.js as the page asks.
// Nothing is uploaded or copied, so there is no size limit.
const APPS = ['https://mistyero.github.io', 'http://localhost:3000', 'http://127.0.0.1:3000'];
const id = new URLSearchParams(location.search).get('id');
const app = window.opener;
let files = null;

const status = message => { document.getElementById('status').textContent = message; };

navigator.serviceWorker.addEventListener('message', event => {
  if (event.data?.type === 'file') event.ports[0].postMessage(files?.get(event.data.path) || null);
});
navigator.serviceWorker.startMessages();

// Only Mystro Chat may hand this page something to run
window.addEventListener('message', event => {
  if (files || event.source !== app || !APPS.includes(event.origin) || event.data?.type !== 'viewer-files') return;
  files = new Map(event.data.files);
  window.opener = null; // the uploaded page must not be able to steer the chat tab
  const frame = document.createElement('iframe');
  frame.allow = 'fullscreen; autoplay; gamepad';
  frame.allowFullscreen = true;
  frame.src = `local/${id}/index.html`;
  frame.addEventListener('load', () => {
    document.title = frame.contentDocument?.title || 'Uploaded website';
    frame.focus();
  });
  document.body.replaceChildren(frame);
});

async function start() {
  if (!app) return status('To open this again, upload the file or folder from Mystro Chat.');
  try {
    await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
    for (const origin of APPS) app.postMessage({ type: 'viewer-ready' }, origin);
  } catch {
    status('This browser could not open uploaded websites (a private window can cause this).');
  }
}

start();
