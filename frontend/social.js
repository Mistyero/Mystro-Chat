// Mystro Chat: dates, replies, reactions, the right-click menu, group names and
// pictures, and the announcement composer. Loads after websites.js.

const QUICK_EMOJI = ['👍', '❤️', '😂', '😮', '😢', '🔥'];
const kindOf = message => message.groupId ? 'g' : 'm';
const chatKey = () => !selected ? '' : selected.type === 'user' ? `u:${selected.username}` : `g:${selected.id}`;

$('notice').addEventListener('click', () => { $('notice').hidden = true; });

// ---------- Replies ----------

let replying = null; // { id, chat }

function setReply(message) {
  replying = message ? { id: message.id, chat: chatKey() } : null;
  $('reply-bar').hidden = !message;
  if (!message) return;
  $('reply-label').textContent = `Replying to ${displayName(message.from)}`;
  $('message-input').focus();
}

// The extra field for the next message sent, if a reply is being written
function takeReply() {
  const fields = replying?.chat === chatKey() ? { replyTo: replying.id } : {};
  setReply(null);
  return fields;
}

$('reply-cancel').addEventListener('click', () => setReply(null));

function replyLine(reply) {
  const line = el('button', 'reply-line');
  line.type = 'button';
  const text = GIF_LINK.test(reply.text) ? 'GIF' : reply.text;
  line.append(el('strong', '', displayName(reply.from)), el('span', '', text));
  line.addEventListener('click', () => {
    const original = $('messages').querySelector(`[data-message-id="${reply.id}"]`);
    if (!original) return;
    original.scrollIntoView({ block: 'center', behavior: 'smooth' });
    original.classList.add('flash');
    setTimeout(() => original.classList.remove('flash'), 1500);
  });
  return line;
}

// ---------- Reactions ----------

const reactionCache = new Map(); // "m12" -> [{ emoji, users }]
const wanted = { m: new Set(), g: new Set() };
let wantTimer = null;

function wantReactions(kind, id) {
  wanted[kind].add(id);
  clearTimeout(wantTimer);
  wantTimer = setTimeout(() => {
    for (const type of ['m', 'g']) {
      const ids = [...wanted[type]];
      wanted[type].clear();
      for (let at = 0; at < ids.length; at += 500) {
        signal({ type: 'reactions', kind: type, ids: ids.slice(at, at + 500) });
      }
    }
  }, 200);
}

function react(message, emoji) {
  const mine = reactionCache.get(kindOf(message) + message.id)
    ?.some(item => item.emoji === emoji && item.users.includes(username));
  if (socket?.readyState !== WebSocket.OPEN) return notify('Not connected. Please wait for reconnection.', true);
  signal({ type: 'react', kind: kindOf(message), id: message.id, emoji, on: !mine });
}

function paintReactions(wrapper) {
  const message = wrapper.chat;
  const items = reactionCache.get(kindOf(message) + message.id) || [];
  const row = wrapper.querySelector('.reactions');
  row.hidden = !items.length;
  row.replaceChildren(...items.map(({ emoji, users: names }) => {
    const pill = el('button', 'reaction', `${emoji} ${names.length}`);
    pill.type = 'button';
    pill.classList.toggle('mine', names.includes(username));
    pill.title = names.map(displayName).join(', ');
    pill.addEventListener('click', () => react(message, emoji));
    return pill;
  }));
}

// ---------- Messages: date lines, time under the bubble, replies and reactions ----------

const renderBeforeSocial = renderMessage;
renderMessage = function (message) {
  const box = $('messages');
  const last = box.lastElementChild;
  renderBeforeSocial(message);
  const wrapper = box.lastElementChild;
  if (!wrapper || wrapper === last) return;

  const date = new Date(message.sentAt);
  wrapper.dataset.day = date.toDateString();
  if (last?.dataset.day !== wrapper.dataset.day) {
    wrapper.before(el('div', 'day-line', date.toLocaleDateString([], {
      weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
    })));
  }

  wrapper.chat = message;
  wrapper.classList.toggle('p2p', !!message.attachment?.p2p);
  if (message.replyTo) wrapper.prepend(replyLine(message.replyTo));
  const reactions = el('div', 'reactions');
  reactions.hidden = true;
  wrapper.append(reactions, wrapper.querySelector('.message-time'));

  if (message.id) {
    paintReactions(wrapper);
    wantReactions(kindOf(message), message.id);
  }
  box.scrollTop = box.scrollHeight;
};

