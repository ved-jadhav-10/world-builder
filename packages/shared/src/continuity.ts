/**
 * The continuity checker: rules over what the world already knows (dates on entries, dates and
 * point of view on scenes, who is mentioned where, and links with periods) that find things that
 * cannot all be true. It is a pure function of plain data, so the server only loads rows and the
 * tests can set up any story they like.
 *
 * It points out candidates, it does not judge: a flashback, a ghost or a memorial can all
 * "appear after death" on purpose. Every finding has a stable key so a writer can dismiss the
 * ones that are intended, and a dismissed finding only comes back if the facts behind it change.
 */

import {
  formatDistance,
  formatTravel,
  pathLength,
  type MapScale,
  type TravelMode,
} from './map-tools';
import type { MapPoint } from './schemas/atlas';

export const CONTINUITY_RULES = [
  'after_end',
  'before_start',
  'pov_outside_life',
  'parent_after_child',
  'child_after_parent_end',
  'link_outside_life',
  'two_owners',
  'two_places',
  'too_fast_travel',
  'outlives_lifespan',
] as const;
export type ContinuityRule = (typeof CONTINUITY_RULES)[number];
export type ContinuitySeverity = 'warning' | 'notice';

export const CONTINUITY_RULE_INFO: Record<ContinuityRule, { label: string; explanation: string }> =
  {
    after_end: {
      label: 'Appears after the end',
      explanation:
        'An entry with an end date (a death, a fall) is mentioned in a scene set after it. A memory, a ghost or a ruin can be on purpose: dismiss it.',
    },
    before_start: {
      label: 'Appears before the start',
      explanation:
        'An entry with a start date (a birth, a founding) is mentioned in a scene set before it. Flashbacks and prophecies are fine: dismiss them.',
    },
    pov_outside_life: {
      label: 'Narrates outside their life',
      explanation:
        'A scene is told from the point of view of someone who, by their dates, was not alive and present on the scene’s date.',
    },
    parent_after_child: {
      label: 'Parent born after child',
      explanation: 'A “parent of” link where the parent’s start date is not before the child’s.',
    },
    child_after_parent_end: {
      label: 'Child born long after the parent’s end',
      explanation:
        'A “parent of” link where the child was born more than a year after the parent ended.',
    },
    link_outside_life: {
      label: 'Link outside someone’s life',
      explanation:
        'A link that starts before one of its two entries began, or after it ended, such as a marriage that starts after a death.',
    },
    two_owners: {
      label: 'Two owners at once',
      explanation:
        'Two “owns” links point at the same item and their periods overlap. Add an end date to the earlier one if ownership passed on.',
    },
    two_places: {
      label: 'In two places at once',
      explanation:
        'Scenes told by the same character on the same day are set in different locations. Travel between them may be possible: this only notes it.',
    },
    too_fast_travel: {
      label: 'Travels too fast',
      explanation:
        'A character’s next scene is set in another place, but the days between the two are fewer than the trip takes at the fastest pace on a map that has both places and a scale. It measures a straight line, so a real road is longer; a portal, a spell or a fast ship can make it fine: dismiss it.',
    },
    outlives_lifespan: {
      label: 'Older than their kind lives',
      explanation:
        'A character is older, by their end date or the last day the story shows them, than the lifespan written on their species. Some live longer than most: dismiss it.',
    },
  };

export interface ContinuityEntity {
  id: string;
  name: string;
  /** Characters are held to a stricter standard than places and things: see `severity`. */
  kind: 'person' | 'other';
  startDay: number | null;
  endDay: number | null;
}
export interface ContinuityScene {
  id: string;
  title: string;
  povId: string | null;
  locationId: string | null;
  /** The scene's in-world day; scenes with none are not checked against dates. */
  day: number | null;
}
export interface ContinuityLink {
  id: string;
  sourceId: string;
  targetId: string;
  /** The relationship type's key, such as "parent_of" or "owns". */
  type: string;
  /** Read from the source: "spouse of". */
  label: string;
  fromDay: number | null;
  toDay: number | null;
}
export interface ContinuityInput {
  entities: ContinuityEntity[];
  scenes: ContinuityScene[];
  mentions: { sceneId: string; entityId: string }[];
  links: ContinuityLink[];
  /** About how long a year is in this world's calendar, for "more than a year later". */
  daysPerYear: number;
  /** Maps, and the pins and areas on them that stand for entries, for working out distances. */
  maps: ContinuityMap[];
  mapFeatures: ContinuityMapFeature[];
  /**
   * What each species entry says its lifespan is: the raw value of its "Lifespan" field, a
   * number or text such as "about 120 years". Species are tied to people by "of species" links.
   */
  lifespans: { entityId: string; value: unknown }[];
}

