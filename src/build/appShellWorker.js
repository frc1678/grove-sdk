// A Grove app's service worker: keeps the app's own files on the device so
// that opening the app does not wait on the network for them.
//
// groveAppShell() (./appShell.js) writes this file into the build as sw.js;
// it is never imported. Without it, every launch fetches the page (through
// the Grove's proxy) and then the script before anything can be drawn. With
// it, both come from the device.
//
// It handles three kinds of request and nothing else:
//
//   - Files under assets/. Vite names them by content hash, so a name never
//     changes meaning: once fetched they are served from the cache for good.
//   - Page loads. Every page is the same index.html (a single-page app), so
//     the cached copy is served at once, and a fresh copy is fetched behind
//     it for next time.
//   - The app's own images (its icon, in the header of every page), on the
//     same terms as the page.
//
// The cost of the second rule: a new deploy is picked up one launch late.
// The launch after a deploy still shows the previous build, fetches the new
// page and its files in the background, and the launch after that runs them.
// A reload is the exception: it gets the current page. Data is never served
// from here; Convex traffic is a websocket to another origin and never reaches
// this file.
//
// Every Grove app shares one origin, and so one set of caches: the cache is
// named for this worker's scope so that two apps never read each other's.
//
// To retire this worker, ship a sw.js whose activate handler deletes the
// cache and calls self.registration.unregister(). Deleting the file alone
// leaves installed copies running.

const SCOPE = new URL(self.registration.scope).pathname; // "/chime/"
const FAMILY = "grove-shell-";
const CACHE = `${FAMILY}v1:${SCOPE}`;
const SHELL = new URL(SCOPE, self.location.origin).href;
const ASSETS = `${SCOPE}assets/`;
// Paths under the scope that are not pages of the app: its HTTP API, and
// whatever groveAppShell({ except }) names (a static page in public/, an
// HTTP route). Replaced at build time.
const EXCEPT = ["api/"].concat(/*__EXCEPT__*/ []).map((path) => `${SCOPE}${path}`);

function isHtml(response) {
  return (response.headers.get("content-type") || "").includes("text/html");
}

// Static hosting answers an unknown path with index.html and a 200, so a
// missing asset would otherwise be cached as a page and served as script.
function isGoodAsset(response) {
  return response.ok && response.type === "basic" && !isHtml(response);
}

function isGoodShell(response) {
  return response.ok && response.type === "basic" && !response.redirected && isHtml(response);
}

function assetUrlsIn(html) {
  const urls = new Set();
  const pattern = /(?:src|href)="([^"]+)"/g;
  for (let match = pattern.exec(html); match !== null; match = pattern.exec(html)) {
    const url = new URL(match[1], SHELL);
    if (url.origin === self.location.origin && url.pathname.startsWith(ASSETS)) {
      urls.add(url.href);
    }
  }
  return [...urls];
}

// How many asset files are kept beyond the ones the current page names: at
// least this many, and at least one more build's worth, so a page still
// running the previous build finds its own files. Not for ever.
const SPARE_ASSETS = 60;

// The page on screen comes first: its own files and its data share the
// connection with whatever is fetched here, and on a slow one a whole build
// arriving at the same moment holds the data back by seconds. So a page load
// only notes that a refresh is owed, and the page asks for it once it has
// loaded (GroveProvider, registerAppShell). The wait is the page's because a
// browser may stop a worker that is only waiting.
//
// A page may never ask: it was closed at once, it is from before this
// arrangement, or its build is broken, which is when a refresh matters most.
// The next page load then finds the last one's refresh still owed, and does
// it straight away.
const REFRESH = "grove-shell:refresh";
const OWED = `${SHELL}?grove-shell-owed`;

// Files a page has asked for and that are on their way into the cache, so
// keepBuild does not download them a second time.
const arriving = new Map();

function keep(cache, url, response) {
  const kept = cache.put(url, response).finally(() => arriving.delete(url));
  arriving.set(url, kept);
  return kept;
}

async function fetchShell() {
  const response = await fetch(SHELL, { cache: "no-cache", credentials: "same-origin" });
  return isGoodShell(response) ? response : null;
}

