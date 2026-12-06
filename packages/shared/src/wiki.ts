import { z } from 'zod';
import { dayToDate, formatDate, formatYear } from './calendar';
import { journeyProgress } from './journey';
import { buildSceneIndex, type SceneIndex, type StoryPoint } from './progressions';
import type { FeatureKind, FeatureSize, LineStyle, MapPoint } from './schemas/atlas';
import type { CalendarDef } from './schemas/calendar';
import type { ManuscriptNode } from './types';

/*
 * The reader wiki: a public, read-only face of a world that never spoils the book. A reader says
 * how far they have read ("up to chapter 7"), and the wiki shows each entry as it stood at the
 * end of that chapter: entries first met later are absent, and names, details and links that
 * change later still show their earlier state. The rules here are pure, so the API and its tests
 * share them.
 */

/** How far a reader has read: a chapter's id, `start` (nothing yet) or `end` (all of it). */
export const READER_START = 'start';
export const READER_END = 'end';

export const wikiProgressSchema = z
  .union([z.literal(READER_START), z.literal(READER_END), z.uuid()])
  .default(READER_START);
export type WikiProgress = z.infer<typeof wikiProgressSchema>;

export const wikiSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  /** A short welcome shown at the top of the wiki. */
  intro: z.string().trim().max(2000).optional(),
  /** Show chapter titles in the progress picker; off shows only "Chapter 7" (titles can spoil). */
  showChapterTitles: z.boolean().optional(),
  /** A new password; an empty string removes it; leave out to keep the current one. */
  password: z.string().max(200).optional(),
});
export type WikiSettingsInput = z.infer<typeof wikiSettingsSchema>;

export const wikiUnlockSchema = z.object({ password: z.string().min(1).max(200) });

export interface WikiSettings {
  enabled: boolean;
  intro: string;
  showChapterTitles: boolean;
  hasPassword: boolean;
  /** False when the server has public wikis switched off altogether. */
  available: boolean;
}

/** A chapter as the reader picks it: its place in the book and the scenes it covers. */
export interface WikiChapter {
  id: string;
  /** 1 for the first chapter of the manuscript, counting across parts and books. */
  number: number;
  title: string;
  /** Reading-order index of its first and last scene; null for a chapter with no scenes yet. */
  firstScene: number | null;
  lastScene: number | null;
}

/** Chapters in reading order, each with the span of scenes under it. */
export function wikiChapters(nodes: readonly ManuscriptNode[]): WikiChapter[] {
  const scenes = buildSceneIndex(nodes);
  const children = new Map<string | null, ManuscriptNode[]>();
  for (const node of nodes) {
    children.set(node.parentId, [...(children.get(node.parentId) ?? []), node]);
  }
  for (const list of children.values()) list.sort((a, b) => a.sortOrder - b.sortOrder);

  const span = (nodeId: string): [number, number] | null => {
    let first: number | null = null;
    let last: number | null = null;
    const visit = (id: string) => {
      for (const child of children.get(id) ?? []) {
        if (child.kind === 'scene') {
          const index = scenes.get(child.id)?.index;
          if (index === undefined) continue;
          first = first === null ? index : Math.min(first, index);
          last = last === null ? index : Math.max(last, index);
        } else {
          visit(child.id);
        }
      }
    };
    visit(nodeId);
    return first === null || last === null ? null : [first, last];
  };

  const chapters: WikiChapter[] = [];
  const walk = (parentId: string | null) => {
    for (const node of children.get(parentId) ?? []) {
      if (node.kind === 'chapter') {
        const range = span(node.id);
        chapters.push({
          id: node.id,
          number: chapters.length + 1,
          title: node.title,
          firstScene: range ? range[0] : null,
          lastScene: range ? range[1] : null,
        });
      } else if (node.kind !== 'scene') {
        walk(node.id);
      }
    }
  };
  walk(null);
  return chapters;
}

/** Where a reader stands, for the "as of" rules. `null` means the end: nothing is held back. */
export interface ReaderPoint {
  /** Index (from 0) of the last chapter read; -1 before the first. */
  chapterIndex: number;
  /** Index of the last scene read; -1 before the first. */
  sceneIndex: number;
  /** The latest in-world day among the scenes read, when any has one. */
  day: number | null;
}

/**
 * Turns a reader's stated progress into a point in reading order. An unknown chapter (deleted
 * since the link was made) is treated as the start: the safe side of a spoiler.
 */
