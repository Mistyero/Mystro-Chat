
// ============================================
// MYSTRO CHAT - FRONTEND APPLICATION
// Authentication, WebSockets, messaging and cache
// ============================================

// The backend's address when the page comes from GitHub Pages.
// Opened on the server PC itself, the page talks to the server it came from.
const SERVER = 'https://mystro-chat.duckdns.org';
const API = location.hostname.endsWith('.github.io') ? SERVER : '';
const TOKEN_KEY = 'mystro.token';
const CACHE_NAME = 'mystro-messages';
const CACHE_VERSION = 2;

const $ = id => document.getElementById(id);

let token = null;
let username = null;
let isOwner = false;
let isStaff = false; // owner or admin
let socket = null;
let selected = null; // { type: 'user', username } or { type: 'group', id, members }
let users = [];
let groups = [];
let favorites = new Set();
const picked = new Set(); // people chosen for a new group

let reconnectTimer = null;
let reconnectDelay = 1000;
let intentionalClose = false;
let unreadCount = 0;
let lastTitle = 'Mystro Chat';

// ============================================
// NOTIFICATIONS AND PAGE NAVIGATION
// ============================================

let noticeTimer = null;

// Messages disappear after a few seconds unless they describe an ongoing problem
function notify(message, isError = false, sticky = false) {
  clearTimeout(noticeTimer);

  $('notice').textContent = message;
  $('notice').classList.toggle('error', isError);
  $('notice').hidden = !message;

  if (message && !sticky) {
    noticeTimer = setTimeout(() => {
      $('notice').hidden = true;
    }, 3000);
  }
}

function show(view) {
  for (const id of ['login', 'signup', 'home']) {
    $(id).hidden = id !== view;
  }

  $('retry').hidden = true;
}

function signedIn(name, owner = false) {
  username = name;
  isOwner = owner;

  $('who').textContent = name;
  $('profile-button').textContent = name.charAt(0).toUpperCase();
  $('open-announce').hidden = !isOwner;
  $('announce-panel').hidden = true;
  $('announce-form').reset();
  updateAnnounceCount();
  closeProfileMenu();
  setBellMenu(false);
  renderNotifications([], 0); // never show the previous account's list
  resetChat();

  notify('');
  show('home');
}

// ============================================
// HTTP API
// ============================================

async function api(path, body, authToken) {
  let res;
  let data;

  try {
    res = await fetch(API + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(body && { 'Content-Type': 'application/json' }),
        ...(authToken && {
          Authorization: `Bearer ${authToken}`
        })
      },
      body: body && JSON.stringify(body)
    });

    data = await res.json();
  } catch {
    throw Object.assign(
      new Error('Cannot reach the server. Try again in a moment.'),
      { status: 0 }
    );
  }

  if (!res.ok) {
    throw Object.assign(
      new Error(data.error || 'Something went wrong.'),
      { status: res.status }
    );
  }

  return data;
}

// ============================================
// BUTTON ACTION HANDLER
// ============================================

async function run(element, action) {
  const buttons = element.matches('button')
    ? [element]
    : element.querySelectorAll('button');

  buttons.forEach(button => {
    button.disabled = true;
  });

  notify('');

  try {
    await action();
  } catch (err) {
    notify(err.message, true, err.message.includes('Banned')); // stays on screen
  } finally {
    buttons.forEach(button => {
      button.disabled = false;
    });
  }
}

// ============================================
// SIGN IN
// ============================================

$('login').addEventListener('submit', event => {
  event.preventDefault();

  const form = event.target;

  run(form, async () => {
    const { username: enteredUsername, password } =
      Object.fromEntries(new FormData(form));

    const data = await api('/login', {
      username: enteredUsername,
      password
    });

    token = data.token;

    localStorage.setItem(TOKEN_KEY, token);

    form.reset();

    signedIn(data.username, data.isOwner);

    await connectChat();
  });
});

// ============================================
// CREATE ACCOUNT
// ============================================

