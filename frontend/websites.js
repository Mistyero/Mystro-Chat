// Mystro Chat: the Websites tab and "Upload your own HTML". Loads after gifs.js.

// Websites and uploads must open on a different address from the chat, so their
// scripts can never read the sign-in token or saved messages.
const SITES = API
  || (location.hostname === 'localhost' && `http://127.0.0.1:${location.port}`)
  || (location.hostname === '127.0.0.1' && `http://localhost:${location.port}`)
  || SERVER;

let websiteNames = [];
const uploads = new Map(); // viewer tab -> files waiting for it

function renderWebsites() {
  const search = $('website-search').value.trim().toLowerCase();
  const rows = websiteNames
    .filter(name => name.toLowerCase().includes(search))
    .map(name => {
      const row = el('button', 'website-row', name);
      row.type = 'button';
      row.addEventListener('click', () => openWebsite(name));
      return row;
    });
  $('website-list').replaceChildren(...(rows.length ? rows
    : [el('p', 'muted', search ? 'No matches.' : 'No websites yet.')]));
}

async function loadWebsites() {
  try {
    websiteNames = (await api('/websites', null, token)).websites;
    renderWebsites();
  } catch (err) {
    notify(err.message, true);
  }
}

async function openWebsite(name) {
  const tab = window.open('', '_blank'); // opened now, or the browser blocks it
  if (!tab) return notify('Allow pop-ups for this site to open websites.', true);
  tab.opener = null;
  try {
    const { url } = await api('/websites/open', { name }, token);
    tab.location = SITES + url;
  } catch (err) {
    tab.close();
    notify(err.message, true);
  }
}

$('tab-websites').addEventListener('click', () => {
  closeProfileMenu();
  setBellMenu(false);
  $('announce-panel').hidden = true;
  $('page').hidden = true;
  $('chat-layout').hidden = true;
  setPageTab('websites');
  loadWebsites();
});
$('website-search').addEventListener('input', renderWebsites);

// ---------- Upload your own HTML: stays in the browser, nothing is sent ----------

let chosen = null; // { name, files: [[path, File]] }

function choose(input, folder) {
  const list = [...input.files];
  input.value = '';
  $('upload-choices').hidden = true;
  if (!list.length) return;

  const files = folder
    ? list.map(file => [file.webkitRelativePath.split('/').slice(1).join('/'), file])
    : [['index.html', list[0]]];
  if (!files.some(([path]) => path === 'index.html')) {
    return notify('That folder needs an index.html file directly inside it.', true);
  }
  chosen = { name: folder ? list[0].webkitRelativePath.split('/')[0] : list[0].name, files };
  // A second click is needed: browsers block new tabs after a slow file picker
  $('upload-open').textContent = `Open ${chosen.name} in a new tab`;
  $('upload-open').hidden = false;
}

$('upload-button').addEventListener('click', () => {
  $('upload-choices').hidden = !$('upload-choices').hidden;
});
$('upload-file').addEventListener('click', () => $('upload-file-input').click());
$('upload-folder').addEventListener('click', () => $('upload-folder-input').click());
$('upload-file-input').addEventListener('change', event => choose(event.target, false));
$('upload-folder-input').addEventListener('change', event => choose(event.target, true));

$('upload-open').addEventListener('click', () => {
  const tab = window.open(`${SITES}/viewer/open.html?id=${crypto.randomUUID()}`, '_blank');
  if (!tab) return notify('Allow pop-ups for this site to open websites.', true);
  uploads.set(tab, chosen.files);
});

// The new tab says when it is ready, and gets the files handed to it
window.addEventListener('message', event => {
  if (event.origin !== SITES || event.data?.type !== 'viewer-ready') return;
  const files = uploads.get(event.source);
  if (!files) return;
  uploads.delete(event.source);
  event.source.postMessage({ type: 'viewer-files', files }, SITES);
});

const showBeforeSites = show;
show = function (view) {
  showBeforeSites(view);
  if (view === 'home') return;
  setPageTab('chat');
  websiteNames = [];
  chosen = null;
  uploads.clear();
  $('website-search').value = '';
  $('website-list').replaceChildren();
  $('upload-open').hidden = true;
  $('upload-choices').hidden = true;
};
