import { and, eq, inArray, isNull, max } from 'drizzle-orm';
import {
  ALLOWED_CHILD_KINDS,
  countWords,
  MAX_IMPORT_SCENE_JSON,
  NODE_KIND_LABELS,
  richTextBlocks,
  stripSecretBlocks,
  type ManuscriptImportNode,
  type ManuscriptImportResult,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { manuscriptNodes } from '../../db/schema';
import { badRequest } from '../../errors';
import { rebuildSceneMentions } from './mentions';

type Kind = ManuscriptImportNode['kind'];

/**
 * Brings a tree of nodes in, in one transaction: either all of them are made or none. A node
 * sits under an earlier node of this request (`parentIndex`) or under a node the world already
 * has (`parentId`, which a later batch of the same import uses). Placement follows the same rule
 * as making a node by hand, and new nodes go after what their parent already holds.
 */
export async function importManuscript(
  db: DbOrTx,
  worldId: string,
  nodes: ManuscriptImportNode[],
): Promise<ManuscriptImportResult> {
  // Everything that can be wrong is found before anything is written.
  const existingIds = [
    ...new Set(nodes.map((node) => node.parentId).filter((id): id is string => Boolean(id))),
  ];
  const existing = new Map<string, { kind: Kind }>();
  if (existingIds.length) {
    const rows = await db
      .select({ id: manuscriptNodes.id, kind: manuscriptNodes.kind })
      .from(manuscriptNodes)
      .where(and(eq(manuscriptNodes.worldId, worldId), inArray(manuscriptNodes.id, existingIds)));
    for (const row of rows) existing.set(row.id, { kind: row.kind });
  }

  nodes.forEach((node, index) => {
    const label = `Item ${index + 1} ("${node.title.slice(0, 40)}")`;
    if (node.parentIndex !== null && node.parentId !== null) {
      throw badRequest(`${label} names its parent twice`);
    }
    let parentKind: Kind | 'root' = 'root';
    if (node.parentIndex !== null) {
      if (node.parentIndex >= index) {
        throw badRequest(`${label} goes inside an item that comes after it`);
      }
      parentKind = nodes[node.parentIndex]!.kind;
    } else if (node.parentId !== null) {
      const parent = existing.get(node.parentId);
      if (!parent) throw badRequest(`${label} goes inside an item that is not in this world`);
      parentKind = parent.kind;
    }
    if (!ALLOWED_CHILD_KINDS[parentKind].includes(node.kind)) {
      const where =
        parentKind === 'root'
          ? 'at the top level'
          : `inside a ${NODE_KIND_LABELS[parentKind].toLowerCase()}`;
      throw badRequest(
        `${label}: a ${NODE_KIND_LABELS[node.kind].toLowerCase()} can't go ${where}`,
      );
    }
    if (node.kind !== 'scene' && node.body) {
      throw badRequest(`${label}: only scenes have text`);
    }
    if (node.body && JSON.stringify(node.body).length > MAX_IMPORT_SCENE_JSON) {
      throw badRequest(`${label}: the text is too long to bring in as one scene`);
    }
  });

  return db.transaction(async (tx) => {
    const ids: string[] = [];
    // The next place under each parent, found once and counted up as nodes are added.
    const next = new Map<string | null, number>();
    const nextOrder = async (parentId: string | null) => {
      if (!next.has(parentId)) {
        const [last] = await tx
          .select({ n: max(manuscriptNodes.sortOrder) })
          .from(manuscriptNodes)
          .where(
            and(
              eq(manuscriptNodes.worldId, worldId),
              parentId ? eq(manuscriptNodes.parentId, parentId) : isNull(manuscriptNodes.parentId),
            ),
          );
        next.set(parentId, (last?.n ?? -1) + 1);
      }
      const order = next.get(parentId)!;
      next.set(parentId, order + 1);
      return order;
    };

    const sceneIds: string[] = [];
    let words = 0;
    for (const node of nodes) {
      const parentId = node.parentIndex !== null ? ids[node.parentIndex]! : (node.parentId ?? null);
      // Notes kept in a secret block are not part of the story, so they are not counted or
      // searched as if they were.
      const visible = node.kind === 'scene' ? stripSecretBlocks(node.body) : null;
      const plainText = node.kind === 'scene' ? richTextBlocks(visible).join('\n') : '';
      const wordCount = countWords(plainText);
      const [row] = await tx
        .insert(manuscriptNodes)
        .values({
          worldId,
          kind: node.kind,
          parentId,
          title: node.title,
          summary: node.summary,
          sortOrder: await nextOrder(parentId),
          body: node.kind === 'scene' ? node.body : null,
          plainText,
          wordCount,
        })
        .returning({ id: manuscriptNodes.id });
      ids.push(row!.id);
      if (node.kind === 'scene') {
        sceneIds.push(row!.id);
        words += wordCount;
      }
    }
    await rebuildSceneMentions(tx, worldId, sceneIds);
    return { ids, scenes: sceneIds.length, words };
  });
}