const eventBeforeSocial = handleChatEvent;
handleChatEvent = async function (data) {
  if (data.type === 'reactions') {
    for (const item of data.items) {
      reactionCache.set(item.kind + item.id, item.reactions);
      const wrapper = $('messages').querySelector(`.message[data-message-id="${item.id}"]`);
      if (wrapper?.chat && kindOf(wrapper.chat) === item.kind) {
        const box = $('messages');
        const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
        paintReactions(wrapper);
        if (atBottom) box.scrollTop = box.scrollHeight;
      }
    }
    return;
  }
  await eventBeforeSocial(data);
  // After a reconnect, fetch anything missed
  if (data.type === 'ready') {
    for (const wrapper of $('messages').querySelectorAll('.message')) {
      if (wrapper.chat?.id) wantReactions(kindOf(wrapper.chat), wrapper.chat.id);
    }
  }
};

// ---------- Right-click menu ----------

function closeMenu() {
  $('message-menu').hidden = true;
}

function menuButton(label, action, className = 'menu-item') {
  const button = el('button', className, label);
  button.type = 'button';
  button.addEventListener('click', event => {
    event.stopPropagation();
    action();
  });
  return button;
}

function openMenu(message, x, y) {
  const menu = $('message-menu');
  const items = [];
  const place = () => {
    menu.style.left = `${Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8))}px`;
  };

  if (message.id) {
    const pick = emoji => () => { closeMenu(); react(message, emoji); };
    const quick = el('div', 'menu-emoji');
    const all = el('div', 'menu-emoji all');
    all.hidden = true;
    all.append(...EMOJI.map(emoji => menuButton(emoji, pick(emoji), '')));
    quick.append(
      ...QUICK_EMOJI.map(emoji => menuButton(emoji, pick(emoji), '')),
      menuButton('+', () => { all.hidden = !all.hidden; place(); }, ''));
    items.push(quick, all, menuButton('Reply', () => { closeMenu(); setReply(message); }));
  }

  const text = message.text || message.attachment?.name || '';
  items.push(menuButton('Copy', () => {
    closeMenu();
    navigator.clipboard.writeText(text).catch(() => notify('Could not copy.', true));
  }));

  menu.replaceChildren(...items);
  menu.hidden = false;
  place();
}

// The site handles right-click. Text boxes keep the browser's menu, for paste.
document.addEventListener('contextmenu', event => {
  if (event.target.closest('input:not([type="file"]), textarea')) return closeMenu();
  event.preventDefault();
  closeMenu();
  const wrapper = event.target.closest('#messages .message');
  if (wrapper?.chat) openMenu(wrapper.chat, event.clientX, event.clientY);
});
document.addEventListener('click', event => {
  if (!$('message-menu').contains(event.target)) closeMenu();
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  closeMenu();
  setReply(null);
});
$('messages').addEventListener('wheel', closeMenu, { passive: true });

// ---------- Group names and pictures ----------

const currentGroup = () => selected?.type === 'group' && selected.id
  ? groups.find(group => group.id === selected.id) : null;

const headerBeforeNames = updateHeader;
updateHeader = function () {
  headerBeforeNames();
  const group = currentGroup();
  if (group?.name) $('conversation-name').textContent = group.name;
  $('edit-group').hidden = !group;
  if (!group) $('edit-box').hidden = true;
};

const rowBeforeIcons = contactRow;
contactRow = function (item) {
  const row = rowBeforeIcons(item);
  const icon = item.target.startsWith('g:') && groups.find(group => `g:${group.id}` === item.target)?.icon;
  if (icon) {
    const image = el('img', 'avatar-image');
    image.src = icon;
    image.alt = '';
    row.querySelector('.contact-avatar').replaceChildren(image);
  }
  return row;
};

$('edit-group').addEventListener('click', () => {
  $('add-box').hidden = true;
  $('edit-box').hidden = !$('edit-box').hidden;
  $('edit-name').value = currentGroup()?.name || '';
});
$('add-person').addEventListener('click', () => { $('edit-box').hidden = true; });
$('edit-close').addEventListener('click', () => { $('edit-box').hidden = true; });

const saveGroupName = () => {
  if (!selected?.id) return;
  run($('edit-save'), async () => {
    await api('/group/update', { groupId: selected.id, name: $('edit-name').value }, token);
    $('edit-box').hidden = true;
  });
};
$('edit-save').addEventListener('click', saveGroupName);
$('edit-name').addEventListener('keydown', event => {
  if (event.key === 'Enter') saveGroupName();
});

$('edit-picture').addEventListener('click', () => $('edit-file').click());
$('edit-file').addEventListener('change', () => {
  const file = $('edit-file').files[0];
  $('edit-file').value = '';
  const groupId = selected?.id;
  if (!file || !groupId) return;
  run($('edit-picture'), async () => {
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      throw new Error('That file is not a picture this browser can read.');
    }
    const canvas = el('canvas');
    canvas.width = canvas.height = 80;
    const side = Math.min(bitmap.width, bitmap.height);
    canvas.getContext('2d').drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2,
      side, side, 0, 0, 80, 80);
    await api('/group/update', { groupId, icon: canvas.toDataURL('image/webp', 0.85) }, token);
    notify('Group picture saved.');
  });
});

