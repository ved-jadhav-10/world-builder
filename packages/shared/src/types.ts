import type { ContinuityFinding } from './continuity';
import type { LabelledLink } from './fields';
import type { BoardDoc, BoardKind } from './schemas/boards';
import type { Board } from './boards';
import type { GmWidget } from './schemas/gm-screen';
import type { DiceResult } from './dice';
import type { TableRollResult } from './tables';
import type { MapScale } from './map-tools';
import type { Relief } from './heightfield';
import type { ManuscriptProgress, Streaks, WritingDay, WritingGoals } from './writing-stats';
import type { FeatureKind, FeatureSize, LineStyle, MapPoint, MapStatus } from './schemas/atlas';
import type { CalendarDef } from './schemas/calendar';
import type { Currency } from './schemas/currency';
import type { NodeKind } from './schemas/manuscript';
import type { WordCheck } from './word-check';
import type { ProgressionChanges } from './schemas/progression';
import type { Role, Visibility } from './schemas/common';
import type { RevisionKind } from './schemas/revisions';
import type { DocSegment, PartChange } from './revision-merge';
import type { FieldDefinition } from './schemas/entity-type';
import type { EntitySort, RichTextDoc } from './schemas/entity';
import type { InviteRole } from './schemas/member';
import type { BoardThreadExport } from './schemas/party-board';

/** API response shapes. Dates are ISO strings. */

export interface World {
  id: string;
  name: string;
  slug: string;
  description: string;
  role: Role;
  createdAt: string;
  updatedAt: string;
}

/** What a copy of a world made, and what could not come along. */
export interface WorldCopyResult {
  world: World;
  /** Maps still being cut into tiles (or that failed), and pictures whose files were missing. */
  skipped: { maps: number; images: number };
}

export interface EntityType {
  id: string;
  key: string;
  name: string;
  icon: string;
  color: string;
  fieldSchema: FieldDefinition[];
  isBuiltin: boolean;
  sortOrder: number;
  /** What this type's two dates are called: Born and Died, Founded and Fallen… */
  startLabel: string;
  endLabel: string;
  entityCount: number;
}

export interface Tag {
  id: string;
  name: string;
  color: string;
}

export interface EntitySummary {
  id: string;
  typeId: string;
  name: string;
  aliases: string[];
  summary: string;
  visibility: Visibility;
  /** The books this entry is for; empty = shared across the whole series. */
  scopeBookIds: string[];
  updatedAt: string;
}

/** One line per entry, for the content tree: no text, just where it belongs. */
export interface EntityIndexItem {
  id: string;
  typeId: string;
  name: string;
  tagIds: string[];
}

export interface Entity extends EntitySummary {
  fields: Record<string, unknown>;
  body: RichTextDoc | null;
  /** In-world day numbers (see calendar.ts); null when not dated. */
  startDay: number | null;
  endDay: number | null;
  /** The chapter (or scene) readers of the wiki must reach before they see this entry. */
  revealNodeId: string | null;
  /**
   * The in-world day players and readers are shown this entry from, once the world's today has
   * reached it (the GM's side only; everyone else gets null, the entry is already open to them).
   */
  revealDay: number | null;
  /**
   * Keys of GM-only fields the GM has shown to players on this entry. The GM is sent the whole
   * list; everyone else only the ones they can now see.
   */
  revealedFields: string[];
  /**
   * What players and readers need to draw the fields in `revealedFields`: their definitions,
   * which the type's schema leaves out because the field is GM-only. Empty for the GM.
   */
  extraFields: FieldDefinition[];
  tags: Tag[];
  createdAt: string;
}

/** Both entries after a ware was sold: the shop with its stock lowered, the buyer with the item. */
export interface WareSaleResult {
  seller: Entity;
  buyer: Entity;
}

export interface TrashedEntity extends EntitySummary {
  deletedAt: string;
}

export interface RelationshipType {
  id: string;
  key: string;
  label: string;
  inverseLabel: string;
  isBuiltin: boolean;
}

