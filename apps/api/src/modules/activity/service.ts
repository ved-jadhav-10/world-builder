import { sql, type SQL } from 'drizzle-orm';
import {
  decodeActivityCursor,
  encodeActivityCursor,
  shapeActivityList,
  visibilitiesFor,
  type ActivityKind,
  type ActivityPage,
  type ActivitySubjectKind,
  type ActivityViewer,
  type RawActivity,
  type Visibility,
} from '@atlas/shared';
import { user } from '../../db/auth-schema';
import type { DbOrTx } from '../../db/client';
import {
  boards,
  boardThreads,
  comments,
  entities,
  entityTypes,
  handouts,
  manuscriptNodes,
  maps,
  revisions,
  worldMemberEvents,
} from '../../db/schema';
import { badRequest } from '../../errors';
import { entityRevealed } from '../../lib/visibility';

/*
 * The feed is a union of what is already recorded, newest first. Each source is one SELECT with
 * the same columns; `audience` decides which sources are asked at all and, within a source, which
 * rows, so that a page is full and the cursor honest. `shapeActivityList` (shared, tested without
 * a database) then applies the audience rules a second time and words each item, so a mistake in
 * one place cannot leak on its own.
 *
 * Left out because nothing reliable records them: who trashed an entry, an entry coming back from
 * the trash, visibility changes, and edits to maps, boards and chapters. An entry's edits come
 * from its version history, which folds saves 10 minutes apart into one version, so a long
 * writing session is one item, dated when it began. The automatic copy kept before an entry's
 * first edit has no author and is not counted as an edit.
 *
 * Cost: the sources are read by world with no index on their dates, so a very large world pays
 * for a scan of its entries, versions and comments on every page. Each source is cut to a page
 * before the union, which keeps the sorting small. If that ever bites, the fix is an index on
 * (world_id, created_at) for revisions and comments.
 */

const ROW_VISIBILITIES = (audience: ActivityViewer['audience']): SQL =>
  sql.join(
    visibilitiesFor(audience).map((v) => sql`${v}`),
    sql`, `,
  );

/** One source. Every branch yields exactly these columns, in this order. */
interface Branch {
  id: SQL;
  kind: ActivityKind;
  at: SQL;
  actorId: SQL;
  actorName: SQL;
  subjectKind: ActivitySubjectKind;
  subjectId: SQL;
  subjectName: SQL;
  typeKey: SQL;
  visibility: SQL;
  trashed: SQL;
  detail: SQL;
  role: SQL;
  from: SQL;
  where: SQL;
}

const NULL_TEXT = sql`null::text`;
const FALSE = sql`false`;

function select(b: Branch): SQL {
  return sql`select ${b.id} as id, ${b.kind}::text as kind, ${b.at} as at,
    ${b.actorId} as actor_id, ${b.actorName} as actor_name,
    ${b.subjectKind}::text as subject_kind, ${b.subjectId} as subject_id,
    ${b.subjectName} as subject_name, ${b.typeKey} as type_key,
    ${b.visibility} as visibility, ${b.trashed} as trashed,
    ${b.detail} as detail, ${b.role} as role
    from ${b.from} where ${b.where}`;
}

const idOf = (kind: ActivityKind, column: unknown): SQL =>
  sql`${kind + ':'}::text || ${column}::text`;

/** Versions that are somebody's edit: not the unsigned copy kept before a first edit. */
const isEdit = sql`((${revisions.kind} = 'auto' and ${revisions.createdBy} is not null)
  or (${revisions.kind} = 'restore' and ${revisions.label} = 'Restored an older version'))`;

