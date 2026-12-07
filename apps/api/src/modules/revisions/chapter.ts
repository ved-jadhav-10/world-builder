import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  type ChapterComparison,
  type ChapterHistoryEntry,
  type ChapterPartsInput,
  type ChapterRestoreResult,
  type RevisionComparison,
  type RevisionKind,
  type RichTextDoc,
  type Scene,
  type SceneRevisionContent,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { manuscriptNodes, revisions } from '../../db/schema';
import { user } from '../../db/auth-schema';
import { badRequest, notFound } from '../../errors';
import { getScene } from '../manuscript/service';
import {
  applySceneParts,
  chapterComparison,
  hasDifferences,
  partsLabel,
  sceneComparison,
  when,
  type PartsPick,
} from './partial';

/*
 * A chapter's history. A chapter holds its own title and synopsis and its scenes as child nodes,
 * and each has versions of its own; the chapter view puts them on one timeline and answers "what
 * did this chapter look like at that point" by taking, for each of them, the newest version made
 * at or before it. Scenes are the ones in the chapter now: a scene moved here brings its history
 * with it, and one moved away is not part of this chapter any more.
 */

const HISTORY_LIMIT = 300;

async function getChapter(db: DbOrTx, worldId: string, chapterId: string) {
  const [row] = await db
    .select()
    .from(manuscriptNodes)
    .where(
      and(
        eq(manuscriptNodes.id, chapterId),
        eq(manuscriptNodes.worldId, worldId),
        eq(manuscriptNodes.kind, 'chapter'),
      ),
    );
  if (!row) throw notFound('Chapter');
  return row;
}

type NodeRow = Awaited<ReturnType<typeof getChapter>>;

/** The scenes in the chapter, in the order they read. */
async function getScenes(db: DbOrTx, worldId: string, chapterId: string): Promise<NodeRow[]> {
  return db
    .select()
    .from(manuscriptNodes)
    .where(
      and(
        eq(manuscriptNodes.worldId, worldId),
        eq(manuscriptNodes.parentId, chapterId),
        eq(manuscriptNodes.kind, 'scene'),
      ),
    )
    .orderBy(asc(manuscriptNodes.sortOrder), asc(manuscriptNodes.createdAt));
}

/** Every saved version of the chapter and of its scenes, newest first. */
export async function listChapterHistory(
  db: DbOrTx,
  worldId: string,
  chapterId: string,
): Promise<ChapterHistoryEntry[]> {
  await getChapter(db, worldId, chapterId);
  const scenes = await getScenes(db, worldId, chapterId);
  const rows = await db
    .select({
      id: revisions.id,
      kind: revisions.kind,
      label: revisions.label,
      createdAt: revisions.createdAt,
      author: user.name,
      nodeId: revisions.nodeId,
      nodeKind: manuscriptNodes.kind,
      nodeTitle: manuscriptNodes.title,
      title: revisions.title,
      words: revisions.words,
    })
    .from(revisions)
    .innerJoin(manuscriptNodes, eq(manuscriptNodes.id, revisions.nodeId))
    .leftJoin(user, eq(user.id, revisions.createdBy))
    .where(
      and(
        eq(revisions.worldId, worldId),
        inArray(revisions.nodeId, [chapterId, ...scenes.map((s) => s.id)]),
      ),
    )
    .orderBy(desc(revisions.createdAt), desc(revisions.id))
    .limit(HISTORY_LIMIT);
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind as RevisionKind,
    label: row.label,
    createdAt: row.createdAt.toISOString(),
    author: row.author,
    nodeId: row.nodeId!,
    nodeKind: row.nodeKind === 'chapter' ? 'chapter' : 'scene',
    nodeTitle: row.nodeTitle,
    title: row.title,
    words: row.words,
  }));
}

interface Version {
  id: string;
  createdAt: Date;
  label: string;
  content: SceneRevisionContent;
}

/**
 * The version of each node in force at a moment: its newest made at or before it. A node whose
 * first version came later has not changed since it was made (the earliest version is the text
 * as it was before the first edit), so that first version stands for the time before it.
 */
