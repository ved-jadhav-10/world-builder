import { and, inArray, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { visibilitiesFor, type Audience } from '@atlas/shared';
import { entities, worlds } from '../db/schema';

type EntitiesTable = typeof entities;

/** How drizzle remembers a table's own name when it is aliased in a query. */
const ORIGINAL_NAME = Symbol.for('drizzle:OriginalName');

/**
 * Has the entry's reveal date (M100) come? True for an entry with no date, or whose date is on or
 * before the world's "today"; false while the world has no "today" set (the safe side). The
 * world's day is read by a subquery, so any query on entries can use this without loading the
 * world first. Pass the entries table as the query names it (an alias works too).
 */
export function entryRevealed(table: EntitiesTable = entities): SQL {
  return sql`(${table.revealDay} is null or coalesce(${table.revealDay} <= (select ${worlds.currentDay} from ${worlds} where ${worlds.id} = ${table.worldId}), false))`;
}

/** For the plain entries table: the same condition, ready to put in a query. */
export const entityRevealed: SQL = entryRevealed();

/** The entries table (or an alias of it) a `visibility` column belongs to; null for anything else. */
function entriesTableOf(column: PgColumn): EntitiesTable | null {
  const table = column.table as unknown as Record<symbol, unknown>;
  const isEntries = table[ORIGINAL_NAME] === 'entities' && column.name === 'visibility';
  return isEntries ? (column.table as unknown as EntitiesTable) : null;
}

/**
 * A condition limiting rows to what an audience can see, for a `visibility` column. The GM sees
 * everything, so there is nothing to add: `and()` ignores the undefined.
 *
 * For an entry's own visibility column (the entries table or an alias of it) the in-world reveal
 * date is part of the same decision: an entry waiting for a day the world's "today" has not
 * reached is hidden from every audience but the GM. Every page that already hides what players
 * may not see (lists, search, links, the graph, the timeline, maps, quests, handouts, the content
 * tree...) therefore hides it too, with nothing to patch page by page.
 */
export function visibleTo(column: PgColumn, audience: Audience): SQL | undefined {
  if (audience === 'gm') return undefined;
  const byVisibility = inArray(column, [...visibilitiesFor(audience)]);
  const entries = entriesTableOf(column);
  return entries ? and(byVisibility, entryRevealed(entries)) : byVisibility;
}