$('signup').addEventListener('submit', event => {
  event.preventDefault();

  const form = event.target;

  run(form, async () => {
    const { repeat, ...account } =
      Object.fromEntries(new FormData(form));

    if (account.password !== repeat) {
      throw new Error('The passwords do not match.');
    }

    const { status } = await api('/signup', account);

    form.reset();
    show('login');

    $('login').elements.username.value =
      account.name.trim();

    notify(
      status === 'active'
        ? 'Account created. You can sign in now.'
        : 'Account created. You can sign in once the owner approves it.'
    );
  });
});

// ============================================
// SIGN OUT
// ============================================

$('logout').addEventListener('click', event => {
  run(event.target, async () => {
    intentionalClose = true;

    clearTimeout(reconnectTimer);

    if (socket) {
      socket.close();
      socket = null;
    }

    try {
      await api('/logout', {}, token);
    } catch (err) {
      if (err.status !== 401) throw err;
    }

    localStorage.removeItem(TOKEN_KEY);

    token = null;
    username = null;
    resetChat();

    document.title = lastTitle;
    unreadCount = 0;

    show('login');
  });
});

// ============================================
// PAGE SWITCHING
// ============================================

document.querySelectorAll('[data-show]').forEach(button => {
  button.addEventListener('click', () => {
    notify('');
    show(button.dataset.show);
  });
});

// ============================================
// PROFILE MENU
// ============================================

function setProfileMenu(open) {
  $('profile-dropdown').hidden = !open;
  $('profile-button').setAttribute('aria-expanded', String(open));
}

function closeProfileMenu() {
  setProfileMenu(false);
}

$('profile-button').addEventListener('click', () => {
  setProfileMenu($('profile-dropdown').hidden);
});

// Close when clicking anywhere else
document.addEventListener('click', event => {
  if (!$('profile-menu').contains(event.target)) {
    closeProfileMenu();
  }
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeProfileMenu();
});


// ============================================
// OWNER ANNOUNCEMENTS
// ============================================

function updateAnnounceCount() {
  $('announce-count').textContent = `${$('announce-text').value.length} / 500`;
}

$('open-announce').addEventListener('click', () => {
  closeProfileMenu();
  $('announce-panel').hidden = false;
  $('announce-text').focus();
});

$('close-announce').addEventListener('click', () => {
  $('announce-panel').hidden = true;
});

$('announce-text').addEventListener('input', updateAnnounceCount);

$('announce-form').addEventListener('submit', event => {
  event.preventDefault();

  const form = event.target;
  const message = $('announce-text').value.trim();

  run(form, async () => {
    if (!message) throw new Error('Write an announcement first.');

    // Announcements cannot be taken back, so ask first
    if (!confirm('Send this announcement to everyone?')) return;

    await api('/announce', { text: message }, token);

    form.reset();
    updateAnnounceCount();
    $('announce-panel').hidden = true;
    notify('Announcement sent.');
  });
});

// ============================================
// NOTIFICATION BELL
// ============================================

// Items that were unread when seen stay highlighted until the panel closes
const freshIds = new Set();
let notificationRequest = 0;

function setBellMenu(open) {
  $('bell-dropdown').hidden = !open;
  $('bell-button').setAttribute('aria-expanded', String(open));
  if (!open) freshIds.clear();
}

$('bell-button').addEventListener('click', () => {
  const open = $('bell-dropdown').hidden;
  setBellMenu(open);
  if (open) loadNotifications();
});

function renderNotifications(items, unread) {
  $('bell-dot').hidden = !unread;
  $('bell-button').setAttribute(
    'aria-label',
    unread ? `Notifications (${unread} unread)` : 'Notifications'
  );

  const container = $('bell-list');
  container.replaceChildren();

  if (!items.length) {
    const empty = document.createElement('p');
    empty.textContent = 'No notifications yet.';
    container.append(empty);
    return;
  }

  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'notification';
    row.classList.toggle('unread', !item.read || freshIds.has(item.id));

    const message = document.createElement('p');
    message.textContent = item.text;

    const time = document.createElement('span');
    time.textContent = new Date(item.createdAt).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    });

    row.append(message, time);
    container.append(row);
  }
}

