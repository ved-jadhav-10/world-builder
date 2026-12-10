import * as Y from 'yjs';
import type { RichTextDoc } from './schemas/entity';

/*
 * Turning a saved article or scene (ProseMirror JSON) into the shared document two editors work
 * on at once (Yjs), and back, without needing the editor's schema.
 *
 * The layout is the one the editor's binding (y-prosemirror, shipped with TipTap as
 * @tiptap/y-tiptap) reads and writes, so an editor bound to a document made here shows the same
 * content, and what an editor writes can be read back here:
 *
 *  - the document is one XML fragment, named `default` (TipTap's collaboration default);
 *  - every node but text is an XmlElement named after the node type, with the node's attributes
 *    that are not null as XML attributes;
 *  - the text nodes between two other nodes share one XmlText, and each marked run carries its
 *    marks as formatting attributes: the mark's name, with its attributes as the value.
 *
 * The stored JSON stays the source of truth; this module only converts.
 */

/** The fragment of a shared document that holds the text. */
export const COLLAB_FIELD = 'default';

/** The map of a shared document that holds what is about the document, not the text. */
export const COLLAB_META = 'meta';

interface JsonMark {
  type: string;
  attrs?: Record<string, unknown>;
}
interface JsonNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: JsonNode[];
  text?: string;
  marks?: JsonMark[];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// ---- JSON to Yjs --------------------------------------------------------------------

function marksToFormat(marks: JsonMark[] | undefined): Record<string, Record<string, unknown>> {
  const format: Record<string, Record<string, unknown>> = {};
  for (const mark of marks ?? []) {
    if (isObject(mark) && typeof mark.type === 'string') format[mark.type] = mark.attrs ?? {};
  }
  return format;
}

function elementFor(node: JsonNode): Y.XmlElement {
  // Attribute values are any JSON (the binding stores them as they are), not only strings.
  const element = new Y.XmlElement(node.type);
  for (const [key, value] of Object.entries(node.attrs ?? {})) {
    if (value !== null && value !== undefined && key !== 'ychange') {
      element.setAttribute(key, value as string);
    }
  }
  const children = childrenFor(node.content ?? []);
  if (children.length > 0) element.insert(0, children);
  return element;
}

/** Runs of text nodes become one XmlText each; every other node is an element. */
function childrenFor(nodes: JsonNode[]): (Y.XmlElement | Y.XmlText)[] {
  const out: (Y.XmlElement | Y.XmlText)[] = [];
  let run: JsonNode[] = [];
  const endRun = () => {
    if (run.length === 0) return;
    const text = new Y.XmlText();
    // Yjs holds this until the text is part of a document, as the editor's own binding relies on.
    text.applyDelta(run.map((n) => ({ insert: n.text ?? '', attributes: marksToFormat(n.marks) })));
    run = [];
    out.push(text);
  };
  for (const node of nodes) {
    if (!isObject(node) || typeof node.type !== 'string') continue;
    if (node.type === 'text') {
      if (typeof node.text === 'string' && node.text.length > 0) run.push(node);
    } else {
      endRun();
      out.push(elementFor(node));
    }
  }
  endRun();
  return out;
}

/**
 * Puts a saved body into an empty fragment (or after what is there). Call it inside a
 * transaction of the fragment's document when more than one change should travel as one.
 */
export function writeRichText(fragment: Y.XmlFragment, body: RichTextDoc | null): void {
  const top = ((body?.content ?? []) as JsonNode[]).filter(
    (node) => isObject(node) && typeof node.type === 'string' && node.type !== 'text',
  );
  const run = () => {
    const elements = top.map(elementFor);
    if (elements.length > 0) fragment.insert(fragment.length, elements);
  };
  if (fragment.doc) fragment.doc.transact(run);
  else run();
}

/**
 * Replaces everything in the fragment with a saved body, as one change. `origin` is the
 * transaction's origin, for telling this change from the editors' own.
 */
export function replaceRichText(
  fragment: Y.XmlFragment,
  body: RichTextDoc | null,
  origin?: unknown,
): void {
  const apply = () => {
    if (fragment.length > 0) fragment.delete(0, fragment.length);
    writeRichText(fragment, body);
  };
  if (fragment.doc) fragment.doc.transact(apply, origin);
  else apply();
}

// ---- Yjs to JSON --------------------------------------------------------------------

/** Overlapping marks of one kind carry a hash after their name (`link--Ab12cd34`). */
const hashedMarkName = /(.*)(--[a-zA-Z0-9+/=]{8})$/;
const markName = (key: string) => hashedMarkName.exec(key)?.[1] ?? key;

function textNodesOf(text: Y.XmlText): JsonNode[] {
  const nodes: JsonNode[] = [];
  for (const part of text.toDelta() as {
    insert: unknown;
    attributes?: Record<string, unknown>;
  }[]) {
    if (typeof part.insert !== 'string' || part.insert.length === 0) continue;
    const node: JsonNode = { type: 'text', text: part.insert };
    const marks: JsonMark[] = Object.entries(part.attributes ?? {})
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([key, value]) => {
        const attrs = isObject(value) && Object.keys(value).length > 0 ? value : undefined;
        return { type: markName(key), ...(attrs ? { attrs } : {}) };
      });
    if (marks.length > 0) node.marks = marks;
    nodes.push(node);
  }
  return nodes;
}

