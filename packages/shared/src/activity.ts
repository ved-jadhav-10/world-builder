import { z } from 'zod';
import { canSee, type Audience } from './audience';
import { ROLE_LABELS } from './schemas/member';
import { hasRole, type Role, type Visibility } from './schemas/common';

/*
 * The world's activity feed ("what changed"). Nothing new is recorded for it: it is read from
 * what is already kept, such as entry versions, comments, handout reveals and the member trail.
 * The API collects raw items; `shapeActivity` decides whether a viewer may see each one and
 * words it, so the audience rules can be tested without a database.
 */

export const ACTIVITY_KINDS = [
  'entry_created',
  /** An entry was changed, by someone named (the GM side; read from the version history). */
  'entry_edited',
  /** An entry was changed, with no names (what players and readers are told). */
  'entry_updated',
  'entry_trashed',
  'scene_created',
  'scene_edited',
  'comment_added',
  'handout_shown',
  'map_created',
  'board_created',
  /** A thread on the party board, started by someone named (never a GM-only thread). */
  'board_thread_started',
  'member_joined',
  'member_role_changed',
  'member_removed',
  'member_left',
  'member_ownership_transferred',
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

export const ACTIVITY_SUBJECT_KINDS = [
  'entity',
  'scene',
  'map',
  'board',
  'handout',
  'member',
  'thread',
] as const;
export type ActivitySubjectKind = (typeof ACTIVITY_SUBJECT_KINDS)[number];

export const DEFAULT_ACTIVITY_LIMIT = 50;
export const MAX_ACTIVITY_LIMIT = 100;

export const activityQuerySchema = z.object({
  /** The `nextCursor` of the previous page. */
  before: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_ACTIVITY_LIMIT).default(DEFAULT_ACTIVITY_LIMIT),
});
export type ActivityQuery = z.input<typeof activityQuerySchema>;

export interface ActivityActor {
  /** Null when only a name was kept, as in the member trail. */
  id: string | null;
  name: string;
}

export interface ActivitySubject {
  kind: ActivitySubjectKind;
  id: string;
  name: string;
  /** For an entry: its type's key, so the page can draw the type's icon. */
  typeKey?: string;
}

export interface ActivityItem {
  /** Unique across kinds (the kind and the source row), and the tie-break for the cursor. */
  id: string;
  kind: ActivityKind;
  /** ISO time. */
  at: string;
  actor: ActivityActor | null;
  subject: ActivitySubject;
  summary: string;
}

export interface ActivityPage {
  items: ActivityItem[];
  /** Pass as `before` for the next page; null when there are no more. */
  nextCursor: string | null;
}

/** One thing that happened, as read from the database and before any audience rule is applied. */
export interface RawActivity {
  id: string;
  kind: ActivityKind;
  at: string;
  actorId: string | null;
  actorName: string | null;
  subjectKind: ActivitySubjectKind;
  subjectId: string;
  subjectName: string;
  subjectTypeKey: string | null;
  /** Of the entry, map or handout; null for scenes, boards and members. */
  subjectVisibility: Visibility | null;
  /** The entry is in the trash. */
  subjectTrashed: boolean;
  /** "reply" for a reply; the member trail's note ("Player to Reader"). */
  detail: string | null;
  /** A member's role, for the trail. */
  role: string | null;
}

/** Who is asking. */
export interface ActivityViewer {
  audience: Audience;
  /** The owner, co-GMs and commenters (and not a preview) may read comments. */
  canComment: boolean;
}

export function activityViewer(input: {
  role: Role;
  audience: Audience;
  previewing: boolean;
}): ActivityViewer {
  return {
    audience: input.audience,
    // Comments are for the people working on the world, and never shown in a preview.
    canComment: hasRole(input.role, 'commenter') && !input.previewing,
  };
}

const visibleEntry = (raw: RawActivity, audience: Audience) =>
  raw.subjectKind === 'entity' &&
  !raw.subjectTrashed &&
  raw.subjectVisibility !== null &&
  canSee(audience, raw.subjectVisibility);

