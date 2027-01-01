const version = "64f7e7a367341fb1";
const files = ["/","/delta.js","/icon-192.png","/icon-512.png","/manifest.webmanifest","/pair.css","/pair.js","/reader.css","/reader.js","/relays.json","/rolldown-runtime.js","/scan.js","/secure.js","/stream.js","/terminal-engine.js"];
const cacheName = "soviff-" + version;

addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) =>
        cache.addAll(files.map((url) => new Request(url, { cache: "reload" }))),
      )
      .then(() => skipWaiting()),
  );
});

addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith("soviff-") && name !== cacheName)
            .map((name) => caches.delete(name)),
        ),
      ),
  );
});

addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== "GET" ||
    url.origin !== location.origin ||
    !files.includes(url.pathname)
  )
    return;
  event.respondWith(
    caches
      .open(cacheName)
      .then((cache) => cache.match(url.pathname))
      .then((cached) => cached || fetch(event.request)),
  );
});