/** The sources a viewer may be told about, as SELECTs. */
function branches(worldId: string, viewer: ActivityViewer): Branch[] {
  const { audience } = viewer;
  const gm = audience === 'gm';
  const out: Branch[] = [];

  const entityRows = (extra?: SQL): SQL => {
    const parts: SQL[] = [
      sql`${entities.worldId} = ${worldId}`,
      sql`${entities.deletedAt} is null`,
    ];
    if (!gm) {
      parts.push(sql`${entities.visibility}::text in (${ROW_VISIBILITIES(audience)})`);
      // An entry waiting for an in-world date the world's today has not reached is not in the feed.
      parts.push(entityRevealed);
    }
    if (extra) parts.push(extra);
    return sql.join(parts, sql` and `);
  };
  const entityFrom = sql`${entities} join ${entityTypes} on ${entityTypes.id} = ${entities.typeId}`;
  const entitySubject = {
    subjectKind: 'entity' as const,
    subjectId: sql`${entities.id}::text`,
    subjectName: sql`${entities.name}`,
    typeKey: sql`${entityTypes.key}`,
    visibility: sql`${entities.visibility}::text`,
    trashed: sql`(${entities.deletedAt} is not null)`,
    detail: NULL_TEXT,
    role: NULL_TEXT,
  };

  // Entries being created: named for the GM, nameless for everyone else (shaped later).
  out.push({
    ...entitySubject,
    id: idOf('entry_created', entities.id),
    kind: 'entry_created',
    at: sql`${entities.createdAt}`,
    actorId: sql`${entities.createdBy}`,
    actorName: sql`${user.name}`,
    from: sql`${entityFrom} left join ${user} on ${user.id} = ${entities.createdBy}`,
    where: entityRows(),
  });

  if (gm) {
    // Edits, by name, from the version history.
    out.push({
      ...entitySubject,
      id: idOf('entry_edited', revisions.id),
      kind: 'entry_edited',
      at: sql`${revisions.createdAt}`,
      actorId: sql`${revisions.createdBy}`,
      actorName: sql`${user.name}`,
      from: sql`${revisions} join ${entities} on ${entities.id} = ${revisions.entityId}
        join ${entityTypes} on ${entityTypes.id} = ${entities.typeId}
        left join ${user} on ${user.id} = ${revisions.createdBy}`,
      where: sql`${revisions.worldId} = ${worldId} and ${entities.deletedAt} is null and ${isEdit}`,
    });
    // Entries now in the trash. Who trashed them is not recorded.
    out.push({
      ...entitySubject,
      id: idOf('entry_trashed', entities.id),
      kind: 'entry_trashed',
      at: sql`${entities.deletedAt}`,
      actorId: NULL_TEXT,
      actorName: NULL_TEXT,
      from: entityFrom,
      where: sql`${entities.worldId} = ${worldId} and ${entities.deletedAt} is not null`,
    });
    out.push({
      id: idOf('scene_created', manuscriptNodes.id),
      kind: 'scene_created',
      at: sql`${manuscriptNodes.createdAt}`,
      actorId: NULL_TEXT,
      actorName: NULL_TEXT,
      subjectKind: 'scene',
      subjectId: sql`${manuscriptNodes.id}::text`,
      subjectName: sql`${manuscriptNodes.title}`,
      typeKey: NULL_TEXT,
      visibility: NULL_TEXT,
      trashed: FALSE,
      detail: NULL_TEXT,
      role: NULL_TEXT,
      from: sql`${manuscriptNodes}`,
      where: sql`${manuscriptNodes.worldId} = ${worldId} and ${manuscriptNodes.kind} = 'scene'`,
    });
    out.push({
      id: idOf('scene_edited', revisions.id),
      kind: 'scene_edited',
      at: sql`${revisions.createdAt}`,
      actorId: sql`${revisions.createdBy}`,
      actorName: sql`${user.name}`,
      subjectKind: 'scene',
      subjectId: sql`${manuscriptNodes.id}::text`,
      subjectName: sql`${manuscriptNodes.title}`,
      typeKey: NULL_TEXT,
      visibility: NULL_TEXT,
      trashed: FALSE,
      detail: NULL_TEXT,
      role: NULL_TEXT,
      from: sql`${revisions} join ${manuscriptNodes} on ${manuscriptNodes.id} = ${revisions.nodeId}
        left join ${user} on ${user.id} = ${revisions.createdBy}`,
      where: sql`${revisions.worldId} = ${worldId} and ${manuscriptNodes.kind} = 'scene' and ${isEdit}`,
    });
    out.push({
      id: idOf('map_created', maps.id),
      kind: 'map_created',
      at: sql`${maps.createdAt}`,
      actorId: NULL_TEXT,
      actorName: NULL_TEXT,
      subjectKind: 'map',
      subjectId: sql`${maps.id}::text`,
      subjectName: sql`${maps.name}`,
      typeKey: NULL_TEXT,
      visibility: sql`${maps.visibility}::text`,
      trashed: FALSE,
      detail: NULL_TEXT,
      role: NULL_TEXT,
      from: sql`${maps}`,
      where: sql`${maps.worldId} = ${worldId}`,
    });
    out.push({
      id: idOf('board_created', boards.id),
      kind: 'board_created',
      at: sql`${boards.createdAt}`,
      actorId: sql`${boards.createdBy}`,
      actorName: sql`${user.name}`,
      subjectKind: 'board',
      subjectId: sql`${boards.id}::text`,
      subjectName: sql`${boards.name}`,
      typeKey: NULL_TEXT,
      visibility: NULL_TEXT,
      trashed: FALSE,
      detail: NULL_TEXT,
      role: NULL_TEXT,
      from: sql`${boards} left join ${user} on ${user.id} = ${boards.createdBy}`,
      where: sql`${boards.worldId} = ${worldId}`,
    });
  } else {
    // What players and readers are told: "updated", with no names. This reads the entry's own
    // last-changed time, not its history, which is the GM's alone.
    out.push({
      ...entitySubject,
      id: idOf('entry_updated', entities.id),
      kind: 'entry_updated',
      at: sql`${entities.updatedAt}`,
      actorId: NULL_TEXT,
      actorName: NULL_TEXT,
      from: entityFrom,
      where: entityRows(sql`${entities.updatedAt} > ${entities.createdAt} + interval '1 second'`),
    });
  }

  // Comments: the team's own, and only on what that audience can see (scenes are the GM's).
  if (viewer.canComment) {
    const onEntry = gm
      ? sql`(${comments.entityId} is null or ${entities.deletedAt} is null) and ${comments.boardId} is null`
      : sql`${comments.entityId} is not null and ${entities.deletedAt} is null
          and ${entities.visibility}::text in (${ROW_VISIBILITIES(audience)})
          and ${entityRevealed}`;
    out.push({
      id: idOf('comment_added', comments.id),
      kind: 'comment_added',
      at: sql`${comments.createdAt}`,
      actorId: sql`${comments.authorId}`,
      actorName: sql`${user.name}`,
      subjectKind: 'entity', // Corrected below for a comment on a scene.
      subjectId: sql`coalesce(${comments.entityId}, ${comments.nodeId})::text`,
      subjectName: sql`coalesce(${entities.name}, ${manuscriptNodes.title})`,
      typeKey: sql`${entityTypes.key}`,
      visibility: sql`${entities.visibility}::text`,
      trashed: sql`(${entities.deletedAt} is not null)`,
      detail: sql`case when ${comments.parentId} is null then 'comment' else 'reply' end`,
      role: NULL_TEXT,
      from: sql`${comments}
        left join ${entities} on ${entities.id} = ${comments.entityId}
        left join ${entityTypes} on ${entityTypes.id} = ${entities.typeId}
        left join ${manuscriptNodes} on ${manuscriptNodes.id} = ${comments.nodeId}
        left join ${user} on ${user.id} = ${comments.authorId}`,
      where: sql`${comments.worldId} = ${worldId} and ${onEntry}`,
    });
  }

  // Handouts, once shown: to the GM always, to others when their audience can open it now.
  out.push({
    id: idOf('handout_shown', handouts.id),
    kind: 'handout_shown',
    at: sql`${handouts.revealedAt}`,
    // Who showed it, for the GM only (shaping drops it for everyone else). Null on old rows.
    actorId: sql`${handouts.revealedBy}`,
    actorName: sql`${user.name}`,
    subjectKind: 'handout',
    subjectId: sql`${handouts.id}::text`,
    subjectName: sql`${handouts.title}`,
    typeKey: NULL_TEXT,
    visibility: sql`${handouts.visibility}::text`,
    trashed: FALSE,
    detail: NULL_TEXT,
    role: NULL_TEXT,
    from: sql`${handouts} left join ${user} on ${user.id} = ${handouts.revealedBy}`,
    where: gm
      ? sql`${handouts.worldId} = ${worldId} and ${handouts.revealedAt} is not null`
      : sql`${handouts.worldId} = ${worldId} and ${handouts.revealedAt} is not null
          and ${handouts.visibility}::text in (${ROW_VISIBILITIES(audience)})`,
  });

  // New threads on the party board, for every member; never a GM-only one (not even for the GM,
  // whose feed is about the world, not their own prep chatter). Shaping checks this again.
  if (audience !== 'public') {
    out.push({
      id: idOf('board_thread_started', boardThreads.id),
      kind: 'board_thread_started',
      at: sql`${boardThreads.createdAt}`,
      actorId: sql`${boardThreads.authorId}`,
      actorName: sql`${user.name}`,
      subjectKind: 'thread',
      subjectId: sql`${boardThreads.id}::text`,
      subjectName: sql`${boardThreads.title}`,
      typeKey: NULL_TEXT,
      visibility: NULL_TEXT,
      trashed: FALSE,
      detail: sql`case when ${boardThreads.gmOnly} then 'gm_only' else null end`,
      role: NULL_TEXT,
      from: sql`${boardThreads} left join ${user} on ${user.id} = ${boardThreads.authorId}`,
      where: sql`${boardThreads.worldId} = ${worldId} and ${boardThreads.deletedAt} is null
        and ${boardThreads.gmOnly} = false`,
    });
  }

  // The member trail: all of it for the GM, only "joined" for players and readers.
  if (gm || audience === 'player' || audience === 'reader') {
    out.push({
      // One source with several kinds; the kind column is rebuilt from the row below.
      id: sql`'member_' || ${worldMemberEvents.kind} || ':' || ${worldMemberEvents.id}::text`,
      kind: 'member_joined',
      at: sql`${worldMemberEvents.createdAt}`,
      actorId: NULL_TEXT,
      actorName: sql`${worldMemberEvents.actorName}`,
      subjectKind: 'member',
      subjectId: sql`${worldMemberEvents.id}::text`,
      subjectName: sql`${worldMemberEvents.userName}`,
      typeKey: NULL_TEXT,
      visibility: NULL_TEXT,
      trashed: FALSE,
      detail: sql`${worldMemberEvents.detail}`,
      role: sql`${worldMemberEvents.role}`,
      from: sql`${worldMemberEvents}`,
      where: gm
        ? sql`${worldMemberEvents.worldId} = ${worldId}`
        : sql`${worldMemberEvents.worldId} = ${worldId} and ${worldMemberEvents.kind} = 'joined'`,
    });
  }
  return out;
}

