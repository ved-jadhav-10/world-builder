import { createHash, randomBytes } from 'node:crypto';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from 'drizzle-orm';
import type { z } from 'zod';
import {
  buildIcs,
  endOfSession,
  hasRole,
  isValidTimeZone,
  MAX_ACTIVE_POLLS,
  POLL_ANSWERS,
  SESSION_TYPE_KEY,
  tallyAnswers,
  type Audience,
  type IcsEvent,
  type PollAnswer,
  type PollOption,
  type Role,
  type ScheduledSession,
  type ScheduleFeedCreated,
  type ScheduleFeedState,
  type ScheduleOverview,
  type scheduleReminderSchema,
  type SessionPoll,
  type sessionPollAnswersSchema,
  type sessionPollCreateSchema,
  type sessionPollUpdateSchema,
} from '@atlas/shared';
import { user } from '../../db/auth-schema';
import type { Db, DbOrTx } from '../../db/client';
import {
  entities,
  entityTypes,
  sessionCalendarFeeds,
  sessionPollAnswers,
  sessionPollOptions,
  sessionPolls,
  sessionReminderOptins,
  worldMembers,
  worlds,
} from '../../db/schema';
import { env } from '../../env';
import { badRequest, forbidden, notFound } from '../../errors';
import { publishWorldEvent } from '../../lib/world-events';
import { createSession } from '../sessions/service';
import { postSessionScheduled } from '../webhooks/service';

/*
 * Session scheduling (M104). Who may do what:
 *
 * - The owner and co-GMs propose times, close, reopen, confirm and cancel. Never from a preview.
 * - The owner, co-GMs and players answer (yes, maybe or no, with a short comment) while a poll is
 *   open, and everyone taking part sees everyone's answers. Commenters and readers take no part:
 *   they see no poll and no answers, only a confirmed session's name and time.
 * - Everyone in the world may read the confirmed sessions, ask for a calendar file of one, and
 *   choose an emailed reminder.
 *
 * What leaves the GM's hands (a card, a calendar file or feed, Discord, an email) is built from
 * the session's public name (`label`) and its time and nothing else: not the poll's note, not
 * the linked session entry (which may be GM-only), not who answered what. A calendar feed is
 * private to one person through a secret address whose hash is all that is kept.
 */

export interface Viewer {
  userId: string;
  role: Role;
  audience: Audience;
  previewing: boolean;
}

/** The roles that take part in a poll. */
const PARTICIPANT_ROLES: readonly Role[] = ['owner', 'editor', 'player'];
export const takesPart = (role: Role) => PARTICIPANT_ROLES.includes(role);

/** Whether this view shows polls and answers: the GMs' and the players'. */
const seesPolls = (viewer: Viewer) => viewer.audience === 'gm' || viewer.audience === 'player';

const DAY_MS = 86_400_000;
/** How far ahead a time may be proposed. */
const MAX_AHEAD_MS = 2 * 365 * DAY_MS;

type PollRow = typeof sessionPolls.$inferSelect;

const toScheduled = (row: PollRow): ScheduledSession => ({
  id: row.id,
  label: row.label,
  startsAt: row.startsAt!.toISOString(),
  endsAt: row.endsAt!.toISOString(),
});

/** Tells open pages to ask again: a poll is for GMs and players, a confirmed time for everyone. */
function announce(worldId: string, scope: 'player' | 'public') {
  publishWorldEvent(worldId, 'schedule', { scope });
}

async function getPollRow(db: DbOrTx, worldId: string, pollId: string): Promise<PollRow> {
  const [row] = await db
    .select()
    .from(sessionPolls)
    .where(and(eq(sessionPolls.id, pollId), eq(sessionPolls.worldId, worldId)));
  if (!row) throw notFound('Poll');
  return row;
}

// ---- Reading -----------------------------------------------------------------------------------

/** Members who take part, with their names. */
async function participants(db: DbOrTx, worldId: string) {
  return db
    .select({ userId: worldMembers.userId, name: user.name })
    .from(worldMembers)
    .innerJoin(user, eq(user.id, worldMembers.userId))
    .where(
      and(eq(worldMembers.worldId, worldId), inArray(worldMembers.role, [...PARTICIPANT_ROLES])),
    )
    .orderBy(asc(sql`lower(${user.name})`), asc(user.id));
}

