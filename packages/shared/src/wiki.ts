import { z } from 'zod';
import { dayToDate, formatDate, formatYear } from './calendar';
import { journeyProgress } from './journey';
import {
  buildSceneIndex,
  isActiveAt,
  type LinkState,
  type SceneIndex,
  type StoryPoint,
} from './progressions';
import type { FeatureKind, FeatureSize, LineStyle, MapPoint } from './schemas/atlas';
import type { CalendarDef } from './schemas/calendar';
import type { FieldDefinition } from './schemas/entity-type';
import { heldBackFieldKeys } from './fields';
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
  /** List the world on the public discover page. Only while the wiki is open and has no password. */
  listed: z.boolean().optional(),
  /** Let search engines index the wiki. Only while the wiki is open and has no password. */
  searchEngines: z.boolean().optional(),
});
export type WikiSettingsInput = z.infer<typeof wikiSettingsSchema>;

export const wikiUnlockSchema = z.object({ password: z.string().min(1).max(200) });

/** A password for one wiki page; an empty string removes it. */
export const wikiPagePasswordSchema = z.object({ password: z.string().max(200) });
export type WikiPagePasswordInput = z.infer<typeof wikiPagePasswordSchema>;

/** Whether an entry has its own wiki password; the password itself is never sent. */
export interface WikiPageLock {
  hasPassword: boolean;
}

