import { richTextBlocks } from './mentions';
import type { CommentAnchor } from './types';

/*
 * Comments on a passage. A comment that starts a thread can point at words in an entry's article
 * or a scene's text. The anchor is kept on the comment, not in the document: the quoted words, a
 * little of the text around them, and where they began. Nothing is written into the article, so
 * the article's JSON, its history, exports, the wiki, the PDF and search are exactly what they
 * were, and a player can never be handed a comment's id through it.
 *
 * Because the text changes, the passage is looked for again each time it is shown: the quote is
 * found in the current text, and if it is there more than once the copy with the same words
 * around it (and then the one nearest the old place) wins. When it cannot be found the thread
 * keeps its quote and is marked as removed.
 */

/** The most words of a passage that are kept. A longer selection is cut at this. */
export const MAX_ANCHOR_QUOTE = 500;
/** How much text on each side of the quote is kept to tell copies apart. */
export const ANCHOR_CONTEXT = 40;

/** What a viewer who may not see the passage gets: no words at all, so "(passage removed)". */
export const HIDDEN_ANCHOR: CommentAnchor = { quote: '', before: '', after: '', offset: 0 };

/** The text anchors are measured in: the document's text blocks, one per line. */
export const anchorText = (doc: unknown): string => richTextBlocks(doc).join('\n');

/** An anchor for `text[start, end)`. */
export function makeAnchor(text: string, start: number, end: number): CommentAnchor {
  const stop = Math.min(end, start + MAX_ANCHOR_QUOTE);
  return {
    quote: text.slice(start, stop),
    before: text.slice(Math.max(0, start - ANCHOR_CONTEXT), start),
    after: text.slice(stop, stop + ANCHOR_CONTEXT),
    offset: start,
  };
}

function commonSuffix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

function commonPrefix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/** Where the anchored words are in `text` now, or null when they are gone (or never shown). */
export function resolveAnchor(
  text: string,
  anchor: CommentAnchor,
): { start: number; end: number } | null {
  if (anchor.quote.length === 0) return null;
  let best: { start: number; score: number; distance: number } | null = null;
  for (let at = text.indexOf(anchor.quote); at !== -1; at = text.indexOf(anchor.quote, at + 1)) {
    const score =
      commonSuffix(anchor.before, text.slice(Math.max(0, at - ANCHOR_CONTEXT), at)) +
      commonPrefix(
        anchor.after,
        text.slice(at + anchor.quote.length, at + anchor.quote.length + ANCHOR_CONTEXT),
      );
    const distance = Math.abs(at - anchor.offset);
    if (!best || score > best.score || (score === best.score && distance < best.distance)) {
      best = { start: at, score, distance };
    }
  }
  return best ? { start: best.start, end: best.start + anchor.quote.length } : null;
}

/**
 * The anchor as someone who sees only `text` may have it. The words are kept only if they are
 * in that text (so a passage inside a secret block is never quoted to people who cannot read
 * it), and the surrounding text is taken from it too, not from what the writer saw.
 */
export function anchorForText(anchor: CommentAnchor, text: string): CommentAnchor {
  const found = resolveAnchor(text, anchor);
  return found ? makeAnchor(text, found.start, found.end) : HIDDEN_ANCHOR;
}
