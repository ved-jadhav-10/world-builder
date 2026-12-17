import { describe, expect, it } from 'vitest';
import type { RichTextDoc } from '@atlas/shared';
import { entryRemoteChange, type EntryValues } from './entry-remote';

const values = (over: Partial<EntryValues> = {}): EntryValues => ({
  name: 'Mira',
  aliases: [],
  summary: '',
  visibility: 'player',
  scopeBookIds: [],
  fields: { age: 30, role: 'Scout' },
  body: null,
  startDay: null,
  endDay: null,
  revealNodeId: null,
  revealDay: null,
  revealedFields: [],
  ...over,
});

const doc = (text: string): RichTextDoc => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

describe('an entry fetched again', () => {
  it('notices a changed reveal date or a field shown to players', () => {
    expect(entryRemoteChange(values(), values({ revealDay: 100 }), false, false)).toBe('reload');
    expect(entryRemoteChange(values(), values({ revealedFields: ['secret'] }), true, false)).toBe(
      'ask',
    );
  });

  it('is the same when nothing the form holds changed', () => {
    expect(entryRemoteChange(values(), values(), false, false)).toBe('same');
    expect(entryRemoteChange(values(), values(), true, false)).toBe('same');
  });

  it('ignores key order inside fields, and an empty article versus none', () => {
    const reordered = values({ fields: { role: 'Scout', age: 30 } });
    expect(entryRemoteChange(values(), reordered, true, false)).toBe('same');
    const empty = values({ body: { type: 'doc', content: [{ type: 'paragraph' }] } });
    expect(entryRemoteChange(values(), empty, true, false)).toBe('same');
  });

  it('is taken by a clean form and asked about by one with edits', () => {
    const changed = values({ summary: 'Now a captain' });
    expect(entryRemoteChange(values(), changed, false, false)).toBe('reload');
    expect(entryRemoteChange(values(), changed, true, false)).toBe('ask');
    const field = values({ fields: { age: 31, role: 'Scout' } });
    expect(entryRemoteChange(values(), field, true, false)).toBe('ask');
    expect(entryRemoteChange(values(), values({ visibility: 'gm' }), false, false)).toBe('reload');
  });

  it('counts the article unless it lives in the shared document', () => {
    const edited = values({ body: doc('A new line') });
    expect(entryRemoteChange(values(), edited, false, false)).toBe('reload');
    expect(entryRemoteChange(values(), edited, true, false)).toBe('ask');
    // While live editing carries the article, a change to it is not the form's business.
    expect(entryRemoteChange(values(), edited, true, true)).toBe('same');
    expect(
      entryRemoteChange(values(), values({ name: 'Mirabel', body: doc('x') }), true, true),
    ).toBe('ask');
  });
});
