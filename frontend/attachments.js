// Mystro Chat: attachments. Sending, viewing and downloading, direct from the
// sender when possible and from the server's copy when not. Loads after extras.js.

const KB = 1024;
const MB = 1024 * KB;
const GB = 1024 * MB;
const UPLOAD_PIECE = 2 * MB;
const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];
const KEEP_EACH = 1 * GB; // sent files remembered on this device for direct transfers
const KEEP_TOTAL = 2 * GB;

const sentFiles = new Map(); // attachment id -> File, for this tab
const waiting = new Map();   // direct connections we are asking for
const serving = new Map();   // direct connections we are answering
const streams = new Map();   // videos playing from a sender
const uploading = new Set(); // abort controllers

const sizeText = n => n >= GB ? `${(n / GB).toFixed(1)} GB` : n >= MB ? `${(n / MB).toFixed(1)} MB`
  : `${Math.max(1, Math.round(n / KB))} KB`;

const signal = data => socket?.readyState === WebSocket.OPEN && socket.send(JSON.stringify(data));

// ---------- Remember sent files, so they can be sent directly after a reload ----------

function fileStore(mode, work) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('mystro-files', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('files', { keyPath: 'id' });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction('files', mode);
      const request = work(transaction.objectStore('files'));
      transaction.oncomplete = () => { db.close(); resolve(request?.result); };
      transaction.onerror = transaction.onabort = () => { db.close(); reject(transaction.error); };
    };
  });
}

async function rememberFile(id, file) {
  sentFiles.set(id, file);
  if (file.size > KEEP_EACH) return;
  const owner = username;
  try {
    const saved = await fileStore('readonly', store => store.getAll());
    let total = file.size;
    const drop = saved.sort((a, b) => b.at - a.at)
      .filter(item => (total += item.file.size) > KEEP_TOTAL);
    await fileStore('readwrite', store => {
      drop.forEach(item => store.delete(item.id));
      store.put({ id, owner, file, at: Date.now() });
    });
  } catch {} // no room on this device: the server copy still works
}

async function sentFile(id) {
  if (sentFiles.has(id)) return sentFiles.get(id);
  try {
    const item = await fileStore('readonly', store => store.get(id));
    return item?.owner === username ? item.file : null;
  } catch {
    return null;
  }
}

// ---------- Progress rows above the message box ----------

function progressRow(label) {
  const controller = new AbortController();
  const row = el('div', 'transfer');
  const bar = el('progress');
  bar.max = 1;
  bar.value = 0;
  const cancel = el('button', 'plain', 'Cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', () => controller.abort());
  row.append(el('span', 'transfer-name', label), bar, cancel);
  $('transfers').append(row);
  return {
    controller,
    signal: controller.signal,
    update: fraction => { bar.value = fraction; },
    done: () => row.remove(),
  };
}

// ---------- Sending ----------

// Returns the new attachment's ID, or null if it was not sent.
// p2pOnly: only the name and size go to the server, never the file itself.
async function upload(file, recipient, authToken, p2pOnly = false) {
  if (authToken !== token) return null;
  if (!file.size) {
    notify(`${file.name} is empty.`, true);
    return null;
  }

  const row = progressRow(`Sending ${file.name}`);
  uploading.add(row.controller);
  let uploadId;
  try {
    ({ uploadId } = await api('/upload/start',
      { ...recipient, name: file.name, size: file.size, mime: file.type, p2pOnly }, authToken));

    for (let offset = 0; !p2pOnly && offset < file.size; offset += UPLOAD_PIECE) {
      const response = await fetch(`${API}/upload/chunk/${uploadId}/${offset}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${authToken}` },
        body: file.slice(offset, offset + UPLOAD_PIECE),
        signal: row.signal,
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Upload failed.');
      row.update(Math.min(1, (offset + UPLOAD_PIECE) / file.size));
    }

    row.signal.throwIfAborted();
    await rememberFile(uploadId, file);
    await api('/upload/finish', { uploadId }, authToken);
    return uploadId;
  } catch (err) {
    if (uploadId) api('/upload/cancel', { uploadId }, authToken).catch(() => {});
    if (!row.signal.aborted) notify(`Could not send ${file.name}: ${err.message}`, true);
    return null;
  } finally {
    uploading.delete(row.controller);
    row.done();
  }
}