export function readerPoint(
  progress: WikiProgress,
  chapters: readonly WikiChapter[],
  scenes: SceneIndex,
): ReaderPoint | null {
  if (progress === READER_END) return null;
  const start: ReaderPoint = { chapterIndex: -1, sceneIndex: -1, day: null };
  if (progress === READER_START) return start;
  const at = chapters.findIndex((chapter) => chapter.id === progress);
  if (at < 0) return start;
  // A chapter with no scenes takes the reader as far as the last chapter before it that has some.
  let sceneIndex = -1;
  for (let i = at; i >= 0; i--) {
    const last = chapters[i]!.lastScene;
    if (last !== null) {
      sceneIndex = last;
      break;
    }
  }
  let day: number | null = null;
  for (const scene of scenes.values()) {
    if (scene.index <= sceneIndex && scene.day !== null) {
      day = day === null ? scene.day : Math.max(day, scene.day);
    }
  }
  return { chapterIndex: at, sceneIndex, day };
}

/** The reader's point in the shape the progression rules use. */
export function toStoryPoint(point: ReaderPoint): StoryPoint {
  return { sceneIndex: point.sceneIndex, day: point.day };
}

/**
 * Has the reader reached the place an entry is held back until? `revealNodeId` is a chapter (the
 * entry appears once that chapter has been read) or a scene; an entry with none is never held
 * back. A node that no longer exists hides the entry until the end, again the safe side.
 */
export function isRevealedToReader(
  revealNodeId: string | null,
  point: ReaderPoint | null,
  chapters: readonly WikiChapter[],
  scenes: SceneIndex,
): boolean {
  if (revealNodeId === null || point === null) return true;
  const scene = scenes.get(revealNodeId);
  if (scene) return scene.index <= point.sceneIndex;
  const at = chapters.findIndex((chapter) => chapter.id === revealNodeId);
  return at >= 0 && at <= point.chapterIndex;
}

/** Stands in for "no chapter chosen": an id that matches no chapter or scene. */
const NO_CHAPTER = 'no-chapter-chosen';

/**
 * Has the reader reached the chapter a spoiler block in an article waits for? The same rules as a
 * held-back entry, except that a block with no chapter chosen counts as one whose chapter is
 * gone: hidden until the end of the story, never shown by accident.
 */
export function isSpoilerRevealed(
  chapterId: string,
  point: ReaderPoint | null,
  chapters: readonly WikiChapter[],
  scenes: SceneIndex,
): boolean {
  return isRevealedToReader(chapterId || NO_CHAPTER, point, chapters, scenes);
}

/** How a chapter is named in the picker. */
export function chapterLabel(chapter: WikiChapter, showTitle: boolean): string {
  const title = chapter.title.trim();
  return showTitle && title && !/^chapter\s+\d+$/i.test(title)
    ? `Chapter ${chapter.number}: ${title}`
    : `Chapter ${chapter.number}`;
}

/* What the wiki's public endpoints send. Nothing here names a scene or shows the manuscript. */

export interface WikiEntryCard {
  id: string;
  typeKey: string;
  name: string;
  aliases: string[];
  summary: string;
}

export interface WikiType {
  key: string;
  name: string;
  icon: string;
  color: string;
  count: number;
}

export interface WikiHome {
  world: { name: string; slug: string; description: string; intro: string };
  /** The chapters a reader can say they have reached, already labelled. */
  chapters: { id: string; label: string }[];
  /** The progress the answer was worked out for (an unknown chapter falls back to the start). */
  progress: WikiProgress;
  types: WikiType[];
  entries: WikiEntryCard[];
}

export interface WikiEntry extends WikiEntryCard {
  type: Omit<WikiType, 'count'>;
  /** Field values in words, in the type's order; empty ones are left out. */
  fields: { key: string; label: string; text: string }[];
  /** The article, with secret blocks removed and spoiler blocks resolved for the reader's point. */
  body: unknown;
  links: { label: string; notes: string; other: { id: string; name: string } }[];
  images: { id: string; caption: string; width: number; height: number; isPortrait: boolean }[];
}

/* The timeline page. Only dates are sent, never the scenes that set the reader's point. */

export interface WikiTimelineEvent {
  id: string;
  typeKey: string;
  name: string;
  summary: string;
  /** The date or period in the world's calendar, as the reader may know it. */
  when: string;
}

