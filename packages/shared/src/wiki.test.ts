import { describe, expect, it } from 'vitest';
import { dateToDay, DEFAULT_CALENDAR } from './calendar';
import { buildSceneIndex } from './progressions';
import type { ManuscriptNode } from './types';
import {
  chapterLabel,
  isRevealedToReader,
  isSpoilerRevealed,
  READER_END,
  READER_START,
  readerPoint,
  wikiChapters,
  wikiMapItems,
  wikiMapLayers,
  wikiProgressSchema,
  wikiTimelineYears,
  type ReaderPoint,
  type WikiDatedEntry,
  type WikiMapCandidate,
  type WikiMapItem,
} from './wiki';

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

// Book 1: a part with two chapters (2 scenes, then 1), then an empty chapter, then book 2.
const nodes: ManuscriptNode[] = [
  node('book1', 'book', null),
  node('part1', 'part', 'book1'),
  node('ch1', 'chapter', 'part1'),
  node('s1', 'scene', 'ch1', 10),
  node('s2', 'scene', 'ch1', 12),
  node('ch2', 'chapter', 'part1'),
  node('s3', 'scene', 'ch2'),
  node('ch3', 'chapter', 'book1'),
  node('book2', 'book', null),
  node('ch4', 'chapter', 'book2'),
  node('s4', 'scene', 'ch4', 40),
];
const scenes = buildSceneIndex(nodes);
const chapters = wikiChapters(nodes);

describe('the reader wiki rules', () => {
  it('numbers chapters across parts and books, with the scenes each covers', () => {
    expect(chapters.map((c) => [c.id, c.number, c.firstScene, c.lastScene])).toEqual([
      ['ch1', 1, 0, 1],
      ['ch2', 2, 2, 2],
      ['ch3', 3, null, null],
      ['ch4', 4, 3, 3],
    ]);
  });

  it('places a reader at the end of the chapter they name', () => {
    expect(readerPoint(READER_START, chapters, scenes)).toEqual({
      chapterIndex: -1,
      sceneIndex: -1,
      day: null,
    });
    expect(readerPoint('ch1', chapters, scenes)).toEqual({
      chapterIndex: 0,
      sceneIndex: 1,
      day: 12,
    });
    // An undated chapter keeps the latest day read so far.
    expect(readerPoint('ch2', chapters, scenes)).toEqual({
      chapterIndex: 1,
      sceneIndex: 2,
      day: 12,
    });
    // An empty chapter moves the chapter on, not the scenes.
    expect(readerPoint('ch3', chapters, scenes)).toEqual({
      chapterIndex: 2,
      sceneIndex: 2,
      day: 12,
    });
    expect(readerPoint(READER_END, chapters, scenes)).toBeNull();
    expect(readerPoint('gone', chapters, scenes)).toEqual({
      chapterIndex: -1,
      sceneIndex: -1,
      day: null,
    });
  });

  it('reveals an entry once its chapter or scene has been read', () => {
    const at = (progress: string) => readerPoint(progress, chapters, scenes);
    const shown = (gate: string | null, progress: string) =>
      isRevealedToReader(gate, at(progress), chapters, scenes);
    expect(shown(null, READER_START)).toBe(true);
    expect(shown('ch2', READER_START)).toBe(false);
    expect(shown('ch2', 'ch1')).toBe(false);
    expect(shown('ch2', 'ch2')).toBe(true);
    expect(shown('ch2', 'ch4')).toBe(true);
    // A scene gate: the second scene of chapter 1 is read by the end of chapter 1.
    expect(shown('s2', READER_START)).toBe(false);
    expect(shown('s2', 'ch1')).toBe(true);
    // An empty chapter can still be a gate.
    expect(shown('ch3', 'ch2')).toBe(false);
    expect(shown('ch3', 'ch3')).toBe(true);
    // A gate that no longer exists hides the entry until the end.
    expect(shown('gone', 'ch4')).toBe(false);
    expect(shown('gone', READER_END)).toBe(true);
  });

  it('labels chapters by number, adding the title only when asked and worth it', () => {
    const chapter = { id: 'x', number: 7, title: 'The Drowned King', firstScene: 0, lastScene: 0 };
    expect(chapterLabel(chapter, false)).toBe('Chapter 7');
    expect(chapterLabel(chapter, true)).toBe('Chapter 7: The Drowned King');
    expect(chapterLabel({ ...chapter, title: 'Chapter 7' }, true)).toBe('Chapter 7');
    expect(chapterLabel({ ...chapter, title: '  ' }, true)).toBe('Chapter 7');
  });

  it('accepts only the start, the end or a chapter id as progress', () => {
    expect(wikiProgressSchema.parse(undefined)).toBe(READER_START);
    expect(wikiProgressSchema.parse('end')).toBe(READER_END);
    expect(wikiProgressSchema.safeParse('chapter-7').success).toBe(false);
    expect(wikiProgressSchema.safeParse('11111111-1111-4111-8111-111111111111').success).toBe(true);
  });
});