let uploadQueue = Promise.resolve();

// The limit covers everything picked at once. Over it, nothing at all is uploaded.
async function sendFiles(files, recipient, authToken) {
  const max = isStaff ? 10 * GB : 1 * GB;
  const total = files.reduce((sum, file) => sum + file.size, 0);
  const p2pOnly = total > max;
  if (p2pOnly) {
    const what = files.length === 1 ? `${files[0].name} is`
      : `These ${files.length} files are ${sizeText(total)} together, which is`;
    notify(`${what} too large to be uploaded to the server. Your limit is ${max / GB} GB. ` +
      'Nothing was uploaded. Sent as peer-to-peer only: it can be downloaded only while you are online ' +
      'with Mystro Chat open. (Click to dismiss.)', true, true);
  }
  const ids = [];
  for (const file of files) ids.push(await upload(file, recipient, authToken, p2pOnly));
  return ids;
}

$('attach-button').addEventListener('click', () => $('attach-input').click());

$('attach-input').addEventListener('change', () => {
  if (!selected) return;
  // Fixed now, so switching conversations does not redirect the file
  const recipient = selected.type === 'user' ? { to: selected.username }
    : selected.id ? { groupId: selected.id } : { members: [...selected.members] };
  const authToken = token;
  const files = [...$('attach-input').files];
  uploadQueue = uploadQueue.then(() => sendFiles(files, recipient, authToken)).catch(() => {});
  $('attach-input').value = '';
});

// ---------- Direct connection: asking the sender for a file ----------

function gathered(pc) {
  return new Promise(resolve => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const timer = setTimeout(resolve, 2000);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState !== 'complete') return;
      clearTimeout(timer);
      resolve();
    });
  });
}

function makePeer(pc, channel) {
  let pending = null;
  let queue = Promise.resolve();

  const close = () => {
    pending?.reject(new Error('The sender disconnected.'));
    pc.close();
  };
  channel.onmessage = event => pending?.piece(event.data);
  channel.onclose = close;

  const request = (start, end, onPiece) => new Promise((resolve, reject) => {
    if (channel.readyState !== 'open') return reject(new Error('The sender disconnected.'));
    let left = end - start;
    let timer;
    const finish = (settle, value) => {
      clearTimeout(timer);
      pending = null;
      settle(value);
    };
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(close, 10000); // stalled: give up on this connection
    };
    pending = {
      piece(data) {
        left -= data.byteLength;
        onPiece(data);
        if (left <= 0) finish(resolve);
        else arm();
      },
      reject: err => finish(reject, err),
    };
    arm();
    channel.send(JSON.stringify({ start, end }));
  });

  return {
    // One request at a time, so the pieces cannot get mixed up
    read(start, end, onPiece) {
      const result = queue.then(() => request(start, end, onPiece));
      queue = result.catch(() => {});
      return result;
    },
    close,
  };
}

function connectPeer(attachmentId) {
  return new Promise((resolve, reject) => {
    if (socket?.readyState !== WebSocket.OPEN) return reject(new Error('Not connected.'));
    const transferId = crypto.randomUUID();
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

    const fail = () => {
      clearTimeout(timer);
      waiting.delete(transferId);
      pc.close();
      reject(new Error('No direct connection.'));
    };
    let timer = setTimeout(fail, 5000);

    waiting.set(transferId, {
      fail,
      async offer(sdp) {
        clearTimeout(timer);
        timer = setTimeout(fail, 8000);
        pc.ondatachannel = ({ channel }) => {
          channel.binaryType = 'arraybuffer';
          const ready = () => {
            clearTimeout(timer);
            waiting.delete(transferId);
            resolve(makePeer(pc, channel));
          };
          if (channel.readyState === 'open') ready();
          else channel.onopen = ready;
        };
        try {
          await pc.setRemoteDescription({ type: 'offer', sdp });
          await pc.setLocalDescription(await pc.createAnswer());
          await gathered(pc);
          signal({ type: 'p2p', kind: 'answer', transferId, sdp: pc.localDescription.sdp });
        } catch {
          fail();
        }
      },
    });

    signal({ type: 'p2p', kind: 'request', transferId, attachmentId });
  });
}