// ---------- Announcements: how they are shown ----------

function announcementContent(item) {
  const nodes = [];
  if (item.text) {
    const text = el('p', 'card-text');
    addLinkedText(text, item.text);
    nodes.push(text);
  }
  for (const url of item.gifs || []) {
    const image = el('img', 'chat-gif');
    image.src = url;
    image.alt = 'GIF';
    nodes.push(image);
  }
  nodes.push(...(item.attachments || []).map(attachmentView));
  return nodes;
}

// ---------- Announcements: writing one ----------

const draft = { gifs: [], files: [] };
let gifForAnnouncement = false;

function renderDraft() {
  const chip = (label, list, index) => {
    const button = el('button', 'plain', `${label} ✕`);
    button.type = 'button';
    button.title = 'Remove';
    button.addEventListener('click', () => {
      list.splice(index, 1);
      renderDraft();
    });
    return button;
  };
  $('announce-draft').replaceChildren(
    ...draft.gifs.map((url, index) => {
      const button = chip('', draft.gifs, index);
      const image = el('img');
      image.src = url;
      image.alt = 'GIF';
      button.prepend(image);
      return button;
    }),
    ...draft.files.map((file, index) => chip(file.name, draft.files, index)));
}

$('announce-emoji-panel').replaceChildren(...EMOJI.map(emoji => {
  const button = el('button', '', emoji);
  button.type = 'button';
  button.addEventListener('click', () => {
    const input = $('announce-text');
    if (input.value.length + emoji.length > input.maxLength) return;
    input.setRangeText(emoji, input.selectionStart, input.selectionEnd, 'end');
    input.focus();
    updateAnnounceCount();
  });
  return button;
}));
$('announce-emoji').addEventListener('click', () => {
  $('announce-emoji-panel').hidden = !$('announce-emoji-panel').hidden;
});

$('announce-attach').addEventListener('click', () => $('announce-files').click());
$('announce-files').addEventListener('change', () => {
  draft.files.push(...$('announce-files').files);
  draft.files.splice(10);
  $('announce-files').value = '';
  renderDraft();
});

// The chat's GIF picker is borrowed while writing an announcement
$('announce-gif').addEventListener('click', event => {
  event.stopPropagation();
  if (!$('gif-panel').hidden) return closeGifPanel();
  gifForAnnouncement = true;
  $('announce-draft').after($('gif-panel'));
  $('gif-panel').hidden = false;
  $('gif-search').focus();
  loadGifs();
});

const sendGifToChat = sendGif;
sendGif = function (url, slug) {
  if (!gifForAnnouncement) return sendGifToChat(url, slug);
  if (draft.gifs.length < 5) draft.gifs.push(url);
  reportGifShare(slug);
  closeGifPanel();
  renderDraft();
};

const closeGifBefore = closeGifPanel;
closeGifPanel = function () {
  closeGifBefore();
  gifForAnnouncement = false;
  $('message-form').prepend($('gif-panel'));
};

function clearDraft() {
  draft.gifs = [];
  draft.files = [];
  renderDraft();
  $('announce-emoji-panel').hidden = true;
}

$('announce-form').addEventListener('submit', event => {
  event.preventDefault();

  const form = event.target;
  const message = $('announce-text').value.trim();

  run(form, async () => {
    if (!message && !draft.gifs.length && !draft.files.length) {
      throw new Error('Write an announcement first.');
    }
    if (!confirm('Send this announcement to everyone?')) return;

    const attachments = draft.files.length
      ? await sendFiles(draft.files, { announcement: true }, token) : [];
    if (attachments.includes(null)) {
      throw new Error('A file did not send, so the announcement was not posted.');
    }
    await api('/announce', { text: message, gifs: draft.gifs, attachments }, token);

    form.reset();
    clearDraft();
    updateAnnounceCount();
    closeGifPanel();
    $('announce-panel').hidden = true;
    if ($('notice').hidden) notify('Announcement sent.'); // keep any size warning
  });
});

// ---------- Changing conversation or account ----------

const selectBeforeSocial = selectConversation;
selectConversation = async function (target) {
  closeMenu();
  setReply(null);
  $('edit-box').hidden = true;
  await selectBeforeSocial(target);
};

const showBeforeSocial = show;
show = function (view) {
  showBeforeSocial(view);
  if (view === 'home') return;
  closeMenu();
  setReply(null);
  clearDraft();
  $('announce-text').value = '';
  $('edit-box').hidden = true;
  reactionCache.clear();
};

start();
