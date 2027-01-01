// Mystro Chat: announcements, admin page, settings, pictures, emoji and groups.
// Loads after app.js and extends some of its functions.

let avatars = {};
let isOwnerRole = false;
let adminTab = 'pending';
let adminUsers = [];

function el(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

const when = time => new Date(time).toLocaleString([], {
  weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit'
});

// ---------- Pages ----------

function openPage(name) {
  closeProfileMenu();
  setBellMenu(false);
  $('announce-panel').hidden = true;
  $('chat-layout').hidden = true;
  $('page').hidden = false;
  for (const id of ['announcements', 'admin', 'settings']) {
    $(`page-${id}`).hidden = id !== name;
  }
  setPageTab(name === 'settings' ? 'chat' : name);
}

// Highlights the tab for the page on screen
function setPageTab(name) {
  const tabs = { admin: 'open-admin', chat: 'tab-chat', announcements: 'open-announcements', websites: 'tab-websites' };
  for (const [page, id] of Object.entries(tabs)) {
    $(id).classList.toggle('active', page === name);
    if (page === name) $(id).setAttribute('aria-current', 'page');
    else $(id).removeAttribute('aria-current');
  }
  $('websites-page').hidden = name !== 'websites';
}

function closePage() {
  $('page').hidden = true;
  $('chat-layout').hidden = false;
  setPageTab('chat');
}

$('tab-chat').addEventListener('click', closePage);
$('page-close').addEventListener('click', closePage);
$('open-announce').addEventListener('click', () => {
  closePage();
  $('announce-panel').hidden = false;
});

// ---------- Announcements ----------

async function openAnnouncements() {
  openPage('announcements');
  await loadAnnouncements();
}

async function loadAnnouncements() {
  try {
    const { announcements } = await api('/announcements', null, token);
    const cards = announcements.map(item => {
      const card = el('article', 'card');
      card.append(el('p', 'card-time', when(item.createdAt)), ...announcementContent(item));
      if (isOwnerRole) {
        const remove = el('button', 'danger card-delete', 'Delete');
        remove.type = 'button';
        remove.addEventListener('click', () => {
          if (!confirm('Delete this announcement for everyone?')) return;
          run(remove, async () => {
            await api('/announcements/delete', { id: item.id }, token);
            await loadAnnouncements();
          });
        });
        card.append(remove);
      }
      return card;
    });
    $('announcement-list').replaceChildren(
      ...(cards.length ? cards : [el('p', 'muted', 'No announcements yet.')]));
  } catch (err) {
    notify(err.message, true);
  }
}

$('open-announcements').addEventListener('click', openAnnouncements);

// ---------- Notifications: click to open and remove ----------

renderNotifications = function (items, unread) {
  $('bell-dot').hidden = !unread;
  $('bell-button').setAttribute('aria-label',
    unread ? `Notifications (${unread} unread)` : 'Notifications');

  const rows = items.map(item => {
    const row = el('button', 'notification');
    row.type = 'button';
    row.classList.toggle('unread', !item.read || freshIds.has(item.id));
    row.append(el('p', '', item.text), el('span', '', when(item.createdAt)));

    row.addEventListener('click', async event => {
      event.stopPropagation();
      setBellMenu(false);
      if (item.type === 'announcement') openAnnouncements();
      else openAdmin(item.type === 'pending' ? 'pending' : (isOwnerRole ? 'admins' : 'pending'));
      try {
        await api('/notifications/delete', { id: item.id }, token);
        loadNotifications();
      } catch (err) {
        notify(err.message, true);
      }
    });
    return row;
  });

  $('bell-list').replaceChildren(...(rows.length ? rows : [el('p', '', 'No notifications yet.')]));
};

// ---------- Admin Privileges ----------

function openAdmin(tab) {
  if (!isStaff) return;
  openPage('admin');
  showAdminTab(tab);
}

function showAdminTab(tab) {
  adminTab = tab;
  document.querySelectorAll('[data-admin-tab]').forEach(button =>
    button.classList.toggle('active', button.dataset.adminTab === tab));
  $('admin-pending').hidden = tab !== 'pending';
  $('admin-people').hidden = tab === 'pending';
  $('admin-search').value = '';
  if (tab === 'pending') loadPendingAccounts();
  else loadAdminUsers();
}

async function loadAdminUsers() {
  try {
    adminUsers = (await api('/admin/users', null, token)).users;
    renderAdminUsers();
  } catch (err) {
    notify(err.message, true);
  }
}

function renderAdminUsers() {
  const search = $('admin-search').value.trim().toLowerCase();

  const rows = adminUsers
    .filter(user => user.name.toLowerCase().includes(search))
    .map(user => {
      const row = el('div', 'card person');
      const role = user.isOwner ? ' (Owner)' : user.isAdmin ? ' (Admin)' : user.banned ? ' (Banned)' : '';
      row.append(el('strong', '', user.name + role));

      const banTab = adminTab === 'ban';
      // No button for the owner, and admins cannot be banned
      if (user.isOwner || (banTab && user.isAdmin)) return row;

      const on = banTab ? !user.banned : !user.isAdmin;
      const label = banTab
        ? (on ? 'Ban' : 'Unban')
        : (on ? 'Promote to Admin' : 'Remove Admin');
      const button = el('button', on && banTab ? 'danger' : 'plain', label);
      button.type = 'button';
      button.addEventListener('click', () => {
        if (!confirm(`${label}: ${user.name}?`)) return;
        run(button, async () => {
          await api(banTab ? '/admin/ban' : '/admin/promote', { name: user.name, on }, token);
          await loadAdminUsers();
        });
      });
      row.append(button);
      return row;
    });

  $('admin-users').replaceChildren(...(rows.length ? rows : [el('p', 'muted', 'No matches.')]));
}

$('open-admin').addEventListener('click', () => openAdmin('pending'));
$('admin-search').addEventListener('input', renderAdminUsers);
document.querySelectorAll('[data-admin-tab]').forEach(button =>
  button.addEventListener('click', () => showAdminTab(button.dataset.adminTab)));

// ---------- Settings ----------

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme || 'default';
  document.querySelectorAll('[data-theme-choice]').forEach(button =>
    button.setAttribute('aria-pressed', String(button.dataset.themeChoice === (theme || 'default'))));
}

