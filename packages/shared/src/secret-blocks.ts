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

/**
 * The document as a reader sees it: a spoiler block the reader has reached is replaced by its own
 * content (so no trace of the node or its chapter is left), and one they have not is removed along
 * with everything in it. Blocks inside blocks are judged one by one, however deep. A new object
 * is returned only when the document held a spoiler block, and an article that was only hidden
 * spoilers becomes null.
 */
export function resolveSpoilerBlocks<T>(doc: T, isRevealed: (chapterId: string) => boolean): T {
  if (!isNode(doc) || !hasSpoilerBlocks(doc)) return doc;
  const resolveList = (list: unknown[]): unknown[] =>
    list.flatMap((child) => {
      if (!isNode(child)) return [child];
      if (child.type === SPOILER_BLOCK_NODE) {
        return isRevealed(spoilerChapterId(child))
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
 * Every spoiler block replaced by its own content: how players and readers inside the app, and
 * audience exports, get an article. They see the words, but not the chapter id, which points into
 * the author's manuscript (as `revealNodeId` does for held-back entries).
 */
export function unwrapSpoilerBlocks<T>(doc: T): T {
  return resolveSpoilerBlocks(doc, () => true);
}