async function versionsAt(
  db: DbOrTx,
  worldId: string,
  nodeIds: string[],
  at: Date,
): Promise<Map<string, Version>> {
  const out = new Map<string, Version>();
  if (nodeIds.length === 0) return out;
  const columns = {
    id: revisions.id,
    nodeId: revisions.nodeId,
    createdAt: revisions.createdAt,
    label: revisions.label,
    content: revisions.content,
  };
  const keep = (rows: { nodeId: string | null; [key: string]: unknown }[]) => {
    for (const row of rows as unknown as (Version & { nodeId: string })[]) {
      if (!out.has(row.nodeId)) out.set(row.nodeId, row);
    }
  };
  // The server's clock keeps microseconds, the page's times only milliseconds.
  keep(
    await db
      .selectDistinctOn([revisions.nodeId], columns)
      .from(revisions)
      .where(
        and(
          eq(revisions.worldId, worldId),
          inArray(revisions.nodeId, nodeIds),
          sql`date_trunc('milliseconds', ${revisions.createdAt}) <= ${at.toISOString()}::timestamptz`,
        ),
      )
      .orderBy(revisions.nodeId, desc(revisions.createdAt), desc(revisions.id)),
  );
  const rest = nodeIds.filter((id) => !out.has(id));
  if (rest.length > 0) {
    keep(
      await db
        .selectDistinctOn([revisions.nodeId], columns)
        .from(revisions)
        .where(and(eq(revisions.worldId, worldId), inArray(revisions.nodeId, rest)))
        .orderBy(revisions.nodeId, asc(revisions.createdAt), asc(revisions.id)),
    );
  }
  return out;
}

interface Differing {
  row: NodeRow;
  version: Version;
  comparison: RevisionComparison;
}

interface ChapterState {
  at: Date;
  chapter: Differing | null;
  scenes: Differing[];
  unchanged: number;
  createdLater: { id: string; title: string }[];
}

const bodyOf = (row: NodeRow) => (row.body as RichTextDoc | null) ?? null;

/** How the chapter and each of its scenes differ from how they read at a moment. */
async function chapterState(
  db: DbOrTx,
  worldId: string,
  chapterId: string,
  at: Date,
): Promise<ChapterState> {
  const chapter = await getChapter(db, worldId, chapterId);
  const scenes = await getScenes(db, worldId, chapterId);
  const versions = await versionsAt(db, worldId, [chapter.id, ...scenes.map((s) => s.id)], at);
  const existed = (row: NodeRow) => row.createdAt.getTime() <= at.getTime();

  const state: ChapterState = {
    at,
    chapter: null,
    scenes: [],
    unchanged: 0,
    createdLater: scenes.filter((s) => !existed(s)).map((s) => ({ id: s.id, title: s.title })),
  };
  for (const row of scenes.filter(existed)) {
    const version = versions.get(row.id);
    // No version at all: never edited since it was made, so it reads as it does now.
    if (!version) {
      state.unchanged++;
      continue;
    }
    const comparison = sceneComparison(
      { title: row.title, summary: row.summary, body: bodyOf(row) },
      version.content,
    );
    if (hasDifferences(comparison)) state.scenes.push({ row, version, comparison });
    else state.unchanged++;
  }
  const own = versions.get(chapter.id);
  if (own && existed(chapter)) {
    const comparison = chapterComparison(
      { title: chapter.title, summary: chapter.summary },
      own.content,
    );
    if (hasDifferences(comparison)) state.chapter = { row: chapter, version: own, comparison };
  }
  return state;
}

export async function compareChapter(
  db: DbOrTx,
  worldId: string,
  chapterId: string,
  at: string,
): Promise<ChapterComparison> {
  const state = await chapterState(db, worldId, chapterId, new Date(at));
  return {
    at,
    chapter: state.chapter
      ? { versionId: state.chapter.version.id, comparison: state.chapter.comparison }
      : null,
    scenes: state.scenes.map(({ row, version, comparison }) => ({
      sceneId: row.id,
      title: row.title,
      versionId: version.id,
      versionAt: version.createdAt.toISOString(),
      comparison,
    })),
    unchanged: state.unchanged,
    createdLater: state.createdLater,
  };
}

