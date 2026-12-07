import { createHash } from 'node:crypto';
import {
  applyDocHunks,
  canonicalJson,
  countDocHunks,
  docSegments,
  entityPartChanges,
  entityPartPatch,
  FIELD_PART_PREFIX,
  scenePartChanges,
  scenePartPatch,
  sameEntityType,
  type Entity,
  type EntityRevisionContent,
  type RevisionComparison,
  type RichTextDoc,
  type Scene,
  type SceneRevisionContent,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { badRequest, conflict } from '../../errors';
import { updateEntity } from '../entities/service';
import { getScene, saveSceneBody, updateNode } from '../manuscript/service';
import { getRevision, keepCurrent, keepRestored, snapshot, type Subject } from './service';

/*
 * Bringing back part of an older version: some passages of the text, or single values (a title, a
 * name, one field). The text is merged by `applyDocHunks` (shared, pure); this file compares,
 * checks the pick is about the text the writer was looking at, and records the result as a
 * version of its own.
 */

/** Names the text a comparison was made against, so a pick made on old news is refused. */
export const baseOf = (content: unknown) =>
  createHash('sha256').update(canonicalJson(content)).digest('hex').slice(0, 32);

/** What a request to bring back parts says: the passages and values to take. */
export interface PartsPick {
  base: string;
  hunks: number[];
  parts: string[];
  /** The writer's time zone, for the dates in the label of the version this makes. */
  timeZone?: string;
}

const STALE = 'This has changed since you compared it. Open the comparison again.';

/**
 * A moment as the person who asked sees it ("Dec 7, 2026, 3:15 PM PST"): the same style as the
 * app's other times, in their time zone when they sent one and in UTC when they did not (or sent
 * a name this runtime does not know). The label is kept as text, so the zone is part of it.
 */
export function when(date: Date, timeZone?: string): string {
  const zone = timeZone && knownZone(timeZone) ? timeZone : 'UTC';
  const text = date.toLocaleString('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: zone,
  });
  const name = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' })
    .formatToParts(date)
    .find((part) => part.type === 'timeZoneName')?.value;
  return `${text} ${name ?? zone}`;
}

function knownZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const PART_NAMES: Record<string, string> = {
  name: 'the name',
  aliases: 'the other names',
  summary: 'the summary',
  title: 'the title',
  startDay: 'the start date',
  endDay: 'the end date',
};

/** How a version is called in a label: by its name if it has one, else by its date. */
export const versionSource = (version: { label: string; createdAt: Date }, timeZone?: string) =>
  version.label ? `“${version.label}”` : `the version of ${when(version.createdAt, timeZone)}`;

/** "Restored 3 passages and the title from “Before the rewrite”", for the version this makes. */
export function partsLabel(pick: PartsPick, source: string): string {
  const bits: string[] = [];
  if (pick.hunks.length > 0) bits.push(plural(pick.hunks.length, 'passage', 'passages'));
  if (pick.parts.length === 1) {
    const key = pick.parts[0]!;
    bits.push(
      key.startsWith(FIELD_PART_PREFIX)
        ? `the ${key.slice(FIELD_PART_PREFIX.length)} field`
        : (PART_NAMES[key] ?? 'one value'),
    );
  } else if (pick.parts.length > 1) bits.push(`${pick.parts.length} values`);
  return `Restored ${bits.join(' and ')} from ${source}`;
}

/** Makes sure a pick is about the current text, and that every number in it is a real change. */
function checkPick(pick: PartsPick, currentContent: unknown, hunkCount: number) {
  if (pick.base !== baseOf(currentContent)) throw conflict(STALE);
  for (const n of pick.hunks) {
    if (!Number.isInteger(n) || n < 0 || n >= hunkCount) {
      throw badRequest('That part is not one of the changes. Open the comparison again.');
    }
  }
}

const asBodyDoc = (body: unknown): RichTextDoc | null => (body as RichTextDoc | null) ?? null;

// ---- Comparing -------------------------------------------------------------

export function entityComparison(
  current: EntityRevisionContent,
  old: EntityRevisionContent,
): RevisionComparison {
  return {
    base: baseOf(current),
    segments: docSegments(asBodyDoc(current.body), asBodyDoc(old.body)),
    parts: entityPartChanges(current, old),
    sameType: sameEntityType(current, old),
  };
}

export function sceneComparison(
  current: SceneRevisionContent,
  old: SceneRevisionContent,
): RevisionComparison {
  return {
    base: baseOf(current),
    segments: docSegments(asBodyDoc(current.body), asBodyDoc(old.body)),
    parts: scenePartChanges(current, old),
    sameType: true,
  };
}

/** A chapter has no text, only a title and synopsis. */
export function chapterComparison(
  current: { title: string; summary: string },
  old: { title: string; summary: string },
): RevisionComparison {
  return {
    base: baseOf(current),
    segments: [],
    parts: scenePartChanges(current, old),
    sameType: true,
  };
}