/** Polls with their options and everyone's answers, for people who take part. */
async function loadPolls(
  db: DbOrTx,
  worldId: string,
  rows: PollRow[],
  gm: boolean,
): Promise<SessionPoll[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [options, people] = await Promise.all([
    db
      .select()
      .from(sessionPollOptions)
      .where(inArray(sessionPollOptions.pollId, ids))
      .orderBy(asc(sessionPollOptions.position), asc(sessionPollOptions.startsAt)),
    participants(db, worldId),
  ]);
  const nameOf = new Map(people.map((person) => [person.userId, person.name]));
  // Answers of people who have left (or lost their part) are not counted or shown.
  const answers = await db
    .select()
    .from(sessionPollAnswers)
    .where(
      and(
        inArray(sessionPollAnswers.pollId, ids),
        inArray(sessionPollAnswers.userId, [...nameOf.keys(), '']),
      ),
    )
    .orderBy(asc(sessionPollAnswers.updatedAt));
  return rows.map((row): SessionPoll => {
    const mine = answers.filter((answer) => answer.pollId === row.id);
    const shown: PollOption[] = options
      .filter((option) => option.pollId === row.id)
      .map((option) => {
        const here: PollAnswer[] = mine
          .filter((answer) => answer.optionId === option.id)
          .map((answer) => ({
            userId: answer.userId,
            name: nameOf.get(answer.userId) ?? 'Someone',
            answer: answer.answer as PollAnswer['answer'],
            comment: answer.comment,
          }))
          .sort((a, b) => a.name.localeCompare(b.name));
        return {
          id: option.id,
          startsAt: option.startsAt.toISOString(),
          durationMinutes: option.durationMinutes,
          counts: tallyAnswers(here),
          answers: here,
        };
      });
    const answered = new Set(mine.map((answer) => answer.userId));
    return {
      id: row.id,
      label: row.label,
      note: row.note,
      status: row.status as SessionPoll['status'],
      // The session entry may be GM-only; only a GM is told which one it is.
      entityId: gm ? row.entityId : null,
      options: shown,
      chosenOptionId: row.chosenOptionId,
      startsAt: row.startsAt?.toISOString() ?? null,
      endsAt: row.endsAt?.toISOString() ?? null,
      waitingFor:
        row.status === 'open'
          ? people.filter((person) => !answered.has(person.userId)).map((person) => person.name)
          : [],
      createdAt: row.createdAt.toISOString(),
    };
  });
}

export async function getSchedule(
  db: DbOrTx,
  worldId: string,
  viewer: Viewer,
  now: Date = new Date(),
): Promise<ScheduleOverview> {
  const [optin] = await db
    .select({ timeZone: sessionReminderOptins.timeZone })
    .from(sessionReminderOptins)
    .where(
      and(
        eq(sessionReminderOptins.worldId, worldId),
        eq(sessionReminderOptins.userId, viewer.userId),
      ),
    );
  const upcomingRows = await db
    .select()
    .from(sessionPolls)
    .where(
      and(
        eq(sessionPolls.worldId, worldId),
        eq(sessionPolls.status, 'scheduled'),
        gt(sessionPolls.endsAt, now),
      ),
    )
    .orderBy(asc(sessionPolls.startsAt))
    .limit(10);
  const upcoming = upcomingRows.map(toScheduled);

  let polls: SessionPoll[] = [];
  if (seesPolls(viewer)) {
    const rows = await db
      .select()
      .from(sessionPolls)
      .where(
        and(
          eq(sessionPolls.worldId, worldId),
          viewer.audience === 'gm'
            ? or(
                inArray(sessionPolls.status, ['open', 'closed']),
                and(
                  eq(sessionPolls.status, 'scheduled'),
                  gt(sessionPolls.endsAt, new Date(now.getTime() - DAY_MS)),
                ),
                // A GM can see what was cancelled lately.
                and(
                  eq(sessionPolls.status, 'cancelled'),
                  gte(sessionPolls.updatedAt, new Date(now.getTime() - 14 * DAY_MS)),
                ),
              )
            : or(
                inArray(sessionPolls.status, ['open', 'closed']),
                and(
                  eq(sessionPolls.status, 'scheduled'),
                  gt(sessionPolls.endsAt, new Date(now.getTime() - DAY_MS)),
                ),
              ),
        ),
      )
      .orderBy(desc(sessionPolls.createdAt))
      .limit(30);
    polls = await loadPolls(db, worldId, rows, viewer.audience === 'gm');
  }
  return {
    me: {
      userId: viewer.userId,
      emailReminder: Boolean(optin),
      timeZone: optin?.timeZone ?? null,
    },
    canAnswer: !viewer.previewing && takesPart(viewer.role),
    canManage: !viewer.previewing && hasRole(viewer.role, 'editor'),
    next: upcoming[0] ?? null,
    upcoming,
    polls,
  };
}

