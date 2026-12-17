import { isRevealedByDay } from './reveal-day';

/*
 * Secret blocks: parts of an article only the GM sees. The editor wraps them in a `secretBlock`
 * node; anyone else is sent the article without those nodes, and they are left out of its
 * search text, so neither the text nor the words in it can be found by a player.
 */

export const SECRET_BLOCK_NODE = 'secretBlock';

interface DocNode {
  type?: string;
  content?: unknown[];
  [key: string]: unknown;
}

const isNode = (value: unknown): value is DocNode => Boolean(value) && typeof value === 'object';

/** Does the document hold any secret block? */
export function hasSecretBlocks(doc: unknown): boolean {
  if (!isNode(doc)) return false;
  if (doc.type === SECRET_BLOCK_NODE) return true;
  return Array.isArray(doc.content) && doc.content.some(hasSecretBlocks);
}

/**
 * The document without its secret blocks, however deeply they are nested. A new object is
 * returned only when something was removed. An article that was only secret becomes null.
 */
export function stripSecretBlocks<T>(doc: T): T {
  if (!isNode(doc) || !hasSecretBlocks(doc)) return doc;
  const strip = (node: DocNode): DocNode => {
    if (!Array.isArray(node.content)) return node;
    const content = node.content
      .filter((child) => !(isNode(child) && child.type === SECRET_BLOCK_NODE))
      .map((child) => (isNode(child) ? strip(child) : child));
    return { ...node, content };
  };
  const stripped = strip(doc);
  const empty = !stripped.content || stripped.content.length === 0;
  return (empty ? null : stripped) as T;
}

/*
 * Spoiler blocks: parts of an article the reader wiki holds back until the reader has reached a
 * chapter. The editor wraps them in a `spoilerBlock` node with the chapter's manuscript id in
 * `attrs.chapterId`. Inside the app (and in exports) they are ordinary content; only the reader
 * wiki resolves them, and what it sends has the node, and so the chapter id, gone.
 *
 * A block can wait for an in-world date instead (M100): `attrs.revealDay` is a day number. Those
 * are held back everywhere, not only on the wiki: players and readers inside the app (and
 * exports for them) see the block's content once the world's "today" has reached the day, and
 * the wiki once the reader's chapter has. The GM always sees the block, labelled.
 *
 * A block switched to "on an in-world date" before a date is picked has `attrs.byDate: true` and
 * no `revealDay`. It waits for a date that does not exist yet, so it stays shut for everyone but
 * the GM (the resolvers below give it the day Infinity, which no "today" ever reaches).
 */

export const SPOILER_BLOCK_NODE = 'spoilerBlock';

/** Does the document hold any spoiler block? */
export function hasSpoilerBlocks(doc: unknown): boolean {
  if (!isNode(doc)) return false;
  if (doc.type === SPOILER_BLOCK_NODE) return true;
  return Array.isArray(doc.content) && doc.content.some(hasSpoilerBlocks);
}

/** The chapter a spoiler block waits for; empty when none was chosen. */
export function spoilerChapterId(node: unknown): string {
  const attrs = isNode(node) ? (node.attrs as { chapterId?: unknown } | undefined) : undefined;
  return typeof attrs?.chapterId === 'string' ? attrs.chapterId : '';
}

/** The in-world day a spoiler block waits for; null when it waits for a chapter instead. */
export function spoilerRevealDay(node: unknown): number | null {
  const attrs = isNode(node) ? (node.attrs as { revealDay?: unknown } | undefined) : undefined;
  return typeof attrs?.revealDay === 'number' && Number.isFinite(attrs.revealDay)
    ? attrs.revealDay
    : null;
}

/** Is this a date block with no date picked yet? Shut for everyone but the GM. */
export function spoilerDateUnset(node: unknown): boolean {
  const attrs = isNode(node) ? (node.attrs as { byDate?: unknown } | undefined) : undefined;
  return attrs?.byDate === true && spoilerRevealDay(node) === null;
}

/** The day the resolvers judge a block by: its day, Infinity for a date block with none, or null. */
function spoilerGateDay(node: unknown): number | null {
  return spoilerDateUnset(node) ? Number.POSITIVE_INFINITY : spoilerRevealDay(node);
}

/**
 * The document as a reader sees it: a spoiler block the reader has reached is replaced by its own
 * content (so no trace of the node, its chapter or its day is left), and one they have not is
 * removed along with everything in it. `isRevealed` is told the block's chapter id (empty for a
 * block that waits for a date) and its day (null for one that waits for a chapter, Infinity for a date block with no date yet). Blocks inside blocks are judged one by one, however deep. A new object
 * is returned only when the document held a spoiler block, and an article that was only hidden
 * spoilers becomes null.
 */
export function resolveSpoilerBlocks<T>(
  doc: T,
  isRevealed: (chapterId: string, revealDay: number | null) => boolean,
): T {
  if (!isNode(doc) || !hasSpoilerBlocks(doc)) return doc;
  const resolveList = (list: unknown[]): unknown[] =>
    list.flatMap((child) => {
      if (!isNode(child)) return [child];
      if (child.type === SPOILER_BLOCK_NODE) {
        return isRevealed(spoilerChapterId(child), spoilerGateDay(child))
          ? resolveList(Array.isArray(child.content) ? child.content : [])
          : [];
      }
      return [resolveNode(child)];
    });
  const resolveNode = (node: DocNode): DocNode =>
    Array.isArray(node.content) ? { ...node, content: resolveList(node.content) } : node;
  const resolved = resolveNode(doc);
  const empty = !resolved.content || resolved.content.length === 0;
  return (empty ? null : resolved) as T;
}

/**
 * Every spoiler block that waits for a chapter replaced by its own content, and the ones that wait
 * for a date by theirs once `today` (the world's current day) has reached it, removed otherwise:
 * how players and readers inside the app, and audience exports, get an article. They see the
 * words, but not the chapter id, which points into the author's manuscript (as `revealNodeId` does
 * for held-back entries). With no `today`, every date block stays hidden.
 */
export function unwrapSpoilerBlocks<T>(doc: T, today: number | null): T {
  return resolveSpoilerBlocks(doc, (_chapterId, revealDay) => isRevealedByDay(revealDay, today));
}

/**
 * The document without the spoiler blocks that wait for a date, the rest unwrapped: what goes into
 * an entry's stored search text, which cannot know what day it is.
 */
export function withoutDateSpoilerBlocks<T>(doc: T): T {
  return resolveSpoilerBlocks(doc, (_chapterId, revealDay) => revealDay === null);
}
