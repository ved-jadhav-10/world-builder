import { describe, expect, it } from 'vitest';
import {
  cachesToDelete,
  isSafeUserId,
  isTileRequest,
  mayStore,
  MAX_TILES,
  servesWithoutAsking,
  shellAction,
  tileCache,
  tilesToEvict,
} from './rules';

const ORIGIN = 'https://atlas.example.com';
const url = (path: string, origin = ORIGIN) => new URL(path, origin);
const headers = (values: Record<string, string>) => ({
  get: (name: string) => values[name.toLowerCase()] ?? null,
});

describe('which requests are map tiles', () => {
  const tile = '/api/worlds/6f1c2d3e/maps/9a8b7c6d/tiles/2/1/3';

  it('takes the tiles of a map, by GET, from this site', () => {
    expect(isTileRequest('GET', url(tile), ORIGIN)).toBe(true);
    expect(isTileRequest('GET', url(`${tile}?v=4`), ORIGIN)).toBe(true);
    expect(isTileRequest('GET', url('/api/wiki/my-world/maps/9a8b/tiles/0/0/0'), ORIGIN)).toBe(
      true,
    );
  });

  it('leaves everything else under the API alone', () => {
    for (const path of [
      '/api/worlds/w/maps/m',
      '/api/worlds/w/maps/m/thumbnail',
      '/api/worlds/w/maps/m/height',
      '/api/worlds/w/maps/m/tiles/1/2',
      '/api/auth/get-session',
      '/api/collab',
      '/api/worlds/w/entities',
    ]) {
      expect(isTileRequest('GET', url(path), ORIGIN), path).toBe(false);
    }
  });

  it('only takes reads from this site', () => {
    expect(isTileRequest('POST', url(tile), ORIGIN)).toBe(false);
    expect(isTileRequest('GET', url(tile, 'https://other.example'), ORIGIN)).toBe(false);
  });
});

describe('what the shell handles', () => {
  const act = (path: string, mode = 'cors', accept = '*/*', method = 'GET', origin = ORIGIN) =>
    shellAction(method, url(path, origin), ORIGIN, mode, accept);

  it('answers page loads and the built files', () => {
    expect(act('/worlds/x', 'navigate', 'text/html,*/*')).toBe('page');
    expect(act('/', 'navigate')).toBe('page');
    expect(act('/assets/index-abc.js')).toBe('asset');
    expect(act('/favicon.svg')).toBe('asset');
  });

  it('never touches the API, whatever it is', () => {
    for (const path of ['/api/auth/get-session', '/api/worlds', '/api/collab', '/api']) {
      expect(act(path), path).toBe('skip');
      expect(act(path, 'navigate', 'text/html'), path).toBe('skip');
    }
  });

  it('skips other sites, writes and its own script', () => {
    expect(act('/assets/a.js', 'cors', '*/*', 'GET', 'https://cdn.example')).toBe('skip');
    expect(act('/assets/a.js', 'cors', '*/*', 'POST')).toBe('skip');
    expect(act('/sw.js')).toBe('skip');
  });
});

describe('what may be kept', () => {
  it('keeps plain successes', () => {
    expect(mayStore(200, headers({ 'cache-control': 'private, max-age=100' }))).toBe(true);
  });

  it('keeps nothing that sets a cookie, is not a success, or says it must not be stored', () => {
    expect(mayStore(200, headers({ 'set-cookie': 'a=b' }))).toBe(false);
    expect(mayStore(304, headers({}))).toBe(false);
    expect(mayStore(206, headers({}))).toBe(false);
    expect(mayStore(404, headers({}))).toBe(false);
    expect(mayStore(200, headers({ 'cache-control': 'no-store' }))).toBe(false);
  });

  it('serves a kept tile without asking only when the server called it unchanging', () => {
    expect(servesWithoutAsking('private, max-age=31536000, immutable')).toBe(true);
    // A tile hidden in part by fog depends on what has been revealed.
    expect(servesWithoutAsking('private, no-cache')).toBe(false);
    expect(servesWithoutAsking(null)).toBe(false);
  });
});

describe('who a user id may be', () => {
  it('allows ids that are safe in a cache name, and nothing else', () => {
    expect(isSafeUserId('a1B2_c-3')).toBe(true);
    expect(isSafeUserId('')).toBe(false);
    expect(isSafeUserId(null)).toBe(false);
    expect(isSafeUserId('a b')).toBe(false);
    expect(isSafeUserId('../x')).toBe(false);
    expect(isSafeUserId('x'.repeat(129))).toBe(false);
  });

  it('names a cache for one person', () => {
    expect(tileCache('u1')).not.toBe(tileCache('u2'));
  });
});

describe('tilesToEvict', () => {
  const tile = (n: number, at: number, size = 100) => ({ url: `t${n}`, size, at });

  it('deletes nothing while under the limits', () => {
    expect(tilesToEvict([tile(1, 1), tile(2, 2)], 5, 1000)).toEqual([]);
  });

  it('deletes the least recently used first, down to the count', () => {
    const tiles = [tile(1, 30), tile(2, 10), tile(3, 20), tile(4, 40)];
    expect(tilesToEvict(tiles, 2, 1e9)).toEqual(['t2', 't3']);
  });

  it('deletes by size too, and only as many as it takes', () => {
    const tiles = [tile(1, 1, 400), tile(2, 2, 400), tile(3, 3, 400)];
    expect(tilesToEvict(tiles, 100, 800)).toEqual(['t1']);
    expect(tilesToEvict(tiles, 100, 500)).toEqual(['t1', 't2']);
  });

  it('has a limit of a few thousand tiles and 200 MB by default', () => {
    expect(MAX_TILES).toBeGreaterThan(1000);
    const many = Array.from({ length: MAX_TILES + 3 }, (_, i) => tile(i, i));
    expect(tilesToEvict(many)).toEqual(['t0', 't1', 't2']);
  });
});

describe('cachesToDelete', () => {
  const names = ['atlas-shell-old', 'atlas-shell-new', tileCache('u1'), tileCache('u2'), 'other'];

  it('drops old versions of the app and the tiles of anyone else', () => {
    expect(cachesToDelete(names, 'atlas-shell-new', 'u1')).toEqual([
      'atlas-shell-old',
      tileCache('u2'),
    ]);
  });

  it('drops every tile cache when nobody is known to be signed in', () => {
    expect(cachesToDelete(names, 'atlas-shell-new', null)).toEqual([
      'atlas-shell-old',
      tileCache('u1'),
      tileCache('u2'),
    ]);
  });
});