describe('spoiler blocks on the wiki', () => {
  it('follow the held-back rules, and a block with no chapter waits for the end', () => {
    const shown = (chapterId: string, progress: string) =>
      isSpoilerRevealed(chapterId, readerPoint(progress, chapters, scenes), chapters, scenes);
    expect(shown('ch2', READER_START)).toBe(false);
    expect(shown('ch2', 'ch1')).toBe(false);
    expect(shown('ch2', 'ch2')).toBe(true);
    expect(shown('ch2', READER_END)).toBe(true);
    // A deleted chapter: hidden until the whole story.
    expect(shown('gone', 'ch4')).toBe(false);
    expect(shown('gone', READER_END)).toBe(true);
    // No chapter chosen yet: the same, never shown by accident.
    expect(shown('', 'ch4')).toBe(false);
    expect(shown('', READER_END)).toBe(true);
  });
});

describe('the wiki timeline', () => {
  const day = (year: number, month: number, dayOfMonth: number) =>
    dateToDay(DEFAULT_CALENDAR, { year, month, day: dayOfMonth });
  const entry = (
    id: string,
    startDay: number | null,
    endDay: number | null = null,
  ): WikiDatedEntry => ({ id, typeKey: 'event', name: id, summary: '', startDay, endDay });
  const ids = (years: ReturnType<typeof wikiTimelineYears>) =>
    years.flatMap((year) => year.events.map((event) => event.id));

  const founding = entry('founding', day(100, 0, 5));
  const war = entry('war', day(110, 0, 1), day(120, 0, 1));
  const coronation = entry('coronation', day(130, 0, 1));
  const all = [coronation, war, founding];
  const reader = (dayRead: number | null) => ({
    chapterIndex: 0,
    sceneIndex: 0,
    day: dayRead,
  });

  it('shows everything, in date order and grouped by year, at the end of the story', () => {
    const years = wikiTimelineYears(DEFAULT_CALENDAR, all, null);
    expect(ids(years)).toEqual(['founding', 'war', 'coronation']);
    expect(years).toHaveLength(3);
    expect(years[0]!.events[0]!.when).toBe(
      wikiTimelineYears(DEFAULT_CALENDAR, [founding], null)[0]!.events[0]!.when,
    );
  });

  it('shows nothing while the scenes read so far have no date', () => {
    expect(wikiTimelineYears(DEFAULT_CALENDAR, all, reader(null))).toEqual([]);
  });

  it('hides events dated after the latest day read', () => {
    expect(ids(wikiTimelineYears(DEFAULT_CALENDAR, all, reader(day(105, 0, 1))))).toEqual([
      'founding',
    ]);
    // The day itself counts as read.
    expect(ids(wikiTimelineYears(DEFAULT_CALENDAR, all, reader(day(130, 0, 1))))).toEqual([
      'founding',
      'war',
      'coronation',
    ]);
  });

  it('shows a period that has begun without telling when it ends', () => {
    const midWar = wikiTimelineYears(DEFAULT_CALENDAR, [war], reader(day(115, 0, 1)));
    expect(midWar[0]!.events[0]!.when).toMatch(/^From /);
    expect(midWar[0]!.events[0]!.when).not.toContain('120');
    const afterWar = wikiTimelineYears(DEFAULT_CALENDAR, [war], reader(day(121, 0, 1)));
    expect(afterWar[0]!.events[0]!.when).toContain(' to ');
  });

  it('treats an entry with only an end date as happening on that day', () => {
    const fall = entry('fall', null, day(108, 0, 1));
    expect(wikiTimelineYears(DEFAULT_CALENDAR, [fall], reader(day(107, 0, 1)))).toEqual([]);
    const shown = wikiTimelineYears(DEFAULT_CALENDAR, [fall], reader(day(108, 0, 1)));
    expect(shown[0]!.events[0]!.when).toMatch(/^Until /);
  });
});