/** A map, for working out how far apart two places are. */
export interface ContinuityMap {
  id: string;
  name: string;
  /** The image's size in pixels; pixels are taken to be square, as in the measure tool. */
  width: number;
  height: number;
  /** A map without a scale, or with no travel pace, says nothing about travel. */
  scale: MapScale | null;
}
/** Something drawn on a map that stands for an entry: a pin, or an area. */
export interface ContinuityMapFeature {
  mapId: string;
  entityId: string;
  /** Only "pin" and "region" mark a place; any other kind is ignored. */
  kind: string;
  points: MapPoint[];
  /** When the feature holds; an open end means no limit that side. */
  fromDay: number | null;
  toDay: number | null;
}

/** How a "too fast" journey was worked out, so the finding can say it in words. */
export interface ContinuityTravelFacts {
  mapId: string;
  mapName: string;
  /** The straight-line distance between the two places, in the map's unit. */
  distance: number;
  unit: string;
  /** The fastest pace on that map. */
  paceName: string;
  perDay: number;
  /** Days of travel at that pace. */
  travelDays: number;
  /** Days between the two scenes. */
  gapDays: number;
}
export interface ContinuityLifespanFacts {
  /** Whole years lived by the end date, or by the latest scene that shows them. */
  ageYears: number;
  lifespanYears: number;
  /** True when the age is read to an end date, false when to the latest scene. */
  atEnd: boolean;
}

export interface ContinuityFinding {
  /** Stable while the facts behind the finding are unchanged; used to dismiss it. */
  key: string;
  rule: ContinuityRule;
  severity: ContinuitySeverity;
  /** The entries involved, the main one first. */
  entityIds: string[];
  sceneIds: string[];
  linkIds: string[];
  /** The dates involved, for showing in the world's calendar. */
  days: number[];
  /** Set on "too_fast_travel" findings. */
  travel?: ContinuityTravelFacts;
  /** Set on "outlives_lifespan" findings. */
  lifespan?: ContinuityLifespanFacts;
}

/** A short stable hash, so a key can stand for a list of ids without being as long as the list. */
export function shortHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

const sorted = (ids: string[]) => [...new Set(ids)].sort();

/**
 * One point that stands for a place on a map: a pin's own point, or the middle of an area (its
 * centroid, which is right however the map is stretched; a flat or one-point shape falls back
 * to the average of its corners). Labels, roads and the like do not mark a place: null.
 */
export function featureAnchor(kind: string, points: readonly MapPoint[]): MapPoint | null {
  if (points.length === 0) return null;
  if (kind === 'pin') return points[0]!;
  if (kind !== 'region') return null;
  let area = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < points.length; i++) {
    const [x0, y0] = points[i]!;
    const [x1, y1] = points[(i + 1) % points.length]!;
    const cross = x0 * y1 - x1 * y0;
    area += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  if (Math.abs(area) > 1e-12) return [cx / (3 * area), cy / (3 * area)];
  const n = points.length;
  return [
    points.reduce((sum, p) => sum + p[0], 0) / n,
    points.reduce((sum, p) => sum + p[1], 0) / n,
  ];
}

const NEVER_DIES =
  /immortal|ageless|eternal|deathless|undying|unlimited|forever|no limit|never die/;

