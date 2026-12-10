import { z } from 'zod';
import { idSchema } from './schemas/common';
import { richTextDocSchema, type RichTextDoc } from './schemas/entity';

/*
 * Bringing a manuscript in from another tool (a Scrivener project, for now). The browser reads
 * the files and works out the book's shape; the server is sent the finished tree in batches of
 * nodes. A node names its parent either by its place earlier in the same request (`parentIndex`)
 * or, for a batch after the first, by the ID of a node an earlier batch made (`parentId`).
 */

/** The most nodes one request may carry. */
export const MAX_IMPORT_NODES = 300;
/** The most one scene's text may weigh, as JSON, so a request stays under the server's limit. */
export const MAX_IMPORT_SCENE_JSON = 1_200_000;
/** The most the nodes of one request may weigh together, as JSON, as the browser batches them. */
export const IMPORT_BATCH_BYTES = 1_200_000;

const titleSchema = z.string().trim().min(1, 'Title is required').max(200);

export const manuscriptImportNodeSchema = z.object({
  kind: z.enum(['book', 'part', 'chapter', 'scene']),
  title: titleSchema,
  summary: z.string().trim().max(2000).default(''),
  /** Scenes only. */
  body: richTextDocSchema.nullable().default(null),
  /** The place, earlier in this request, of the node this one goes inside. */
  parentIndex: z.number().int().min(0).nullable().default(null),
  /** A node of the world's manuscript that already exists, for a batch after the first. */
  parentId: idSchema.nullable().default(null),
});
export type ManuscriptImportNode = z.output<typeof manuscriptImportNodeSchema>;
export type ManuscriptImportNodeInput = z.input<typeof manuscriptImportNodeSchema>;

export const manuscriptImportSchema = z.object({
  nodes: z.array(manuscriptImportNodeSchema).min(1).max(MAX_IMPORT_NODES),
});
export type ManuscriptImportInput = z.input<typeof manuscriptImportSchema>;

export interface ManuscriptImportResult {
  /** The ID of each node made, in the order they were sent. */
  ids: string[];
  scenes: number;
  words: number;
}

/**
 * The next request of an import. `all` is the whole tree in order (every node's parent comes
 * before it, as `parentIndex` positions in `all`), `ids` the IDs of the nodes before `start`
 * that earlier requests made. It takes nodes until the request would be big or long enough.
 */
export function nextImportBatch(
  all: readonly ManuscriptImportNodeInput[],
  start: number,
  ids: readonly string[],
  maxBytes = IMPORT_BATCH_BYTES,
  maxNodes = MAX_IMPORT_NODES,
): { nodes: ManuscriptImportNodeInput[]; end: number } {
  const nodes: ManuscriptImportNodeInput[] = [];
  let bytes = 0;
  let end = start;
  while (end < all.length && nodes.length < maxNodes) {
    const node = all[end]!;
    const weight = JSON.stringify(node.body ?? null).length + (node.summary?.length ?? 0) + 200;
    if (nodes.length > 0 && bytes + weight > maxBytes) break;
    bytes += weight;
    const parent = node.parentIndex;
    nodes.push({
      kind: node.kind,
      title: node.title,
      summary: node.summary ?? '',
      body: node.body ?? null,
      parentIndex:
        parent !== null && parent !== undefined && parent >= start ? parent - start : null,
      parentId:
        parent !== null && parent !== undefined && parent < start ? (ids[parent] ?? null) : null,
    });
    end++;
  }
  return { nodes, end };
}

/** A body that is too big for one request is cut at a paragraph boundary. */
export function fitBody(
  doc: RichTextDoc | null,
  maxJson = MAX_IMPORT_SCENE_JSON,
): {
  doc: RichTextDoc | null;
  cut: boolean;
} {
  if (!doc) return { doc, cut: false };
  const content = (doc.content ?? []) as unknown[];
  let total = 20;
  let keep = 0;
  for (const block of content) {
    total += JSON.stringify(block).length + 1;
    if (total > maxJson) break;
    keep++;
  }
  if (keep === content.length) return { doc, cut: false };
  return {
    doc: keep > 0 ? ({ type: 'doc', content: content.slice(0, keep) } as RichTextDoc) : null,
    cut: true,
  };
}