function nodesOf(parent: Y.XmlFragment | Y.XmlElement): JsonNode[] {
  const nodes: JsonNode[] = [];
  for (const child of parent.toArray()) {
    if (child instanceof Y.XmlText) nodes.push(...textNodesOf(child));
    else if (child instanceof Y.XmlElement) {
      const node: JsonNode = { type: child.nodeName };
      const attrs = child.getAttributes();
      if (Object.keys(attrs).length > 0) node.attrs = attrs;
      const content = nodesOf(child);
      if (content.length > 0) node.content = content;
      nodes.push(node);
    }
  }
  return nodes;
}

/** True for what the editor calls empty: nothing, or one empty paragraph or heading. */
function isEmptyContent(content: JsonNode[]): boolean {
  if (content.length === 0) return true;
  const only = content[0]!;
  return (
    content.length === 1 &&
    (only.type === 'paragraph' || only.type === 'heading') &&
    (only.content ?? []).length === 0
  );
}

/** Reads the fragment back as a saved body; an empty document is `null`, as the editor saves it. */
export function readRichText(fragment: Y.XmlFragment): RichTextDoc | null {
  const content = nodesOf(fragment);
  if (isEmptyContent(content)) return null;
  return { type: 'doc', content } as RichTextDoc;
}

// ---- Comparing ----------------------------------------------------------------------

function normalizeNode(node: JsonNode): JsonNode | null {
  if (node.type === 'text') return typeof node.text === 'string' && node.text ? node : null;
  const out: JsonNode = { type: node.type };
  const attrs = Object.entries(node.attrs ?? {}).filter(([k, v]) => v != null && k !== 'ychange');
  if (attrs.length > 0) out.attrs = Object.fromEntries(attrs);
  const content = normalizeNodes(node.content ?? []);
  if (content.length > 0) out.content = content;
  return out;
}

function normalizeNodes(nodes: JsonNode[]): JsonNode[] {
  const out: JsonNode[] = [];
  for (const raw of nodes) {
    if (!isObject(raw) || typeof raw.type !== 'string') continue;
    const node = normalizeNode(raw);
    if (!node) continue;
    if (node.type === 'text') {
      const marks = (raw.marks ?? [])
        .filter((m) => isObject(m) && typeof m.type === 'string')
        .map((m) => {
          const attrs = Object.entries(m.attrs ?? {}).filter(([, v]) => v != null);
          return {
            type: markName(m.type),
            ...(attrs.length ? { attrs: Object.fromEntries(attrs) } : {}),
          };
        })
        .sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : 0));
      const next: JsonNode = { type: 'text', text: node.text!, ...(marks.length ? { marks } : {}) };
      const last = out[out.length - 1];
      if (
        last?.type === 'text' &&
        JSON.stringify(last.marks ?? []) === JSON.stringify(next.marks ?? [])
      ) {
        last.text = (last.text ?? '') + (next.text ?? '');
      } else out.push(next);
    } else out.push(node);
  }
  return out;
}

/**
 * A body in a form that compares equal when the two read the same: attributes that are null or
 * missing count the same, marks come in a fixed order, runs of text with the same marks are one,
 * and an empty document is `null`. For deciding whether something changed, never for saving.
 */
export function normalizeRichText(body: RichTextDoc | null | undefined): RichTextDoc | null {
  if (!body || !Array.isArray(body.content)) return null;
  const content = normalizeNodes(body.content as JsonNode[]);
  if (isEmptyContent(content)) return null;
  return { type: 'doc', content } as RichTextDoc;
}

// ---- Generations --------------------------------------------------------------------

/*
 * Which "life" of the shared document a copy belongs to. The server builds a document from the
 * saved text each time it loads one into memory, and again whenever it replaces the content (a
 * restore, an import, a move). Copies made from different builds have no history in common, so a
 * browser that held a copy while offline must not merge it into a newer build: the text would
 * appear twice, or in pieces. Every build gets a new generation, kept in the document itself (the
 * `meta` map), and a browser says which generation its copy is from when it connects.
 */

const GENERATION_KEY = 'generation';

/** A new, unique generation. */
export const newGeneration = (): string =>
  (globalThis as unknown as { crypto: { randomUUID(): string } }).crypto.randomUUID();

/** The generation a copy of the document is from; null before the server has built it. */
export function readGeneration(doc: Y.Doc): string | null {
  const value = doc.getMap(COLLAB_META).get(GENERATION_KEY);
  return typeof value === 'string' && value ? value : null;
}

/** Starts a new generation. Call it in the same transaction that rebuilds the content. */
export function bumpGeneration(doc: Y.Doc): string {
  const generation = newGeneration();
  doc.getMap(COLLAB_META).set(GENERATION_KEY, generation);
  return generation;
}

/** What a browser sends when it connects: the generation its copy is from, if it has a copy. */
export const generationToken = (generation: string | null): string =>
  JSON.stringify({ generation });

/** The generation a connecting browser said its copy is from; null for no copy or anything odd. */
export function claimedGeneration(token: unknown): string | null {
  if (typeof token !== 'string' || !token.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(token) as { generation?: unknown };
    return typeof parsed.generation === 'string' && parsed.generation ? parsed.generation : null;
  } catch {
    return null;
  }
}

/**
 * Whether a browser's copy may join the server's document: a browser with no copy always may; one
 * with a copy only when the server's document (`current`, null when it is not in memory, which
 * means it will be built again) is the same generation.
 */
export const mayJoinGeneration = (claimed: string | null, current: string | null): boolean =>
  claimed === null || claimed === current;