/** A relationship seen from one entity's side: incoming links read with the inverse label. */
export interface EntityRelationship {
  id: string;
  direction: 'outgoing' | 'incoming';
  typeId: string;
  label: string;
  notes: string;
  /** When the link holds, as in-world day numbers; null = no limit on that side. */
  validFromDay: number | null;
  validToDay: number | null;
  other: { id: string; name: string; typeId: string };
}

export interface SearchResult {
  id: string;
  typeId: string;
  name: string;
  aliases: string[];
  summary: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface WorldExport {
  format: 'atlas-ink.world';
  version: 1;
  exportedAt: string;
  world: { id: string; name: string; slug: string; description: string; createdAt: string };
  entityTypes: Omit<EntityType, 'entityCount'>[];
  relationshipTypes: RelationshipType[];
  tags: Tag[];
  entities: (Omit<Entity, 'tags' | 'extraFields' | 'revealDay' | 'revealedFields'> & {
    tagIds: string[];
    /** The GM's own export keeps both (M100); an export for an audience leaves them out. */
    revealDay?: number | null;
    revealedFields?: string[];
  })[];
  relationships: {
    id: string;
    sourceId: string;
    targetId: string;
    typeId: string;
    notes: string;
    validFromDay: number | null;
    validToDay: number | null;
  }[];
  /** Book > part > chapter > scene, flat with parent links; scenes include their text. */
  manuscript: (ManuscriptNode & { body: RichTextDoc | null; soundtrack?: LabelledLink[] })[];
  /** Map details and everything drawn on them. The map images themselves are not included. */
  atlas: { maps: AtlasMap[]; features: MapFeature[]; layers: MapLayer[] };
  /** The world's calendar, or null if it still uses the default one. */
  calendar: { name: string; definition: CalendarDef } | null;
  /**
   * The world's currencies (exchange rates and coins), as set in World settings. Missing in
   * exports made before Milestone 99. A copy for players, readers or the public leaves out the
   * currencies marked hidden from players.
   */
  currencies?: Currency[];
  progressions: Progression[];
  /** Details of every gallery image. The image files themselves are not included. */
  gallery: GalleryImage[];
  /** Rollable tables with their rows. The roll log is not included. */
  rollTables: RollTable[];
  /** Plot boards with their beats, storylines and cards. */
  plotBoards: PlotBoard[];
  /** Handout texts and titles; the pictures are not included. */
  handouts: Handout[];
  /** The to-do list, open tasks first. */
  todos: Todo[];
  /** Boards and mood boards, each with its whole arrangement. */
  boards: BoardExport[];
  /** Entry templates; saved filters are personal and stay out. */
  entryTemplates: EntryTemplate[];
  /** Every comment, flat; replies name their thread. */
  comments: Comment[];
  /** How entries stand with each other. */
  diplomacy: DiplomacyScore[];
  /** The party board's threads and posts. Only in the GM's copy; audience copies hold none. */
  partyBoard?: BoardThreadExport[];
}

/** A board as it is written into a world export. */
export interface BoardExport {
  id: string;
  name: string;
  kind: BoardKind;
  shared: boolean;
  doc: BoardDoc;
  createdAt: string;
  updatedAt: string;
}

export interface ApiErrorBody {
  error: string;
  message: string;
  issues?: { path: string; message: string }[];
}

// ---- Manuscript -----------------------------------------------------------

export interface ManuscriptNode {
  id: string;
  kind: NodeKind;
  parentId: string | null;
  title: string;
  summary: string;
  sortOrder: number;
  /** Scenes carry their own count; other nodes hold the total of everything beneath them. */
  wordCount: number;
  povId: string | null;
  locationId: string | null;
  /** Free text, such as "the morning after the storm". */
  inWorldDate: string;
  /** The scene's date as a day number in the world's calendar. */
  inWorldDay: number | null;
  updatedAt: string;
}

export interface Scene extends ManuscriptNode {
  kind: 'scene';
  body: RichTextDoc | null;
  /** Music for the scene; the GM's own, never part of the reader wiki. */
  soundtrack: LabelledLink[];
}

/** Everything a writer needs to highlight and preview mentions in the editor. */
export interface MentionIndexEntry {
  id: string;
  name: string;
  aliases: string[];
  typeId: string;
  summary: string;
}

export interface Appearance {
  sceneId: string;
  sceneTitle: string;
  chapterTitle: string | null;
  bookTitle: string | null;
  mentions: number;
  asPov: boolean;
  asLocation: boolean;
}

// ---- Atlas ----------------------------------------------------------------

/** The entry a map or feature points at. Trashed entries read as null. */
export interface MapEntityRef {
  id: string;
  name: string;
  typeId: string;
  summary: string;
}

export interface AtlasMap {
  id: string;
  /** The bigger map this one sits inside. */
  parentId: string | null;
  name: string;
  description: string;
  /** Tiles are cut in the background after an upload; the map opens once this is "ready". */
  status: MapStatus;
  /** Why tiling failed, when it did. */
  error: string;
  width: number;
  height: number;
  /** Goes up each time the image is replaced, so browsers fetch the new tiles. */
  imageVersion: number;
  /** What a distance on this map means; null until the GM sets one. */
  scale: MapScale | null;
  /** True when players only see the areas the GM has revealed. */
  fogEnabled: boolean;
  /** Goes up each time the height field is saved; null when the map has none. */
  heightVersion: number | null;
  /** How the height field is shown; defaults filled in. */
  relief: Relief;
  /** The entry this map shows, such as the Location it covers. */
  entityId: string | null;
  entity: MapEntityRef | null;
  visibility: Visibility;
  featureCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface MapFeature {
  id: string;
  mapId: string;
  kind: FeatureKind;
  /** Fractions of the map's width and height, from the top-left corner. */
  points: MapPoint[];
  label: string;
  notes: string;
  /** Prep notes; always empty for anyone but the GM. */
  gmNotes: string;
  /** The layer this belongs to, or null for the base map. */
  layerId: string | null;
  entityId: string | null;
  entity: MapEntityRef | null;
  /** Another map this feature opens. */
  linkMapId: string | null;
  icon: string | null;
  color: string | null;
  size: FeatureSize;
  lineStyle: LineStyle;
  /** Zoom levels in from the whole-map view before this feature appears. */
  minZoom: number;
  /** For a journey: the day at each stop (null where a stop has no date). */
  pointDays: (number | null)[] | null;
  /** When the feature holds, as in-world days; null = no limit on that side. */
  validFromDay: number | null;
  validToDay: number | null;
  visibility: Visibility;
  updatedAt: string;
}

/** A named group of pins, paths and regions on one map that can be switched on and off. */
export interface MapLayer {
  id: string;
  mapId: string;
  name: string;
  visibleByDefault: boolean;
  sortOrder: number;
}

/** Where an entry shows up in the Atlas. */
export interface EntityMapLink {
  mapId: string;
  mapName: string;
  /** Null when the map itself shows this entry rather than a feature on it. */
  featureId: string | null;
  kind: FeatureKind | null;
}

export interface AtlasSearchResult {
  /** The map's ID, or the feature's ID. */
  id: string;
  mapId: string;
  mapName: string;
  featureId: string | null;
  kind: 'map' | FeatureKind;
  label: string;
}

// ---- Calendar, progressions and the timeline ------------------------------------------------

export interface Calendar {
  name: string;
  definition: CalendarDef;
  /** True until the world saves a calendar of its own. */
  isDefault: boolean;
  updatedAt: string | null;
  /** The world's "today" as a day number, which reminders count from; null if not set. */
  today: number | null;
}

/** Another way of counting the same days, kept beside the world's main calendar. */
export interface ExtraCalendar {
  id: string;
  name: string;
  definition: CalendarDef;
  updatedAt: string;
}

/** A change to an entry that takes effect at a scene (reading order) or an in-world day. */
export interface Progression {
  id: string;
  entityId: string;
  title: string;
  note: string;
  /** Exactly one of these is set, unless the scene it pointed at has been deleted. */
  sceneId: string | null;
  day: number | null;
  changes: ProgressionChanges;
  visibility: Visibility;
  createdAt: string;
  updatedAt: string;
}

/** An entry with at least one date. With only one date it is a single point in time. */
export interface TimelineEntity {
  id: string;
  /** The tags on the entry, for grouping the timeline by tag. */
  tagIds: string[];
  typeId: string;
  name: string;
  startDay: number | null;
  endDay: number | null;
}

export interface TimelineScene {
  id: string;
  title: string;
  day: number;
  chapterTitle: string | null;
  bookTitle: string | null;
}

/** Everything with a date, for the timeline. */
export interface TimelineData {
  entities: TimelineEntity[];
  scenes: TimelineScene[];
}

// ---- Galleries and quests ---------------------------------------------------------------------

export interface GalleryImage {
  id: string;
  /** The entry this image belongs to; null for the world's own gallery. */
  entityId: string | null;
  entityName: string | null;
  caption: string;
  visibility: Visibility;
  /** An appearance tagged to a scene or an in-world day (at most one is set). */
  sceneId: string | null;
  day: number | null;
  /** The entry's main picture. At most one image per entry. */
  isPortrait: boolean;
  width: number;
  height: number;
  bytes: number;
  createdAt: string;
}

// ---- Members and invites ----------------------------------------------------------------------

export interface Member {
  userId: string;
  name: string;
  email: string;
  role: Role;
  joinedAt: string;
}

export type InviteStatus = 'active' | 'expired' | 'used_up' | 'declined';

/** An invite link as the owner sees it. The secret is only ever shown when the link is made. */
export interface Invite {
  id: string;
  role: InviteRole;
  label: string;
  uses: number;
  /** Null = unlimited. */
  maxUses: number | null;
  /** Null = never. */
  expiresAt: string | null;
  status: InviteStatus;
  createdAt: string;
  /** Set for an invitation sent to an email address (one use, no link to hand out). */
  email: string | null;
}

export interface CreatedInvite extends Invite {
  /** The secret part of the link, `/join/<token>`. It cannot be read again. */
  token: string;
  /** The addresses the link was sent to (sending happens in the background). */
  emailedTo: string[];
}

/** What someone sees before deciding to join. Anyone holding the link may read it. */
export interface InvitePreview {
  worldName: string;
  role: InviteRole;
  invitedBy: string;
}

/** What deleting the account would do to the worlds it holds. */
export interface AccountDeletionPreview {
  /** Worlds with no other owner: deleted for good, for everyone in them. */
  deleted: string[];
  /** Worlds with another owner: kept, and that owner takes the world over. */
  kept: string[];
}

/** An invitation to a world, sent to the signed-in person's confirmed email address. */
export interface Invitation {
  id: string;
  worldName: string;
  invitedBy: string;
  role: InviteRole;
  expiresAt: string | null;
  createdAt: string;
}

export interface JoinResult {
  world: World;
  /** False when the person was already a member, which leaves their role alone. */
  joined: boolean;
}

/** An entry that another entry is linked to, with the link's label read from that entry's side. */
export interface EntryLink {
  label: string;
  other: { id: string; name: string; typeId: string };
}

export interface SessionSummary {
  id: string;
  name: string;
  summary: string;
  /** The session's number; null if it was cleared. */
  number: number | null;
  /** One of SESSION_STATUSES; anything else counts as "Planned". */
  status: string;
  /** When it was played in the real world, as written. */
  playedOn: string;
  visibility: Visibility;
  updatedAt: string;
  /** What is in the session: the characters, places and quests it features. */
  links: EntryLink[];
}

export interface QuestSummary {
  id: string;
  name: string;
  summary: string;
  /** One of QUEST_STATUSES; anything else (or nothing) counts as "Not started". */
  status: string;
  visibility: Visibility;
  updatedAt: string;
  /** What the quest is linked to: where it happens, who gave it, who it involves. */
  links: EntryLink[];
}

// ---- Dice, tables and the roll log --------------------------------------------------------------

export interface RollTableSummary {
  id: string;
  name: string;
  description: string;
  visibility: Visibility;
  rowCount: number;
  updatedAt: string;
}

export interface RollTable extends RollTableSummary {
  rows: { id: string; weight: number; text: string }[];
  createdAt: string;
}

/** One line of the roll log. `detail` is what was rolled, in full, for showing the dice. */
export type RollLogEntry = {
  id: string;
  /** Who is allowed to see it: the GM only, or the players too. */
  visibility: 'gm' | 'player';
  /** The expression rolled, or the table's name. */
  label: string;
  /** One line summing it up, such as `2d6+3 → [4, 2] +3 = 9`. */
  summary: string;
  rolledBy: { id: string; name: string } | null;
  createdAt: string;
} & ({ kind: 'dice'; detail: DiceResult } | { kind: 'table'; detail: TableRollResult });

// ---- The GM screen ------------------------------------------------------------------------------

export interface GmScreen {
  widgets: GmWidget[];
  /** The entries the pinned-entries widgets point to, still existing; trashed ones are left out. */
  entries: EntitySummary[];
}

// ---- The relationship graph and family trees ------------------------------------------------------

export interface GraphNode {
  id: string;
  name: string;
  typeId: string;
  /** How many of the links shown touch this entry. */
  degree: number;
}

export interface GraphEdge {
  id: string;
  sourceId: string;
  targetId: string;
  typeId: string;
  /** Read from the source: "parent of". The target sees `inverseLabel`: "child of". */
  label: string;
  inverseLabel: string;
  validFromDay: number | null;
  validToDay: number | null;
}

export interface GraphData {
  focusId: string | null;
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** True when more entries were connected than fit, so the picture is partial. */
  truncated: boolean;
}

export interface FamilyData {
  focusId: string;
  people: { id: string; name: string; typeId: string }[];
  parentOf: { parentId: string; childId: string }[];
  spouses: [string, string][];
  siblings: [string, string][];
}

// ---- The plot board -----------------------------------------------------------------------------

export interface PlotBoardSummary {
  id: string;
  name: string;
  templateKey: string;
  beatCount: number;
  threadCount: number;
  cardCount: number;
  updatedAt: string;
}

/**
 * A grid: the beats are its columns, the storylines its rows, and a card sits in one cell.
 * Beats and threads come in order; cards come in order within their cell.
 */
export interface PlotBoard {
  id: string;
  name: string;
  templateKey: string;
  beats: { id: string; title: string; description: string }[];
  threads: { id: string; name: string; color: string }[];
  cards: {
    id: string;
    beatId: string;
    threadId: string;
    title: string;
    text: string;
    sceneId: string | null;
    /** The linked scene's title and in-world time, so the timeline view can place the card. */
    scene: PlotCardScene | null;
    color: string | null;
  }[];
  updatedAt: string;
}

/** What a plot card knows about its scene. `day` is null when the scene has no in-world day. */
export interface PlotCardScene {
  title: string;
  day: number | null;
  /** The scene's free-text time note, such as "the morning after the storm". */
  dateNote: string;
}

// ---- The continuity checker ---------------------------------------------------------------------

export interface ContinuityReport {
  /** What is worth a look, warnings first. */
  findings: ContinuityFinding[];
  /** What the author said was intended. They can be brought back. */
  dismissed: ContinuityFinding[];
  /** Names for everything the findings mention. */
  entities: { id: string; name: string; typeId: string }[];
  scenes: { id: string; title: string }[];
  /** How each link reads, from its source: "spouse of". */
  linkLabels: Record<string, string>;
  /** How many of each there were to check, to say what was looked at. */
  checked: { entries: number; scenes: number; links: number };
}

/** One saved version of an entry or a scene, as listed in its history. */
export interface RevisionSummary {
  id: string;
  kind: RevisionKind;
  /** What the author called it; empty for automatic versions. */
  label: string;
  createdAt: string;
  /** Who made the edit this version holds; null if that person has left. */
  author: string | null;
  /** The entry's name or the scene's title at the time. */
  title: string;
  words: number;
}

/** What is kept of an entry in each version. Visibility is deliberately not part of it. */
export interface EntityRevisionContent {
  /** The entry's type then. Absent in versions kept before entries could move between types. */
  typeId?: string;
  name: string;
  aliases: string[];
  summary: string;
  fields: Record<string, unknown>;
  body: RichTextDoc | null;
  startDay: number | null;
  endDay: number | null;
}

export interface SceneRevisionContent {
  title: string;
  summary: string;
  body: RichTextDoc | null;
}

/** A chapter has no text of its own: its title and synopsis are what its version keeps. */
export interface ChapterRevisionContent {
  title: string;
  summary: string;
}

export interface RevisionDetail<Content> extends RevisionSummary {
  content: Content;
}

/** What a board's version keeps: the arrangement. Its name and whether it is shared are not versioned. */
export interface BoardRevisionContent {
  doc: BoardDoc;
}

/** A board's version laid out like the board, for a read-only look at the canvas as it was (GM side only). */
export interface BoardRevisionDetail extends RevisionSummary {
  board: Board;
}

/**
 * A version set against what is there now, for picking parts to bring back. `base` identifies the
 * current text it was made against and goes back with the pick.
 */
export interface RevisionComparison {
  base: string;
  /** The body, as unchanged runs and numbered changes (the numbers a pick refers to). */
  segments: DocSegment[];
  /** Titles, names, fields and dates that differ, one value each. */
  parts: PartChange[];
  /** False when the version is of another entry type, so its fields cannot come back. */
  sameType: boolean;
}

/** One entry in a chapter's timeline: a saved version of the chapter itself or of a scene in it. */
export interface ChapterHistoryEntry {
  /** The version's id. */
  id: string;
  kind: RevisionKind;
  label: string;
  createdAt: string;
  author: string | null;
  nodeId: string;
  nodeKind: 'chapter' | 'scene';
  /** What the scene or chapter is called now, and what it was called then. */
  nodeTitle: string;
  title: string;
  words: number;
}

/** A scene that differs from how it read at a point in the chapter's history. */
export interface ChapterSceneComparison {
  sceneId: string;
  /** The scene's title now. */
  title: string;
  /** The version of it in force at that point, and when that was made. */
  versionId: string;
  versionAt: string;
  comparison: RevisionComparison;
}

/** The chapter as it read at a point in time, against now. */
export interface ChapterComparison {
  at: string;
  /** The chapter's own title and summary then, when they differ. */
  chapter: { versionId: string; comparison: RevisionComparison } | null;
  /** Only the scenes that differ, in the order they are in now. */
  scenes: ChapterSceneComparison[];
  /** Scenes that read the same as now (or have never been changed). */
  unchanged: number;
  /** Scenes that did not exist yet at that point. A restore leaves them alone. */
  createdLater: { id: string; title: string }[];
}

/** What bringing back a chapter (or parts of it) did. */
export interface ChapterRestoreResult {
  restoredScenes: Scene[];
  chapterRestored: boolean;
  createdLater: { id: string; title: string }[];
}

export interface WritingSprint {
  id: string;
  minutes: number;
  words: number;
  createdAt: string;
}

/** Everything the writing goals page shows for one person in one world. */
export interface WritingStats {
  /** Today's date in the person's time zone, "YYYY-MM-DD". */
  today: string;
  timezone: string;
  goals: WritingGoals;
  /** Words written today (net of words cut). */
  todayWords: number;
  /** Words written in the last seven days, not counting days spent cutting. */
  weekWords: number;
  streaks: Streaks;
  /** Days with any recorded change, oldest first. */
  days: WritingDay[];
  /** Words in the manuscript now, across all scenes. */
  manuscriptWords: number;
  progress: ManuscriptProgress | null;
  sprints: WritingSprint[];
}

/** A letter, a map scrap or a picture the GM hands to the players, once they choose to reveal it. */
export interface Handout {
  id: string;
  title: string;
  body: string;
  visibility: Visibility;
  /** When it was first shown to anyone besides the GM; null while it is still hidden. */
  revealedAt: string | null;
  hasImage: boolean;
  imageWidth: number | null;
  imageHeight: number | null;
  /** Goes up when the picture changes, so browsers fetch the new one. */
  imageVersion: number;
  /**
   * What the handout is tied to, so it can be shown from there. A tie to something the viewer
   * cannot see (or that is in the trash) comes back null, so it reveals nothing.
   */
  entity: HandoutEntityTie | null;
  /** A manuscript scene; only the GM's view ever has one. */
  scene: HandoutSceneTie | null;
  pin: HandoutPinTie | null;
  createdAt: string;
  updatedAt: string;
}

export interface HandoutEntityTie {
  id: string;
  name: string;
  typeId: string;
}

export interface HandoutSceneTie {
  id: string;
  title: string;
}

/** A pin, label, path or region on a map. */
export interface HandoutPinTie {
  id: string;
  mapId: string;
  mapName: string;
  /** The pin's own name; empty when it has none. */
  label: string;
}

/** One thing to do in a world: write a scene, fix a map, decide a name. */
export interface Todo {
  id: string;
  title: string;
  notes: string;
  done: boolean;
  doneAt: string | null;
  /** The entry the task is about, if any; null once that entry is gone. */
  entity: { id: string; name: string; typeId: string } | null;
  /** The real-world day it is due, "YYYY-MM-DD", with no time or zone; null for none. */
  dueOn: string | null;
  priority: 'low' | 'normal' | 'high';
  /** Where the task sits in the manual order; made by the server, sorted as plain text. */
  sortKey: string;
  createdAt: string;
  updatedAt: string;
}

/** A reusable starting point for new entries of one type, made from an entry the writer liked. */
export interface EntryTemplate {
  id: string;
  typeId: string;
  name: string;
  summary: string;
  fields: Record<string, unknown>;
  body: RichTextDoc | null;
  visibility: Visibility;
  createdAt: string;
}

/** One person's saved combination of list filters for a type. */
export interface SavedFilter {
  id: string;
  name: string;
  typeId: string;
  tagId: string | null;
  visibility: Visibility | null;
  sort: EntitySort;
}

/** The passage a thread is about, found again by its words each time (see comment-anchor.ts). */
export interface CommentAnchor {
  /** The words, up to 500 characters. Empty when the viewer may not see them. */
  quote: string;
  /** A little text before and after the quote, to tell copies of it apart. */
  before: string;
  after: string;
  /** Where the quote began in the text when it was written. */
  offset: number;
}

/** A remark on an entry or a scene. A reply names the comment that starts its thread. */
export interface Comment {
  id: string;
  /** Null for a comment that starts a thread. */
  parentId: string | null;
  /** Exactly one of these is set. */
  entityId: string | null;
  nodeId: string | null;
  /** A board (M106). */
  boardId: string | null;
  /** On a board: the card or item the thread is pinned to; null for the board as a whole. */
  itemId: string | null;
  /** Null once that person has left. */
  author: { id: string; name: string } | null;
  body: string;
  /** The passage a thread is about; only on the comment that starts a thread. */
  anchor: CommentAnchor | null;
  /** Set on the comment that starts a thread once it is marked as dealt with. */
  resolvedAt: string | null;
  editedAt: string | null;
  createdAt: string;
}

export interface CommentThread {
  comment: Comment;
  replies: Comment[];
}

/** A thread as the world's comment inbox lists it, with what it is about. */
export interface InboxThread {
  comment: Comment;
  replyCount: number;
  subject: {
    kind: 'entity' | 'scene' | 'board';
    id: string;
    title: string;
    typeId: string | null;
  };
}

/** The result of checking a stretch of the manuscript for word habits. */
export interface WordCheckResult {
  /** What was checked: the whole manuscript (id null) or one part of it. */
  scope: { id: string | null; title: string; kind: NodeKind | null; scenes: number };
  check: WordCheck;
}

/** How two entries stand with each other, from −100 (open war) to +100 (sworn allies). */
export interface DiplomacyScore {
  id: string;
  a: { id: string; name: string; typeId: string };
  b: { id: string; name: string; typeId: string };
  score: number;
  notes: string;
  visibility: Visibility;
  createdAt: string;
  updatedAt: string;
}
