import { readFile } from 'node:fs/promises';
import { and, asc, count, eq, isNull, sql } from 'drizzle-orm';
import type { z } from 'zod';
import {
  boardPostMessage,
  canSee,
  isRevealedByDay,
  entryMessage,
  handoutMessage,
  HANDOUT_IMAGE_NAME,
  maskDiscordWebhookUrl,
  MAX_WEBHOOKS_PER_WORLD,
  parseDiscordWebhookUrl,
  rollMessage,
  sessionReminderMessage,
  sessionScheduledMessage,
  testMessage,
  WEBHOOK_EVENTS,
  type DiscordFile,
  type DiscordMessage,
  type RollLogEntry,
  type WebhookEvent,
  type webhookCreateSchema,
  type WebhookTestResult,
  type webhookUpdateSchema,
  type WorldWebhook,
} from '@atlas/shared';
import { user } from '../../db/auth-schema';
import type { Db, DbOrTx } from '../../db/client';
import { env } from '../../env';
import {
  boardPosts,
  boardThreads,
  handouts,
  sessionPolls,
  worldWebhooks,
  worlds,
} from '../../db/schema';
import { badRequest, notFound } from '../../errors';
import { sendDiscord, type DiscordSendResult } from '../../lib/discord-sender';
import { openSecret, sealSecret } from '../../lib/secret-box';
import { getToday } from '../calendar/service';
import { getEntityRow } from '../entities/service';
import { getEntityTypeRow } from '../entity-types/service';
import { fullPath } from '../gallery/files';
import { plainBodyFor, threadWhere, visibleEntries } from '../party-board/service';
import { loadVariableValues } from '../variables/service';

/*
 * Posting to Discord. Settings are the GM's; what gets posted is always built as the player
 * audience sees it (the message builders in packages/shared discord.ts redact again on their own).
 * Delivery runs after the user's request has been answered and never fails it: what Discord
 * answered is kept on the webhook for the settings page.
 */

type Row = typeof worldWebhooks.$inferSelect;

const isEvent = (value: string): value is WebhookEvent =>
  (WEBHOOK_EVENTS as readonly string[]).includes(value);