describe('wikiMapItems', () => {
  const entries = new Map([
    ['mira', { id: 'mira', name: 'Pilot-Captain Vey', typeKey: 'character' }],
  ]);
  const open = new Set(['inner']);
  const item = (id: string, extra: Partial<WikiMapCandidate> = {}): WikiMapCandidate => ({
    id,
    kind: 'pin',
    points: [[0.5, 0.5]],
    label: id,
    notes: '',
    layerId: null,
    entityId: null,
    linkMapId: null,
    icon: null,
    color: null,
    size: 'md',
    lineStyle: 'solid',
    minZoom: 0,
    pointDays: null,
    validFromDay: null,
    validToDay: null,
    ...extra,
  });
  const at = (day: number | null): ReaderPoint => ({ chapterIndex: 1, sceneIndex: 1, day });
  const ids = (items: { id: string }[]) => items.map((i) => i.id);

  it('drops an item tied to an entry the reader cannot see, and names the rest as of now', () => {
    const items = wikiMapItems(
      [item('free'), item('seen', { entityId: 'mira' }), item('secret', { entityId: 'tam' })],
      entries,
      at(null),
      open,
    );
    expect(ids(items)).toEqual(['free', 'seen']);
    expect(items[1]!.entry).toEqual({
      id: 'mira',
      name: 'Pilot-Captain Vey',
      typeKey: 'character',
    });
  });

  it('never shows a reveal area', () => {
    expect(wikiMapItems([item('fog', { kind: 'reveal' })], entries, null, open)).toEqual([]);
  });

  it('shows every dated item at the end of the story', () => {
    const all = [item('a', { validFromDay: 5000 }), item('b', { validToDay: 10 })];
    expect(ids(wikiMapItems(all, entries, null, open))).toEqual(['a', 'b']);
  });

  it('shows no dated item while the scenes read have no day, but undated ones stay', () => {
    const all = [item('plain'), item('dated', { validFromDay: 10 })];
    expect(ids(wikiMapItems(all, entries, at(null), open))).toEqual(['plain']);
  });

  it('shows a dated item only while it holds on the latest day read', () => {
    const all = [
      item('before', { validFromDay: 100 }),
      item('during', { validFromDay: 10, validToDay: 50 }),
      item('ended', { validToDay: 19 }),
    ];
    expect(ids(wikiMapItems(all, entries, at(20), open))).toEqual(['during']);
    expect(ids(wikiMapItems(all, entries, at(100), open))).toEqual(['before']);
    expect(ids(wikiMapItems(all, entries, at(50), open))).toEqual(['during']);
  });

  it('cuts a dated journey off where the party has got to', () => {
    const journey = item('trek', {
      kind: 'journey',
      points: [
        [0, 0],
        [0.5, 0],
        [1, 0],
      ],
      pointDays: [10, 20, 30],
    });
    expect(wikiMapItems([journey], entries, at(5), open)).toEqual([]);
    expect(wikiMapItems([journey], entries, at(null), open)).toEqual([]);
    const [half] = wikiMapItems([journey], entries, at(20), open);
    expect(half!.points).toEqual([
      [0, 0],
      [0.5, 0],
    ]);
    expect(wikiMapItems([journey], entries, null, open)[0]!.points).toHaveLength(3);
    // The dates are never part of what is sent.
    expect(JSON.stringify(half)).not.toContain('pointDays');
    expect(JSON.stringify(half)).not.toContain('validFromDay');
  });

  it('keeps a link to another map only when the reader can open that map', () => {
    const items = wikiMapItems(
      [item('in', { linkMapId: 'inner' }), item('out', { linkMapId: 'hidden' })],
      entries,
      null,
      open,
    );
    expect(items.map((i) => i.linkMapId)).toEqual(['inner', null]);
  });
});

describe('wikiMapLayers', () => {
  it('lists only layers that still hold an item', () => {
    const layers = [
      { id: 'roads', name: 'Roads', visibleByDefault: true },
      { id: 'secret', name: 'Smuggler routes', visibleByDefault: true },
    ];
    const items = [{ layerId: 'roads' }] as WikiMapItem[];
    expect(wikiMapLayers(layers, items).map((l) => l.id)).toEqual(['roads']);
  });
});