/** Everything in a comparison, as a pick. */
const everything = (comparison: RevisionComparison): PartsPick => ({
  base: comparison.base,
  hunks: comparison.segments.flatMap((s) => (s.kind === 'hunk' ? [s.index] : [])),
  parts: comparison.parts.map((p) => p.key),
});

async function result(
  db: DbOrTx,
  worldId: string,
  state: ChapterState,
  sceneIds: string[],
  chapterRestored: boolean,
): Promise<ChapterRestoreResult> {
  const restoredScenes: Scene[] = [];
  for (const id of sceneIds) restoredScenes.push(await getScene(db, worldId, id));
  return { restoredScenes, chapterRestored, createdLater: state.createdLater };
}

/**
 * Brings the chapter back to how it read at a moment: its title and synopsis, and every scene in
 * it, each to its version then. All or nothing. Each scene that changes keeps its present text
 * first and records the restore as a version of its own. Scenes made after that moment are not
 * deleted; they are named in the answer.
 */
export async function restoreChapter(
  db: DbOrTx,
  worldId: string,
  chapterId: string,
  at: string,
  userId: string,
  timeZone?: string,
): Promise<ChapterRestoreResult> {
  return db.transaction(async (tx) => {
    const state = await chapterState(tx, worldId, chapterId, new Date(at));
    const labels = {
      before: 'Before restoring the chapter',
      after: `Restored with its chapter to ${when(state.at, timeZone)}`,
    };
    for (const { row, version, comparison } of state.scenes) {
      await applySceneParts(
        tx,
        worldId,
        { kind: 'scene', id: row.id },
        version.content,
        userId,
        everything(comparison),
        labels,
      );
    }
    if (state.chapter) {
      const { row, version, comparison } = state.chapter;
      await applySceneParts(
        tx,
        worldId,
        { kind: 'chapter', id: row.id },
        version.content,
        userId,
        everything(comparison),
        labels,
      );
    }
    return result(
      tx,
      worldId,
      state,
      state.scenes.map((s) => s.row.id),
      state.chapter !== null,
    );
  });
}

/** Brings back picked passages and values of the chapter's scenes, and its title or synopsis. */
export async function restoreChapterParts(
  db: DbOrTx,
  worldId: string,
  chapterId: string,
  input: ChapterPartsInput,
  userId: string,
): Promise<ChapterRestoreResult> {
  return db.transaction(async (tx) => {
    const state = await chapterState(tx, worldId, chapterId, new Date(input.at));
    const seen = new Set<string>();
    const sceneIds: string[] = [];
    let chapterRestored = false;
    for (const selection of input.selections) {
      if (seen.has(selection.nodeId)) throw badRequest('The same part is picked twice');
      seen.add(selection.nodeId);
      const pick: PartsPick = {
        base: selection.base,
        hunks: selection.hunks ?? [],
        parts: selection.parts ?? [],
      };
      if (pick.hunks.length + pick.parts.length === 0) continue;
      const after = `${partsLabel(pick, `the chapter as of ${when(state.at, input.timeZone)}`)}`;
      if (selection.nodeId === chapterId) {
        if (!state.chapter)
          throw badRequest('Nothing in the chapter title or synopsis to bring back');
        await applySceneParts(
          tx,
          worldId,
          { kind: 'chapter', id: chapterId },
          state.chapter.version.content,
          userId,
          pick,
          { after },
        );
        chapterRestored = true;
        continue;
      }
      const target = state.scenes.find((s) => s.row.id === selection.nodeId);
      if (!target) {
        if (state.createdLater.some((s) => s.id === selection.nodeId)) {
          throw badRequest('That scene did not exist yet at that point');
        }
        const inChapter = (await getScenes(tx, worldId, chapterId)).some(
          (s) => s.id === selection.nodeId,
        );
        throw inChapter
          ? badRequest('That scene reads the same as it did then')
          : notFound('Scene');
      }
      await applySceneParts(
        tx,
        worldId,
        { kind: 'scene', id: target.row.id },
        target.version.content,
        userId,
        pick,
        { after },
      );
      sceneIds.push(target.row.id);
    }
    return result(tx, worldId, state, sceneIds, chapterRestored);
  });
}
