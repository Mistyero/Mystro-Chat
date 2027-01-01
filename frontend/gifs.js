// Mystro Chat: GIFs from KLIPY. Loads after attachments.js.
// KLIPY's rules: the browser talks to KLIPY directly (nothing goes through our
// server), nothing is cached, results are shown in the order sent, and media
// links are used exactly as given.

const KLIPY_API = 'https://api.klipy.com/api/v1';
const GIF_LINK = /^https:\/\/([\w-]+\.)*klipy\.com\/\S+$/;

let klipyKey = null;
let gifRequest = 0;
let gifQuery = '';

// A random ID per account on this device. It never contains the person's name.
function gifCustomerId() {
  const slot = `mystro.klipy.${username}`;
  let id = localStorage.getItem(slot);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(slot, id);
  }
  return id;
}

async function getKlipyKey() {
  if (!klipyKey) klipyKey = (await api('/gif-key', null, token)).key;
  return klipyKey;
}

function gifStatus(message) {
  $('gif-results').replaceChildren(el('p', 'muted', message));
}

// The first available link, trying sizes and formats in the order given
function gifLink(item, sizes, formats) {
  const files = item.file || item.files || {};
  for (const size of sizes) {
    for (const format of formats) {
      const url = files[size]?.[format]?.url;
      if (url) return url;
    }
  }
  return null;
}

async function loadGifs(query = '') {
  const request = ++gifRequest;
  gifQuery = query;
  gifStatus('Loading...');

  try {
    const key = await getKlipyKey();
    const params = new URLSearchParams({
      page: 1,
      per_page: 50,
      customer_id: gifCustomerId(),
      content_filter: 'high',
      ...(query && { q: query }),
    });
    const response = await fetch(
      `${KLIPY_API}/${encodeURIComponent(key)}/gifs/${query ? 'search' : 'trending'}?${params}`,
      { cache: 'no-store' });

    if (response.status === 429) throw new Error('GIF limit reached. Try again later.');
    const body = await response.json();
    if (!response.ok || !body.result) throw new Error('KLIPY could not load GIFs.');
    if (request !== gifRequest) return; // a newer search replaced this one

    const tiles = body.data.data.map(item => {
      const preview = gifLink(item, ['sm', 'xs', 'md', 'hd'], ['webp', 'gif']);
      const full = gifLink(item, ['md', 'hd', 'sm', 'xs'], ['gif', 'webp']);
      if (!preview || !full) return null;

      const tile = el('button', 'gif-tile');
      tile.type = 'button';
      tile.title = item.title || 'GIF';
      const image = el('img');
      image.loading = 'lazy';
      image.alt = item.title || 'GIF';
      image.src = preview;
      tile.append(image);
      tile.addEventListener('click', () => sendGif(full, item.slug));
      return tile;
    }).filter(Boolean);

    if (!tiles.length) return gifStatus('No GIFs found.');
    $('gif-results').replaceChildren(...tiles);
    $('gif-results').scrollTop = 0;
  } catch (err) {
    if (request !== gifRequest) return;
    gifStatus(err instanceof TypeError ? 'Cannot reach KLIPY.' : err.message);
  }
}

function sendGif(url, slug) {
  if (!selected || $('message-input').disabled) return;
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    return notify('Not connected. Please wait for reconnection.', true);
  }

  const recipient = selected.type === 'user'
    ? { type: 'message', to: selected.username }
    : selected.id
      ? { type: 'group-message', groupId: selected.id }
      : { type: 'group-message', members: selected.members };

  socket.send(JSON.stringify({ ...recipient, ...takeReply(), text: url, clientId: crypto.randomUUID() }));
  reportGifShare(slug);
  closeGifPanel();
  $('message-input').focus();
}

// Tells KLIPY which GIF was used. Sending still works if this fails.
function reportGifShare(slug) {
  if (!slug || !klipyKey) return;
  fetch(`${KLIPY_API}/${encodeURIComponent(klipyKey)}/gifs/share/${encodeURIComponent(slug)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ customer_id: gifCustomerId(), q: gifQuery }),
  }).catch(() => {});
}

function closeGifPanel() {
  gifRequest++;
  $('gif-panel').hidden = true;
  $('gif-results').replaceChildren(); // nothing is kept
  $('gif-search').value = '';
}

$('gif-button').addEventListener('click', () => {
  if (!$('gif-panel').hidden) return closeGifPanel();
  if ($('message-input').disabled) return notify('Choose a conversation first.', true);
  $('gif-panel').hidden = false;
  $('gif-search').focus();
  loadGifs();
});

// Search only when Enter is pressed (and do not submit the message box)
$('gif-search').addEventListener('keydown', event => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  loadGifs($('gif-search').value.trim());
});

document.addEventListener('click', event => {
  if ($('gif-panel').hidden) return;
  if (!$('gif-panel').contains(event.target) && event.target !== $('gif-button')) closeGifPanel();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('gif-panel').hidden) closeGifPanel();
});

// ---------- GIFs in the conversation ----------

const renderBeforeGifs = renderMessage;
renderMessage = function (message) {
  const last = $('messages').lastElementChild;
  renderBeforeGifs(message);
  const wrapper = $('messages').lastElementChild;
  if (wrapper === last || !GIF_LINK.test(message.text || '')) return;

  const image = el('img', 'chat-gif');
  image.alt = 'GIF';
  image.addEventListener('load', () => {
    const box = $('messages');
    // Stay at the bottom unless the person has scrolled up to read
    if (box.scrollHeight - box.scrollTop - box.clientHeight <= image.offsetHeight + 60) {
      box.scrollTop = box.scrollHeight;
    }
  });
  image.src = message.text;
  wrapper.querySelector('.message-text').replaceWith(image);
};

// ---------- Close the picker when the conversation or account changes ----------

const selectBeforeGifs = selectConversation;
selectConversation = async function (target) {
  closeGifPanel();
  await selectBeforeGifs(target);
};

const showBeforeGifs = show;
show = function (view) {
  showBeforeGifs(view);
  if (view === 'home') return;
  closeGifPanel();
  klipyKey = null;
};

// start() is called at the end of social.js