// ---------- Direct connection: sending our file to someone who asked ----------

async function sendRange(channel, file, start, end) {
  end = Math.min(end, file.size);
  for (let at = start; at < end; at += MB) {
    const block = await file.slice(at, Math.min(at + MB, end)).arrayBuffer();
    for (let i = 0; i < block.byteLength; i += 64 * KB) {
      if (channel.bufferedAmount > 4 * MB) {
        await new Promise(resolve => {
          channel.addEventListener('bufferedamountlow', resolve, { once: true });
          channel.addEventListener('close', resolve, { once: true });
        });
      }
      channel.send(block.slice(i, i + 64 * KB));
    }
  }
}

async function answerRequest(transferId, attachmentId) {
  const file = await sentFile(attachmentId);
  if (!file || serving.size >= 4) return; // the asker falls back to the server copy

  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  const channel = pc.createDataChannel('file');
  channel.bufferedAmountLowThreshold = MB;
  const close = () => {
    serving.delete(transferId);
    pc.close();
  };
  serving.set(transferId, pc);
  const giveUp = setTimeout(close, 20000);

  let queue = Promise.resolve();
  channel.onopen = () => clearTimeout(giveUp);
  channel.onclose = close;
  channel.onmessage = event => {
    const { start, end } = JSON.parse(event.data);
    queue = queue.then(() => sendRange(channel, file, start, end)).catch(close);
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed') close();
  };

  await pc.setLocalDescription(await pc.createOffer());
  await gathered(pc);
  signal({ type: 'p2p', kind: 'offer', transferId, sdp: pc.localDescription.sdp });
}

const eventBeforeFiles = handleChatEvent;
handleChatEvent = async function (data) {
  if (data.type !== 'p2p') return eventBeforeFiles(data);
  if (data.kind === 'request') return answerRequest(data.transferId, data.attachmentId).catch(() => {});
  if (data.kind === 'offer') return waiting.get(data.transferId)?.offer(data.sdp);
  if (data.kind === 'fail') return waiting.get(data.transferId)?.fail();
  if (data.kind === 'answer') {
    serving.get(data.transferId)?.setRemoteDescription({ type: 'answer', sdp: data.sdp }).catch(() => {});
  }
};

// ---------- Downloading ----------