async function loadNotifications() {
  const signedInToken = token;
  if (!signedInToken) return;

  const request = ++notificationRequest;

  try {
    const data = await api('/notifications', null, signedInToken);

    // Ignore a reply that is out of date or belongs to an earlier sign-in
    if (request !== notificationRequest || token !== signedInToken) return;

    const open = !$('bell-dropdown').hidden;

    if (open) {
      data.notifications
        .filter(item => !item.read)
        .forEach(item => freshIds.add(item.id));
    }

    renderNotifications(data.notifications, data.unread);

    // Seeing the list marks it as read
    if (open && data.unread && data.notifications.length) {
      await api(
        '/notifications/read',
        { upTo: data.notifications[0].id },
        signedInToken
      );
      $('bell-dot').hidden = true;
    }
  } catch (err) {
    notify('Could not load notifications: ' + err.message, true);
  }
}

// Close when clicking anywhere else
document.addEventListener('click', event => {
  if (!$('bell-menu').contains(event.target)) {
    setBellMenu(false);
  }
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') setBellMenu(false);
});

// ============================================
// INDEXEDDB MESSAGE CACHE
// ============================================

function openCache() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(
      CACHE_NAME,
      CACHE_VERSION
    );

    request.onupgradeneeded = () => {
      const db = request.result;

      // Older saved copies use old usernames; the server sends them again
      if (db.objectStoreNames.contains('messages')) {
        db.deleteObjectStore('messages');
      }

      db.createObjectStore('messages', {
        keyPath: 'key'
      });
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function cacheMessage(message) {
  if (!message.id) return;

  const owner = username; // each account has its own cache on this device
  const kind = message.groupId ? 'group' : 'message';

  const db = await openCache();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(
      'messages',
      'readwrite'
    );

    transaction.objectStore('messages').put({
      ...message,
      owner,
      key: `${owner}|${kind}-${message.id}`
    });

    transaction.oncomplete = () => {
      db.close();
      resolve();
    };

    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

async function getCachedMessages() {
  const db = await openCache();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(
      'messages',
      'readonly'
    );

    const request = transaction
      .objectStore('messages')
      .getAll();

    request.onsuccess = () => {
      const messages = (request.result || [])
        .filter(message => message.owner === username);

      db.close();
      resolve(messages);
    };

    request.onerror = () => {
      db.close();
      reject(request.error);
    };
  });
}

async function getLastMessageId(isGroup) {
  const messages = await getCachedMessages();

  return messages.filter(message => !!message.groupId === isGroup).reduce(
    (highest, message) =>
      Math.max(highest, Number(message.id) || 0),
    0
  );
}

const isOpenDirect = message =>
  selected?.type === 'user' && !message.groupId &&
  (message.from === selected.username || message.to === selected.username);

const isOpenGroup = message =>
  selected?.type === 'group' && !!selected.id && message.groupId === selected.id;

async function loadCachedConversation(target) {
  const messages = await getCachedMessages();

  // Another conversation was opened while we were reading
  if (selected !== target) return;

  const conversation = messages.filter(message =>
    isOpenDirect(message) || isOpenGroup(message)
  );

  conversation.sort((a, b) =>
    a.sentAt - b.sentAt || a.id - b.id
  );

  clearMessages();

  for (const message of conversation) {
    renderMessage(message);
  }
}

// ============================================
// WEBSOCKET CONNECTION
// ============================================

function connectChat() {
  if (!token || intentionalClose) return Promise.resolve();

  clearTimeout(reconnectTimer);

  if (socket) {
    socket.close();
    socket = null;
  }

  const server = new URL(API || location.origin);
  const protocol =
    server.protocol === 'https:' ? 'wss:' : 'ws:';

  const ws = new WebSocket(
    `${protocol}//${server.host}/ws`
  );

  socket = ws;

  ws.addEventListener('open', () => {
    if (socket !== ws) return;

    ws.send(JSON.stringify({
      type: 'auth',
      token
    }));
  });

  ws.addEventListener('message', event => {
    if (socket !== ws) return;

    let data;

    try {
      data = JSON.parse(event.data);
    } catch {
      return;
    }

    handleChatEvent(data);
  });

  ws.addEventListener('close', event => {
    if (socket !== ws) return;

    socket = null;

    $('conversation-status').textContent =
      'Disconnected';

    $('message-input').disabled = true;
    $('send-button').disabled = true;

    if (event.code === 4003) {
      localStorage.removeItem(TOKEN_KEY);
      token = null;
      resetChat();
      show('login');
      notify('You have been Banned.', true, true);
      return;
    }

    if (event.code === 4001) {
      localStorage.removeItem(TOKEN_KEY);
      token = null;
      show('login');
      notify('Your session expired. Please sign in again.', true);
      return;
    }

    if (!intentionalClose && token) {
      notify('Connection lost. Reconnecting...', true, true);

      reconnectTimer = setTimeout(() => {
        reconnectDelay = Math.min(
          reconnectDelay * 2,
          30000
        );

        connectChat();
      }, reconnectDelay);
    }
  });

  ws.addEventListener('error', () => {
    if (socket === ws) {
      notify('Unable to connect to the messaging server.', true);
    }
  });

  return Promise.resolve();
}

