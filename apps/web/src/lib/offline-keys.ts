/*
 * What this browser keeps for working without a connection is kept per person: the name of every
 * store, cache and key carries the user id, so one person on a shared computer never meets
 * another's text or maps, and signing out (or a different person signing in) clears the lot. Pure,
 * so the naming can be tested.
 */

/** The prefix of the IndexedDB databases that hold live documents (one each). */
export const ROOM_DB_PREFIX = 'atlas-live:';

/** The name of one live document's database on this device. */
export const roomKey = (userId: string, docName: string) => `${ROOM_DB_PREFIX}${userId}:${docName}`;

/** Keys in the key-value store, by what they hold. */
export const baseKey = (room: string) => `base:${room}`;
export const copyKey = (room: string) => `copy:${room}`;
export const roomListKey = (room: string) => `room:${room}`;
export const draftKey = (userId: string, sceneId: string) => `draft:${userId}:scene:${sceneId}`;
export const queryCacheKey = (userId: string) => `queries:${userId}`;

/** Who was last signed in on this device (a user id, in local storage). */
export const OWNER_STORAGE_KEY = 'atlas-offline-owner';
/** The last signed-in person's name and id, for opening the app with no connection. */
export const SESSION_STORAGE_KEY = 'atlas-offline-session';

/** The cache that holds the map tiles one person has viewed. */
export const TILE_CACHE_PREFIX = 'atlas-tiles-';
export const tileCacheName = (userId: string) => `${TILE_CACHE_PREFIX}${userId}`;
/** The cache the page uses to tell the service worker who is signed in. */
export const META_CACHE = 'atlas-meta';
/** The cache of the app's own files (the same for everyone; nothing personal in it). */
export const SHELL_CACHE_PREFIX = 'atlas-shell-';

/** Which of the cache names are to be deleted when `userId` (or nobody, with null) is signed in. */
export function cachesToDrop(names: readonly string[], userId: string | null): string[] {
  const keep = userId ? tileCacheName(userId) : null;
  return names.filter(
    (name) => (name.startsWith(TILE_CACHE_PREFIX) && name !== keep) || name === META_CACHE,
  );
}
