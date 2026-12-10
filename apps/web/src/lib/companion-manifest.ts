/*
 * The web app manifest for the companion page. The file the page links to (public/manifest
 * .webmanifest) starts the installed app at /companion, which opens the world last used. While a
 * world's companion is open the page swaps in a manifest for that world (`worldManifest`), so
 * installing from there puts a world-named icon on the home screen that starts straight at that
 * world's companion page. Pure, so it can be tested.
 */

export interface WorldManifest {
  name: string;
  short_name: string;
  id: string;
  start_url: string;
  scope: string;
  display: 'standalone';
  orientation: 'portrait';
  background_color: string;
  theme_color: string;
  icons: { src: string; sizes: string; type: string; purpose: string }[];
}

const SHORT_NAME_MAX = 12;

/** `origin` is needed because a manifest read from a blob has no address to be relative to. */
export function worldManifest(
  origin: string,
  world: { name: string; slug: string },
): WorldManifest {
  const start = `${origin}/w/${encodeURIComponent(world.slug)}/companion`;
  const name = world.name.trim() || 'World';
  return {
    name: `${name} at the table`,
    short_name: name.length > SHORT_NAME_MAX ? `${name.slice(0, SHORT_NAME_MAX - 1)}…` : name,
    id: start,
    start_url: start,
    scope: `${origin}/`,
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#f1ede3',
    theme_color: '#f1ede3',
    icons: [
      { src: `${origin}/icons/icon-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: `${origin}/icons/icon-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
      {
        src: `${origin}/icons/icon-maskable-512.png`,
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
  };
}