// Keep the page, but only once every file it names is on the device. The
// page names the whole build (groveAppShell lists the lazy parts too), so a
// cached page can always run all of itself: with no network, and after a
// later deploy has taken its files off the server.
async function keepBuild(response) {
  const cache = await caches.open(CACHE);
  const wanted = assetUrlsIn(await response.clone().text());
  const have = await Promise.all(
    wanted.map(async (url) => {
      try {
        await arriving.get(url);
        if ((await cache.match(url)) !== undefined) return true;
        const asset = await fetch(url, { credentials: "same-origin" });
        if (!isGoodAsset(asset)) return false;
        await cache.put(url, asset);
        return true;
      } catch {
        return false;
      }
    }),
  );
  // With a file missing the page is not kept: the copy already on the
  // device, whole, stays the one launches start from.
  if (have.includes(false)) return;
  await cache.put(SHELL, response);
  // Oldest first, which is the order the cache lists them in, and never a
  // file the page just cached names.
  const assets = (await cache.keys()).filter((request) => new URL(request.url).pathname.startsWith(ASSETS));
  const spare = Math.max(SPARE_ASSETS, wanted.length);
  const others = assets.filter((request) => !wanted.includes(request.url));
  for (const request of others.slice(0, Math.max(0, others.length - spare))) {
    await cache.delete(request);
  }
}

async function fetchBuild() {
  const response = await fetchShell();
  if (response === null) return;
  await keepBuild(response);
  await (await caches.open(CACHE)).delete(OWED);
}

// One at a time, however many tabs ask.
let refreshing = null;
function refreshShell() {
  refreshing ??= fetchBuild()
    .catch(() => null)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

async function refreshIfOwed(cache) {
  if ((await cache.match(OWED)) !== undefined) await refreshShell();
  else await cache.put(OWED, new Response(""));
}

self.addEventListener("message", (event) => {
  if (event.data === REFRESH) event.waitUntil(refreshShell());
});

self.addEventListener("install", (event) => {
  // Best effort: a failed first fill only means the next launch uses the
  // network, as every launch did before. A new version of this file finds a
  // build already here, and leaves replacing it to the page.
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      if ((await cache.match(SHELL)) === undefined) await refreshShell();
    })().catch(() => null),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Earlier versions of this app's cache, and the cache an app kept
      // under its own name ("chime-shell-v1") before this file was shared.
      const own = `${SCOPE.replaceAll("/", "")}-shell-`;
      for (const name of await caches.keys()) {
        const earlier = name.startsWith(FAMILY) && name.endsWith(`:${SCOPE}`) && name !== CACHE;
        if (earlier || name.startsWith(own)) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

async function assetFromCache(event) {
  const { request } = event;
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request.url);
  if (cached !== undefined) return cached;
  const response = await fetch(request);
  // The page gets the file as it arrives; a full disk costs the copy, not
  // the page.
  if (isGoodAsset(response)) event.waitUntil(keep(cache, request.url, response.clone()).catch(() => null));
  return response;
}

// A reload is someone asking for the newest page (the reload button, pull to
// refresh, an app's own "updated, reload" prompt), and is the one page load
// worth the network: it gets the current build, and the device's copy only
// if the network fails. The browser marks a reload's request "no-cache".
function isReload(request) {
  return request.cache === "no-cache" || request.cache === "reload";
}

async function shellFromCache(event) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(SHELL);
  event.waitUntil(refreshIfOwed(cache).catch(() => null));
  if (cached !== undefined && !isReload(event.request)) {
    return cached;
  }
  const fresh = await fetchShell().catch(() => null);
  return fresh ?? cached ?? fetch(event.request);
}

async function imageFromCache(event) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(event.request.url);
  const fresh = fetch(event.request).then(async (response) => {
    if (isGoodAsset(response)) await cache.put(event.request.url, response.clone());
    return response;
  });
  if (cached !== undefined) {
    event.waitUntil(fresh.catch(() => null));
    return cached;
  }
  return fresh;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE)) return;
  if (EXCEPT.some((prefix) => url.pathname.startsWith(prefix))) return;
  if (url.pathname.startsWith(ASSETS)) {
    event.respondWith(assetFromCache(event));
  } else if (request.mode === "navigate" && !/\.[a-z0-9]+$/i.test(url.pathname)) {
    // A page, not a file opened in its own tab (the icon, the manifest).
    event.respondWith(shellFromCache(event));
  } else if (request.destination === "image") {
    event.respondWith(imageFromCache(event));
  }
});