function saveLink(href, name) {
  const link = el('a');
  link.href = href;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  saveLink(url, name);
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function serverUrl(attachment) {
  return API + (await api('/files/ticket', { id: attachment.id }, token)).url;
}

// Collects a large file on disk instead of in memory, then hands it to the browser
async function directDownload(attachment) {
  const { quota = 0, usage = 0 } = await navigator.storage.estimate();
  if (attachment.size > (quota - usage) / 2) throw new Error('Not enough room.');

  const peer = await connectPeer(attachment.id);
  const row = progressRow(`Downloading ${attachment.name} from the sender`);
  row.signal.addEventListener('abort', peer.close);
  try {
    const folder = await navigator.storage.getDirectory();
    const handle = await folder.getFileHandle(`download-${attachment.id}`, { create: true });
    const writable = await handle.createWritable();
    for (let at = 0; at < attachment.size; at += 4 * MB) {
      const pieces = [];
      await peer.read(at, Math.min(at + 4 * MB, attachment.size), piece => pieces.push(piece));
      await writable.write(new Blob(pieces));
      row.update(Math.min(1, (at + 4 * MB) / attachment.size));
    }
    await writable.close();
    saveBlob(await handle.getFile(), attachment.name);
  } catch (err) {
    if (row.signal.aborted) return; // cancelled on purpose: do not fall back
    throw err;
  } finally {
    peer.close();
    row.done();
  }
}

// Writes straight into the file the person chooses, so any size works
async function saveDirect(attachment) {
  let handle = null;
  if (window.showSaveFilePicker) {
    try {
      handle = await window.showSaveFilePicker({ suggestedName: attachment.name });
    } catch (err) {
      if (err.name === 'AbortError') return; // the person closed the box
    }
  }
  if (!handle) return directDownload(attachment);

  const peer = await connectPeer(attachment.id);
  const row = progressRow(`Downloading ${attachment.name} from the sender`);
  row.signal.addEventListener('abort', peer.close);
  let writable;
  try {
    writable = await handle.createWritable();
    for (let at = 0; at < attachment.size; at += 4 * MB) {
      const pieces = [];
      await peer.read(at, Math.min(at + 4 * MB, attachment.size), piece => pieces.push(piece));
      await writable.write(new Blob(pieces));
      row.update(Math.min(1, (at + 4 * MB) / attachment.size));
    }
    await writable.close();
  } catch (err) {
    await writable?.abort().catch(() => {});
    if (!row.signal.aborted) throw err;
  } finally {
    peer.close();
    row.done();
  }
}

async function download(attachment) {
  const own = await sentFile(attachment.id);
  if (own) return saveBlob(own, attachment.name);
  if (attachment.p2p) {
    return saveDirect(attachment).catch(() => {
      throw new Error('Could not download. The sender has to be online with Mystro Chat open, ' +
        'and both networks must allow a direct connection.');
    });
  }
  try {
    await directDownload(attachment);
  } catch {
    saveLink(`${await serverUrl(attachment)}?dl=1`, attachment.name);
  }
}

// Temporary copies from earlier downloads
async function clearDownloads() {
  try {
    const folder = await navigator.storage.getDirectory();
    for await (const name of folder.keys()) {
      if (name.startsWith('download-')) await folder.removeEntry(name).catch(() => {});
    }
  } catch {}
}

// ---------- Viewing pictures and videos ----------

let viewerRun = 0;
let viewerCleanup = [];

function closeViewer() {
  viewerRun++;
  viewerCleanup.forEach(clean => clean());
  viewerCleanup = [];
  $('viewer-body').replaceChildren();
  $('viewer').hidden = true;
}

async function openViewer(attachment) {
  closeViewer();
  const mine = viewerRun;
  const current = () => mine === viewerRun;
  const status = message => { if (current()) $('viewer-status').textContent = message; };

  $('viewer').hidden = false;
  $('viewer-name').textContent = attachment.name;
  $('viewer-download').onclick = () => download(attachment).catch(err => notify(err.message, true));
  status('Connecting...');

  const video = attachment.kind === 'video';
  const media = el(video ? 'video' : 'img');
  if (video) {
    media.controls = media.autoplay = media.playsInline = true;
    viewerCleanup.push(() => { media.pause(); media.removeAttribute('src'); media.load(); });
  } else {
    media.alt = attachment.name;
  }
  $('viewer-body').append(media);

  const showBlob = blob => {
    const url = URL.createObjectURL(blob);
    viewerCleanup.push(() => URL.revokeObjectURL(url));
    media.src = url;
  };

  let source = 'server';
  const useServer = async () => {
    if (!current()) return;
    if (attachment.p2p) return status('The sender has to be online with Mystro Chat open.');
    const at = video ? media.currentTime : 0;
    source = 'server';
    try {
      const url = await serverUrl(attachment);
      if (!current()) return;
      media.src = url;
      if (at) media.addEventListener('loadedmetadata', () => { media.currentTime = at; }, { once: true });
      status('Showing the copy saved on the server');
    } catch (err) {
      status(err.message);
    }
  };

  media.addEventListener('error', () => {
    if (source === 'direct') useServer();
    else status('This could not be shown here. Try downloading it.');
  });

  const own = await sentFile(attachment.id);
  if (!current()) return;
  if (own) {
    source = 'own';
    showBlob(own.slice(0, own.size, attachment.mime));
    return status('Your copy');
  }

  try {
    if (video && !navigator.serviceWorker?.controller) throw new Error('No streaming yet.');
    if (!video && attachment.size > 200 * MB) throw new Error('Too big to hold.');
    const peer = await connectPeer(attachment.id);
    if (!current()) return peer.close();
    viewerCleanup.push(peer.close);
    source = 'direct';
    if (video) {
      const id = crypto.randomUUID();
      streams.set(id, { peer, attachment, fail: useServer });
      viewerCleanup.push(() => streams.delete(id));
      media.src = `p2p/${id}`;
      status('Playing directly from the sender');
    } else {
      const pieces = [];
      await peer.read(0, attachment.size, piece => pieces.push(piece));
      if (!current()) return;
      showBlob(new Blob(pieces, { type: attachment.mime }));
      status('Received directly from the sender');
    }
  } catch {
    await useServer();
  }
}

if (navigator.serviceWorker) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', async event => {
    if (event.data?.type !== 'p2p-range') return;
    const port = event.ports[0];
    const stream = streams.get(event.data.id);
    if (!stream) return port.postMessage({ status: 404 });
    const { size, mime } = stream.attachment;
    try {
      const [, from, to] = /bytes=(\d*)-(\d*)/.exec(event.data.range || 'bytes=0-');
      const start = from ? Number(from) : Math.max(0, size - Number(to));
      const end = Math.min(from && to ? Number(to) + 1 : size, size, start + MB);
      const pieces = [];
      await stream.peer.read(start, end, piece => pieces.push(piece));
      const body = await new Blob(pieces).arrayBuffer();
      port.postMessage({
        status: 206,
        headers: {
          'Content-Type': mime,
          'Content-Length': String(body.byteLength),
          'Content-Range': `bytes ${start}-${end - 1}/${size}`,
          'Accept-Ranges': 'bytes',
        },
        body,
      }, [body]);
    } catch {
      port.postMessage({ status: 502 });
      stream.fail();
    }
  });
  navigator.serviceWorker.startMessages();
}

