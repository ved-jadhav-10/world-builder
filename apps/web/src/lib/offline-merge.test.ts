import { describe, expect, it } from 'vitest';
import type { RichTextDoc } from '@atlas/shared';
import { decideOffline, hasOfflineEdits, isOfflineFailure } from './offline-merge';

const doc = (...paragraphs: string[]) =>
  ({
    type: 'doc',
    content: paragraphs.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
  }) as RichTextDoc;

describe('hasOfflineEdits', () => {
  it('is true only when the copy differs from what the server last agreed on', () => {
    expect(hasOfflineEdits(doc('a'), doc('a'))).toBe(false);
    expect(hasOfflineEdits(doc('a', 'b'), doc('a'))).toBe(true);
    expect(hasOfflineEdits(null, doc('a'))).toBe(true);
    expect(hasOfflineEdits(null, null)).toBe(false);
  });

  it('counts an empty paragraph as empty text', () => {
    expect(
      hasOfflineEdits({ type: 'doc', content: [{ type: 'paragraph' }] } as RichTextDoc, null),
    ).toBe(false);
  });

  it('is false when the browser never had the text', () => {
    expect(hasOfflineEdits(doc('typed'), undefined)).toBe(false);
  });
});

describe('decideOffline', () => {
  const base = doc('Rain fell.');

  it('does nothing when nothing was written offline', () => {
    expect(decideOffline({ offline: base, base, server: base })).toBe('nothing');
    expect(decideOffline({ offline: base, base, server: doc('Changed by someone.') })).toBe(
      'nothing',
    );
  });

  it('puts the offline text back when the server still has the text it was written on', () => {
    expect(
      decideOffline({ offline: doc('Rain fell.', 'Then it stopped.'), base, server: base }),
    ).toBe('apply');
    // Written offline into a scene that was empty, and still is.
    expect(decideOffline({ offline: doc('First words.'), base: null, server: null })).toBe('apply');
    // Everything deleted offline.
    expect(decideOffline({ offline: null, base, server: base })).toBe('apply');
  });

  it('keeps the offline text apart when the server moved on (a restore, an import, other people)', () => {
    expect(
      decideOffline({
        offline: doc('Rain fell.', 'Then it stopped.'),
        base,
        server: doc('A restored version.'),
      }),
    ).toBe('keep-separate');
    expect(decideOffline({ offline: doc('mine'), base: null, server: doc('theirs') })).toBe(
      'keep-separate',
    );
  });

  it('does nothing when the server already has exactly the offline text', () => {
    const mine = doc('Rain fell.', 'More.');
    expect(decideOffline({ offline: mine, base, server: mine })).toBe('nothing');
  });

  it('does nothing when the browser never had the text', () => {
    expect(decideOffline({ offline: doc('x'), base: undefined, server: doc('y') })).toBe('nothing');
  });
});

describe('isOfflineFailure', () => {
  it('counts anyone who is offline, whatever the error', () => {
    expect(isOfflineFailure(new Error('boom'), false)).toBe(true);
  });

  it('counts a request that never got an answer', () => {
    expect(isOfflineFailure(new TypeError('Failed to fetch'), true)).toBe(true);
  });

  it('counts a gateway with nothing behind it, but not an answer from the app', () => {
    for (const status of [0, 502, 503, 504]) expect(isOfflineFailure({ status }, true)).toBe(true);
    for (const status of [400, 401, 403, 404, 409, 422, 500]) {
      expect(isOfflineFailure({ status }, true)).toBe(false);
    }
    expect(isOfflineFailure(new Error('plain'), true)).toBe(false);
    expect(isOfflineFailure(null, true)).toBe(false);
  });
});
