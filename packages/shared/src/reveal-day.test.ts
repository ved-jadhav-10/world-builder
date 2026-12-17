import { describe, expect, it } from 'vitest';
import { isRevealedByDay, isShownByDay } from './reveal-day';
import { buildSceneIndex } from './progressions';
import {
  READER_END,
  READER_START,
  readerPoint,
  wikiChapters,
  wikiReaderDay,
  type ReaderPoint,
} from './wiki';
import {
  fieldSchemaFor,
  fieldValuesFor,
  isFieldShown,
  searchHiddenFieldKeys,
  shownGmOnlyFields,
} from './fields';
import {
  resolveSpoilerBlocks,
  spoilerRevealDay,
  unwrapSpoilerBlocks,
  withoutDateSpoilerBlocks,
} from './secret-blocks';
import { bodyForAudience } from './conditional-blocks';
import { deriveSearchText } from './search';
import type { FieldDefinition } from './schemas/entity-type';
import type { ManuscriptNode } from './types';

describe('isRevealedByDay', () => {
  it('opens a gate that is not set, whatever the day', () => {
    expect(isRevealedByDay(null, null)).toBe(true);
    expect(isRevealedByDay(undefined, null)).toBe(true);
    expect(isRevealedByDay(null, 5)).toBe(true);
  });

  it('keeps a gate that is set shut while there is no day to compare', () => {
    expect(isRevealedByDay(100, null)).toBe(false);
    expect(isRevealedByDay(100, undefined)).toBe(false);
  });

  it('opens on the day itself and after, not before', () => {
    expect(isRevealedByDay(100, 99)).toBe(false);
    expect(isRevealedByDay(100, 100)).toBe(true);
    expect(isRevealedByDay(100, 101)).toBe(true);
    // Days can be negative (before year 0).
    expect(isRevealedByDay(-50, -51)).toBe(false);
    expect(isRevealedByDay(-50, 0)).toBe(true);
  });

  it('lets the GM see everything', () => {
    expect(isShownByDay('gm', 100, null)).toBe(true);
    expect(isShownByDay('player', 100, null)).toBe(false);
    expect(isShownByDay('reader', 100, 100)).toBe(true);
    expect(isShownByDay('public', 100, 99)).toBe(false);
  });
});

