import { SHELL_CACHE_PREFIX, TILE_CACHE_PREFIX } from '@/lib/offline-keys';

/*
 * Starts the service worker (see sw/sw.ts). In the built app it is always on. In the dev server it
 * is off, and an old one left from trying it is removed, so development never serves stale files;
 * to try it there, start the dev server with VITE_ENABLE_SW=true.
 */

const enabled = import.meta.env.PROD || import.meta.env.VITE_ENABLE_SW === 'true';

export function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator)) return;
  if (enabled) {
    window.addEventListener('load', () => {
      void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
    });
    return;
  }
  void navigator.serviceWorker
    .getRegistrations()
    .then((all) => Promise.all(all.map((registration) => registration.unregister())))
    .then(() => (typeof caches === 'undefined' ? [] : caches.keys()))
    .then((names) =>
      Promise.all(
        names
          .filter((n) => n.startsWith(SHELL_CACHE_PREFIX) || n.startsWith(TILE_CACHE_PREFIX))
          .map((n) => caches.delete(n)),
      ),
    )
    .catch(() => undefined);
}