function wordsFor(raw: RawActivity, who: string | null): string {
  const name = raw.subjectName;
  switch (raw.kind) {
    case 'entry_created':
      return who ? `${who} created ${name}` : `${name} was created`;
    case 'entry_edited':
      return who ? `${who} edited ${name}` : `${name} was edited`;
    case 'entry_updated':
      return `${name} was updated`;
    case 'entry_trashed':
      return `${name} was moved to the trash`;
    case 'scene_created':
      return who ? `${who} added the scene ${name}` : `The scene ${name} was added`;
    case 'scene_edited':
      return who ? `${who} edited the scene ${name}` : `The scene ${name} was edited`;
    case 'comment_added': {
      const verb = raw.detail === 'reply' ? 'replied to a comment on' : 'commented on';
      const target = raw.subjectKind === 'scene' ? `the scene ${name}` : name;
      return who ? `${who} ${verb} ${target}` : `A comment was added on ${target}`;
    }
    case 'handout_shown':
      return who ? `${who} revealed the handout ${name}` : `The handout ${name} was revealed`;
    case 'map_created':
      return `The map ${name} was added`;
    case 'board_created':
      return who ? `${who} started the board ${name}` : `The board ${name} was started`;
    case 'board_thread_started':
      return who ? `${who} started the thread ${name}` : `The thread ${name} was started`;
    case 'member_joined': {
      const role = ROLE_LABELS[raw.role as Role];
      return role ? `${name} joined as ${role}` : `${name} joined`;
    }
    case 'member_role_changed':
      return raw.detail ? `${name}'s role changed (${raw.detail})` : `${name}'s role changed`;
    case 'member_removed':
      return who ? `${who} removed ${name} from the world` : `${name} was removed from the world`;
    case 'member_left':
      return `${name} left the world`;
    case 'member_ownership_transferred':
      return `${name} became the owner`;
  }
}

/**
 * Whether this viewer may see a thing that happened, worded for them; null when not.
 *
 * - The GM (owner and co-GMs) sees everything, with names.
 * - Players and readers are told only that an entry they can see now was created or updated,
 *   never who did it or what changed, and never about the trash, the manuscript, maps and boards
 *   that are the GM's, or the member trail beyond "X joined" (without the role or link note).
 * - A handout is shown to them when it has been revealed and is visible to their audience, and
 *   never says who showed it.
 * - Comments are for the team: an owner, co-GM or commenter (not in a preview), and then only on
 *   entries that audience can see; a scene's comments stay with the GM.
 * - New threads on the party board show to every member (not the public), by name, and never a
 *   GM-only thread.
 * - The public is told about entries and handouts only.
 */
export function shapeActivity(raw: RawActivity, viewer: ActivityViewer): ActivityItem | null {
  const { audience } = viewer;
  const gm = audience === 'gm';

  // Entries in the trash show only as "moved to the trash", and only to the GM.
  if (raw.subjectKind === 'entity' && raw.subjectTrashed && raw.kind !== 'entry_trashed') {
    return null;
  }

  let actor: ActivityActor | null = null;
  const subject: ActivitySubject = {
    kind: raw.subjectKind,
    id: raw.subjectId,
    name: raw.subjectName,
    ...(raw.subjectTypeKey ? { typeKey: raw.subjectTypeKey } : {}),
  };
  let shown = raw;

  if (gm) {
    if (raw.kind === 'board_thread_started' && raw.detail === 'gm_only') return null;
    if (raw.actorName) actor = { id: raw.actorId, name: raw.actorName };
    // "entry_updated" is the nameless version of "entry_edited"; the GM is given the real one.
    if (raw.kind === 'entry_updated') return null;
  } else {
    switch (raw.kind) {
      case 'entry_created':
      case 'entry_updated':
        if (!visibleEntry(raw, audience)) return null;
        break;
      case 'handout_shown':
        if (raw.subjectVisibility === null || !canSee(audience, raw.subjectVisibility)) {
          return null;
        }
        break;
      case 'comment_added':
        if (!viewer.canComment || !visibleEntry(raw, audience)) return null;
        // Commenters read each other's names on a thread, so the feed may say who.
        if (raw.actorName) actor = { id: raw.actorId, name: raw.actorName };
        break;
      case 'board_thread_started':
        // The party board is for the world's members; a GM-only thread is never in the feed.
        if (audience === 'public' || raw.detail === 'gm_only') return null;
        // Everyone on the board reads each other's names there, so the feed may say who.
        if (raw.actorName) actor = { id: raw.actorId, name: raw.actorName };
        break;
      case 'member_joined':
        if (audience === 'public') return null;
        // A name only: not the role, and not the note on the link they used.
        shown = { ...raw, role: null, detail: null };
        break;
      default:
        return null;
    }
  }

  return {
    id: raw.id,
    kind: raw.kind,
    at: raw.at,
    actor,
    subject,
    summary: wordsFor(shown, actor?.name ?? null),
  };
}