// ---- Proposing and managing (GMs) ----------------------------------------------------------------

export async function createPoll(
  db: Db,
  worldId: string,
  userId: string,
  input: z.output<typeof sessionPollCreateSchema>,
  now: Date = new Date(),
): Promise<string> {
  const starts = input.options.map((option) => new Date(option.startsAt).getTime());
  if (starts.some((at) => at <= now.getTime())) {
    throw badRequest('Every proposed time must be in the future.');
  }
  if (starts.some((at) => at > now.getTime() + MAX_AHEAD_MS)) {
    throw badRequest('A proposed time is more than two years away.');
  }
  if (new Set(starts).size !== starts.length) {
    throw badRequest('Two of the proposed times are the same.');
  }
  const id = await db.transaction(async (tx) => {
    const [active] = await tx
      .select({ n: count() })
      .from(sessionPolls)
      .where(
        and(eq(sessionPolls.worldId, worldId), inArray(sessionPolls.status, ['open', 'closed'])),
      );
    if ((active?.n ?? 0) >= MAX_ACTIVE_POLLS) {
      throw badRequest(
        `There are ${MAX_ACTIVE_POLLS} polls waiting already. Confirm or cancel one first.`,
      );
    }
    let entityId: string | null = null;
    if (input.entityId) {
      const [entry] = await tx
        .select({ id: entities.id })
        .from(entities)
        .innerJoin(entityTypes, eq(entityTypes.id, entities.typeId))
        .where(
          and(
            eq(entities.id, input.entityId),
            eq(entities.worldId, worldId),
            eq(entityTypes.key, SESSION_TYPE_KEY),
            isNull(entities.deletedAt),
          ),
        );
      if (!entry) throw badRequest('That is not a session in this world.');
      entityId = entry.id;
    } else if (input.newEntry) {
      entityId = (await createSession(tx, worldId, userId, { name: input.label, visibility: 'gm' }))
        .id;
    }
    const [poll] = await tx
      .insert(sessionPolls)
      .values({
        worldId,
        entityId,
        label: input.label,
        note: input.note,
        createdBy: userId,
      })
      .returning({ id: sessionPolls.id });
    await tx.insert(sessionPollOptions).values(
      input.options.map((option, position) => ({
        pollId: poll!.id,
        startsAt: new Date(option.startsAt),
        durationMinutes: option.durationMinutes,
        position,
      })),
    );
    return poll!.id;
  });
  announce(worldId, 'player');
  return id;
}

export async function updatePoll(
  db: DbOrTx,
  worldId: string,
  pollId: string,
  input: z.output<typeof sessionPollUpdateSchema>,
): Promise<void> {
  const poll = await getPollRow(db, worldId, pollId);
  if (poll.status === 'cancelled') throw badRequest('This session was cancelled.');
  await db
    .update(sessionPolls)
    .set({
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
    })
    .where(eq(sessionPolls.id, pollId));
  announce(worldId, poll.status === 'scheduled' ? 'public' : 'player');
}

export async function closePoll(db: DbOrTx, worldId: string, pollId: string): Promise<void> {
  const poll = await getPollRow(db, worldId, pollId);
  if (poll.status !== 'open') throw badRequest('Only an open poll can be closed.');
  await db.update(sessionPolls).set({ status: 'closed' }).where(eq(sessionPolls.id, pollId));
  announce(worldId, 'player');
}

export async function reopenPoll(db: DbOrTx, worldId: string, pollId: string): Promise<void> {
  const poll = await getPollRow(db, worldId, pollId);
  if (poll.status !== 'closed') throw badRequest('Only a closed poll can be opened again.');
  await db.update(sessionPolls).set({ status: 'open' }).where(eq(sessionPolls.id, pollId));
  announce(worldId, 'player');
}

/**
 * Picks the time. Works on an open or closed poll, and on a scheduled one to move it. The 24-hour
 * reminder is skipped when the session is less than a day away, and starts over when the time moves.
 */
