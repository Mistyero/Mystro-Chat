// Mystro Chat: live messaging over WebSocket (ws://127.0.0.1:3000/ws)
const { WebSocketServer } = require('ws');
const { db, sha256, findSession } = require('./db');

const MAX_TEXT = 4000;

module.exports = function attachChat(server, config) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 });
  const online = new Map(); // user id -> set of that user's open connections

  const send = (ws, data) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(data));
  const sendToUser = (id, data) => online.get(id)?.forEach(ws => send(ws, data));
  const broadcast = data => online.forEach((set, id) => sendToUser(id, data));

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    if (req.url !== '/ws') return socket.destroy();
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
  });

  // The first message must be the login token (kept out of the URL so it is not logged)
  function signIn(ws, message) {
    const tokenHash = message.type === 'auth' && typeof message.token === 'string' && sha256(message.token);
    const user = tokenHash && findSession(tokenHash);
    if (!user) return ws.close(4001, 'Not signed in');
    clearTimeout(ws.authTimer);
    ws.user = user;
    ws.tokenHash = tokenHash;
    const first = !online.has(user.id);
    if (first) online.set(user.id, new Set());
    online.get(user.id).add(ws);
    send(ws, { type: 'ready', username: user.username, storeMessages: config.storeMessages });
    if (first) broadcast({ type: 'presence', username: user.username, online: true });
  }

  const handlers = {
    users(ws) {
      const rows = db.prepare("SELECT id, username, name FROM users WHERE status = 'active' AND id != ?").all(ws.user.id);
      send(ws, {
        type: 'users',
        users: rows.map(({ id, username, name }) => ({ username, name, online: online.has(id) })),
      });
    },

    message(ws, { to, text, clientId }) {
      const reject = error => send(ws, { type: 'error', error, clientId });
      if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT) {
        return reject(`Messages must be 1-${MAX_TEXT} characters.`);
      }
      const target = typeof to === 'string' &&
        db.prepare("SELECT id, username FROM users WHERE username = ? AND status = 'active'").get(to);
      if (!target || target.id === ws.user.id) return reject('No such user.');
      if (!config.storeMessages && !online.has(target.id)) return reject('That person is offline.');

      const sentAt = Date.now();
      const id = config.storeMessages
        ? Number(db.prepare('INSERT INTO messages (sender_id, recipient_id, body, sent_at) VALUES (?, ?, ?, ?)')
          .run(ws.user.id, target.id, text, sentAt).lastInsertRowid)
        : null;
      const data = { type: 'message', id, from: ws.user.username, to: target.username, text, sentAt };
      sendToUser(target.id, data);
      // The sender's other tabs and devices get a copy; this tab gets it with its clientId
      online.get(ws.user.id).forEach(other => send(other, other === ws ? { ...data, clientId } : data));
    },

    // Saved messages newer than the last one this device has
    sync(ws, { after }) {
      const rows = db.prepare(`
        SELECT m.id, s.username AS "from", r.username AS "to", m.body AS text, m.sent_at AS sentAt
        FROM messages m JOIN users s ON s.id = m.sender_id JOIN users r ON r.id = m.recipient_id
        WHERE m.id > ? AND (m.sender_id = ? OR m.recipient_id = ?)
        ORDER BY m.id LIMIT 201`).all(Number.isSafeInteger(after) ? after : 0, ws.user.id, ws.user.id);
      send(ws, { type: 'sync', messages: rows.slice(0, 200), more: rows.length > 200 });
    },
  };

  wss.on('connection', ws => {
    ws.alive = true;
    ws.count = 0;
    ws.authTimer = setTimeout(() => ws.close(4001, 'Not signed in'), 5000);
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {}); // bad or oversized data: ws closes the connection itself

    ws.on('message', (raw, isBinary) => {
      if (ws.readyState !== ws.OPEN) return;
      try {
        const message = JSON.parse(isBinary ? '' : raw.toString());
        if (!ws.user) return signIn(ws, message);
        if (!findSession(ws.tokenHash)) return ws.close(4001, 'Not signed in');
        if (++ws.count > 30) return send(ws, { type: 'error', error: 'Slow down.', clientId: message.clientId });
        if (Object.hasOwn(handlers, message.type)) handlers[message.type](ws, message);
      } catch (err) {
        if (err instanceof SyntaxError || err instanceof TypeError) return ws.close(1008, 'Bad message');
        console.error(err);
        send(ws, { type: 'error', error: 'Server error.' });
      }
    });

    ws.on('close', () => {
      clearTimeout(ws.authTimer);
      const set = ws.user && online.get(ws.user.id);
      if (!set) return;
      set.delete(ws);
      if (set.size) return;
      online.delete(ws.user.id);
      broadcast({ type: 'presence', username: ws.user.username, online: false });
    });
  });

  // Reset the 30-per-10-seconds limit
  setInterval(() => wss.clients.forEach(ws => { ws.count = 0; }), 10000).unref();

  // Drop connections that stopped answering (closed lid, lost Wi-Fi)
  setInterval(() => wss.clients.forEach(ws => {
    if (!ws.alive) return ws.terminate();
    ws.alive = false;
    ws.ping();
  }), 30000).unref();

  return {
    // Tell the owner right away that someone is waiting
    notifyOwners(data) {
      online.forEach((set, id) => { if ([...set][0]?.user.is_owner) sendToUser(id, data); });
    },
    disconnect(tokenHash) {
      wss.clients.forEach(ws => { if (ws.tokenHash === tokenHash) ws.close(4001, 'Signed out'); });
    },
  };
};
