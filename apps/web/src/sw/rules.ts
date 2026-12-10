/*
 * What the service worker (sw.ts) caches, and when. Pure, so the rules can be tested without a
 * browser. The worker keeps two kinds of thing and nothing else:
 *
 *  - the app's own files (the shell): the page and its scripts, styles and fonts, the same for
 *    everyone, so the app opens with no network;
 *  - map tiles the person has viewed, in a cache named after them. Tiles can differ by viewer
 *    (fog of war hides parts of a map from players), so one person's tiles are never in reach of
 *    another: the cache name carries the user id, and it is deleted on sign-out.
 *
 * It never touches anything else under /api: no JSON, no sign-in, no websocket, nothing that sets
 * a cookie.
 */

export const SHELL_PREFIX = 'atlas-shell-';
export const TILE_PREFIX = 'atlas-tiles-';
export const META_CACHE = 'atlas-meta';
export const USER_ENTRY = '/__atlas/user';

/** Most tiles kept per person, and most bytes (200 MB); the least recently used go first. */
export const MAX_TILES = 4000;
export const MAX_TILE_BYTES = 200 * 1024 * 1024;
/** A hit is only written down as a use when the last note is older than this. */
export const TOUCH_AFTER_MS = 10 * 60 * 1000;

const TILE_PATH = /^\/api\/(?:[^/]+\/)*maps\/[^/]+\/tiles\/\d+\/\d+\/\d+$/;

export const tileCache = (userId: string) => `${TILE_PREFIX}${userId}`;

/** A user id the worker will put in a cache name: plain characters only. */
export const isSafeUserId = (value: string | null | undefined): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

export function isTileRequest(method: string, url: URL, origin: string): boolean {
  return method === 'GET' && url.origin === origin && TILE_PATH.test(url.pathname);
}

/** The app's own address space: everything on this origin that is not the API. */
const isApi = (path: string) => path === '/api' || path.startsWith('/api/');

/** What to do with a request that is not a tile. */
export type ShellAction = 'page' | 'asset' | 'skip';

export function shellAction(
  method: string,
  url: URL,
  origin: string,
  mode: string,
  accept: string,
): ShellAction {
  if (method !== 'GET' || url.origin !== origin || isApi(url.pathname)) return 'skip';
  if (url.pathname === '/sw.js') return 'skip';
  if (mode === 'navigate' || accept.includes('text/html')) return 'page';
  // Built files have the hash of their content in the name; the rest of the public files do not
  // change often and are kept as they were last fetched.
  return 'asset';
}

/** Whether a response may be kept: a plain success, with no cookies set and nothing private. */
export function mayStore(status: number, headers: { get(name: string): string | null }): boolean {
  if (status !== 200) return false;
  if (headers.get('set-cookie')) return false;
  const control = (headers.get('cache-control') ?? '').toLowerCase();
  return !control.includes('no-store');
}

/**
 * Whether a kept tile can be served without asking the server. Tiles of a map nobody hides
 * anything on never change (the server marks them `immutable`); a tile that is hidden in part
 * (fog) depends on what has been revealed, so it is asked for first and the kept one is only a
 * fallback when there is no network.
 */
export const servesWithoutAsking = (cacheControl: string | null): boolean =>
  (cacheControl ?? '').toLowerCase().includes('immutable');

export interface KeptTile {
  url: string;
  size: number;
  /** When it was last used, in milliseconds. */
  at: number;
}

/** Which kept tiles to delete to get back under the limits, least recently used first. */
export function tilesToEvict(
  tiles: readonly KeptTile[],
  maxTiles = MAX_TILES,
  maxBytes = MAX_TILE_BYTES,
): string[] {
  let count = tiles.length;
  let bytes = tiles.reduce((sum, tile) => sum + tile.size, 0);
  const out: string[] = [];
  for (const tile of [...tiles].sort((a, b) => a.at - b.at)) {
    if (count <= maxTiles && bytes <= maxBytes) break;
    out.push(tile.url);
    count -= 1;
    bytes -= tile.size;
  }
  return out;
}

/** Which caches to delete when the worker starts a new version or learns who is signed in. */
export function cachesToDelete(
  names: readonly string[],
  currentShell: string,
  userId: string | null,
): string[] {
  return names.filter((name) => {
    if (name.startsWith(SHELL_PREFIX)) return name !== currentShell;
    if (name.startsWith(TILE_PREFIX)) return !userId || name !== tileCache(userId);
    return false;
  });
}
