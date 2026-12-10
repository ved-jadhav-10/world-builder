import { describe, expect, it } from 'vitest';
import type { Handout } from '@atlas/shared';
import {
  handoutStamp,
  isCompanionPath,
  isNewHandout,
  newestHandoutsFirst,
  withOpened,
} from './companion';

const handout = (id: string, over: Partial<Handout> = {}): Handout =>
  ({
    id,
    title: id,
    body: '',
    visibility: 'player',
    revealedAt: '2026-01-02T00:00:00.000Z',
    hasImage: false,
    imageWidth: null,
    imageHeight: null,
    imageVersion: 0,
    entity: null,
    scene: null,
    pin: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }) as Handout;

describe('the companion page address', () => {
  it('is recognised with or without a trailing slash, and nothing under it', () => {
    expect(isCompanionPath('/w/aerth/companion', '/w/aerth')).toBe(true);
    expect(isCompanionPath('/w/aerth/companion/', '/w/aerth')).toBe(true);
    expect(isCompanionPath('/w/aerth/companionship', '/w/aerth')).toBe(false);
    expect(isCompanionPath('/w/other/companion', '/w/aerth')).toBe(false);
  });
});

describe('new handouts', () => {
  it('counts one as new until it has been opened, and again when it is shown again', () => {
    const letter = handout('letter');
    expect(isNewHandout(letter, {})).toBe(true);
    const opened = withOpened({}, letter, [letter]);
    expect(isNewHandout(letter, opened)).toBe(false);
    const again = handout('letter', { revealedAt: '2026-02-01T00:00:00.000Z' });
    expect(isNewHandout(again, opened)).toBe(true);
  });

  it('uses the last edit as the stamp when there is no reveal time', () => {
    const old = handout('old', { revealedAt: null, updatedAt: '2025-05-05T00:00:00.000Z' });
    expect(handoutStamp(old)).toBe('2025-05-05T00:00:00.000Z');
  });

  it('forgets marks for handouts that are gone', () => {
    const a = handout('a');
    const b = handout('b');
    const opened = withOpened({ a: handoutStamp(a), gone: 'x' }, b, [a, b]);
    expect(Object.keys(opened).sort()).toEqual(['a', 'b']);
  });

  it('lists the most recently shown first', () => {
    const list = newestHandoutsFirst([
      handout('a', { revealedAt: '2026-01-01T00:00:00.000Z' }),
      handout('b', { revealedAt: '2026-03-01T00:00:00.000Z' }),
      handout('c', { revealedAt: '2026-02-01T00:00:00.000Z' }),
    ]);
    expect(list.map((h) => h.id)).toEqual(['b', 'c', 'a']);
  });
});
