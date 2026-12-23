// Opens Caja without connection. The build fills in VERSION and FILES (see scripts/cashier-offline-plugin.mjs).
const cacheName = `caja-${VERSION}`;
const page = new URL("./", self.location).href;
const pageTimeoutMs = 4000;

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    // All or nothing: a version that could not be downloaded whole never replaces the saved one.
    await cache.addAll([page, ...FILES].map((file) => new Request(new URL(file, page), { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith("caja-") && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

async function openPage(request) {
  try {
    const response = await fetch(request, { signal: AbortSignal.timeout(pageTimeoutMs) });
    if (response.ok || response.type === "opaqueredirect") return response;
  } catch {
    // Without connection the saved page opens.
  }
  return await caches.match(page, { cacheName }) ?? fetch(request);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    const { origin, pathname } = new URL(request.url);
    if (origin + pathname === page) event.respondWith(openPage(request));
  } else {
    event.respondWith(caches.match(request, { cacheName }).then((saved) => saved ?? fetch(request)));
  }
});
