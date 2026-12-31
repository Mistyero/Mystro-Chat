// Mystro Chat: lets a video play while it arrives straight from the sender.
// The <video> asks for p2p/<id>; the open page fetches that part from the sender.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  const match = url.origin === location.origin && /\/p2p\/([\w-]+)$/.exec(url.pathname);
  if (match) event.respondWith(fromPage(event, match[1]));
});

async function fromPage(event, id) {
  const page = await self.clients.get(event.clientId);
  if (!page) return new Response(null, { status: 404 });

  const channel = new MessageChannel();
  const reply = new Promise(resolve => {
    const timer = setTimeout(() => resolve({ status: 504 }), 20000);
    channel.port1.onmessage = message => {
      clearTimeout(timer);
      resolve(message.data);
    };
  });
  page.postMessage({ type: 'p2p-range', id, range: event.request.headers.get('range') }, [channel.port2]);

  const { status, headers, body } = await reply;
  return new Response(body || null, { status, headers });
}