$('viewer-close').addEventListener('click', closeViewer);
$('viewer').addEventListener('click', event => {
  if (event.target === $('viewer') || event.target === $('viewer-body')) closeViewer();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeViewer();
});

// ---------- Attachments in the conversation ----------

const previews = new Map(); // attachment id -> { url, still } already loaded
let previewQueue = Promise.resolve();

// Keeps the chat at the bottom unless the person has scrolled up to read
function stayAtBottom(added) {
  const box = $('messages');
  if (box.scrollHeight - box.scrollTop - box.clientHeight <= added + 80) box.scrollTop = box.scrollHeight;
}

// still: a picture standing in for a video (the first frame of a sender's video)
function showPreview(tile, url, still) {
  const video = tile.attachment.kind === 'video';
  const media = el(video && !still ? 'video' : 'img', 'preview');
  const fallback = [...tile.childNodes];
  media.addEventListener('error', () => {
    tile.classList.remove('media');
    tile.replaceChildren(...fallback);
  });
  media.addEventListener(video && !still ? 'loadedmetadata' : 'load', () => stayAtBottom(media.offsetHeight));
  if (video && !still) {
    media.muted = media.playsInline = true;
    media.preload = 'metadata';
    media.src = `${url}#t=0.1`;
  } else {
    media.alt = tile.attachment.name;
    media.src = url;
  }
  tile.classList.add('media');
  tile.replaceChildren(media, ...(video ? [el('span', 'play-badge', '▶')] : []));
}

async function peerImage(attachment) {
  if (attachment.size > 50 * MB) throw new Error('Too big to show.');
  const peer = await connectPeer(attachment.id);
  try {
    const pieces = [];
    await peer.read(0, attachment.size, piece => pieces.push(piece));
    return URL.createObjectURL(new Blob(pieces, { type: attachment.mime }));
  } finally {
    peer.close();
  }
}