// ============================================
// HANDLE SERVER EVENTS
// ============================================

async function handleChatEvent(data) {
  switch (data.type) {

    case 'ready':
      reconnectDelay = 1000;

      notify('');

      $('conversation-status').textContent =
        'Connected';

      if (selected) {
        $('message-input').disabled = false;
        $('send-button').disabled = false;
      }

      for (const type of ['users', 'groups', 'favorites']) {
        socket.send(JSON.stringify({ type }));
      }

      loadNotifications();

      await synchronizeMessages();
      await synchronizeMessages(true);

      break;

    case 'users':
      users = data.users || [];
      renderUsers();
      renderPicker();
      updateHeader();
      break;

    case 'groups': {
      groups = data.groups || [];

      // A group that was waiting for its first message now exists
      if (selected?.type === 'group' && !selected.id) {
        const match = findGroup(selected.members);
        if (match) selected.id = match.id;
      }

      renderUsers();
      updateHeader();
      break;
    }

    case 'favorites':
      favorites = new Set(data.targets);
      renderUsers();
      break;

    case 'group-message':
      await cacheMessage(data);

      if (isOpenGroup(data)) {
        renderMessage(data);
      } else if (data.from !== username) {
        unreadCount++;
        updateTitle();
      }

      break;

    case 'group-sync':
      for (const message of data.messages || []) {
        await cacheMessage(message);
        if (isOpenGroup(message)) renderMessage(message);
      }

      if (data.more) {
        await synchronizeMessages(true);
      }

      break;

    case 'presence': {
      const user = users.find(
        item => item.username === data.username
      );

      if (user) {
        user.online = data.online;
        renderUsers();
        updateHeader();
      }

      break;
    }

    case 'message':
      await cacheMessage(data);

      if (isOpenDirect(data)) {
        renderMessage(data);
      } else if (data.from !== username) {
        unreadCount++;
        updateTitle();
      }

      break;

    case 'sync':
      for (const message of data.messages || []) {
        await cacheMessage(message);

        if (isOpenDirect(message)) {
          renderMessage(message);
        }
      }

      if (data.more) {
        await synchronizeMessages();
      }

      break;

    case 'error':
      notify(data.error || 'Messaging error.', true);
      break;

    case 'notifications':
      loadNotifications();
      break;

    case 'pending':
      if (isStaff) {
        notify(
          'New account waiting for approval: ' + data.username
        );

        loadPendingAccounts();
      }
      break;
  }
}

// ============================================
// OFFLINE MESSAGE SYNCHRONIZATION
// ============================================

async function synchronizeMessages(isGroup = false) {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    return;
  }

  const after = await getLastMessageId(isGroup);

  if (!socket || socket.readyState !== WebSocket.OPEN) {
    return;
  }

  socket.send(JSON.stringify({
    type: isGroup ? 'group-sync' : 'sync',
    after
  }));
}

// ============================================
// CONTACT LIST
// ============================================

const userByName = name => users.find(user => user.username === name);
const displayName = name => userByName(name)?.name || name;
const groupTitle = members => members.map(displayName).join(', ');
const memberKey = members =>
  members.map(name => name.toLowerCase()).sort().join(',');

// The existing group with exactly these other people, if there is one
function findGroup(members) {
  const key = memberKey(members);
  return groups.find(group =>
    memberKey(group.members.map(member => member.username)) === key
  );
}