function showDeleteConfirm(on) {
  $('settings-main').hidden = on;
  $('delete-confirm').hidden = !on;
}

$('open-settings').addEventListener('click', () => {
  showDeleteConfirm(false);
  openPage('settings');
});

document.querySelectorAll('[data-theme-choice]').forEach(button =>
  button.addEventListener('click', () => {
    const theme = button.dataset.themeChoice;
    run(button, async () => {
      await api('/theme', { theme }, token);
      applyTheme(theme);
    });
  }));

$('delete-account').addEventListener('click', () => showDeleteConfirm(true));
$('delete-cancel').addEventListener('click', () => showDeleteConfirm(false));
$('delete-yes').addEventListener('click', () => {
  run($('delete-yes'), async () => {
    intentionalClose = true;
    try {
      await api('/account/delete', {}, token);
    } catch (err) {
      intentionalClose = false;
      connectChat();
      throw err;
    }
    socket?.close();
    socket = null;
    localStorage.removeItem(TOKEN_KEY);
    token = null;
    resetChat();
    show('login');
    notify('Your account has been deleted.');
  });
});

// ---------- Profile pictures ----------

function picture(holder, name, fallback) {
  if (avatars[name]) {
    const image = el('img', 'avatar-image');
    image.src = avatars[name];
    image.alt = '';
    holder.replaceChildren(image);
  } else {
    holder.textContent = fallback;
  }
}

function paintProfile() {
  if (username) picture($('profile-button'), username, username.charAt(0).toUpperCase());
}

async function loadAvatars() {
  if (!token) return;
  try {
    avatars = (await api('/avatars', null, token)).avatars;
    paintProfile();
    if (users.length) renderUsers();
  } catch {}
}

$('avatar-file').addEventListener('change', () => {
  const file = $('avatar-file').files[0];
  if (!file) return;
  run($('page-settings'), async () => {
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      throw new Error('That file is not a picture this browser can read.');
    }
    // Keep only a small square from the middle of the picture
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 80;
    const side = Math.min(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2,
      side, side, 0, 0, 80, 80);
    await api('/avatar', { image: canvas.toDataURL('image/webp', 0.85) }, token);
    $('avatar-file').value = '';
    await loadAvatars();
    notify('Profile picture saved.');
  });
});

const baseContactRow = contactRow;
contactRow = function (item) {
  const row = baseContactRow(item);
  if (item.target.startsWith('u:')) {
    picture(row.querySelector('.contact-avatar'), item.title, item.initial);
    if (userByName(item.title)?.deleted) {
      row.querySelector('.contact-status').textContent = 'Account deleted';
      row.querySelector('.presence-dot')?.remove();
    }
  }
  return row;
};