/** Microsecond text of a time, to put in a cursor (JavaScript dates would round it). */
const AT_KEY = (at: SQL) => sql`to_char(${at} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

type Row = {
  id: string;
  kind: string;
  at: Date | string;
  at_key: string;
  actor_id: string | null;
  actor_name: string | null;
  subject_kind: ActivitySubjectKind;
  subject_id: string;
  subject_name: string;
  type_key: string | null;
  visibility: Visibility | null;
  trashed: boolean;
  detail: string | null;
  role: string | null;
};

export async function listActivity(
  db: DbOrTx,
  worldId: string,
  viewer: ActivityViewer,
  query: { before?: string; limit: number },
): Promise<ActivityPage> {
  const cursor = query.before ? decodeActivityCursor(query.before) : null;
  if (query.before && !cursor) throw badRequest('That page marker is not valid');
  const { limit } = query;

  // Each source is cut to one page past the cursor before the union, so a big world sorts only
  // a few hundred rows however much history it holds.
  const after = cursor
    ? sql`where (b.at < ${cursor.at}::timestamptz
        or (b.at = ${cursor.at}::timestamptz and b.id collate "C" < ${cursor.id}::text collate "C"))`
    : sql``;
  const parts = branches(worldId, viewer).map(
    (branch) => sql`(select * from (${select(branch)}) b ${after}
      order by b.at desc, b.id collate "C" desc limit ${limit + 1})`,
  );
  const union = sql.join(parts, sql` union all `);

  const rows = (await db.execute(sql`
    select page.*, ${AT_KEY(sql`page.at`)} as at_key
    from (${union}) page
    order by page.at desc, page.id collate "C" desc
    limit ${limit + 1}
  `)) as unknown as Row[];

  const more = rows.length > limit;
  const pageRows = rows.slice(0, limit);
  const last = pageRows[pageRows.length - 1];

  const raws: RawActivity[] = pageRows.map((row) => ({
    id: row.id,
    // A member event's kind comes from its id ("member_joined:…"), which the trail's own kind made.
    kind: row.id.slice(0, row.id.indexOf(':')) as ActivityKind,
    at: new Date(row.at).toISOString(),
    actorId: row.actor_id,
    actorName: row.actor_name,
    // A comment on a scene is a comment whose entry is missing.
    subjectKind:
      row.kind === 'comment_added' && row.visibility === null ? 'scene' : row.subject_kind,
    subjectId: row.subject_id,
    subjectName: row.subject_name,
    subjectTypeKey: row.type_key,
    subjectVisibility: row.visibility,
    subjectTrashed: row.trashed,
    detail: row.detail,
    role: row.role,
  }));

  return {
    items: shapeActivityList(raws, viewer),
    nextCursor: more && last ? encodeActivityCursor(last.at_key, last.id) : null,
  };
}
