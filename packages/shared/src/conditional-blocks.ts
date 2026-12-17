import { evaluateCondition, parseCondition, type VariableValues } from './conditions';
import { stripSecretBlocks, unwrapSpoilerBlocks } from './secret-blocks';

/*
 * "Show only when…" blocks: parts of an article that appear only while a condition over the
 * world's variables holds. The editor wraps them in a `conditionalBlock` node whose
 * `attrs.condition` is the condition's text. They are the GM's: anyone else is sent the article
 * with each block either gone (the condition is false, unreadable, or there are no variables to
 * judge it by) or replaced by its own content (true), so a hidden branch, the condition and the
 * variable names never leave the server. Like secret blocks they are left out of search text.
 */

export const CONDITIONAL_BLOCK_NODE = 'conditionalBlock';

interface DocNode {
  type?: string;
  content?: unknown[];
  attrs?: Record<string, unknown>;
  [key: string]: unknown;
}

const isNode = (value: unknown): value is DocNode => Boolean(value) && typeof value === 'object';

/** The condition written on a block; empty when it has none. */
export function conditionOf(node: unknown): string {
  const attrs = isNode(node) ? node.attrs : undefined;
  return typeof attrs?.condition === 'string' ? attrs.condition : '';
}

/** Does the document hold any conditional block? */
export function hasConditionalBlocks(doc: unknown): boolean {
  if (!isNode(doc)) return false;
  if (doc.type === CONDITIONAL_BLOCK_NODE) return true;
  return Array.isArray(doc.content) && doc.content.some(hasConditionalBlocks);
}

/** Every condition written in the document, in order (including those inside other blocks). */
export function conditionsIn(doc: unknown): string[] {
  const found: string[] = [];
  const visit = (node: unknown) => {
    if (!isNode(node)) return;
    if (node.type === CONDITIONAL_BLOCK_NODE) found.push(conditionOf(node));
    if (Array.isArray(node.content)) node.content.forEach(visit);
  };
  visit(doc);
  return found;
}

/**
 * The document as someone without the GM's variables sees it: a block whose condition holds is
 * replaced by its own content, any other is removed along with everything in it. Blocks inside
 * blocks are judged one by one, however deep (a block inside a hidden one goes with it). With
 * `values` null no condition can be judged, so every block is removed: this is what to use when
 * the variables could not be read. A new object is returned only when the document held a
 * conditional block, and an article that was only hidden blocks becomes null.
 */
export function resolveConditionalBlocks<T>(doc: T, values: VariableValues | null): T {
  if (!isNode(doc) || !hasConditionalBlocks(doc)) return doc;
  const shows = (node: DocNode): boolean => {
    if (!values) return false;
    const parsed = parseCondition(conditionOf(node));
    return parsed.ok && evaluateCondition(parsed.condition, values).value;
  };
  const resolveList = (list: unknown[]): unknown[] =>
    list.flatMap((child) => {
      if (!isNode(child)) return [child];
      if (child.type === CONDITIONAL_BLOCK_NODE) {
        return shows(child) ? resolveList(Array.isArray(child.content) ? child.content : []) : [];
      }
      return [resolveNode(child)];
    });
  const resolveNode = (node: DocNode): DocNode =>
    Array.isArray(node.content) ? { ...node, content: resolveList(node.content) } : node;
  const resolved = resolveNode(doc);
  const empty = !resolved.content || resolved.content.length === 0;
  return (empty ? null : resolved) as T;
}

/** Every conditional block removed, whatever its condition (search text, and anywhere unsure). */
export function stripConditionalBlocks<T>(doc: T): T {
  return resolveConditionalBlocks(doc, null);
}

/**
 * An article as every audience but the GM gets it: secret blocks gone, conditional blocks judged
 * by the world's variables, spoiler blocks unwrapped. The one function the server's content paths
 * share, so none of them can forget a kind of block. Pass null for `values` when the variables are
 * unknown: every conditional block is then left out. `today` is the world's current day, which
 * opens the spoiler blocks that wait for a date (null: they stay hidden). (The reader wiki also
 * judges spoilers by the reader's place in the story, so it calls the steps itself.)
 */
export function bodyForAudience<T>(doc: T, values: VariableValues | null, today: number | null): T {
  return unwrapSpoilerBlocks(resolveConditionalBlocks(stripSecretBlocks(doc), values), today);
}
