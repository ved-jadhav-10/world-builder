import { describe, expect, it } from 'vitest';
import {
  anchorForText,
  anchorText,
  HIDDEN_ANCHOR,
  makeAnchor,
  MAX_ANCHOR_QUOTE,
  resolveAnchor,
} from './comment-anchor';
import { commentAnchorSchema } from './schemas/comments';

const doc = (...paragraphs: string[]) => ({
  type: 'doc',
  content: paragraphs.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
});

describe('anchorText', () => {
  it('puts each text block on its own line', () => {
    expect(anchorText(doc('First line', 'Second line'))).toBe('First line\nSecond line');
    expect(anchorText(null)).toBe('');
  });
});

describe('makeAnchor and resolveAnchor', () => {
  const text = 'The king rode north.\nThe queen rode north.\nThe king rode south.';

  it('finds the words again in the same text', () => {
    const start = text.indexOf('queen rode');
    const anchor = makeAnchor(text, start, start + 'queen rode'.length);
    expect(anchor.quote).toBe('queen rode');
    expect(anchor.before.endsWith('The ')).toBe(true);
    expect(resolveAnchor(text, anchor)).toEqual({ start, end: start + 10 });
  });

  it('tells copies apart by the words around them', () => {
    const second = text.lastIndexOf('king rode');
    const anchor = makeAnchor(text, second, second + 9);
    // Text before has changed, so the old offset is wrong, but the neighbours still match.
    const edited = `Prologue added here.\n${text}`;
    expect(resolveAnchor(edited, anchor)?.start).toBe(edited.lastIndexOf('king rode'));
  });

  it('falls back to the nearest copy when the neighbours are the same', () => {
    const repeated = 'a b a b a b';
    const anchor = { quote: 'a', before: '', after: '', offset: 4 };
    expect(resolveAnchor(repeated, anchor)?.start).toBe(4);
  });

  it('follows a passage that moved', () => {
    const start = text.indexOf('rode south');
    const anchor = makeAnchor(text, start, start + 10);
    const moved = `${'x'.repeat(100)}${text}`;
    expect(resolveAnchor(moved, anchor)?.start).toBe(moved.indexOf('rode south'));
  });

  it('returns null when the words are gone or there are none', () => {
    const anchor = makeAnchor(text, 4, 8);
    expect(resolveAnchor('Nothing left', anchor)).toBeNull();
    expect(resolveAnchor(text, HIDDEN_ANCHOR)).toBeNull();
  });

  it('cuts a long selection at the cap', () => {
    const long = 'word '.repeat(300);
    const anchor = makeAnchor(long, 0, long.length);
    expect(anchor.quote).toHaveLength(MAX_ANCHOR_QUOTE);
    expect(resolveAnchor(long, anchor)).toEqual({ start: 0, end: MAX_ANCHOR_QUOTE });
  });
});

describe('anchorForText', () => {
  it('keeps the words, with context taken from the text the viewer can see', () => {
    const full = 'Open words. SECRET plan. More words.';
    const visible = 'Open words. More words.';
    const start = full.indexOf('More');
    const anchor = makeAnchor(full, start, start + 4);
    const shown = anchorForText(anchor, visible);
    expect(shown.quote).toBe('More');
    expect(shown.before).toBe('Open words. ');
    expect(shown.before).not.toContain('SECRET');
  });

  it('gives nothing away when the words are not in the visible text', () => {
    const full = 'Open words. SECRET plan. More words.';
    const start = full.indexOf('SECRET plan');
    const anchor = makeAnchor(full, start, start + 11);
    expect(anchorForText(anchor, 'Open words. More words.')).toEqual(HIDDEN_ANCHOR);
  });
});

describe('commentAnchorSchema', () => {
  it('fills in the optional parts and caps the quote', () => {
    expect(commentAnchorSchema.parse({ quote: 'hi' })).toEqual({
      quote: 'hi',
      before: '',
      after: '',
      offset: 0,
    });
    expect(commentAnchorSchema.safeParse({ quote: 'x'.repeat(501) }).success).toBe(false);
    expect(commentAnchorSchema.safeParse({ quote: '' }).success).toBe(false);
  });
});