/**
 * A species' lifespan in years, from what a "Lifespan" field holds: a number, or short text such
 * as "120 years", "about 300", "~70 years", "1,200" or "2 to 3 centuries". Where text gives
 * several numbers (a range) the largest is taken, so a finding is never raised on the low end.
 * "Immortal" and its like read as Infinity (never exceeded); anything else, including words
 * for numbers, is null: no judgement.
 */
export function parseLifespan(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.toLowerCase();
  if (NEVER_DIES.test(text)) return Infinity;
  const numbers = [...text.matchAll(/\d[\d,]*(?:\.\d+)?/g)]
    .map((m) => Number(m[0].replace(/,/g, '')))
    .filter((n) => Number.isFinite(n));
  if (numbers.length === 0) return null;
  const unit = /millenni/.test(text)
    ? 1000
    : /centur/.test(text)
      ? 100
      : /decade/.test(text)
        ? 10
        : 1;
  const years = Math.max(...numbers) * unit;
  return years > 0 ? years : null;
}

const SEVERITY_ORDER: Record<ContinuitySeverity, number> = { warning: 0, notice: 1 };

export function checkContinuity(input: ContinuityInput): ContinuityFinding[] {
  const entity = new Map(input.entities.map((e) => [e.id, e]));
  const sceneById = new Map(input.scenes.map((s) => [s.id, s]));
  const findings: ContinuityFinding[] = [];
  const severityFor = (e: ContinuityEntity): ContinuitySeverity =>
    e.kind === 'person' ? 'warning' : 'notice';

  // Who is the point of view of which scenes, so a narrator is reported once, as a narrator.
  const povScenes = new Map<string, ContinuityScene[]>();
  for (const scene of input.scenes) {
    if (scene.povId && entity.has(scene.povId)) {
      povScenes.set(scene.povId, [...(povScenes.get(scene.povId) ?? []), scene]);
    }
  }
  const isPov = (entityId: string, sceneId: string) =>
    povScenes.get(entityId)?.some((s) => s.id === sceneId) ?? false;

  // ---- Scenes against the dates of the entries they mention ----
  const mentioned = new Map<string, Set<string>>(); // entity -> scenes
  for (const { sceneId, entityId } of input.mentions) {
    if (!entity.has(entityId) || !sceneById.has(sceneId)) continue;
    const set = mentioned.get(entityId) ?? new Set();
    set.add(sceneId);
    mentioned.set(entityId, set);
  }
  for (const e of input.entities) {
    const late: ContinuityScene[] = [];
    const early: ContinuityScene[] = [];
    for (const sceneId of mentioned.get(e.id) ?? []) {
      const scene = sceneById.get(sceneId)!;
      if (scene.day === null || isPov(e.id, scene.id)) continue;
      if (e.endDay !== null && scene.day > e.endDay) late.push(scene);
      if (e.startDay !== null && scene.day < e.startDay) early.push(scene);
    }
    if (late.length > 0) {
      const ids = sorted(late.map((s) => s.id));
      findings.push({
        key: `after_end:${e.id}:${shortHash(ids.join(','))}`,
        rule: 'after_end',
        severity: severityFor(e),
        entityIds: [e.id],
        sceneIds: ids,
        linkIds: [],
        days: [e.endDay!],
      });
    }
    if (early.length > 0) {
      const ids = sorted(early.map((s) => s.id));
      findings.push({
        key: `before_start:${e.id}:${shortHash(ids.join(','))}`,
        rule: 'before_start',
        severity: severityFor(e),
        entityIds: [e.id],
        sceneIds: ids,
        linkIds: [],
        days: [e.startDay!],
      });
    }
  }

  // ---- A narrator outside their own life ----
  for (const [entityId, scenes] of povScenes) {
    const e = entity.get(entityId)!;
    const outside = scenes.filter(
      (s) =>
        s.day !== null &&
        ((e.endDay !== null && s.day > e.endDay) || (e.startDay !== null && s.day < e.startDay)),
    );
    if (outside.length === 0) continue;
    const ids = sorted(outside.map((s) => s.id));
    findings.push({
      key: `pov_outside_life:${entityId}:${shortHash(ids.join(','))}`,
      rule: 'pov_outside_life',
      severity: 'warning',
      entityIds: [entityId],
      sceneIds: ids,
      linkIds: [],
      days: [e.startDay, e.endDay].filter((d): d is number => d !== null),
    });
  }

  // ---- Families ----
  for (const link of input.links) {
    if (link.type !== 'parent_of') continue;
    const parent = entity.get(link.sourceId);
    const child = entity.get(link.targetId);
    if (!parent || !child) continue;
    if (parent.startDay !== null && child.startDay !== null && parent.startDay >= child.startDay) {
      findings.push({
        key: `parent_after_child:${link.id}`,
        rule: 'parent_after_child',
        severity: 'warning',
        entityIds: [parent.id, child.id],
        sceneIds: [],
        linkIds: [link.id],
        days: [parent.startDay, child.startDay],
      });
    } else if (
      parent.endDay !== null &&
      child.startDay !== null &&
      child.startDay - parent.endDay > input.daysPerYear
    ) {
      findings.push({
        key: `child_after_parent_end:${link.id}`,
        rule: 'child_after_parent_end',
        severity: 'warning',
        entityIds: [parent.id, child.id],
        sceneIds: [],
        linkIds: [link.id],
        days: [parent.endDay, child.startDay],
      });
    }
  }

  // ---- Links that start outside the life of either end ----
  for (const link of input.links) {
    if (link.fromDay === null) continue;
    for (const id of [link.sourceId, link.targetId]) {
      const e = entity.get(id);
      if (!e) continue;
      const before = e.startDay !== null && link.fromDay < e.startDay;
      const after = e.endDay !== null && link.fromDay > e.endDay;
      if (!before && !after) continue;
      findings.push({
        key: `link_outside_life:${link.id}:${id}`,
        rule: 'link_outside_life',
        severity: severityFor(e),
        entityIds: [id, id === link.sourceId ? link.targetId : link.sourceId],
        sceneIds: [],
        linkIds: [link.id],
        days: [link.fromDay, ...[e.startDay, e.endDay].filter((d): d is number => d !== null)],
      });
    }
  }

  // ---- An item with two owners at once ----
  const ownersOf = new Map<string, ContinuityLink[]>();
  for (const link of input.links) {
    if (link.type !== 'owns') continue;
    ownersOf.set(link.targetId, [...(ownersOf.get(link.targetId) ?? []), link]);
  }
  for (const [itemId, owns] of ownersOf) {
    if (!entity.has(itemId)) continue;
    for (let i = 0; i < owns.length; i++) {
      for (let j = i + 1; j < owns.length; j++) {
        const a = owns[i]!;
        const b = owns[j]!;
        if (a.sourceId === b.sourceId) continue;
        const aFrom = a.fromDay ?? -Infinity;
        const aTo = a.toDay ?? Infinity;
        const bFrom = b.fromDay ?? -Infinity;
        const bTo = b.toDay ?? Infinity;
        if (aFrom > bTo || bFrom > aTo) continue;
        const from = Math.max(aFrom, bFrom);
        const to = Math.min(aTo, bTo);
        findings.push({
          key: `two_owners:${sorted([a.id, b.id]).join(':')}`,
          rule: 'two_owners',
          severity: 'warning',
          entityIds: [itemId, a.sourceId, b.sourceId],
          sceneIds: [],
          linkIds: sorted([a.id, b.id]),
          days: [from, to].filter((d) => Number.isFinite(d)),
        });
      }
    }
  }

  // ---- A narrator in two places on one day ----
  const byNarratorDay = new Map<string, ContinuityScene[]>();
  for (const scene of input.scenes) {
    if (!scene.povId || scene.day === null || !scene.locationId) continue;
    const key = `${scene.povId}@${scene.day}`;
    byNarratorDay.set(key, [...(byNarratorDay.get(key) ?? []), scene]);
  }
  for (const scenes of byNarratorDay.values()) {
    const places = sorted(scenes.map((s) => s.locationId!));
    if (places.length < 2) continue;
    const ids = sorted(scenes.map((s) => s.id));
    const povId = scenes[0]!.povId!;
    if (!entity.has(povId)) continue;
    findings.push({
      key: `two_places:${povId}:${scenes[0]!.day}:${shortHash(ids.join(','))}`,
      rule: 'two_places',
      severity: 'notice',
      entityIds: [povId, ...places],
      sceneIds: ids,
      linkIds: [],
      days: [scenes[0]!.day!],
    });
  }

  // ---- A narrator who could not have travelled that far in the days between two scenes ----
  // Only places pinned on the same map, with a scale and at least one pace, are judged. The
  // trip is a straight line at the fastest pace, the most generous reading there is, so a
  // finding means "even then, not enough time". Different maps are tried and the kindest wins.
  const scaled = new Map<string, { map: ContinuityMap; scale: MapScale; fastest: TravelMode }>();
  for (const map of input.maps) {
    const scale = map.scale;
    if (!scale || !(scale.width > 0) || !(map.width > 0) || !(map.height > 0)) continue;
    let fastest: TravelMode | null = null;
    for (const mode of scale.modes) {
      if (
        Number.isFinite(mode.perDay) &&
        mode.perDay > 0 &&
        (!fastest || mode.perDay > fastest.perDay)
      )
        fastest = mode;
    }
    if (fastest) scaled.set(map.id, { map, scale, fastest });
  }
  // entity -> map -> where it is drawn there.
  const placesOn = new Map<string, Map<string, (ContinuityMapFeature & { at: MapPoint })[]>>();
  for (const feature of input.mapFeatures) {
    if (!scaled.has(feature.mapId) || !entity.has(feature.entityId)) continue;
    const at = featureAnchor(feature.kind, feature.points);
    if (!at) continue;
    const onMaps = placesOn.get(feature.entityId) ?? new Map();
    onMaps.set(feature.mapId, [...(onMaps.get(feature.mapId) ?? []), { ...feature, at }]);
    placesOn.set(feature.entityId, onMaps);
  }
  const holds = (f: ContinuityMapFeature, day: number) =>
    (f.fromDay === null || f.fromDay <= day) && (f.toDay === null || day <= f.toDay);
  /** The quickest trip between two places on any one map, as days at that map's fastest pace. */
  const quickestTrip = (
    from: string,
    fromDay: number,
    to: string,
    toDay: number,
  ): ContinuityTravelFacts | null => {
    const fromMaps = placesOn.get(from);
    const toMaps = placesOn.get(to);
    if (!fromMaps || !toMaps) return null;
    let best: ContinuityTravelFacts | null = null;
    for (const [mapId, starts] of fromMaps) {
      const ends = toMaps.get(mapId);
      if (!ends) continue;
      const { map, scale, fastest } = scaled.get(mapId)!;
      let distance = Infinity;
      for (const a of starts.filter((f) => holds(f, fromDay))) {
        for (const b of ends.filter((f) => holds(f, toDay))) {
          distance = Math.min(distance, pathLength([a.at, b.at], map, scale));
        }
      }
      if (!Number.isFinite(distance)) continue;
      const days = distance / fastest.perDay;
      if (best && days >= best.travelDays) continue;
      best = {
        mapId,
        mapName: map.name,
        distance,
        unit: scale.unit,
        paceName: fastest.name,
        perDay: fastest.perDay,
        travelDays: days,
        gapDays: toDay - fromDay,
      };
    }
    return best;
  };
  if (scaled.size > 0) {
    for (const [povId, scenes] of povScenes) {
      // What the narrator did each day. A day that is itself two places is "in two places at
      // once" already, and has no one spot to travel from, so it breaks the chain.
      const byDay = new Map<number, ContinuityScene[]>();
      for (const s of scenes) {
        if (s.day === null || !s.locationId || !entity.has(s.locationId)) continue;
        byDay.set(s.day, [...(byDay.get(s.day) ?? []), s]);
      }
      const days = [...byDay.keys()].sort((a, b) => a - b);
      for (let i = 0; i + 1 < days.length; i++) {
        const before = byDay.get(days[i]!)!;
        const after = byDay.get(days[i + 1]!)!;
        const from = sorted(before.map((s) => s.locationId!));
        const to = sorted(after.map((s) => s.locationId!));
        if (from.length !== 1 || to.length !== 1 || from[0] === to[0]) continue;
        const trip = quickestTrip(from[0]!, days[i]!, to[0]!, days[i + 1]!);
        // Exactly enough time is fine.
        if (!trip || trip.gapDays + 1e-9 >= trip.travelDays) continue;
        findings.push({
          key: `too_fast_travel:${povId}:${days[i]}:${days[i + 1]}:${shortHash(
            [from[0], to[0], trip.mapId, trip.travelDays.toFixed(1)].join('|'),
          )}`,
          rule: 'too_fast_travel',
          severity: 'notice',
          entityIds: [povId, from[0]!, to[0]!],
          sceneIds: sorted([...before, ...after].map((s) => s.id)),
          linkIds: [],
          days: [days[i]!, days[i + 1]!],
          travel: trip,
        });
      }
    }
  }

  // ---- A person older than their species lives ----
  const lifespanOf = new Map<string, number | null>();
  for (const { entityId, value } of input.lifespans) lifespanOf.set(entityId, parseLifespan(value));
  const speciesOf = new Map<string, string[]>();
  for (const l of input.links) {
    if (l.type !== 'of_species' || !entity.has(l.targetId)) continue;
    if (entity.get(l.sourceId)?.kind !== 'person') continue;
    speciesOf.set(l.sourceId, sorted([...(speciesOf.get(l.sourceId) ?? []), l.targetId]));
  }
  for (const [personId, speciesIds] of speciesOf) {
    const person = entity.get(personId)!;
    if (person.startDay === null || !(input.daysPerYear > 0)) continue;
    // A person of several species is held to the longest-lived of them, and only if every one
    // of them states a lifespan: a missing one could be anything.
    const lifespans = speciesIds.map((id) => lifespanOf.get(id) ?? null);
    if (lifespans.some((years) => years === null)) continue;
    const longest = Math.max(...(lifespans as number[]));
    const species = speciesIds[lifespans.indexOf(longest)]!;
    // Until the end date if they have one, else the latest day the story shows them.
    let until = person.endDay;
    let lastScene: ContinuityScene | null = null;
    if (until === null) {
      const seen = new Set([
        ...(mentioned.get(personId) ?? []),
        ...(povScenes.get(personId) ?? []).map((s) => s.id),
      ]);
      for (const id of seen) {
        const s = sceneById.get(id)!;
        if (s.day === null) continue;
        if (
          !lastScene ||
          s.day > lastScene.day! ||
          (s.day === lastScene.day && s.id < lastScene.id)
        )
          lastScene = s;
      }
      until = lastScene?.day ?? null;
    }
    if (until === null) continue;
    const ageYears = Math.floor((until - person.startDay) / input.daysPerYear);
    if (!(ageYears > longest)) continue;
    findings.push({
      key: `outlives_lifespan:${personId}:${species}:${shortHash(`${person.startDay}|${until}|${longest}`)}`,
      rule: 'outlives_lifespan',
      severity: 'warning',
      entityIds: [personId, species],
      sceneIds: lastScene ? [lastScene.id] : [],
      linkIds: [],
      days: [person.startDay, until],
      lifespan: { ageYears, lifespanYears: longest, atEnd: person.endDay !== null },
    });
  }

  const rank = new Map(CONTINUITY_RULES.map((rule, i) => [rule, i]));
  return findings.sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      rank.get(a.rule)! - rank.get(b.rule)! ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
}