/** Events that fall in one year of the world's calendar. */
export interface WikiTimelineYear {
  label: string;
  events: WikiTimelineEvent[];
}

export interface WikiTimeline {
  world: { name: string; slug: string };
  progress: WikiProgress;
  types: Omit<WikiType, 'count'>[];
  years: WikiTimelineYear[];
}

/** A public, already revealed entry with a date, as it stands at the reader's point. */
export interface WikiDatedEntry {
  id: string;
  typeKey: string;
  name: string;
  summary: string;
  startDay: number | null;
  endDay: number | null;
}

/**
 * The events a reader may be told of, grouped by year. The rule leans to the safe side:
 *  - At the end of the story (`point` null) every dated entry is shown.
 *  - Otherwise nothing is shown until the scenes read so far include one with an in-world day,
 *    because without it there is no telling what is in the reader's past ("clearly safe" is empty).
 *  - An entry is shown once its first date (start, or end if it has no start) is on or before
 *    that day. Later ones are left out entirely.
 *  - A period that began but has not ended yet by that day shows only "from <start>": its end
 *    date, which may give away how it turns out, is withheld.
 * Entries held back by chapter, or not public, are not passed in at all (the caller's job).
 */
export function wikiTimelineYears(
  calendar: CalendarDef,
  entries: readonly WikiDatedEntry[],
  point: ReaderPoint | null,
): WikiTimelineYear[] {
  if (point !== null && point.day === null) return [];
  const cutoff = point === null ? Number.POSITIVE_INFINITY : point.day!;
  const dated: { event: WikiTimelineEvent; day: number; year: number }[] = [];
  for (const entry of entries) {
    const first = entry.startDay ?? entry.endDay;
    if (first === null || first > cutoff) continue;
    const endKnown = entry.endDay !== null && entry.endDay <= cutoff;
    const start = entry.startDay === null ? null : formatDate(calendar, entry.startDay);
    const end = entry.endDay !== null && endKnown ? formatDate(calendar, entry.endDay) : null;
    let when: string;
    if (start !== null && end !== null && entry.startDay !== entry.endDay) {
      when = `${start} to ${end}`;
    } else if (start !== null && entry.endDay !== null && !endKnown) {
      when = `From ${start}`;
    } else if (start !== null) {
      when = start;
    } else {
      when = `Until ${end}`;
    }
    dated.push({
      day: first,
      year: dayToDate(calendar, first).year,
      event: {
        id: entry.id,
        typeKey: entry.typeKey,
        name: entry.name,
        summary: entry.summary,
        when,
      },
    });
  }
  dated.sort((a, b) => a.day - b.day || a.event.name.localeCompare(b.event.name));
  const years: (WikiTimelineYear & { year: number })[] = [];
  for (const item of dated) {
    const last = years[years.length - 1];
    if (last && last.year === item.year) last.events.push(item.event);
    else
      years.push({ year: item.year, label: formatYear(calendar, item.year), events: [item.event] });
  }
  return years.map(({ label, events }) => ({ label, events }));
}

/* Maps. A reader is sent only what the public audience sees of a public map, narrowed again to
 * their place in the book. Height, GM notes, reveal areas, fog's own shape and the dates that
 * decided what to show never leave the server. */

/** A public map as the wiki lists it. */
export interface WikiMapCard {
  id: string;
  name: string;
  description: string;
  width: number;
  height: number;
  imageVersion: number;
  thumbnailUrl: string;
}

export interface WikiMaps {
  world: { name: string; slug: string };
  progress: WikiProgress;
  maps: WikiMapCard[];
}

/** The entry an item or a map is tied to, named as the reader's point in the book knows it. */
export interface WikiMapEntry {
  id: string;
  name: string;
  typeKey: string;
}

/** One pin, label, path, region, journey, arrow or circle, ready to draw. */
export interface WikiMapItem {
  id: string;
  kind: Exclude<FeatureKind, 'reveal'>;
  points: MapPoint[];
  label: string;
  notes: string;
  layerId: string | null;
  entry: WikiMapEntry | null;
  /** Another map on the wiki this item opens; null when that map is not public. */
  linkMapId: string | null;
  icon: string | null;
  color: string | null;
  size: FeatureSize;
  lineStyle: LineStyle;
  minZoom: number;
}

export interface WikiMapLayer {
  id: string;
  name: string;
  visibleByDefault: boolean;
}