/** Does the comparison show anything to bring back? */
export const hasDifferences = (comparison: RevisionComparison) =>
  comparison.parts.length > 0 || comparison.segments.some((s) => s.kind === 'hunk');

export async function compareRevision(
  db: DbOrTx,
  worldId: string,
  subject: Subject,
  revisionId: string,
): Promise<RevisionComparison> {
  const { content } = await getRevision<Record<string, unknown>>(db, worldId, subject, revisionId);
  const current = (await snapshot(db, worldId, subject)).content;
  return subject.kind === 'entity'
    ? entityComparison(
        current as unknown as EntityRevisionContent,
        content as unknown as EntityRevisionContent,
      )
    : sceneComparison(
        current as unknown as SceneRevisionContent,
        content as unknown as SceneRevisionContent,
      );
}

// ---- Applying --------------------------------------------------------------

/** Brings back the picked passages and values of an older version of an entry. */
export async function restoreEntityParts(
  db: DbOrTx,
  worldId: string,
  entityId: string,
  revisionId: string,
  userId: string,
  pick: PartsPick,
): Promise<Entity> {
  const subject: Subject = { kind: 'entity', id: entityId };
  return db.transaction(async (tx) => {
    const version = await getRevision<EntityRevisionContent>(tx, worldId, subject, revisionId);
    const current = (await snapshot(tx, worldId, subject))
      .content as unknown as EntityRevisionContent;
    const old = version.content;
    const oldBody = asBodyDoc(old.body);
    const currentBody = asBodyDoc(current.body);
    checkPick(pick, current, countDocHunks(currentBody, oldBody));

    let patch;
    try {
      patch = entityPartPatch(current, old, pick.parts);
    } catch (error) {
      throw badRequest(error instanceof RangeError ? error.message : 'Cannot bring that back');
    }
    await keepCurrent(tx, worldId, subject, userId, 'Before restoring part of an older version');
    const restored = await updateEntity(tx, worldId, entityId, {
      ...patch,
      ...(pick.hunks.length > 0 ? { body: applyDocHunks(currentBody, oldBody, pick.hunks) } : {}),
    } as Parameters<typeof updateEntity>[3]);
    await keepRestored(
      tx,
      worldId,
      subject,
      userId,
      partsLabel(
        pick,
        versionSource({ ...version, createdAt: new Date(version.createdAt) }, pick.timeZone),
      ),
    );
    return restored;
  });
}

/**
 * Applies a pick to a scene or a chapter: the title and synopsis values, and (for a scene) the
 * passages of its text. The caller runs it inside a transaction. A chapter has no text, so a pick
 * of passages for one is refused.
 */
export async function applySceneParts(
  tx: DbOrTx,
  worldId: string,
  subject: Subject & { kind: 'scene' | 'chapter' },
  oldContent: SceneRevisionContent,
  userId: string,
  pick: PartsPick,
  labels: { after: string; before?: string },
): Promise<void> {
  const current = (await snapshot(tx, worldId, subject)).content as unknown as SceneRevisionContent;
  const currentBody = asBodyDoc(current.body);
  const oldBody = asBodyDoc(oldContent.body);
  if (subject.kind === 'chapter' && pick.hunks.length > 0) {
    throw badRequest('A chapter has no text of its own to bring back parts of');
  }
  checkPick(
    pick,
    subject.kind === 'chapter' ? { title: current.title, summary: current.summary } : current,
    subject.kind === 'chapter' ? 0 : countDocHunks(currentBody, oldBody),
  );
  let patch;
  try {
    patch = scenePartPatch(oldContent, pick.parts);
  } catch (error) {
    throw badRequest(error instanceof RangeError ? error.message : 'Cannot bring that back');
  }
  await keepCurrent(
    tx,
    worldId,
    subject,
    userId,
    labels.before ?? 'Before restoring part of an older version',
  );
  if (Object.keys(patch).length > 0) await updateNode(tx, worldId, subject.id, patch);
  if (pick.hunks.length > 0) {
    await saveSceneBody(tx, worldId, subject.id, applyDocHunks(currentBody, oldBody, pick.hunks));
  }
  await keepRestored(tx, worldId, subject, userId, labels.after);
}

export async function restoreSceneParts(
  db: DbOrTx,
  worldId: string,
  sceneId: string,
  revisionId: string,
  userId: string,
  pick: PartsPick,
): Promise<Scene> {
  const subject = { kind: 'scene', id: sceneId } as const;
  await db.transaction(async (tx) => {
    const version = await getRevision<SceneRevisionContent>(tx, worldId, subject, revisionId);
    await applySceneParts(tx, worldId, subject, version.content, userId, pick, {
      after: partsLabel(
        pick,
        versionSource({ ...version, createdAt: new Date(version.createdAt) }, pick.timeZone),
      ),
    });
  });
  return getScene(db, worldId, sceneId);
}