/** What a finding says, in words. The caller supplies names and the world's way of writing dates. */
export interface DescribeContext {
  entityName: (id: string) => string;
  formatDay: (day: number) => string;
  /** A scene's title, for findings that point at one; without it they say "a scene". */
  sceneTitle?: (id: string) => string;
}

export function describeFinding(
  finding: ContinuityFinding,
  { entityName, formatDay, sceneTitle }: DescribeContext,
  linkLabels: Map<string, string> = new Map(),
): { title: string; detail: string } {
  const [first, second, third] = finding.entityIds.map(entityName);
  const [d1, d2] = finding.days;
  const scenes = (n: number) => `${n} ${n === 1 ? 'scene' : 'scenes'}`;
  const n = finding.sceneIds.length;
  const mention = n === 1 ? 'mentions' : 'mention';
  switch (finding.rule) {
    case 'after_end':
      return {
        title: `${first} appears after their end`,
        detail: `Their end date is ${formatDay(d1!)}, but ${scenes(n)} set later ${mention} them.`,
      };
    case 'before_start':
      return {
        title: `${first} appears before they begin`,
        detail: `Their start date is ${formatDay(d1!)}, but ${scenes(n)} set earlier ${mention} them.`,
      };
    case 'pov_outside_life': {
      const span =
        finding.days.length === 2
          ? `${formatDay(finding.days[0]!)} to ${formatDay(finding.days[1]!)}`
          : finding.days.length === 1
            ? `dated ${formatDay(d1!)}`
            : 'their dates';
      return {
        title: `${first} narrates outside their life`,
        detail: `${scenes(n)} are told from their point of view on dates outside ${span}.`,
      };
    }
    case 'parent_after_child':
      return {
        title: `${first} is a parent of ${second}, but was born after them`,
        detail: `${first} starts ${formatDay(d1!)}; ${second} starts ${formatDay(d2!)}.`,
      };
    case 'child_after_parent_end':
      return {
        title: `${second} was born long after ${first} ended`,
        detail: `${first} ends ${formatDay(d1!)}; ${second} starts ${formatDay(d2!)}, over a year later.`,
      };
    case 'link_outside_life': {
      const label = linkLabels.get(finding.linkIds[0]!) ?? 'is linked to';
      const span = finding.days.slice(1).map(formatDay).join(' to ');
      return {
        title: `A link starts outside the life of ${first}`,
        detail: `${first} ${label} ${second} is dated from ${formatDay(d1!)}${span ? `, but ${first} runs ${span}` : ''}.`,
      };
    }
    case 'two_owners':
      return {
        title: `${first} has two owners at once`,
        detail:
          finding.days.length === 2
            ? `${second} and ${third} both own it between ${formatDay(d1!)} and ${formatDay(d2!)}.`
            : finding.days.length === 1
              ? `${second} and ${third} both own it, overlapping from or until ${formatDay(d1!)}.`
              : `${second} and ${third} both own it, with no dates to tell them apart.`,
      };
    case 'two_places':
      return {
        title: `${first} is in two places on ${formatDay(d1!)}`,
        detail: `${scenes(n)} told by them that day are set in different places.`,
      };
    case 'too_fast_travel': {
      const t = finding.travel;
      const gap = `${t?.gapDays ?? 0} ${t?.gapDays === 1 ? 'day' : 'days'}`;
      return {
        title: `${first} may not have time to get from ${second} to ${third}`,
        detail: t
          ? `${first} is in ${second} on ${formatDay(d1!)} and in ${third} on ${formatDay(d2!)}, ${gap} apart. A straight line of ${formatDistance(t.distance, t.unit)} takes ${formatTravel(t.travelDays)} even at the fastest pace on ${t.mapName} (${t.paceName}, ${formatDistance(t.perDay, t.unit)} a day), and a real route is longer.`
          : `${first} is in ${second} on ${formatDay(d1!)} and in ${third} on ${formatDay(d2!)}.`,
      };
    }
    case 'outlives_lifespan': {
      const l = finding.lifespan;
      const years = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'year' : 'years'}`;
      const lives = l ? `but their species, ${second}, lives about ${years(l.lifespanYears)}.` : '';
      const scene = finding.sceneIds[0];
      return {
        title: `${first} is older than their species lives`,
        detail: !l
          ? `${first} is older than ${second} live.`
          : l.atEnd
            ? `${first} was ${years(l.ageYears)} old at their end date, ${formatDay(d2!)}, ${lives}`
            : `${first} is ${years(l.ageYears)} old by ${scene ? `“${sceneTitle?.(scene) ?? 'a scene'}”` : 'the last scene that shows them'}, set ${formatDay(d2!)}, the last day the story shows them, ${lives}`,
      };
    }
  }
}
