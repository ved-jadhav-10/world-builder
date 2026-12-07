/*
 * Bringing back part of an older version. A version is compared with what is there now, block by
 * block (the top-level nodes of the TipTap document: a paragraph, a heading, a whole list, a
 * secret or spoiler block, a quote). Each run of blocks that differs is one "change"; the writer
 * picks changes, and only those are swapped for how the old version had them.
 *
 * Everything outside the picked changes is the current document, node for node, so nothing the
 * writer added since, and no secret block, reveal block or mark, is touched or rewritten. A block
 * is always moved whole: a list is never half-restored and a secret block is never split open.
 *
 * Pure, so the server and the tests share it. The same two documents always give the same
 * numbered changes, which is how the server and the page agree on what "change 2" means.
 */
import { richTextBlocks } from './mentions';
import type { RichTextDoc } from './schemas/entity';
import { commonPairs, diffBlocks, type DiffBlock } from './text-diff';

/** A document as the same text, whatever order the keys came back in from the database. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** The top-level blocks of a document; none for no document. */
export function topLevelBlocks(doc: RichTextDoc | null | undefined): unknown[] {
  return doc && Array.isArray(doc.content) ? doc.content : [];
}

/** One run of blocks that differs: current blocks [currentFrom, currentTo) against old ones. */
export interface DocHunk {
  /** Its number, counting from 0 down the document. */
  index: number;
  currentFrom: number;
  currentTo: number;
  oldFrom: number;
  oldTo: number;
}

/**
 * The changes between two lists of blocks. Two changes are never next to each other: at least one
 * block they share sits between any two.
 */
export function docHunks(current: readonly unknown[], old: readonly unknown[]): DocHunk[] {
  const a = current.map(canonicalJson);
  const b = old.map(canonicalJson);
  const hunks: DocHunk[] = [];
  let i = 0;
  let j = 0;
  const close = (endI: number, endJ: number) => {
    if (endI > i || endJ > j) {
      hunks.push({ index: hunks.length, currentFrom: i, currentTo: endI, oldFrom: j, oldTo: endJ });
    }
  };
  for (const [pi, pj] of commonPairs(a, b)) {
    close(pi, pj);
    i = pi + 1;
    j = pj + 1;
  }
  close(a.length, b.length);
  return hunks;
}

/** How many changes there are between the current text and an old version's. */
export const countDocHunks = (current: RichTextDoc | null, old: RichTextDoc | null) =>
  docHunks(topLevelBlocks(current), topLevelBlocks(old)).length;

/**
 * The current document with the chosen changes swapped for the old version's blocks. Throws a
 * RangeError for a number that is not one of the changes. With nothing chosen the current
 * document is returned as it is. A document left with no blocks is null.
 */
export function applyDocHunks(
  current: RichTextDoc | null,
  old: RichTextDoc | null,
  chosen: Iterable<number>,
): RichTextDoc | null {
  const cur = topLevelBlocks(current);
  const prev = topLevelBlocks(old);
  const hunks = docHunks(cur, prev);
  const pick = new Set(chosen);
  for (const n of pick) {
    if (!Number.isInteger(n) || !hunks[n]) throw new RangeError(`There is no change number ${n}`);
  }
  if (pick.size === 0) return current;
  const out: unknown[] = [];
  let at = 0;
  for (const hunk of hunks) {
    if (!pick.has(hunk.index)) continue;
    out.push(...cur.slice(at, hunk.currentFrom), ...prev.slice(hunk.oldFrom, hunk.oldTo));
    at = hunk.currentTo;
  }
  out.push(...cur.slice(at));
  if (out.length === 0) return null;
  return { ...(current ?? { type: 'doc' as const }), content: out };
}

// ---- Showing the changes ---------------------------------------------------

/** A run of blocks the two versions share. */
export interface SameSegment {
  kind: 'same';
  texts: string[];
}

/** One change; `blocks` is the word-level comparison, the current text against the old. */
export interface HunkSegment {
  kind: 'hunk';
  index: number;
  blocks: DiffBlock[];
  /** The words are the same; the formatting, or the kind of block, is what changed. */
  formatOnly: boolean;
}

export type DocSegment = SameSegment | HunkSegment;

const LEAF_NAMES: Record<string, string> = {
  horizontalRule: 'a divider',
  image: 'an image',
  codeBlock: 'a code block',
};

/** What a block says, as plain text; a block with no words is named instead. */
export function blockText(node: unknown): string {
  const text = richTextBlocks(node).join('\n');
  if (text) return text;
  const type = (node as { type?: string } | null)?.type ?? 'block';
  return `(${LEAF_NAMES[type] ?? 'an empty block'})`;
}

/**
 * The whole text laid out as unchanged runs and numbered changes, with each change compared word
 * by word. The numbers are those `applyDocHunks` takes.
 */
