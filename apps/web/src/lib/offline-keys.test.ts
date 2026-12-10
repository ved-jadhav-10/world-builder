import { describe, expect, it } from 'vitest';
import {
  META_CACHE,
  SHELL_CACHE_PREFIX,
  TILE_CACHE_PREFIX,
  cachesToDrop,
  draftKey,
  roomKey,
  tileCacheName,
} from './offline-keys';
import * as worker from '@/sw/rules';

describe('names carry the person', () => {
  it('keeps two people apart in every store', () => {
    expect(roomKey('u1', 'scene:s')).not.toBe(roomKey('u2', 'scene:s'));
    expect(draftKey('u1', 's')).not.toBe(draftKey('u2', 's'));
    expect(tileCacheName('u1')).not.toBe(tileCacheName('u2'));
  });

  it('agrees with the service worker on cache names', () => {
    expect(TILE_CACHE_PREFIX).toBe(worker.TILE_PREFIX);
    expect(SHELL_CACHE_PREFIX).toBe(worker.SHELL_PREFIX);
    expect(META_CACHE).toBe(worker.META_CACHE);
    expect(tileCacheName('abc')).toBe(worker.tileCache('abc'));
  });
});

describe('cachesToDrop', () => {
  const names = [
    'atlas-shell-abc',
    tileCacheName('u1'),
    tileCacheName('u2'),
    META_CACHE,
    'something-else',
  ];

  it('drops everyone else’s tiles when someone is signed in, and leaves the app and theirs', () => {
    expect(cachesToDrop(names, 'u1')).toEqual([tileCacheName('u2'), META_CACHE]);
  });

  it('drops every tile cache and the note about who is signed in when nobody is', () => {
    expect(cachesToDrop(names, null)).toEqual([
      tileCacheName('u1'),
      tileCacheName('u2'),
      META_CACHE,
    ]);
  });

  it('never touches caches that are not ours', () => {
    expect(cachesToDrop(['workbox-x', 'atlas-shell-abc'], null)).toEqual([]);
  });
});