/** Shapes and filters a list, keeping its order. */
export function shapeActivityList(raws: RawActivity[], viewer: ActivityViewer): ActivityItem[] {
  const items: ActivityItem[] = [];
  for (const raw of raws) {
    const item = shapeActivity(raw, viewer);
    if (item) items.push(item);
  }
  return items;
}

// ---- Paging ------------------------------------------------------------------

/**
 * A cursor says where a page ended: the exact time (with microseconds, as the database keeps
 * it, so rows sharing a millisecond are not skipped or repeated) and the item's id.
 */
export function encodeActivityCursor(atKey: string, id: string): string {
  return `${atKey}|${id}`;
}

const CURSOR_PATTERN = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)\|([a-z_]+:[0-9a-f-]{36})$/;

export function decodeActivityCursor(cursor: string): { at: string; id: string } | null {
  const match = CURSOR_PATTERN.exec(cursor);
  return match ? { at: match[1]!, id: match[2]! } : null;
}

// ---- Days ----------------------------------------------------------------------

export interface ActivityDay {
  /** YYYY-MM-DD in the viewer's zone. */
  key: string;
  /** "Today", "Yesterday", or the date written out. */
  label: string;
  items: ActivityItem[];
}

function dayKey(date: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function previousDayKey(key: string): string {
  const date = new Date(`${key}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/** "Tuesday 1 December", with the year when asked; written out so the commas never vary. */
function writtenDay(key: string, locale: string, withYear: boolean): string {
  const parts = new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).formatToParts(new Date(`${key}T00:00:00Z`));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const text = `${get('weekday')} ${get('day')} ${get('month')}`;
  return withYear ? `${text} ${get('year')}` : text;
}

/**
 * Groups items (newest first) by calendar day. `now` and `timeZone` decide what "today" is;
 * the zone defaults to the viewer's own.
 */
export function groupActivityByDay(
  items: readonly ActivityItem[],
  now: Date,
  timeZone?: string,
  locale = 'en-GB',
): ActivityDay[] {
  const today = dayKey(now, timeZone);
  const yesterday = previousDayKey(today);
  const sameYear = (key: string) => key.slice(0, 4) === today.slice(0, 4);
  const days: ActivityDay[] = [];
  for (const item of items) {
    const key = dayKey(new Date(item.at), timeZone);
    let day = days[days.length - 1];
    if (!day || day.key !== key) {
      const label =
        key === today
          ? 'Today'
          : key === yesterday
            ? 'Yesterday'
            : writtenDay(key, locale, !sameYear(key));
      day = { key, label, items: [] };
      days.push(day);
    }
    day.items.push(item);
  }
  return days;
}

/** The newest item that someone else made, for the "something new" dot. */
export function newestActivityBy(
  items: readonly ActivityItem[],
  notBy: string | null,
): ActivityItem | null {
  return items.find((item) => !notBy || item.actor?.id !== notBy) ?? null;
}