function matches(search, ...values) {
  return values.some(value => value.toLowerCase().includes(search));
}

function contactRow({ title, subtitle, initial, online, active, target, open }) {
  const row = document.createElement('div');
  row.className = 'contact-row';

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'contact';
  button.classList.toggle('selected', active);

  const avatar = document.createElement('span');
  avatar.className = 'contact-avatar';
  avatar.textContent = initial;

  const details = document.createElement('span');
  details.className = 'contact-details';

  const name = document.createElement('span');
  name.className = 'contact-name';
  name.textContent = title;

  const status = document.createElement('span');
  status.className = 'contact-status';
  status.textContent = subtitle;

  details.append(name, status);
  button.append(avatar, details);

  if (online !== undefined) {
    const indicator = document.createElement('span');
    indicator.className = 'presence-dot';
    indicator.classList.toggle('online', online);
    button.append(indicator);
  }

  button.addEventListener('click', open);

  const favorite = favorites.has(target);
  const star = document.createElement('button');
  star.type = 'button';
  star.className = 'star';
  star.classList.toggle('on', favorite);
  star.textContent = favorite ? '★' : '☆';
  star.setAttribute('aria-label', `Favorite ${title}`);
  star.setAttribute('aria-pressed', String(favorite));

  star.addEventListener('click', () => {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      notify('Not connected. Please wait for reconnection.', true);
      return;
    }

    socket.send(JSON.stringify({
      type: 'favorite',
      target,
      on: !favorite
    }));
  });

  row.append(button, star);
  return row;
}

function renderUsers() {
  const container = $('user-list');
  const search = $('contact-search').value.trim().toLowerCase();

  const direct = users
    .filter(user => matches(search, user.name || '', user.username))
    .map(user => ({
      title: user.name || user.username,
      subtitle: user.online ? 'Online' : 'Offline',
      initial: (user.name || user.username).charAt(0).toUpperCase(),
      online: user.online,
      active: selected?.type === 'user' && selected.username === user.username,
      target: `u:${user.username}`,
      open: () => selectConversation({ type: 'user', username: user.username })
    }));

  const grouped = groups
    .filter(group => group.members.some(member =>
      matches(search, member.name, member.username)
    ))
    .map(group => {
      const members = group.members.map(member => member.username);

      return {
        title: groupTitle(members),
        subtitle: `Group · ${members.length + 1} people`,
        initial: String(members.length + 1),
        active: selected?.type === 'group' && selected.id === group.id,
        target: `g:${group.id}`,
        open: () => selectConversation({ type: 'group', id: group.id, members })
      };
    });

  // Favorites first; everything else keeps its order
  const items = [...direct, ...grouped].sort((a, b) =>
    favorites.has(b.target) - favorites.has(a.target)
  );

  container.replaceChildren(...items.map(contactRow));

  if (!items.length) {
    const empty = document.createElement('p');
    empty.textContent = search ? 'No matches.' : 'No other users yet.';
    empty.className = 'users-empty';
    container.append(empty);
  }
}

$('contact-search').addEventListener('input', renderUsers);

// ============================================
// NEW GROUP PICKER
// ============================================

function setPicker(open) {
  $('picker').hidden = !open;
  $('user-list').hidden = open;
  $('search-row').hidden = open;
  $('sidebar').classList.toggle('picking', open);
  $('new-group').setAttribute('aria-expanded', String(open));

  picked.clear();
  $('picker-search').value = '';
  renderPicker();
}

function renderPicker() {
  const search = $('picker-search').value.trim().toLowerCase();

  const rows = users
    .filter(user => matches(search, user.name || '', user.username))
    .map(user => {
      const chosen = picked.has(user.username);
      const row = document.createElement('button');

      row.type = 'button';
      row.className = 'contact';
      row.classList.toggle('selected', chosen);
      row.setAttribute('aria-pressed', String(chosen));
      row.textContent = `${chosen ? '✓ ' : ''}${user.name || user.username}`;
      row.hidden = !!user.deleted;

      row.addEventListener('click', event => {
        event.stopPropagation();

        if (!picked.delete(user.username)) picked.add(user.username);

        renderPicker();
      });

      return row;
    });

  $('picker-list').replaceChildren(...rows);

  $('picker-chosen').textContent = picked.size
    ? `To: ${groupTitle([...picked])}`
    : 'Choose who to message.';

  $('picker-open').disabled = !picked.size;
}

