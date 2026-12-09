import { describe, expect, it } from 'vitest';
import type { RichTextDoc } from '@atlas/shared';
import { hasLiveDraft, restStart } from './live-rest';

const doc = (text: string): RichTextDoc =>
  ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  }) as RichTextDoc;

const stored = doc('The real text');

describe('hasLiveDraft', () => {
  it('is false when nothing is left over or the text never arrived', () => {
    expect(hasLiveDraft(null)).toBe(false);
    expect(hasLiveDraft(undefined)).toBe(false);
    expect(hasLiveDraft({ draft: null, base: undefined })).toBe(false);
  });
  it('is true once the text arrived, even when it was emptied', () => {
    expect(hasLiveDraft({ draft: stored, base: stored })).toBe(true);
    expect(hasLiveDraft({ draft: null, base: stored })).toBe(true);
    expect(hasLiveDraft({ draft: null, base: null })).toBe(true);
  });
});

describe('restStart', () => {
  it('starts from the stored text when live editing never synced', () => {
    // The shared document is empty because nothing came, not because the writer cleared it.
    expect(restStart({ draft: null, base: undefined }, stored)).toEqual({
      body: stored,
      known: stored,
    });
  });
  it('starts from the stored text with nothing left over', () => {
    expect(restStart(null, stored)).toEqual({ body: stored, known: stored });
  });
  it('keeps a synced draft that was not changed', () => {
    const result = restStart({ draft: stored, base: stored }, stored);
    expect(result).toEqual({ body: stored, known: stored });
  });
  it('keeps text typed after the last sync, weighed against what was agreed', () => {
    const typed = doc('The real text, and more');
    expect(restStart({ draft: typed, base: stored }, stored)).toEqual({
      body: typed,
      known: stored,
    });
  });
  it('keeps a draft the writer emptied', () => {
    expect(restStart({ draft: null, base: stored }, stored)).toEqual({
      body: null,
      known: stored,
    });
  });
  it('sees no conflict when the draft is what the server saved just before the drop', () => {
    const saved = doc('Saved just before the drop');
    // The agreed text is older, but the server already holds the draft.
    expect(restStart({ draft: saved, base: stored }, saved)).toEqual({
      body: saved,
      known: saved,
    });
  });
  it('treats an empty paragraph and nothing as the same text', () => {
    const emptyParagraph = { type: 'doc', content: [{ type: 'paragraph' }] } as RichTextDoc;
    expect(restStart({ draft: null, base: stored }, emptyParagraph).known).toBe(emptyParagraph);
  });
});