// Reads just enough of the sender's video to draw its first frame
async function peerFrame(attachment) {
  if (!navigator.serviceWorker?.controller) throw new Error('No streaming yet.');
  const peer = await connectPeer(attachment.id);
  const id = crypto.randomUUID();
  const video = el('video');
  try {
    streams.set(id, { peer, attachment, fail() {} });
    video.muted = video.playsInline = true;
    video.preload = 'auto';
    await new Promise((resolve, reject) => {
      setTimeout(() => reject(new Error('Too slow.')), 15000);
      video.onloadeddata = resolve;
      video.onerror = reject;
      video.src = `p2p/${id}`;
    });
    const canvas = el('canvas');
    canvas.width = Math.min(640, video.videoWidth);
    canvas.height = Math.round(video.videoHeight * canvas.width / video.videoWidth);
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.8);
  } finally {
    streams.delete(id);
    video.removeAttribute('src');
    video.load();
    peer.close();
  }
}

async function loadPreview(tile) {
  const attachment = tile.attachment;
  const saved = previews.get(attachment.id);
  if (saved) return showPreview(tile, saved.url, saved.still);
  const keep = (url, still) => {
    previews.set(attachment.id, { url, still });
    showPreview(tile, url, still);
  };
  try {
    const own = await sentFile(attachment.id);
    if (own) return keep(URL.createObjectURL(own.slice(0, own.size, attachment.mime)), false);
    // Server links expire, so they are not remembered
    if (!attachment.p2p) return showPreview(tile, await serverUrl(attachment), false);
    // From the sender, one at a time
    previewQueue = previewQueue.then(async () => {
      if (!tile.isConnected) return;
      if (attachment.kind === 'image') keep(await peerImage(attachment), false);
      else keep(await peerFrame(attachment), true);
    }).catch(() => {});
  } catch {} // the tile with the file's name stays
}

// Only load what is scrolled into view, to save bandwidth
const previewWatcher = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    previewWatcher.unobserve(entry.target);
    loadPreview(entry.target);
  }
}, { rootMargin: '200px' });

// One attachment, used by messages and announcements
function attachmentView(attachment) {
  const viewable = attachment.kind !== 'file';
  const tile = el(viewable ? 'button' : 'div', 'attachment-tile');
  const icon = { image: '🖼️', video: '🎬' }[attachment.kind] || '📄';
  tile.append(
    el('span', 'attachment-icon', icon),
    el('span', 'attachment-name', attachment.name),
    el('span', 'attachment-info', sizeText(attachment.size) + (viewable ? ' · Click to view' : '')));
  if (viewable) {
    tile.type = 'button';
    tile.title = attachment.name;
    tile.attachment = attachment;
    tile.addEventListener('click', () => openViewer(attachment));
    if (!attachment.removed) previewWatcher.observe(tile);
  }

  const button = el('button', 'attachment-download', '⬇');
  button.type = 'button';
  button.title = 'Download';
  button.setAttribute('aria-label', `Download ${attachment.name}`);
  button.addEventListener('click', () => run(button, () => download(attachment)));

  const row = el('div', 'attachment');
  row.append(tile, button);
  if (!attachment.p2p) return row;
  const group = el('div', 'p2p-file');
  group.append(row, el('span', 'p2p-note', `P2P only · ${sizeText(attachment.size)} · sender must be online`));
  return group;
}

const renderBeforeFiles = renderMessage;
renderMessage = function (message) {
  const last = $('messages').lastElementChild;
  renderBeforeFiles(message);
  const wrapper = $('messages').lastElementChild;
  const attachment = message.attachment;
  if (!attachment || wrapper === last) return;

  if (!message.text) wrapper.querySelector('.message-text').remove();
  wrapper.querySelector('.message-time').before(attachmentView(attachment));
  $('messages').scrollTop = $('messages').scrollHeight;
};

// The + button works whenever the message box does
new MutationObserver(() => { $('attach-button').disabled = $('message-input').disabled; })
  .observe($('message-input'), { attributes: true, attributeFilter: ['disabled'] });

const showBeforeFiles = show;
show = function (view) {
  showBeforeFiles(view);
  if (view === 'home') return;
  closeViewer();
  uploading.forEach(controller => controller.abort());
  serving.forEach(pc => pc.close());
  serving.clear();
  sentFiles.clear();
  previews.forEach(item => URL.revokeObjectURL(item.url));
  previews.clear();
};

clearDownloads();
// start() is called at the end of gifs.js