export interface WikiSettings {
  enabled: boolean;
  intro: string;
  showChapterTitles: boolean;
  hasPassword: boolean;
  /** Whether the world is on the discover page (always false while closed or password-protected). */
  listed: boolean;
  /** Whether search engines may index the wiki (always false while closed or password-protected). */
  searchEngines: boolean;
  /** False when the server has public wikis switched off altogether. */
  available: boolean;
  /** Whether an administrator has this world on the discover page's Featured row right now. */
  featured: boolean;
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

/**
 * The in-world day a reader has reached, for entries, blocks and fields that wait for a date
 * (M100): the latest day among the scenes up to the chapter they chose, in reading order. A scene
 * with no day does not move it. At the end of the book it is the latest day of any scene. Null
 * when no scene read so far has a day, and then everything that waits for a date stays hidden.
 */
export function wikiReaderDay(point: ReaderPoint | null, scenes: SceneIndex): number | null {
  if (point) return point.day;
  let day: number | null = null;
  for (const scene of scenes.values()) {
    if (scene.day !== null) day = day === null ? scene.day : Math.max(day, scene.day);
  }
  return day;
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
  /**
   * The page has its own password and this reader has not given it. The name and type stay; the
   * summary, aliases and everything on the page are left out.
   */
  locked: boolean;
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
    /** True when the map has fog of war, so only part of it is shown to readers. */
    fogged: boolean;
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

/* The connections page: the relationship graph between the entries a reader may see. */

export interface WikiGraphNode {
  id: string;
  typeKey: string;
  name: string;
  /** How many of the links shown touch this entry. */
  degree: number;
}

export interface WikiGraphEdge {
  id: string;
  sourceId: string;
  targetId: string;
  typeId: string;
  /** Read from the source: "parent of". The target sees `inverseLabel`: "child of". */
  label: string;
  inverseLabel: string;
  /** True when the link holds only for a time (drawn dashed). The dates themselves are not sent. */
  timed: boolean;
}

export interface WikiGraph {
  world: { name: string; slug: string };
  progress: WikiProgress;
  /** How the entry types used by the nodes are drawn, by key. */
  types: Omit<WikiType, 'count'>[];
  nodes: WikiGraphNode[];
  edges: WikiGraphEdge[];
  /** True when more is connected than fits, so only the best-connected entries are shown. */
  truncated: boolean;
}

/** An entry the reader may see, as it stands at their point. `links` is what changes did to links. */
export interface WikiGraphEntry {
  id: string;
  name: string;
  typeKey: string;
  links: ReadonlyMap<string, LinkState>;
}

/** A link between two entries, as stored. Its notes are deliberately not part of this. */
export interface WikiGraphCandidate {
  id: string;
  sourceId: string;
  targetId: string;
  typeId: string;
  validFromDay: number | null;
  validToDay: number | null;
}

export interface WikiGraphLinkType {
  label: string;
  inverseLabel: string;
}

/** The most entries the connections page draws; past it, the best-connected are kept. */
export const WIKI_GRAPH_LIMIT = 150;

/**
 * The nodes and links a reader may be shown. The caller has already limited `entries` to what the
 * reader may see (public and reached, named as they stood at their point). The rules are the
 * ones the links on an entry's page follow:
 *  - A link is kept only if both its ends are in `entries`; one to a hidden or held-back entry
 *    is dropped whole, so nothing shows that the other entry exists.
 *  - A link ended by a change at the reader's point is dropped; a change of type is applied.
 *    Where both ends were changed, the source's word wins.
 *  - A link with a period follows `isActiveAt`: with no day to go by (the end of the story, or
 *    scenes read so far with no date) everything shows, otherwise only links that hold that day.
 *  - A link whose type is unknown is dropped.
 * Only entries with at least one link are nodes. Past `limit` the best-connected are kept (ties by
 * name, then id) and `truncated` is set. Notes and dates are never part of an answer.
 */
export function wikiGraph(
  candidates: readonly WikiGraphCandidate[],
  entries: ReadonlyMap<string, WikiGraphEntry>,
  linkTypes: ReadonlyMap<string, WikiGraphLinkType>,
  point: ReaderPoint | null,
  limit = WIKI_GRAPH_LIMIT,
): { nodes: WikiGraphNode[]; edges: WikiGraphEdge[]; truncated: boolean } {
  const story = point ? toStoryPoint(point) : null;
  let edges: WikiGraphEdge[] = [];
  for (const link of candidates) {
    if (link.sourceId === link.targetId) continue;
    const source = entries.get(link.sourceId);
    const target = entries.get(link.targetId);
    if (!source || !target) continue;
    const change = { ...target.links.get(link.id), ...source.links.get(link.id) };
    if (change.ended) continue;
    if (!isActiveAt(link.validFromDay, link.validToDay, story)) continue;
    const typeId = change.typeId ?? link.typeId;
    const linkType = linkTypes.get(typeId);
    if (!linkType) continue;
    edges.push({
      id: link.id,
      sourceId: link.sourceId,
      targetId: link.targetId,
      typeId,
      label: linkType.label,
      inverseLabel: linkType.inverseLabel,
      timed: link.validFromDay !== null || link.validToDay !== null,
    });
  }

  const degrees = (list: readonly WikiGraphEdge[]) => {
    const degree = new Map<string, number>();
    for (const edge of list) {
      degree.set(edge.sourceId, (degree.get(edge.sourceId) ?? 0) + 1);
      degree.set(edge.targetId, (degree.get(edge.targetId) ?? 0) + 1);
    }
    return degree;
  };
  let degree = degrees(edges);
  let truncated = false;
  if (degree.size > limit) {
    truncated = true;
    const name = (id: string) => entries.get(id)!.name;
    const kept = new Set(
      [...degree.entries()]
        .sort(
          (a, b) => b[1] - a[1] || name(a[0]).localeCompare(name(b[0])) || (a[0] < b[0] ? -1 : 1),
        )
        .slice(0, limit)
        .map(([id]) => id),
    );
    edges = edges.filter((edge) => kept.has(edge.sourceId) && kept.has(edge.targetId));
    degree = degrees(edges);
  }
  const nodes: WikiGraphNode[] = [...degree.entries()]
    .map(([id, count]) => {
      const entry = entries.get(id)!;
      return { id, typeKey: entry.typeKey, name: entry.name, degree: count };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
  return { nodes, edges, truncated };
}

/** Sent with a 401 when the wiki is behind a password the visitor has not given yet. */
export interface WikiLocked {
  locked: true;
  world: { name: string };
}

/**
 * The keys of an entry type's fields that the wiki keeps from this reader: the ones that wait for
 * a chapter they have not reached. Same rules as spoiler blocks, so a chapter that was deleted
 * holds the field back until the end of the story.
 */
export function wikiHeldBackFieldKeys(
  fieldSchema: readonly FieldDefinition[],
  point: ReaderPoint | null,
  chapters: readonly WikiChapter[],
  scenes: SceneIndex,
): string[] {
  return heldBackFieldKeys(fieldSchema, (chapterId) =>
    isSpoilerRevealed(chapterId, point, chapters, scenes),
  );
}

/** A signed-in reader saves the place they have reached: a chapter, the start or the end. */
export const wikiSaveProgressSchema = z.object({
  chapter: z.union([z.literal(READER_START), z.literal(READER_END), z.uuid()]),
});
export type WikiSaveProgressInput = z.infer<typeof wikiSaveProgressSchema>;

/** What the server remembers for the person asking. `chapter` is null when nothing is saved. */
export interface WikiSavedProgress {
  signedIn: boolean;
  chapter: WikiProgress | null;
}

/**
 * Where a reader starts when they open the wiki. A chapter named in the address wins (a link
 * someone sent), then the place saved on the server for a signed-in reader (any device), then the
 * place this device remembers, then the start. Anything that is not a place is skipped. Nothing
 * here moves anyone forward: a place is only ever saved when the reader chooses it.
 */
export function startingProgress(places: {
  address?: string | null;
  saved?: string | null;
  device?: string | null;
}): WikiProgress {
  for (const place of [places.address, places.saved, places.device]) {
    const parsed = wikiSaveProgressSchema.shape.chapter.safeParse(place);
    if (parsed.success) return parsed.data;
  }
  return READER_START;
}