let order = 0;
function node(
  id: string,
  kind: ManuscriptNode['kind'],
  parentId: string | null,
  inWorldDay: number | null = null,
): ManuscriptNode {
  return {
    id,
    kind,
    parentId,
    title: id,
    summary: '',
    sortOrder: order++,
    wordCount: 0,
    povId: null,
    locationId: null,
    inWorldDate: '',
    inWorldDay,
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('the date a wiki reader has reached', () => {
  // Chapter 1: days 10 and 30, chapter 2: an undated scene, chapter 3: a flashback to day 5,
  // chapter 4: no scenes yet.
  const nodes: ManuscriptNode[] = [
    node('book', 'book', null),
    node('c1', 'chapter', 'book'),
    node('s1', 'scene', 'c1', 10),
    node('s2', 'scene', 'c1', 30),
    node('c2', 'chapter', 'book'),
    node('s3', 'scene', 'c2'),
    node('c3', 'chapter', 'book'),
    node('s4', 'scene', 'c3', 5),
    node('c4', 'chapter', 'book'),
  ];
  const scenes = buildSceneIndex(nodes);
  const chapters = wikiChapters(nodes);
  const dayAt = (progress: string) =>
    wikiReaderDay(readerPoint(progress, chapters, scenes), scenes);

  it('is the latest day among the scenes read, in reading order', () => {
    expect(dayAt('c1')).toBe(30);
    // An undated scene does not move it, and a flashback to an earlier day does not lower it.
    expect(dayAt('c2')).toBe(30);
    expect(dayAt('c3')).toBe(30);
    expect(dayAt('c4')).toBe(30);
  });

  it('is nothing before the first scene and for a chapter that is gone', () => {
    expect(dayAt(READER_START)).toBeNull();
    expect(dayAt('missing')).toBeNull();
  });

  it('is the latest day of the whole book at the end', () => {
    expect(dayAt(READER_END)).toBe(30);
  });

  it('is nothing for a book with no dated scenes, so date gates stay shut', () => {
    const undated = buildSceneIndex([
      node('b', 'book', null),
      node('ch', 'chapter', 'b'),
      node('sc', 'scene', 'ch'),
    ]);
    const chs = wikiChapters([
      node('b', 'book', null),
      node('ch', 'chapter', 'b'),
      node('sc', 'scene', 'ch'),
    ]);
    expect(wikiReaderDay(readerPoint('ch', chs, undated), undated)).toBeNull();
    expect(wikiReaderDay(readerPoint(READER_END, chs, undated), undated)).toBeNull();
    expect(isRevealedByDay(1, wikiReaderDay(null, undated))).toBe(false);
  });

  it('judges an earlier chapter by its own scenes only', () => {
    const early: ReaderPoint | null = readerPoint('c1', chapters, scenes);
    expect(isRevealedByDay(31, wikiReaderDay(early, scenes))).toBe(false);
    expect(isRevealedByDay(30, wikiReaderDay(early, scenes))).toBe(true);
  });
});

describe('fields that wait for a day, or that the GM showed', () => {
  const schema: FieldDefinition[] = [
    { key: 'title', label: 'Title', type: 'text' },
    { key: 'secret', label: 'Secret', type: 'text', gmOnly: true },
    { key: 'plan', label: 'Plan', type: 'text', revealDay: 100 },
    { key: 'both', label: 'Both', type: 'text', gmOnly: true, revealDay: 100 },
    { key: 'fight', label: 'Fight', type: 'encounter', gmOnly: true },
  ];
  const values = { title: 'Duke', secret: 'is a spy', plan: 'to flee', both: 'x', fight: { a: 1 } };
  const keys = (o: Record<string, unknown>) => Object.keys(o).sort();

  it('hides a date-held field until the day, and its name with it', () => {
    expect(keys(fieldValuesFor(schema, values, 'player', { today: 99 }))).toEqual(['title']);
    expect(keys(fieldValuesFor(schema, values, 'player', { today: 100 }))).toEqual([
      'plan',
      'title',
    ]);
    expect(keys(fieldValuesFor(schema, values, 'player'))).toEqual(['title']);
    expect(fieldSchemaFor(schema, 'player', { today: 99 }).map((f) => f.key)).toEqual(['title']);
    const open = fieldSchemaFor(schema, 'player', { today: 100 });
    expect(open.map((f) => f.key)).toEqual(['title', 'plan']);
    // The day it waited for is not sent.
    expect(JSON.stringify(open)).not.toContain('revealDay');
  });

  it('never hides anything from the GM', () => {
    expect(fieldValuesFor(schema, values, 'gm')).toBe(values);
    expect(fieldSchemaFor(schema, 'gm')).toHaveLength(5);
  });

  it('opens a GM-only field to a player only where the GM showed it', () => {
    const shown = { today: 0, revealed: ['secret', 'fight'] };
    expect(keys(fieldValuesFor(schema, values, 'player', shown))).toEqual(['secret', 'title']);
    // An encounter never opens, and a field with a date still waits for it.
    expect(isFieldShown(schema[4]!, 'player', shown)).toBe(false);
    expect(
      keys(fieldValuesFor(schema, values, 'player', { today: 50, revealed: ['both'] })),
    ).toEqual(['title']);
    expect(
      keys(fieldValuesFor(schema, values, 'player', { today: 100, revealed: ['both'] })),
    ).toEqual(['both', 'plan', 'title']);
  });

  it('opens it for a player and nobody else', () => {
    const shown = { today: 0, revealed: ['secret'] };
    expect(keys(fieldValuesFor(schema, values, 'reader', shown))).toEqual(['title']);
    expect(keys(fieldValuesFor(schema, values, 'public', shown))).toEqual(['title']);
  });

  it('lists the definitions of what was shown, without the GM-only flag', () => {
    const defs = shownGmOnlyFields(schema, 'player', ['secret', 'fight', 'title'], { today: 0 });
    expect(defs).toEqual([{ key: 'secret', label: 'Secret', type: 'text' }]);
    expect(shownGmOnlyFields(schema, 'reader', ['secret'], { today: 0 })).toEqual([]);
    expect(shownGmOnlyFields(schema, 'gm', ['secret'], { today: 0 })).toEqual([]);
    expect(shownGmOnlyFields(schema, 'player', [], { today: 0 })).toEqual([]);
  });

  it('keeps GM-only and date-held words out of the search text', () => {
    expect(searchHiddenFieldKeys(schema).sort()).toEqual(['both', 'fight', 'plan', 'secret']);
    const text = deriveSearchText(
      { name: 'Duke', aliases: [], summary: '', body: null, fields: values },
      searchHiddenFieldKeys(schema),
    );
    expect(text).not.toContain('spy');
    expect(text).not.toContain('flee');
  });
});

describe('spoiler blocks that wait for a day', () => {
  const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const byDay = (revealDay: number, ...content: object[]) => ({
    type: 'spoilerBlock',
    attrs: { chapterId: '', revealDay },
    content,
  });
  const byChapter = (chapterId: string, ...content: object[]) => ({
    type: 'spoilerBlock',
    attrs: { chapterId },
    content,
  });
  const doc = (...content: object[]) => ({ type: 'doc', content });
  const article = doc(
    p('Open'),
    byDay(100, p('After the siege')),
    byChapter('c1', p('After chapter one')),
  );

  it('reads the day off the node', () => {
    expect(spoilerRevealDay(byDay(100))).toBe(100);
    expect(spoilerRevealDay(byDay(-3))).toBe(-3);
    expect(spoilerRevealDay(byChapter('c1'))).toBeNull();
    expect(spoilerRevealDay({ type: 'spoilerBlock', attrs: { revealDay: 'x' } })).toBeNull();
    expect(spoilerRevealDay(null)).toBeNull();
  });

  it('shows a block to a player only from its day', () => {
    const text = (today: number | null) => JSON.stringify(unwrapSpoilerBlocks(article, today));
    expect(text(99)).not.toContain('siege');
    expect(text(null)).not.toContain('siege');
    expect(text(100)).toContain('siege');
    // The chapter block is ordinary content in the app, and no trace of either node is left.
    expect(text(99)).toContain('chapter one');
    expect(text(100)).not.toMatch(/spoilerBlock|revealDay|chapterId/);
  });

  it('passes both the chapter and the day to a custom judge', () => {
    const seen: [string, number | null][] = [];
    resolveSpoilerBlocks(article, (chapterId, revealDay) => {
      seen.push([chapterId, revealDay]);
      return true;
    });
    expect(seen).toEqual([
      ['', 100],
      ['c1', null],
    ]);
  });

  it('works through nesting and inside the audience body', () => {
    const nested = doc(byChapter('c1', p('outer'), byDay(200, p('inner late'))));
    expect(JSON.stringify(unwrapSpoilerBlocks(nested, 150))).not.toContain('inner late');
    expect(JSON.stringify(unwrapSpoilerBlocks(nested, 200))).toContain('inner late');
    expect(JSON.stringify(bodyForAudience(article, null, 99))).not.toContain('siege');
    expect(JSON.stringify(bodyForAudience(article, null, 100))).toContain('siege');
  });

  it('keeps date blocks out of the search text but not chapter blocks', () => {
    const text = deriveSearchText({
      name: 'Siege',
      aliases: [],
      summary: '',
      fields: {},
      body: article,
    });
    expect(text).not.toContain('After the siege');
    expect(text).toContain('After chapter one');
    expect(JSON.stringify(withoutDateSpoilerBlocks(article))).not.toContain('siege');
  });
});
