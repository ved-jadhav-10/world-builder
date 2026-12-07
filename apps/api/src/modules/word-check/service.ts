import { and, eq, isNull } from 'drizzle-orm';
import {
  analyzeWords,
  countTerms,
  flaggedFromAvoid,
  flaggedFromCheck,
  mergeFlagged,
  parseAvoidList,
  tokenize,
  wordsOfNames,
  type AvoidEntry,
  type BreakdownScene,
  type NodeKind,
  type SceneBreakdown,
  type WordCheckResult,
  type WordHighlights,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { entities, entityTypes, manuscriptNodes } from '../../db/schema';
import { notFound } from '../../errors';

interface Row {
  id: string;
  parentId: string | null;
  kind: NodeKind;
  title: string;
  sortOrder: number;
  plainText: string;
}

/** The manuscript as a tree, with the scenes under a chosen item in reading order. */
async function loadScope(
  db: DbOrTx,
  worldId: string,
  nodeId: string | undefined,
  /** Widen the chosen item to the book it sits in (the whole manuscript if it has none). */
  toBook = false,
) {
  const nodes: Row[] = await db
    .select({
      id: manuscriptNodes.id,
      parentId: manuscriptNodes.parentId,
      kind: manuscriptNodes.kind,
      title: manuscriptNodes.title,
      sortOrder: manuscriptNodes.sortOrder,
      plainText: manuscriptNodes.plainText,
    })
    .from(manuscriptNodes)
    .where(eq(manuscriptNodes.worldId, worldId));

  const byId = new Map(nodes.map((node) => [node.id, node]));
  const children = new Map<string | null, Row[]>();
  for (const node of nodes) {
    const list = children.get(node.parentId) ?? [];
    list.push(node);
    children.set(node.parentId, list);
  }
  for (const list of children.values()) {
    list.sort((a, b) => a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : 1));
  }

  const chosen = nodeId ? byId.get(nodeId) : undefined;
  if (nodeId && !chosen) throw notFound('Manuscript item');
  const root = toBook ? bookOf(byId, chosen) : chosen;

  // Scenes under the chosen node, in reading order.
  const scenes: Row[] = [];
  const walk = (node: Row) => {
    if (node.kind === 'scene') scenes.push(node);
    for (const child of children.get(node.id) ?? []) walk(child);
  };
  if (root) walk(root);
  else for (const top of children.get(null) ?? []) walk(top);

  return { byId, root, scenes };
}

/** The names and aliases of the world's entries as words, so a name is not an "overused word". */
async function namesToIgnore(db: DbOrTx, worldId: string) {
  const entryRows = await db
    .select({ name: entities.name, aliases: entities.aliases })
    .from(entities)
    .where(and(eq(entities.worldId, worldId), isNull(entities.deletedAt)));
  return wordsOfNames(entryRows.flatMap((row) => [row.name, ...row.aliases]));
}

/**
 * The "words and phrases to avoid" of the world's Style Guide entries. An entry made for certain
 * books counts only when the checked text is in one of them (`bookId`).
 */
async function styleGuideAvoid(
  db: DbOrTx,
  worldId: string,
  bookId: string | null,
): Promise<AvoidEntry[]> {
  const rows = await db
    .select({
      name: entities.name,
      fields: entities.fields,
      scopeBookIds: entities.scopeBookIds,
    })
    .from(entities)
    .innerJoin(entityTypes, eq(entityTypes.id, entities.typeId))
    .where(
      and(
        eq(entities.worldId, worldId),
        eq(entityTypes.key, 'style_guide'),
        isNull(entities.deletedAt),
      ),
    )
    .orderBy(entities.name, entities.id);
  const seen = new Set<string>();
  const entries: AvoidEntry[] = [];
  for (const row of rows) {
    if (row.scopeBookIds.length > 0 && (!bookId || !row.scopeBookIds.includes(bookId))) continue;
    const text = row.fields.avoid;
    if (typeof text !== 'string') continue;
    for (const entry of parseAvoidList(text, row.name)) {
      if (seen.has(entry.term)) continue;
      seen.add(entry.term);
      entries.push(entry);
    }
  }
  return entries;
}

/** The book a manuscript item sits in (or is), if any. */
function bookOf(byId: Map<string, Row>, node: Row | undefined): Row | undefined {
  for (let at = node; at; at = at.parentId ? byId.get(at.parentId) : undefined) {
    if (at.kind === 'book') return at;
  }
  return undefined;
}