export async function confirmPoll(
  db: Db,
  worldId: string,
  pollId: string,
  optionId: string,
  now: Date = new Date(),
): Promise<void> {
  const poll = await getPollRow(db, worldId, pollId);
  if (poll.status === 'cancelled') throw badRequest('This session was cancelled.');
  const [option] = await db
    .select()
    .from(sessionPollOptions)
    .where(and(eq(sessionPollOptions.id, optionId), eq(sessionPollOptions.pollId, pollId)));
  if (!option) throw badRequest('That time is not part of this poll.');
  const startsAt = option.startsAt;
  const endsAt = endOfSession(startsAt, option.durationMinutes);
  if (poll.status === 'scheduled' && poll.chosenOptionId === optionId) return;
  if (endsAt.getTime() <= now.getTime()) throw badRequest('That time has already passed.');
  const within24h = startsAt.getTime() - now.getTime() < DAY_MS;
  await db
    .update(sessionPolls)
    .set({
      status: 'scheduled',
      chosenOptionId: optionId,
      startsAt,
      endsAt,
      revision: sql`${sessionPolls.revision} + 1`,
      reminderSentAt: within24h ? now : null,
    })
    .where(eq(sessionPolls.id, pollId));
  announce(worldId, 'public');
  postSessionScheduled(db, worldId, pollId);
}

export async function cancelPoll(db: DbOrTx, worldId: string, pollId: string): Promise<void> {
  const poll = await getPollRow(db, worldId, pollId);
  if (poll.status === 'cancelled') throw badRequest('This session is cancelled already.');
  await db
    .update(sessionPolls)
    .set({
      status: 'cancelled',
      // A calendar that already has it is told it was cancelled; the time is kept for that.
      revision: poll.startsAt ? sql`${sessionPolls.revision} + 1` : poll.revision,
    })
    .where(eq(sessionPolls.id, pollId));
  announce(worldId, poll.startsAt ? 'public' : 'player');
}

// ---- Answering -----------------------------------------------------------------------------------

/** Sets, changes or takes back the person's answers. Only while the poll is open. */
export async function answerPoll(
  db: Db,
  worldId: string,
  pollId: string,
  viewer: Viewer,
  input: z.output<typeof sessionPollAnswersSchema>,
): Promise<void> {
  if (viewer.previewing) throw forbidden('You are previewing the world as someone else.');
  if (!takesPart(viewer.role)) throw forbidden('Only players and GMs answer a poll.');
  const poll = await getPollRow(db, worldId, pollId);
  if (poll.status !== 'open') throw badRequest('This poll is not open for answers.');
  const options = await db
    .select({ id: sessionPollOptions.id })
    .from(sessionPollOptions)
    .where(eq(sessionPollOptions.pollId, pollId));
  const known = new Set(options.map((option) => option.id));
  if (input.answers.some((entry) => !known.has(entry.optionId))) {
    throw badRequest('One of those times is not part of this poll.');
  }
  await db.transaction(async (tx) => {
    for (const entry of input.answers) {
      if (entry.answer === null) {
        await tx
          .delete(sessionPollAnswers)
          .where(
            and(
              eq(sessionPollAnswers.optionId, entry.optionId),
              eq(sessionPollAnswers.userId, viewer.userId),
            ),
          );
        continue;
      }
      if (!(POLL_ANSWERS as readonly string[]).includes(entry.answer))
        throw badRequest('Unknown answer');
      await tx
        .insert(sessionPollAnswers)
        .values({
          optionId: entry.optionId,
          pollId,
          userId: viewer.userId,
          answer: entry.answer,
          comment: entry.comment,
        })
        .onConflictDoUpdate({
          target: [sessionPollAnswers.optionId, sessionPollAnswers.userId],
          set: { answer: entry.answer, comment: entry.comment, updatedAt: new Date() },
        });
    }
  });
  announce(worldId, 'player');
}

// ---- Reminders and calendar files ------------------------------------------------------------------

export async function setReminder(
  db: DbOrTx,
  worldId: string,
  userId: string,
  input: z.output<typeof scheduleReminderSchema>,
): Promise<void> {
  if (!input.email) {
    await db
      .delete(sessionReminderOptins)
      .where(
        and(eq(sessionReminderOptins.worldId, worldId), eq(sessionReminderOptins.userId, userId)),
      );
    return;
  }
  const timeZone = input.timeZone && isValidTimeZone(input.timeZone) ? input.timeZone : null;
  await db
    .insert(sessionReminderOptins)
    .values({ worldId, userId, timeZone })
    .onConflictDoUpdate({
      target: [sessionReminderOptins.worldId, sessionReminderOptins.userId],
      set: { timeZone },
    });
}

/** What a calendar sees of one session: its public name and its time. */
function eventOf(
  poll: Pick<PollRow, 'id' | 'label' | 'startsAt' | 'endsAt' | 'revision' | 'status'>,
  world: { name: string; slug: string },
): IcsEvent {
  return {
    uid: `${poll.id}@atlas-ink`,
    startsAt: poll.startsAt!,
    endsAt: poll.endsAt!,
    summary: `${world.name}: ${poll.label}`,
    description: `A session of ${world.name} on Atlas & Ink.`,
    url: `${env.WEB_ORIGIN}/w/${world.slug}/sessions`,
    sequence: poll.revision,
    cancelled: poll.status === 'cancelled',
  };
}