// ---------- Conversation header: leave group, deleted accounts ----------

function refreshConversationExtras() {
  $('leave-group').hidden = !(selected?.type === 'group' && selected.id);
  if (selected?.type === 'user' && userByName(selected.username)?.deleted) {
    $('conversation-status').textContent = 'Account deleted';
    $('message-input').disabled = true;
    $('send-button').disabled = true;
  }
}

const baseUpdateHeader = updateHeader;
updateHeader = function () {
  baseUpdateHeader();
  refreshConversationExtras();
};

const baseSelectConversation = selectConversation;
selectConversation = async function (target) {
  await baseSelectConversation(target);
  refreshConversationExtras();
};

const baseResetChat = resetChat;
resetChat = function () {
  baseResetChat();
  $('leave-group').hidden = true;
};

$('leave-group').addEventListener('click', () => {
  if (!selected?.id || socket?.readyState !== WebSocket.OPEN) return;
  if (!confirm('Leave this group chat?')) return;
  socket.send(JSON.stringify({ type: 'group-leave', groupId: selected.id }));
});

function closeConversation() {
  selected = null;
  clearMessages();
  $('conversation-name').textContent = 'Select a conversation';
  $('conversation-status').textContent = '';
  $('message-input').disabled = true;
  $('send-button').disabled = true;
  $('leave-group').hidden = true;
  renderUsers();
}

// ---------- Server events ----------

const baseHandleChatEvent = handleChatEvent;
handleChatEvent = async function (data) {
  if (data.type === 'avatars') return loadAvatars();
  if (data.type === 'role') return refreshMe();
  if (data.type === 'announcements') {
    if (!$('page').hidden && !$('page-announcements').hidden) await loadAnnouncements();
    return;
  }

  await baseHandleChatEvent(data);

  if (data.type === 'ready') loadAvatars();

  if (data.type === 'groups' && selected?.type === 'group' && selected.id) {
    const group = groups.find(item => item.id === selected.id);
    if (!group) return closeConversation();
    selected.members = group.members.map(member => member.username);
    renderUsers();
    updateHeader();
  }
};

// ---------- Sign in and out ----------

async function refreshMe() {
  if (!token) return;
  try {
    const me = await api('/me', null, token);
    isOwnerRole = me.isOwner;
    isStaff = me.isOwner || me.isAdmin;
    $('open-admin').hidden = !isStaff;
    $('open-announce').hidden = !isStaff;
    $('tab-admins').hidden = !me.isOwner;
    $('delete-account').hidden = me.isOwner;
    $('owner-note').hidden = !me.isOwner;
    applyTheme(me.theme);
    if (isStaff) {
      loadPendingAccounts();
    } else {
      $('announce-panel').hidden = true;
      if (!$('page-admin').hidden) closePage();
    }
  } catch (err) {
    notify(err.message, true);
  }
}

const baseSignedIn = signedIn;
signedIn = function (name, owner) {
  intentionalClose = false; // lets chat reconnect after signing out in this tab
  isStaff = false;
  isOwnerRole = false;
  $('open-admin').hidden = true;
  closePage();
  baseSignedIn(name, owner);
  refreshMe();
};

const baseShow = show;
show = function (view) {
  baseShow(view);
  if (view !== 'home') {
    closePage();
    applyTheme('default');
    avatars = {};
    isStaff = false;
    $('emoji-panel').hidden = true;
  }
};

// ---------- Emoji and GIF ----------

const EMOJI = '😀 😁 😂 🤣 😊 😍 😘 😎 🤔 😐 🙄 😴 😢 😭 😡 🤯 😱 🥳 😇 🤓 👍 👎 👏 🙌 🙏 👋 💪 🤝 👀 💀 ❤️ 💔 🔥 ✨ 🎉 🎮 ⛏️ 💎 🗡️ 🛡️ 🍕 🍔 🎂 ☕ ⚽ 🚀 ✅ ❌'.split(' ');

$('emoji-panel').replaceChildren(...EMOJI.map(emoji => {
  const button = el('button', '', emoji);
  button.type = 'button';
  button.addEventListener('click', () => {
    const input = $('message-input');
    if (input.disabled || input.value.length + emoji.length > input.maxLength) return;
    input.setRangeText(emoji, input.selectionStart, input.selectionEnd, 'end');
    input.focus();
  });
  return button;
}));

