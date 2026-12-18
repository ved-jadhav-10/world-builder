import { describe, expect, it } from 'vitest';
import type { LibrarySummary } from '@atlas/shared';
import {
  bytesLabel,
  defaultLibrary,
  docPreviewText,
  itemCountLabel,
  writableLibraries,
} from './library-ui';

const lib = (over: Partial<LibrarySummary>): LibrarySummary => ({
  id: 'x',
  name: 'Lib',
  kind: 'shared',
  role: 'viewer',
  owner: { id: 'u', name: 'U' },
  memberCount: 0,
  itemCount: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

describe('library helpers', () => {
  it('offers only libraries the person can add to, and the personal one first', () => {
    const libs = [
      lib({ id: 'a', role: 'viewer' }),
      lib({ id: 'b', role: 'editor' }),
      lib({ id: 'c', kind: 'personal', role: 'owner' }),
    ];
    expect(writableLibraries(libs).map((l) => l.id)).toEqual(['b', 'c']);
    expect(defaultLibrary(libs)?.id).toBe('c');
    expect(defaultLibrary([])).toBeUndefined();
  });

  it('writes sizes and counts in words', () => {
    expect(itemCountLabel(1)).toBe('1 item');
    expect(itemCountLabel(2)).toBe('2 items');
    expect(bytesLabel(800)).toBe('800 bytes');
    expect(bytesLabel(14 * 1024)).toBe('14 KB');
  });

  it('shows the words of an article and marks secret ones', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Seen at the docks.' }] },
        {
          type: 'secretBlock',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Sells maps.' }] }],
        },
        { type: 'paragraph' },
      ],
    };
    expect(docPreviewText(doc)).toBe('Seen at the docks.\nSecret: Sells maps.');
    expect(docPreviewText(doc, 5)).toBe('Seen…');
    expect(docPreviewText(null)).toBe('');
  });
});