/**
 * One confirmed session as a .ics file. Only sessions that were confirmed have one: a cancelled
 * one still answers, marked cancelled with a higher sequence number, so a calendar that imported
 * the file earlier can be updated by opening it again. A poll that never got a time is a 404.
 */
export async function sessionIcs(
  db: DbOrTx,
  worldId: string,
  pollId: string,
  now: Date = new Date(),
): Promise<{ text: string; fileName: string }> {
  const poll = await getPollRow(db, worldId, pollId);
  const confirmed = poll.status === 'scheduled' || poll.status === 'cancelled';
  if (!confirmed || !poll.startsAt || !poll.endsAt) throw notFound('Session');
  const [world] = await db
    .select({ name: worlds.name, slug: worlds.slug })
    .from(worlds)
    .where(and(eq(worlds.id, worldId), isNull(worlds.deletedAt)));
  if (!world) throw notFound('World');
  const text = buildIcs({ name: world.name, events: [eventOf(poll, world)], now });
  const slug = poll.label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  return { text, fileName: `${slug || 'session'}.ics` };
}

// ---- The private calendar feed -------------------------------------------------------------------

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export async function getFeedState(db: DbOrTx, userId: string): Promise<ScheduleFeedState> {
  const [row] = await db
    .select({ createdAt: sessionCalendarFeeds.createdAt })
    .from(sessionCalendarFeeds)
    .where(eq(sessionCalendarFeeds.userId, userId));
  return { active: Boolean(row), createdAt: row?.createdAt.toISOString() ?? null };
}

/** Makes a new feed address, which replaces and so revokes any earlier one. */
export async function createFeed(db: DbOrTx, userId: string): Promise<ScheduleFeedCreated> {
  const token = randomBytes(32).toString('base64url');
  const [row] = await db
    .insert(sessionCalendarFeeds)
    .values({ userId, tokenHash: hashToken(token) })
    .onConflictDoUpdate({
      target: sessionCalendarFeeds.userId,
      set: { tokenHash: hashToken(token), createdAt: new Date() },
    })
    .returning({ createdAt: sessionCalendarFeeds.createdAt });
  return {
    url: `${env.WEB_ORIGIN}/api/schedule-feed/${token}.ics`,
    createdAt: row!.createdAt.toISOString(),
  };
}

export async function revokeFeed(db: DbOrTx, userId: string): Promise<void> {
  await db.delete(sessionCalendarFeeds).where(eq(sessionCalendarFeeds.userId, userId));
}

/**
 * The feed for a secret address: the confirmed sessions (and recently cancelled ones, so a
 * calendar can drop them) of every world the person is in right now. Null for an unknown or
 * revoked address. Leaving a world takes it out of the feed on the next fetch.
 */
export async function buildFeed(
  db: DbOrTx,
  file: string,
  now: Date = new Date(),
): Promise<string | null> {
  const token = file.endsWith('.ics') ? file.slice(0, -4) : file;
  const [feed] = await db
    .select({ userId: sessionCalendarFeeds.userId })
    .from(sessionCalendarFeeds)
    .where(eq(sessionCalendarFeeds.tokenHash, hashToken(token)));
  if (!feed) return null;
  const rows = await db
    .select({
      id: sessionPolls.id,
      label: sessionPolls.label,
      startsAt: sessionPolls.startsAt,
      endsAt: sessionPolls.endsAt,
      revision: sessionPolls.revision,
      status: sessionPolls.status,
      worldName: worlds.name,
      slug: worlds.slug,
    })
    .from(sessionPolls)
    .innerJoin(worlds, eq(worlds.id, sessionPolls.worldId))
    .innerJoin(
      worldMembers,
      and(eq(worldMembers.worldId, sessionPolls.worldId), eq(worldMembers.userId, feed.userId)),
    )
    .where(
      and(
        isNull(worlds.deletedAt),
        inArray(sessionPolls.status, ['scheduled', 'cancelled']),
        isNotNull(sessionPolls.startsAt),
        gt(sessionPolls.endsAt, new Date(now.getTime() - 7 * DAY_MS)),
      ),
    )
    .orderBy(asc(sessionPolls.startsAt), asc(sessionPolls.id));
  return buildIcs({
    name: 'Atlas & Ink sessions',
    events: rows.map((row) => eventOf(row, { name: row.worldName, slug: row.slug })),
    now,
  });
}
