// ═══════════════════════════════════════════════════════════════════════════════
// SERVICE WORKER — Audio Recorder PWA
// ═══════════════════════════════════════════════════════════════════════════════
//
// HOSTING CONTEXT:
//   This app is hosted on an HTTPS domain. It requires internet ONLY on the
//   very first visit. After the service worker installs and caches the app
//   shell, the app works fully offline — no network requests are made for
//   the UI itself.
//
// AUDIO DATA:
//   Audio recordings NEVER leave the device. They are saved to the browser's
//   Origin Private File System (OPFS) or IndexedDB — both are local storage
//   mechanisms on the device. No audio is uploaded anywhere.
//
// CACHE STRATEGY:
//   - App shell (index.html, manifest.json, sw.js): Cache-first.
//     These are served from cache immediately. On next load after a network
//     fetch, if a newer version exists, the new cache takes over on next open.
//   - Everything else: Network-first, cache fallback.
//     Since this app has no external dependencies, "everything else" should
//     never be reached in normal operation.
//
// VERSIONING:
//   Bump CACHE_NAME whenever you update any file. Format: audio-recorder-vN
//   The activate step deletes all caches NOT matching this name, forcing
//   a clean install of the new shell.
//
// HOW OFFLINE WORKS AFTER FIRST VISIT:
//   1. User opens the page (requires internet).
//   2. Browser installs this service worker and pre-caches SHELL below.
//   3. On all future visits — online or offline — the shell is served from
//      cache. The microphone and storage APIs work without a network.
//   4. If you update files: bump CACHE_NAME, redeploy. Users get the new
//      version on their next online visit and subsequent offline uses.
//
// KNOWN CAVEAT:
//   If the user clears site data in browser settings, the cache is wiped.
//   The app will require an internet connection on next open.
// ═══════════════════════════════════════════════════════════════════════════════

// ── Cache version ─────────────────────────────────────────────────────────────
// IMPORTANT: bump this string every time you deploy updated files.
// Example: audio-recorder-v1 → audio-recorder-v2
const CACHE_NAME = 'audio-recorder-v2';

// ── App shell: files to pre-cache on install ──────────────────────────────────
// All paths are relative to the service worker's scope (same directory).
// These three files are the entire app. There are NO external CDN dependencies.
const SHELL = [
  './',           // root → resolves to index.html
  './index.html',
  './manifest.json',
  './sw.js',      // cache sw.js itself so the install step is fully offline-capable
];

// ── Install: pre-cache the app shell ─────────────────────────────────────────
// waitUntil keeps the SW in installing state until caching is done.
// skipWaiting activates immediately rather than waiting for old tabs to close.
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(SHELL))
      .then(() => {
        console.log('[SW] App shell cached. Version:', CACHE_NAME);
        return self.skipWaiting(); // take control without waiting
      })
      .catch(err => {
        // If caching fails (e.g. offline at install time), log and continue.
        // The user will need to reload online to get the cache.
        console.error('[SW] Shell cache failed:', err);
      })
  );
});

// ── Activate: delete stale caches ─────────────────────────────────────────────
// Called when the new SW takes over from the old one.
// We delete all caches that don't match CACHE_NAME to free space and
// prevent serving stale assets from old deployments.
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys
          .filter(k => k !== CACHE_NAME)
          .map(k => {
            console.log('[SW] Deleting old cache:', k);
            return caches.delete(k);
          })
      ))
      .then(() => {
        console.log('[SW] Activated. Controlling all clients.');
        return self.clients.claim(); // immediately control all open tabs
      })
  );
});

// ── Fetch: serve requests from cache or network ───────────────────────────────
// Strategy: Cache-first for GET requests (the entire app is pre-cached).
// This means zero network requests for the UI after install.
//
// Note: This app makes NO external requests. Media API and storage APIs
// (OPFS, IndexedDB) are browser-internal — no network involved.
self.addEventListener('fetch', event => {
  // Only intercept GET requests. POST/PUT etc. pass through unchanged.
  if (event.request.method !== 'GET') return;

  // Skip non-http(s) requests (e.g. chrome-extension://)
  const url = new URL(event.request.url);
  if (!url.protocol.startsWith('http')) return;

  // Skip requests to the Anthropic API or any other external origin
  // (there should be none in normal operation, but guard just in case)
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(event.request)
      .then(cached => {
        if (cached) {
          // Served from cache — fully offline.
          return cached;
        }

        // Not in cache (shouldn't happen for shell files): try network.
        return fetch(event.request)
          .then(networkResponse => {
            // Cache valid same-origin responses for future offline use.
            if (
              networkResponse &&
              networkResponse.status === 200 &&
              networkResponse.type === 'basic' // same-origin only
            ) {
              const clone = networkResponse.clone();
              caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
            }
            return networkResponse;
          })
          .catch(() => {
            // Network failed and not in cache.
            // For navigation requests, return the cached index.html as fallback.
            if (event.request.mode === 'navigate') {
              console.warn('[SW] Offline and not cached — returning index.html fallback');
              return caches.match('./index.html');
            }
            // For other requests (unlikely), return nothing useful.
            return new Response('Offline', { status: 503 });
          });
      })
  );
});

// ── Message: allow main thread to query SW version ───────────────────────────
// The main page can postMessage({ type: 'GET_VERSION' }) to get the cache name.
self.addEventListener('message', event => {
  if (event.data && event.data.type === 'GET_VERSION') {
    event.ports[0]?.postMessage({ version: CACHE_NAME });
  }
});