/**
 * Everything the Word check flags in the text of some scenes: the lists from the check itself
 * plus the Style Guide's words to avoid, each with how often it is used.
 */
async function flagTerms(
  db: DbOrTx,
  worldId: string,
  scenes: Row[],
  bookId: string | null,
  watch: string,
) {
  const text = scenes.map((scene) => scene.plainText).join('\n\n');
  const ignore = await namesToIgnore(db, worldId);
  const check = analyzeWords(text, { ignore, watch: watch.split(',') });
  const avoid = await styleGuideAvoid(db, worldId, bookId);
  const avoidCounts = countTerms(
    text,
    avoid.map((entry) => entry.term),
  );
  const terms = mergeFlagged(
    flaggedFromAvoid(avoid, avoidCounts, check.totalWords),
    flaggedFromCheck(check),
  );
  return { check, terms };
}

/**
 * Checks the text of the manuscript, or of one book, part, chapter or scene, for the habits a
 * writer wants to see: most used words, crutch words, adverbs, close repeats. The names of the
 * world's entries (and their aliases) are left out of the word lists, since a character called
 * Mira will naturally be the most used word.
 */
export async function wordCheck(
  db: DbOrTx,
  worldId: string,
  options: { nodeId?: string; watch: string },
): Promise<WordCheckResult> {
  const { root, scenes } = await loadScope(db, worldId, options.nodeId);
  const ignore = await namesToIgnore(db, worldId);
  const check = analyzeWords(scenes.map((scene) => scene.plainText).join('\n\n'), {
    ignore,
    watch: options.watch.split(','),
  });
  return {
    scope: {
      id: root?.id ?? null,
      title: root?.title ?? 'Whole manuscript',
      kind: root?.kind ?? null,
      scenes: scenes.length,
    },
    check,
  };
}

/**
 * The words to mark while writing a scene. Counts are taken over the scene's whole book (or the
 * whole manuscript when it sits in none), the same text the Word check page would look at.
 */
export async function wordHighlights(
  db: DbOrTx,
  worldId: string,
  options: { nodeId: string; watch: string },
): Promise<WordHighlights> {
  const { root: book, scenes } = await loadScope(db, worldId, options.nodeId, true);
  const { check, terms } = await flagTerms(db, worldId, scenes, book?.id ?? null, options.watch);
  return {
    scope: {
      id: book?.id ?? null,
      title: book?.title ?? 'Whole manuscript',
      label: book ? 'this book' : 'the whole manuscript',
      words: check.totalWords,
    },
    terms,
  };
}

/** Which scenes use each flagged word, for the manuscript or one part of it. */
export async function sceneBreakdown(
  db: DbOrTx,
  worldId: string,
  options: { nodeId?: string; watch: string },
): Promise<SceneBreakdown> {
  const { byId, root, scenes } = await loadScope(db, worldId, options.nodeId);
  const { check, terms } = await flagTerms(
    db,
    worldId,
    scenes,
    bookOf(byId, root)?.id ?? null,
    options.watch,
  );
  const used = terms
    .filter((term) => term.count > 0)
    .sort((a, b) => b.count - a.count || (a.term < b.term ? -1 : 1));

  const groups = new Map<string, { id: string; title: string }>();
  const termList = used.map((term) => term.term);
  const outScenes: BreakdownScene[] = scenes.map((scene) => {
    // Scenes sit in chapters, so the parent is the chapter; anything else is shown under itself.
    const parent = scene.parentId ? byId.get(scene.parentId) : undefined;
    const group = parent ?? scene;
    if (!groups.has(group.id)) groups.set(group.id, { id: group.id, title: group.title });
    const counts = countTerms(scene.plainText, termList);
    return {
      id: scene.id,
      title: scene.title,
      groupId: group.id,
      words: tokenize(scene.plainText).length,
      counts: Object.fromEntries([...counts].filter(([, count]) => count > 0)),
    };
  });

  return {
    scope: {
      id: root?.id ?? null,
      title: root?.title ?? 'Whole manuscript',
      totalWords: check.totalWords,
      scenes: scenes.length,
    },
    words: used.map((term) => ({
      term: term.term,
      categories: term.categories,
      count: term.count,
      perThousand: term.perThousand,
      ...(term.suggestion ? { suggestion: term.suggestion } : {}),
    })),
    groups: [...groups.values()],
    scenes: outScenes,
  };
}