$('emoji-button').addEventListener('click', () => {
  $('emoji-panel').hidden = !$('emoji-panel').hidden;
});

// The GIF button is handled in gifs.js

document.addEventListener('click', event => {
  if (!$('emoji-panel').contains(event.target) && event.target !== $('emoji-button')) {
    $('emoji-panel').hidden = true;
  }
});

// ---------- Unread dots ----------

let unreadChats = new Set();

// The conversation actually on screen right now, if any
function viewing() {
  if (!selected || $('home').hidden || $('chat-layout').hidden || document.visibilityState !== 'visible') return null;
  if (selected.type === 'user') return `u:${selected.username}`;
  return selected.id ? `g:${selected.id}` : null;
}

function markOpenRead() {
  const target = viewing();
  if (!target || !unreadChats.has(target) || socket?.readyState !== WebSocket.OPEN) return;
  unreadChats.delete(target);
  socket.send(JSON.stringify({ type: 'read', target }));
  renderUsers();
}

const rowWithPicture = contactRow;
contactRow = function (item) {
  const row = rowWithPicture(item);
  if (unreadChats.has(item.target)) {
    const dot = el('span', 'unread-dot');
    dot.title = 'New messages';
    dot.setAttribute('aria-label', 'New messages');
    row.querySelector('.contact-details').before(dot);
  }
  return row;
};

const eventBeforeUnread = handleChatEvent;
handleChatEvent = async function (data) {
  if (data.type === 'unread') {
    unreadChats = new Set(data.targets);
    markOpenRead();
    return renderUsers();
  }
  if (data.type === 'ready') socket.send(JSON.stringify({ type: 'unread' }));
  await eventBeforeUnread(data);
  if (data.type === 'groups') renderAddList();
};

const selectBeforeUnread = selectConversation;
selectConversation = async function (target) {
  setAddBox(false);
  await selectBeforeUnread(target);
  markOpenRead();
};

$('tab-chat').addEventListener('click', markOpenRead);
$('page-close').addEventListener('click', markOpenRead);
document.addEventListener('visibilitychange', markOpenRead);

// ---------- Add people to a group ----------

const adding = new Set();

function setAddBox(open) {
  adding.clear();
  $('add-search').value = '';
  $('add-box').hidden = !open;
  if (!open) return;
  renderAddList();
}

function renderAddList() {
  if ($('add-box').hidden || !selected?.members) return;
  const search = $('add-search').value.trim().toLowerCase();
  const rows = users
    .filter(user => !user.deleted && !selected.members.includes(user.username) &&
      user.username.toLowerCase().includes(search))
    .map(user => {
      const chosen = adding.has(user.username);
      const row = el('button', 'contact', `${chosen ? '✓ ' : ''}${user.name}`);
      row.type = 'button';
      row.classList.toggle('selected', chosen);
      row.addEventListener('click', event => {
        event.stopPropagation();
        if (!adding.delete(user.username)) adding.add(user.username);
        renderAddList();
      });
      return row;
    });
  $('add-list').replaceChildren(...(rows.length ? rows : [el('p', 'muted', 'Nobody to add.')]));
  $('add-confirm').disabled = !adding.size;
}

const headerBeforeAdd = updateHeader;
updateHeader = function () {
  headerBeforeAdd();
  const inGroup = selected?.type === 'group' && !!selected.id;
  $('add-person').hidden = !inGroup;
  if (!inGroup) $('add-box').hidden = true;
};

const resetBeforeAdd = resetChat;
resetChat = function () {
  resetBeforeAdd();
  unreadChats = new Set();
  $('add-person').hidden = true;
  $('add-box').hidden = true;
};

const closeBeforeAdd = closeConversation;
closeConversation = function () {
  closeBeforeAdd();
  $('add-person').hidden = true;
  $('add-box').hidden = true;
};

$('add-person').addEventListener('click', () => setAddBox($('add-box').hidden));
$('add-cancel').addEventListener('click', () => setAddBox(false));
$('add-search').addEventListener('input', renderAddList);
$('add-confirm').addEventListener('click', () => {
  if (!selected?.id || socket?.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify({ type: 'group-add', groupId: selected.id, members: [...adding] }));
  setAddBox(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') setAddBox(false);
});

// start() is called at the end of attachments.js