export interface WikiMapView {
  world: { name: string; slug: string };
  progress: WikiProgress;
  map: {
    id: string;
    name: string;
    description: string;
    width: number;
    height: number;
    imageVersion: number;
    /** The tiles, as a Leaflet-style template with {z}, {x} and {y}. */
    tileUrl: string;
    /** The bigger public map this one sits inside, if any. */
    parent: { id: string; name: string } | null;
    /** The entry this map shows, when the reader may see it. */
    entry: WikiMapEntry | null;
  };
  items: WikiMapItem[];
  layers: WikiMapLayer[];
  /** How the entry types used by the items are drawn (icon and colour), by key. */
  types: Pick<WikiType, 'key' | 'icon' | 'color'>[];
}

/** What the wiki needs to know of a map item the public audience can already see. */
export interface WikiMapCandidate {
  id: string;
  kind: FeatureKind;
  points: MapPoint[];
  label: string;
  notes: string;
  layerId: string | null;
  entityId: string | null;
  linkMapId: string | null;
  icon: string | null;
  color: string | null;
  size: FeatureSize;
  lineStyle: LineStyle;
  minZoom: number;
  pointDays: (number | null)[] | null;
  validFromDay: number | null;
  validToDay: number | null;
}

/**
 * The map items a reader may be shown. The caller has already limited `candidates` to what the
 * public audience sees (public, not under fog, not tied to a private entry); this narrows them to
 * the reader's place in the book. The rules lean to the safe side:
 *  - An item tied to an entry the reader cannot see (`entries` holds the ones they can, named as
 *    they stood at their point) is dropped whole, never shown unlinked.
 *  - Reveal areas are never shown.
 *  - A dated item (holds from or until a day, or a journey with dated stops) follows the timeline's
 *    rule: at the end of the story all show; before it, none show until the scenes read so far
 *    have an in-world day, and then only those that hold on that day.
 *  - A dated journey shows only the part already travelled on that day, ending where the party is.
 *  - A link to another map is kept only for maps the reader can open (`openMaps`).
 * Dates themselves are not sent.
 */
export function wikiMapItems(
  candidates: readonly WikiMapCandidate[],
  entries: ReadonlyMap<string, WikiMapEntry>,
  point: ReaderPoint | null,
  openMaps: ReadonlySet<string>,
): WikiMapItem[] {
  const items: WikiMapItem[] = [];
  for (const item of candidates) {
    if (item.kind === 'reveal') continue;
    let entry: WikiMapEntry | null = null;
    if (item.entityId !== null) {
      entry = entries.get(item.entityId) ?? null;
      if (!entry) continue;
    }
    const datedJourney =
      item.kind === 'journey' && (item.pointDays?.some((day) => day !== null) ?? false);
    const dated = item.validFromDay !== null || item.validToDay !== null || datedJourney;
    let points = item.points;
    if (point !== null && dated) {
      const day = point.day;
      if (day === null) continue;
      if (item.validFromDay !== null && item.validFromDay > day) continue;
      if (item.validToDay !== null && item.validToDay < day) continue;
      if (datedJourney) {
        const progress = journeyProgress(item.points, item.pointDays, day);
        if (!progress.started) continue;
        // The interpolated stop can repeat the last corner; drop the duplicate.
        points = progress.travelled.filter(
          (corner, i, all) =>
            i === 0 || corner[0] !== all[i - 1]![0] || corner[1] !== all[i - 1]![1],
        );
      }
    }
    items.push({
      id: item.id,
      kind: item.kind,
      points,
      label: item.label,
      notes: item.notes,
      layerId: item.layerId,
      entry,
      linkMapId: item.linkMapId !== null && openMaps.has(item.linkMapId) ? item.linkMapId : null,
      icon: item.icon,
      color: item.color,
      size: item.size,
      lineStyle: item.lineStyle,
      minZoom: item.minZoom,
    });
  }
  return items;
}

/** The layers that still hold something once the reader's items are chosen. */
export function wikiMapLayers(
  layers: readonly WikiMapLayer[],
  items: readonly WikiMapItem[],
): WikiMapLayer[] {
  const used = new Set(items.map((item) => item.layerId));
  return layers
    .filter((layer) => used.has(layer.id))
    .map(({ id, name, visibleByDefault }) => ({ id, name, visibleByDefault }));
}

/** Sent with a 401 when the wiki is behind a password the visitor has not given yet. */
export interface WikiLocked {
  locked: true;
  world: { name: string };
}