$('new-group').addEventListener('click', () => {
  setPicker(true);
  $('picker-search').focus();
});

$('picker-search').addEventListener('input', renderPicker);
$('picker-cancel').addEventListener('click', () => setPicker(false));

$('picker-open').addEventListener('click', () => {
  const members = [...picked];
  if (!members.length) return;

  setPicker(false);

  // One person is an ordinary direct chat
  if (members.length === 1) {
    selectConversation({ type: 'user', username: members[0] });
    return;
  }

  const existing = findGroup(members);

  selectConversation({
    type: 'group',
    id: existing?.id || null,
    members
  });
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('picker').hidden) setPicker(false);
});

// ============================================
// SELECT CONVERSATION
// ============================================

function updateHeader() {
  if (!selected) return;

  if (selected.type === 'user') {
    $('conversation-name').textContent = displayName(selected.username);
    $('conversation-status').textContent =
      userByName(selected.username)?.online ? 'Online' : 'Offline';
    return;
  }

  $('conversation-name').textContent = groupTitle(selected.members);
  $('conversation-status').textContent = selected.id
    ? `Group · ${selected.members.length + 1} people`
    : 'New group · created when you send the first message';
}

// Clear everything belonging to the previous account
function resetChat() {
  selected = null;
  users = [];
  groups = [];
  favorites = new Set();

  $('contact-search').value = '';
  setPicker(false);
  $('user-list').replaceChildren();
  clearMessages();

  $('conversation-name').textContent = 'Select a conversation';
  $('conversation-status').textContent = '';
  $('message-input').value = '';
  $('message-input').disabled = true;
  $('send-button').disabled = true;
}

async function selectConversation(target) {
  selected = target;

  updateHeader();
  clearMessages();

  $('message-input').disabled =
    !socket || socket.readyState !== WebSocket.OPEN;

  $('send-button').disabled =
    $('message-input').disabled;

  renderUsers();

  unreadCount = 0;
  updateTitle();

  try {
    await loadCachedConversation(target);
  } catch {
    notify('Unable to load cached messages.', true);
  }

  $('message-input').focus();
}

// ============================================
// MESSAGE DISPLAY
// ============================================

function clearMessages() {
  $('messages').replaceChildren();
}

const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"]+/gi;

// Leaves a sentence's full stop or closing bracket out of the link
function trimLink(link) {
  const pairs = { ')': '(', ']': '[', '}': '{' };
  for (;;) {
    const last = link.at(-1);
    const open = pairs[last];
    const extra = open && link.split(last).length > link.split(open).length;
    if (!extra && !".,!?;:'*".includes(last)) return link;
    link = link.slice(0, -1);
  }
}

// Puts the text in the element, with web addresses as links that open in a new tab.
// Only text nodes and links are created, so a message can never run as HTML.
function addLinkedText(element, text) {
  let done = 0;

  for (const match of text.matchAll(LINK)) {
    const shown = trimLink(match[0]);
    const link = document.createElement('a');
    link.href = /^www\./i.test(shown) ? `https://${shown}` : shown;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = shown;

    element.append(text.slice(done, match.index), link);
    done = match.index + shown.length;
  }

  element.append(text.slice(done));
}

function renderMessage(message) {
  const container = $('messages');

  const empty = $('empty-chat');

  if (empty) empty.remove();

  // Avoid displaying the same server message twice.
  if (
    message.id &&
    container.querySelector(`[data-message-id="${message.id}"]`)
  ) {
    return;
  }

  const wrapper = document.createElement('div');

  wrapper.className = 'message';
  wrapper.classList.toggle(
    'sent',
    message.from === username
  );

  if (message.id) {
    wrapper.dataset.messageId = message.id;
  }

  const bubble = document.createElement('div');
  bubble.className = 'message-bubble';

  // In a group, say who each incoming message is from
  if (message.groupId || selected?.type === 'group') {
    if (message.from !== username) {
      const sender = document.createElement('span');
      sender.className = 'message-sender';
      sender.textContent = displayName(message.from);
      bubble.append(sender);
    }
  }

  const content = document.createElement('p');
  content.className = 'message-text';
  addLinkedText(content, message.text || '');

  const timestamp = document.createElement('span');
  timestamp.className = 'message-time';

  timestamp.textContent = new Date(
    message.sentAt
  ).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit'
  });

  bubble.append(content, timestamp);
  wrapper.append(bubble);

  container.append(wrapper);

  container.scrollTop = container.scrollHeight;
}

