// Serves an uploaded website from the files held by its open.html tab
const TYPES = {
  html: 'text/html', htm: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css',
  json: 'application/json', txt: 'text/plain', xml: 'application/xml', wasm: 'application/wasm',
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon', avif: 'image/avif', mp4: 'video/mp4',
  webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime', mp3: 'audio/mpeg', ogg: 'audio/ogg',
  wav: 'audio/wav', m4a: 'audio/mp4', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', vtt: 'text/vtt',
};
const UPLOAD = /\/viewer\/local\/([\w-]+)\/(.*)$/;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin) return;
  const direct = UPLOAD.exec(url.pathname);
  if (direct) return event.respondWith(serve(event.request, direct[1], direct[2]));
  // An uploaded page asking for "/something" means something in its own folder
  event.respondWith((async () => {
    const client = event.clientId && await self.clients.get(event.clientId);
    const from = client && UPLOAD.exec(new URL(client.url).pathname);
    return from ? serve(event.request, from[1], url.pathname.slice(1)) : fetch(event.request);
  })());
});

async function findFile(id, path) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const holder = windows.find(client => {
    const url = new URL(client.url);
    return url.pathname.endsWith('/viewer/open.html') && url.searchParams.get('id') === id;
  });
  if (!holder) return null;
  const channel = new MessageChannel();
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), 10000);
    channel.port1.onmessage = event => { clearTimeout(timer); resolve(event.data); };
    holder.postMessage({ type: 'file', path }, [channel.port2]);
  });
}

async function serve(request, id, address) {
  let path;
  try {
    path = decodeURIComponent(address);
  } catch {
    path = address;
  }
  if (path === '' || path.endsWith('/')) path += 'index.html';
  const file = await findFile(id, path);
  if (!file) return new Response('Not found', { status: 404 });

  const headers = {
    'Content-Type': TYPES[path.split('.').pop().toLowerCase()] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
  if (!range || !(range[1] || range[2])) {
    headers['Content-Length'] = String(file.size);
    return new Response(file, { headers });
  }
  const first = range[1] ? Number(range[1]) : Math.max(0, file.size - Number(range[2]));
  const last = range[1] && range[2] ? Math.min(Number(range[2]), file.size - 1) : file.size - 1;
  if (first > last) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${file.size}` } });
  headers['Content-Range'] = `bytes ${first}-${last}/${file.size}`;
  headers['Content-Length'] = String(last - first + 1);
  return new Response(file.slice(first, last + 1), { status: 206, headers });
}
