/// <reference lib="webworker" />
import {
  cachesToDelete,
  isSafeUserId,
  isTileRequest,
  mayStore,
  META_CACHE,
  servesWithoutAsking,
  shellAction,
  SHELL_PREFIX,
  TOUCH_AFTER_MS,
  tileCache,
  tilesToEvict,
  USER_ENTRY,
  type KeptTile,
} from './rules';

/*
 * The service worker: opens the app with no network, and keeps the map tiles a person has viewed.
 * What it keeps and why is in rules.ts. It is built from this file by the build (see vite.config.ts)
 * and served at /sw.js, which is its scope (the whole site).
 */

declare const self: ServiceWorkerGlobalScope;
/** Replaced by the build: a name that changes with every build, and the files to keep (JSON). */
declare const BUILD_ID: string;
declare const PRECACHE_JSON: string;

const SHELL = `${SHELL_PREFIX}${BUILD_ID}`;
const AT = 'x-atlas-at';

self.addEventListener('install', (event) => {
  // Not skipping the wait: a new version starts when every tab of the old one is closed, so a page
  // never finds its scripts replaced under it.
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      await cache.add(new Request('/', { cache: 'reload' }));
      // The files are fetched one by one; a file that fails is left to be kept when first used.
      await Promise.all(
        (JSON.parse(PRECACHE_JSON) as string[]).map((file) =>
          cache.add(file).catch(() => undefined),
        ),
      );
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const userId = await signedInUser();
      for (const name of cachesToDelete(await caches.keys(), SHELL, userId)) {
        await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

/** Who the page said is signed in; null when nobody (then no tiles are kept). */
async function signedInUser(): Promise<string | null> {
  const meta = await caches.open(META_CACHE);
  const entry = await meta.match(USER_ENTRY);
  const id = entry ? await entry.text() : null;
  return isSafeUserId(id) ? id : null;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (isTileRequest(request.method, url, self.location.origin)) {
    event.respondWith(tile(request));
    return;
  }
  const action = shellAction(
    request.method,
    url,
    self.location.origin,
    request.mode,
    request.headers.get('accept') ?? '',
  );
  if (action === 'page') event.respondWith(page(request));
  else if (action === 'asset') event.respondWith(asset(request));
});

/** The page: from the network when there is one (and keep it), else the kept front page. */
async function page(request: Request): Promise<Response> {
  const cache = await caches.open(SHELL);
  try {
    const response = await fetch(request);
    // Only the front page itself is the app; an answer for another address (an error page, say)
    // is passed on as it is. The app's routes all answer with the same page.
    if (response.ok && response.headers.get('content-type')?.includes('text/html')) {
      if (mayStore(response.status, response.headers)) {
        void cache.put('/', response.clone());
      }
    }
    return response;
  } catch {
    const kept = await cache.match('/');
    if (kept) return kept;
    throw new Error('Offline and the app is not kept yet');
  }
}

/** The app's files: the kept one first, else the network (and keep it). */
async function asset(request: Request): Promise<Response> {
  const cache = await caches.open(SHELL);
  const kept = await cache.match(request);
  if (kept) return kept;
  const response = await fetch(request);
  // A file that is missing is answered with the front page by the server; that is not the file.
  const isPage = response.headers.get('content-type')?.includes('text/html');
  if (!isPage && mayStore(response.status, response.headers))
    void cache.put(request, response.clone());
  return response;
}

// ---- Map tiles ----------------------------------------------------------------------

let sinceCheck = 0;

async function tile(request: Request): Promise<Response> {
  const userId = await signedInUser();
  // With nobody known to be signed in, nothing is kept or served from a cache.
  if (!userId) return fetch(request);
  const cache = await caches.open(tileCache(userId));
  const key = request.url;
  const kept = await cache.match(key);
  if (kept && servesWithoutAsking(kept.headers.get('cache-control'))) {
    void touch(cache, key, kept);
    return kept;
  }
  try {
    const response = await fetch(request);
    if (mayStore(response.status, response.headers)) await keep(cache, key, response.clone());
    return response;
  } catch (error) {
    // No network: a kept tile of a hidden-in-part map is better than a hole.
    if (kept) return kept;
    throw error;
  }
}

/** Keeps a tile with when it was used and how big it is, and trims the cache now and then. */
async function keep(cache: Cache, key: string, response: Response) {
  const body = await response.blob();
  const headers = new Headers(response.headers);
  headers.set(AT, String(Date.now()));
  await cache.put(key, new Response(body, { status: 200, headers }));
  sinceCheck += 1;
  if (sinceCheck >= 50) {
    sinceCheck = 0;
    await trim(cache);
  }
}

/** A tile used again is written down as new, but not at every use. */
async function touch(cache: Cache, key: string, kept: Response) {
  const at = Number(kept.headers.get(AT) ?? 0);
  if (Date.now() - at < TOUCH_AFTER_MS) return;
  const copy = kept.clone();
  await keep(cache, key, copy).catch(() => undefined);
}

async function trim(cache: Cache) {
  const tiles: KeptTile[] = [];
  for (const request of await cache.keys()) {
    const response = await cache.match(request);
    if (!response) continue;
    const size =
      Number(response.headers.get('content-length')) || (await response.clone().blob()).size;
    tiles.push({ url: request.url, size, at: Number(response.headers.get(AT) ?? 0) });
  }
  for (const url of tilesToEvict(tiles)) await cache.delete(url);
}