// ============================================
// SEND MESSAGE
// ============================================

$('message-form').addEventListener('submit', event => {
  event.preventDefault();

  const input = $('message-input');
  const text = input.value.trim();

  if (!text || !selected) return;

  if (!socket || socket.readyState !== WebSocket.OPEN) {
    notify('Not connected. Please wait for reconnection.', true);
    return;
  }

  const recipient = selected.type === 'user'
    ? { type: 'message', to: selected.username }
    : selected.id
      ? { type: 'group-message', groupId: selected.id }
      : { type: 'group-message', members: selected.members };

  socket.send(JSON.stringify({
    ...recipient,
    text,
    clientId: crypto.randomUUID()
  }));

  input.value = '';
  input.focus();
});

// ============================================
// UNREAD MESSAGE COUNT
// ============================================

function updateTitle() {
  document.title = unreadCount > 0
    ? `(${unreadCount}) Mystro Chat`
    : lastTitle;
}

// Reset unread count when the user returns
window.addEventListener('focus', () => {
  unreadCount = 0;
  updateTitle();
});

// ============================================
// INITIAL PAGE LOAD
// ============================================

async function start() {
  intentionalClose = false;

  token = localStorage.getItem(TOKEN_KEY);

  if (!token) {
    return show('login');
  }

  try {
    const data = await api('/me', null, token);

    signedIn(data.username, data.isOwner);

    await connectChat();

  } catch (err) {
    if (err.status === 401 || err.status === 403) {
      localStorage.removeItem(TOKEN_KEY);
      token = null;
      if (err.status === 403) notify(err.message, true, true);
      return show('login');
    }

    notify(err.message, true, true);
    $('retry').hidden = false;
  }
}

$('retry').addEventListener('click', () => {
  $('retry').hidden = true;
  notify('');
  start();
});

// start() is called at the end of extras.js
// ============================================
// ACCOUNT APPROVALS
// ============================================

async function loadPendingAccounts() {
  if (!isStaff || !token) return;

  const container = $('pending-list');

  try {
    const data = await api('/pending', null, token);

    container.replaceChildren();

    if (!data.accounts.length) {
      const empty = document.createElement('p');
      empty.textContent = 'No pending accounts.';
      container.append(empty);
      return;
    }

    for (const account of data.accounts) {
      const card = document.createElement('div');
      card.className = 'pending-account';

      const details = document.createElement('div');
      details.className = 'pending-details';

      const name = document.createElement('strong');
      name.textContent = account.name;

      details.append(name);

      const actions = document.createElement('div');
      actions.className = 'pending-actions';

      const approve = document.createElement('button');
      approve.type = 'button';
      approve.textContent = 'Approve';
      approve.className = 'approve-button';

      approve.addEventListener('click', () => {
        run(approve, async () => {
          await api('/approve', {
            username: account.username
          }, token);

          notify(account.username + ' has been approved.');

          await loadPendingAccounts();
        });
      });

      const reject = document.createElement('button');
      reject.type = 'button';
      reject.textContent = 'Reject';
      reject.className = 'reject-button';

      reject.addEventListener('click', () => {
        run(reject, async () => {
          await api('/reject', {
            username: account.username
          }, token);

          notify(account.username + ' has been rejected.');

          await loadPendingAccounts();
        });
      });

      actions.append(approve, reject);
      card.append(details, actions);
      container.append(card);
    }

  } catch (err) {
    notify('Could not load pending accounts: ' + err.message, true);
  }
}

// Manually refresh the approval list
$('refresh-pending').addEventListener('click', () => {
  run($('refresh-pending'), loadPendingAccounts);
});