export function docSegments(current: RichTextDoc | null, old: RichTextDoc | null): DocSegment[] {
  const cur = topLevelBlocks(current);
  const prev = topLevelBlocks(old);
  const segments: DocSegment[] = [];
  let at = 0;
  const same = (to: number) => {
    if (to > at) segments.push({ kind: 'same', texts: cur.slice(at, to).map(blockText) });
  };
  for (const hunk of docHunks(cur, prev)) {
    same(hunk.currentFrom);
    const before = cur.slice(hunk.currentFrom, hunk.currentTo).map(blockText);
    const after = prev.slice(hunk.oldFrom, hunk.oldTo).map(blockText);
    segments.push({
      kind: 'hunk',
      index: hunk.index,
      blocks: diffBlocks(before, after),
      formatOnly: before.join('\n') === after.join('\n'),
    });
    at = hunk.currentTo;
  }
  same(cur.length);
  return segments;
}

// ---- Fields and other single values ----------------------------------------

/** One value that differs between the current text and a version, and so can be brought back. */
export interface PartChange {
  /** `name`, `summary`, `field:rank`… */
  key: string;
  current: unknown;
  old: unknown;
}

/** What an entry's version holds, as far as picking parts goes. */
export interface EntityParts {
  typeId?: string;
  name: string;
  aliases: string[];
  summary: string;
  fields: Record<string, unknown>;
  startDay: number | null;
  endDay: number | null;
}

export const FIELD_PART_PREFIX = 'field:';
const ENTITY_PLAIN_PARTS = ['name', 'aliases', 'summary', 'startDay', 'endDay'] as const;
export const SCENE_PARTS = ['title', 'summary'] as const;

const differs = (a: unknown, b: unknown) => canonicalJson(a ?? null) !== canonicalJson(b ?? null);

/** Another type's version brings back text only, as in a full restore. */
export function sameEntityType(current: { typeId?: string }, old: { typeId?: string }): boolean {
  return !old.typeId || old.typeId === current.typeId;
}

/** The values of an entry that differ between now and an old version. */
export function entityPartChanges(current: EntityParts, old: EntityParts): PartChange[] {
  const out: PartChange[] = [];
  for (const key of ENTITY_PLAIN_PARTS) {
    if (differs(current[key], old[key])) out.push({ key, current: current[key], old: old[key] });
  }
  if (sameEntityType(current, old)) {
    const keys = [...new Set([...Object.keys(current.fields), ...Object.keys(old.fields)])];
    for (const key of keys.sort()) {
      if (differs(current.fields[key], old.fields[key])) {
        out.push({
          key: FIELD_PART_PREFIX + key,
          current: current.fields[key] ?? null,
          old: old.fields[key] ?? null,
        });
      }
    }
  }
  return out;
}

/** What to change on an entry to bring the chosen values back; the rest is left out of it. */
export interface EntityPartPatch {
  name?: string;
  aliases?: string[];
  summary?: string;
  startDay?: number | null;
  endDay?: number | null;
  fields?: Record<string, unknown>;
}

/** Throws a RangeError for a key that is not a part, or a field of a version of another type. */
export function entityPartPatch(
  current: EntityParts,
  old: EntityParts,
  keys: readonly string[],
): EntityPartPatch {
  const patch: EntityPartPatch = {};
  const fields = { ...current.fields };
  let touchedFields = false;
  for (const key of new Set(keys)) {
    if ((ENTITY_PLAIN_PARTS as readonly string[]).includes(key)) {
      Object.assign(patch, { [key]: old[key as (typeof ENTITY_PLAIN_PARTS)[number]] });
    } else if (key.startsWith(FIELD_PART_PREFIX) && key.length > FIELD_PART_PREFIX.length) {
      if (!sameEntityType(current, old)) {
        throw new RangeError('Fields from a version of another type cannot be brought back');
      }
      const field = key.slice(FIELD_PART_PREFIX.length);
      if (old.fields[field] === undefined || old.fields[field] === null) delete fields[field];
      else fields[field] = old.fields[field];
      touchedFields = true;
    } else {
      throw new RangeError(`"${key}" is not something that can be brought back`);
    }
  }
  if (touchedFields) patch.fields = fields;
  return patch;
}

/** The title and summary of a scene or chapter that differ from an old version's. */
export function scenePartChanges(
  current: { title: string; summary: string },
  old: { title: string; summary: string },
): PartChange[] {
  return SCENE_PARTS.filter((key) => differs(current[key], old[key])).map((key) => ({
    key,
    current: current[key],
    old: old[key],
  }));
}

/** Throws a RangeError for a key that is not a title or summary. */
export function scenePartPatch(
  old: { title: string; summary: string },
  keys: readonly string[],
): { title?: string; summary?: string } {
  const patch: { title?: string; summary?: string } = {};
  for (const key of new Set(keys)) {
    if (key !== 'title' && key !== 'summary') {
      throw new RangeError(`"${key}" is not something that can be brought back`);
    }
    patch[key] = old[key];
  }
  return patch;
}