function toWebhook(row: Row): WorldWebhook {
  const url = openSecret(row.urlCiphertext);
  return {
    id: row.id,
    label: row.label,
    // If the server's secret changed the address cannot be read; the GM must paste it again.
    maskedUrl: url ? maskDiscordWebhookUrl(url) : 'Unreadable: paste the address again',
    events: row.events.filter(isEvent),
    enabled: row.enabled,
    lastStatus: row.lastStatus,
    lastError: row.lastError,
    lastSentAt: row.lastSentAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

async function getRow(db: DbOrTx, worldId: string, id: string): Promise<Row> {
  const [row] = await db
    .select()
    .from(worldWebhooks)
    .where(and(eq(worldWebhooks.id, id), eq(worldWebhooks.worldId, worldId)));
  if (!row) throw notFound('Discord channel');
  return row;
}

/** A pasted address, checked and sealed for storage; refused with a plain explanation. */
function sealUrl(raw: string): string {
  const parsed = parseDiscordWebhookUrl(raw);
  if (!parsed.ok) throw badRequest(parsed.error);
  return sealSecret(parsed.url);
}

// ---- Settings ----------------------------------------------------------------------------------

export async function listWebhooks(db: DbOrTx, worldId: string): Promise<WorldWebhook[]> {
  const rows = await db
    .select()
    .from(worldWebhooks)
    .where(eq(worldWebhooks.worldId, worldId))
    .orderBy(asc(worldWebhooks.createdAt), asc(worldWebhooks.id));
  return rows.map(toWebhook);
}

export async function createWebhook(
  db: DbOrTx,
  worldId: string,
  userId: string,
  input: z.output<typeof webhookCreateSchema>,
): Promise<WorldWebhook> {
  const urlCiphertext = sealUrl(input.url);
  const [existing] = await db
    .select({ n: count() })
    .from(worldWebhooks)
    .where(eq(worldWebhooks.worldId, worldId));
  if ((existing?.n ?? 0) >= MAX_WEBHOOKS_PER_WORLD) {
    throw badRequest(`A world can post to at most ${MAX_WEBHOOKS_PER_WORLD} Discord channels.`);
  }
  const [row] = await db
    .insert(worldWebhooks)
    .values({
      worldId,
      label: input.label,
      urlCiphertext,
      events: input.events,
      enabled: input.enabled,
      createdBy: userId,
    })
    .returning();
  return toWebhook(row!);
}

export async function updateWebhook(
  db: DbOrTx,
  worldId: string,
  id: string,
  input: z.output<typeof webhookUpdateSchema>,
): Promise<WorldWebhook> {
  const existing = await getRow(db, worldId, id);
  const set: Partial<typeof worldWebhooks.$inferInsert> = {};
  if (input.label !== undefined) set.label = input.label;
  if (input.events !== undefined) set.events = input.events;
  if (input.enabled !== undefined) set.enabled = input.enabled;
  if (input.url !== undefined) {
    set.urlCiphertext = sealUrl(input.url);
    // A new address has not failed yet.
    set.lastStatus = null;
    set.lastError = null;
    set.lastSentAt = null;
  }
  if (Object.keys(set).length === 0) return toWebhook(existing);
  const [row] = await db.update(worldWebhooks).set(set).where(eq(worldWebhooks.id, id)).returning();
  return toWebhook(row!);
}

export async function deleteWebhook(db: DbOrTx, worldId: string, id: string): Promise<void> {
  const existing = await getRow(db, worldId, id);
  await db.delete(worldWebhooks).where(eq(worldWebhooks.id, existing.id));
  recentPosts.delete(existing.id);
}

// ---- Delivery ----------------------------------------------------------------------------------

/** Stays well under Discord's own limits: this many posts a minute to one webhook. */
export const POSTS_PER_MINUTE = 20;
const recentPosts = new Map<string, number[]>();

function allowPost(id: string, now = Date.now()): boolean {
  const recent = (recentPosts.get(id) ?? []).filter((at) => now - at < 60_000);
  if (recent.length >= POSTS_PER_MINUTE) {
    recentPosts.set(id, recent);
    return false;
  }
  recent.push(now);
  recentPosts.set(id, recent);
  return true;
}

/** Sends to one webhook and keeps what came of it; never throws. */
async function deliver(
  db: DbOrTx,
  hook: Row,
  message: DiscordMessage,
  file?: DiscordFile,
): Promise<DiscordSendResult> {
  let result: DiscordSendResult;
  if (!allowPost(hook.id)) {
    result = {
      ok: false,
      status: null,
      error: `Skipped: more than ${POSTS_PER_MINUTE} posts in a minute.`,
    };
  } else {
    const url = openSecret(hook.urlCiphertext);
    result = url
      ? await sendDiscord({ url, message, ...(file ? { file } : {}) })
      : {
          ok: false,
          status: null,
          error: 'The saved address can no longer be read. Paste it again.',
        };
  }
  try {
    await db
      .update(worldWebhooks)
      .set({
        lastStatus: result.status,
        lastError: result.error,
        lastSentAt: new Date(),
      })
      .where(eq(worldWebhooks.id, hook.id));
  } catch (error) {
    // The webhook may have been deleted while the message was on its way.
    console.error('[discord] Could not record a delivery:', error);
  }
  return result;
}

export async function testWebhook(
  db: DbOrTx,
  worldId: string,
  id: string,
): Promise<WebhookTestResult> {
  const hook = await getRow(db, worldId, id);
  const worldName = await worldNameOf(db, worldId);
  const result = await deliver(db, hook, testMessage(worldName));
  return { ok: result.ok, status: result.status, error: result.error };
}

async function worldNameOf(db: DbOrTx, worldId: string): Promise<string> {
  const [world] = await db
    .select({ name: worlds.name })
    .from(worlds)
    .where(and(eq(worlds.id, worldId), isNull(worlds.deletedAt)));
  return world?.name ?? 'your world';
}

/** The enabled webhooks of a world that want this kind of post. */
async function hooksFor(db: DbOrTx, worldId: string, event: WebhookEvent): Promise<Row[]> {
  return db
    .select()
    .from(worldWebhooks)
    .where(
      and(
        eq(worldWebhooks.worldId, worldId),
        eq(worldWebhooks.enabled, true),
        sql`${event} = ANY(${worldWebhooks.events})`,
      ),
    );
}

export async function countHooks(db: DbOrTx, worldId: string, event: WebhookEvent) {
  return (await hooksFor(db, worldId, event)).length;
}

interface Prepared {
  message: DiscordMessage;
  file?: DiscordFile;
}

const pending = new Set<Promise<void>>();

/** Resolves once every post started so far has been sent or has failed. For tests. */
export async function flushDiscordPosts(): Promise<void> {
  while (pending.size > 0) await Promise.all([...pending]);
}

/**
 * Posts in the background to every enabled webhook of the world that asked for `event`. `build`
 * runs only when there is somewhere to post, and returns null to post nothing. Nothing here can
 * fail the caller: the request has already been answered, and an error ends up on the webhook.
 */
export function postToDiscord(
  db: Db,
  worldId: string,
  event: WebhookEvent,
  build: (worldName: string) => Promise<Prepared | null>,
): void {
  const task: Promise<void> = (async () => {
    const hooks = await hooksFor(db, worldId, event);
    if (hooks.length === 0) return;
    const prepared = await build(await worldNameOf(db, worldId));
    if (!prepared) return;
    await Promise.all(hooks.map((hook) => deliver(db, hook, prepared.message, prepared.file)));
  })()
    .catch((error: unknown) => {
      console.error(`[discord] Could not post "${event}":`, error);
    })
    .finally(() => {
      pending.delete(task);
    });
  pending.add(task);
}

// ---- What gets posted --------------------------------------------------------------------------

/** Pictures bigger than this are left off; Discord would refuse the whole message. */
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

/**
 * A handout the GM has just shown. Only a handout players can see is posted (one shown to
 * readers alone is not for a table's channel), and its text is sent as saved.
 */
export function postHandoutShown(db: Db, worldId: string, handoutId: string): void {
  postToDiscord(db, worldId, 'handout_shown', async (worldName) => {
    const [handout] = await db
      .select()
      .from(handouts)
      .where(and(eq(handouts.id, handoutId), eq(handouts.worldId, worldId)));
    if (!handout || !canSee('player', handout.visibility)) return null;
    let file: DiscordFile | undefined;
    if (handout.imageWidth !== null) {
      try {
        const data = await readFile(fullPath(worldId, handout.id));
        if (data.length <= MAX_ATTACHMENT_BYTES) {
          file = { name: HANDOUT_IMAGE_NAME, contentType: 'image/webp', data };
        }
      } catch {
        // The picture is missing from storage: the words are still worth posting.
      }
    }
    return {
      message: handoutMessage({
        worldName,
        title: handout.title,
        body: handout.body,
        hasImage: Boolean(file),
      }),
      ...(file ? { file } : {}),
    };
  });
}

/** A roll the GM shared with the table. A roll kept to the GM is never posted. */
export function postRollShared(db: Db, worldId: string, roll: RollLogEntry): void {
  if (roll.visibility !== 'player') return;
  postToDiscord(db, worldId, 'roll_shared', async () => ({
    message: rollMessage({
      who: roll.rolledBy?.name ?? null,
      kind: roll.kind,
      label: roll.label,
      summary: roll.summary,
    }),
  }));
}

/**
 * The GM posts an entry, such as a session recap. Refused unless players can see the entry or
 * some channel wants entries. Returns how many channels it was queued for.
 */
export async function postEntryToDiscord(
  db: Db,
  worldId: string,
  entityId: string,
): Promise<number> {
  const row = await getEntityRow(db, worldId, entityId);
  if (!canSee('player', row.visibility)) {
    throw badRequest('Only entries your players can see can be posted. Share this one first.');
  }
  if (!isRevealedByDay(row.revealDay, await getToday(db, worldId))) {
    throw badRequest('This entry waits for an in-world date your players have not reached yet.');
  }
  const queued = await countHooks(db, worldId, 'entry_posted');
  if (queued === 0) {
    throw badRequest('No Discord channel is set up for posted entries. Add one in world settings.');
  }
  postToDiscord(db, worldId, 'entry_posted', async (worldName) => {
    // Read again, so that what is posted is the entry as it is when the message is built.
    const fresh = await getEntityRow(db, worldId, entityId).catch(() => null);
    if (!fresh || !canSee('player', fresh.visibility)) return null;
    const today = await getToday(db, worldId);
    if (!isRevealedByDay(fresh.revealDay, today)) return null;
    const type = await getEntityTypeRow(db, worldId, fresh.typeId);
    return {
      message: entryMessage({
        worldName,
        typeName: type.name,
        name: fresh.name,
        summary: fresh.summary,
        body: fresh.body,
        variables: await loadVariableValues(db, worldId),
        today,
        revealedFields: fresh.revealedFields,
        fields: fresh.fields,
        fieldSchema: type.fieldSchema,
      }),
    };
  });
  return queued;
}

/**
 * A new thread or reply on the party board, told to the channels that asked for it. The thread
 * is read again when the message is built and must be open to everyone: a GMs-only thread, a
 * removed thread or a removed post is never posted. What is quoted is the post as a player reads
 * it (an entry link is named only if players can open that entry, otherwise it is just "an
 * entry"), so nothing hidden leaves the app. Posts are plain text, so there are no secret
 * blocks to strip.
 */
export function postBoardPost(
  db: Db,
  worldId: string,
  threadId: string,
  postId: string,
  isNewThread: boolean,
): void {
  postToDiscord(db, worldId, 'board_posted', async (worldName) => {
    const [row] = await db
      .select({ post: boardPosts, thread: boardThreads, authorName: user.name, slug: worlds.slug })
      .from(boardPosts)
      .innerJoin(boardThreads, eq(boardThreads.id, boardPosts.threadId))
      .innerJoin(worlds, eq(worlds.id, boardPosts.worldId))
      .leftJoin(user, eq(user.id, boardPosts.authorId))
      .where(
        and(
          eq(boardPosts.id, postId),
          eq(boardPosts.threadId, threadId),
          eq(boardPosts.worldId, worldId),
          isNull(boardPosts.deletedAt),
          // The players' reading rule: open threads only (the public has no board, GM-only is out).
          threadWhere(worldId, 'player'),
        ),
      );
    if (!row) return null;
    const character = row.post.asCharacterId
      ? (await visibleEntries(db, worldId, 'player', [row.post.asCharacterId])).get(
          row.post.asCharacterId,
        )
      : undefined;
    return {
      message: boardPostMessage({
        worldName,
        threadTitle: row.thread.title,
        isNewThread,
        authorName: row.authorName,
        characterName: character?.name ?? null,
        excerpt: await plainBodyFor(db, worldId, row.post.body, 'player', 'an entry'),
        url: `${env.WEB_ORIGIN}/w/${row.slug}/board/${row.thread.id}?post=${row.post.id}`,
      }),
    };
  });
}

/**
 * A session the GM has just confirmed. The message is built from the poll's public name and its
 * time alone: the row is read again with only those columns, so neither the poll's note nor the
 * linked session entry can reach the channel.
 */
export function postSessionScheduled(db: Db, worldId: string, pollId: string): void {
  postSessionEvent(db, worldId, pollId, 'session_scheduled');
}

/** The reminder for a session about 24 hours away; built the same way. */
export function postSessionReminder(db: Db, worldId: string, pollId: string): void {
  postSessionEvent(db, worldId, pollId, 'session_reminder');
}

function postSessionEvent(
  db: Db,
  worldId: string,
  pollId: string,
  event: 'session_scheduled' | 'session_reminder',
): void {
  postToDiscord(db, worldId, event, async (worldName) => {
    const [poll] = await db
      .select({
        label: sessionPolls.label,
        status: sessionPolls.status,
        startsAt: sessionPolls.startsAt,
      })
      .from(sessionPolls)
      .where(and(eq(sessionPolls.id, pollId), eq(sessionPolls.worldId, worldId)));
    // Something cancelled or moved since is not announced.
    if (!poll || poll.status !== 'scheduled' || !poll.startsAt) return null;
    const input = { worldName, label: poll.label, startsAt: poll.startsAt };
    return {
      message:
        event === 'session_scheduled'
          ? sessionScheduledMessage(input)
          : sessionReminderMessage(input),
    };
  });
}
