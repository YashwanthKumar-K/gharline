/* GharLine minimal app-shell + Web Share Target service worker.
 * Honest scope: caches static app-shell assets only and temporarily stages
 * OS Share Sheet payloads locally until the app opens and routes them
 * (audio -> Calls consent gate; image/PDF -> Bills; text -> Call desk).
 * Never caches /api/* requests, never fakes background push notifications,
 * and never uploads shared audio without explicit two-party consent.
 */
const CACHE_NAME = "gharline-shell-v2";
const SHARE_CACHE_NAME = "gharline-share-inbox";
const SHARED_META_URL = "/__shared__/meta";
const SHARED_FILE_URL = "/__shared__/file";

const SHELL_ASSETS = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME && key !== SHARE_CACHE_NAME)
            .map((staleKey) => caches.delete(staleKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

function isStaticShellPath(pathname) {
  return (
    pathname === "/" ||
    pathname === "/index.html" ||
    pathname === "/manifest.webmanifest" ||
    pathname.startsWith("/assets/") ||
    pathname.startsWith("/icons/")
  );
}

async function handleShareTargetPost(request) {
  try {
    const formData = await request.formData();
    const title = String(formData.get("title") || "").trim();
    const text = String(formData.get("text") || "").trim();
    const sharedUrl = String(formData.get("url") || "").trim();
    const media = formData.get("media");

    const cache = await caches.open(SHARE_CACHE_NAME);
    await cache.delete(SHARED_FILE_URL);

    let fileMeta = null;
    if (media && typeof media !== "string" && typeof media.arrayBuffer === "function" && media.size > 0) {
      const contentType = media.type || "application/octet-stream";
      const fileName = media.name || "shared-file";
      const buf = await media.arrayBuffer();
      await cache.put(
        SHARED_FILE_URL,
        new Response(buf, {
          headers: {
            "Content-Type": contentType,
            "X-GharLine-Filename": encodeURIComponent(fileName),
          },
        })
      );
      fileMeta = {
        name: fileName,
        type: contentType,
        size: media.size,
      };
    }

    await cache.put(
      SHARED_META_URL,
      new Response(
        JSON.stringify({
          title,
          text,
          url: sharedUrl,
          file: fileMeta,
          receivedAt: new Date().toISOString(),
        }),
        { headers: { "Content-Type": "application/json" } }
      )
    );
  } catch {
    // Still redirect back into the app shell so the user never lands on a broken POST page.
  }
  return Response.redirect("/?shared=1", 303);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Handle Android/OS Web Share Target POST locally without touching /api/*
  if (request.method === "POST" && url.pathname === "/share-target") {
    event.respondWith(handleShareTargetPost(request));
    return;
  }

  if (request.method !== "GET") return;
  if (url.pathname.startsWith("/api/")) return;

  if (url.pathname === "/share-target") {
    event.respondWith(Response.redirect("/", 303));
    return;
  }

  // Navigation requests: network first, falling back to cached app shell offline.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok && response.type === "basic") {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put("/index.html", copy).catch(() => {});
            });
          }
          return response;
        })
        .catch(async () => {
          const cached =
            (await caches.match("/index.html")) || (await caches.match("/"));
          if (cached) return cached;
          return new Response(
            "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"/><title>GharLine Offline</title></head><body><h1>GharLine is offline</h1><p>Reconnect to the network to load your family desk.</p></body></html>",
            {
              status: 503,
              headers: { "Content-Type": "text/html; charset=utf-8" },
            }
          );
        })
    );
    return;
  }

  // Static app-shell assets (icons, manifest, Vite hashed bundles): cache first, update from network.
  if (isStaticShellPath(url.pathname)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response.ok && response.type === "basic") {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, copy).catch(() => {});
            });
          }
          return response;
        });
      })
    );
  }
});
