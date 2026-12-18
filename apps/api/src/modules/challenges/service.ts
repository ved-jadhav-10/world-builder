import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  builtInPrompt,
  challengeStatus,
  hasRole,
  MAX_LISTED_PARTICIPANTS,
  promptOfTheDay,
  PROMPT_TOPICS,
  utcDay,
  type ChallengeCreateInput,
  type ChallengeDetail,
  type ChallengeMine,
  type ChallengeMyAnswer,
  type ChallengeParticipant,
  type ChallengePromptView,
  type ChallengePublicAnswer,
  type ChallengeSummary,
  type ChallengeUpdateInput,
  type FeaturedWorldAdminItem,
  type MyChallenge,
  type PromptInput,
  type PromptsPayload,
  type PromptTopic,
  type Role,
  type WritingPrompt,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import {
  challengeAnswers,
  challengeParticipants,
  challengePrompts,
  challenges,
  entities,
  entityTypes,
  featuredWorlds,
  worldMembers,
  worlds,
  writingPrompts,
} from '../../db/schema';
import { badRequest, conflict, notFound } from '../../errors';
import { isFeaturedNow, isListedNow } from '../wiki/discover';
import { readableAnswers } from './public-answers';

/*
 * Prompts, challenges and featured worlds (M110). What is public here is deliberately thin: a
 * challenge page names an answer only when public-answers.ts says a signed-out wiki reader could
 * read that entry right now, and never carries an entry's text. A participant counts only while
 * their world is not deleted and they are still its owner or a co-GM.
 */

type ChallengeRow = typeof challenges.$inferSelect;

/* Prompts. */

function toPrompt(row: typeof writingPrompts.$inferSelect): WritingPrompt {
  const topic = (PROMPT_TOPICS as readonly string[]).includes(row.topic)
    ? (row.topic as PromptTopic)
    : 'places';
  return { id: row.id, topic, text: row.text, builtIn: false };
}

export async function promptsPayload(db: DbOrTx, now = new Date()): Promise<PromptsPayload> {
  const rows = await db.select().from(writingPrompts).orderBy(desc(writingPrompts.createdAt));
  const day = utcDay(now);
  // The prompt of the day comes from the built-in list only, so adding one never changes it.
  return { day, today: promptOfTheDay(day), custom: rows.map(toPrompt) };
}

export async function createPrompt(
  db: DbOrTx,
  input: PromptInput,
  adminId: string,
): Promise<WritingPrompt> {
  const [row] = await db
    .insert(writingPrompts)
    .values({ topic: input.topic, text: input.text, createdBy: adminId })
    .returning();
  return toPrompt(row!);
}

export async function deletePrompt(db: DbOrTx, id: string): Promise<void> {
  const removed = await db.delete(writingPrompts).where(eq(writingPrompts.id, id)).returning();
  if (removed.length === 0) throw notFound('Prompt');
}

/* Challenges, as an administrator sets them up. */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The words of each chosen prompt: a built-in one, one an administrator saved, or their own text. */
async function resolvePrompts(
  db: DbOrTx,
  inputs: NonNullable<ChallengeCreateInput['prompts']>,
): Promise<string[]> {
  const texts: string[] = [];
  for (const input of inputs) {
    if (!('builtIn' in input)) {
      texts.push(input.text);
      continue;
    }
    const found = builtInPrompt(input.builtIn);
    if (found) {
      texts.push(found.text);
      continue;
    }
    const [saved] = UUID_PATTERN.test(input.builtIn)
      ? await db.select().from(writingPrompts).where(eq(writingPrompts.id, input.builtIn))
      : [];
    if (!saved) throw badRequest('One of the chosen prompts does not exist');
    texts.push(saved.text);
  }
  return texts;
}

export async function createChallenge(
  db: DbOrTx,
  input: ChallengeCreateInput,
  adminId: string,
  now = new Date(),
): Promise<ChallengeDetail> {
  const texts = await resolvePrompts(db, input.prompts);
  const [row] = await db
    .insert(challenges)
    .values({
      title: input.title,
      description: input.description ?? '',
      startsOn: input.startsOn,
      endsOn: input.endsOn,
      createdBy: adminId,
    })
    .returning();
  await db
    .insert(challengePrompts)
    .values(texts.map((text, position) => ({ challengeId: row!.id, position, text })));
  return getChallenge(db, row!.id, null, now);
}

export async function updateChallenge(
  db: DbOrTx,
  id: string,
  input: ChallengeUpdateInput,
  now = new Date(),
): Promise<ChallengeDetail> {
  const [current] = await db.select().from(challenges).where(eq(challenges.id, id));
  if (!current) throw notFound('Challenge');
  const startsOn = input.startsOn ?? current.startsOn;
  const endsOn = input.endsOn ?? current.endsOn;
  if (endsOn < startsOn) throw badRequest('The end date cannot be before the start date');
  if (input.prompts) {
    const [taken] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(challengeParticipants)
      .where(eq(challengeParticipants.challengeId, id));
    if ((taken?.n ?? 0) > 0) {
      throw conflict('The prompts cannot change once people have joined');
    }
  }
  await db
    .update(challenges)
    .set({
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.description === undefined ? {} : { description: input.description }),
      startsOn,
      endsOn,
    })
    .where(eq(challenges.id, id));
  if (input.prompts) {
    const texts = await resolvePrompts(db, input.prompts);
    await db.delete(challengePrompts).where(eq(challengePrompts.challengeId, id));
    await db
      .insert(challengePrompts)
      .values(texts.map((text, position) => ({ challengeId: id, position, text })));
  }
  return getChallenge(db, id, null, now);
}

export async function deleteChallenge(db: DbOrTx, id: string): Promise<void> {
  const removed = await db.delete(challenges).where(eq(challenges.id, id)).returning();
  if (removed.length === 0) throw notFound('Challenge');
}

/* Who counts as taking part. */

/**
 * Participants who still count: their world is not deleted and they are still its owner or a
 * co-GM (the roles that may link an answer). Someone who lost that role, or whose world is gone,
 * drops out of every count and list.
 */
function validParticipants(db: DbOrTx) {
  return db
    .select({
      challengeId: challengeParticipants.challengeId,
      userId: challengeParticipants.userId,
      worldId: challengeParticipants.worldId,
      joinedAt: challengeParticipants.createdAt,
      worldName: worlds.name,
      worldSlug: worlds.slug,
    })
    .from(challengeParticipants)
    .innerJoin(worlds, and(eq(worlds.id, challengeParticipants.worldId), isNull(worlds.deletedAt)))
    .innerJoin(
      worldMembers,
      and(
        eq(worldMembers.worldId, challengeParticipants.worldId),
        eq(worldMembers.userId, challengeParticipants.userId),
        inArray(worldMembers.role, ['owner', 'editor']),
      ),
    );
}

/* Reading. */

function summaryOf(
  row: ChallengeRow,
  today: string,
  promptCount: number,
  participantCount: number,
  joined: boolean,
): ChallengeSummary {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    startsOn: row.startsOn,
    endsOn: row.endsOn,
    status: challengeStatus(row.startsOn, row.endsOn, today),
    promptCount,
    participantCount,
    joined,
  };
}

const STATUS_ORDER = { running: 0, upcoming: 1, ended: 2 } as const;

export async function listChallenges(
  db: DbOrTx,
  userId: string | null,
  now = new Date(),
): Promise<ChallengeSummary[]> {
  const today = utcDay(now);
  const rows = await db.select().from(challenges);
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const promptCounts = new Map(
    (
      await db
        .select({ id: challengePrompts.challengeId, n: sql<number>`count(*)::int` })
        .from(challengePrompts)
        .where(inArray(challengePrompts.challengeId, ids))
        .groupBy(challengePrompts.challengeId)
    ).map((row) => [row.id, row.n]),
  );
  const people = await validParticipants(db).where(inArray(challengeParticipants.challengeId, ids));
  const participantCounts = new Map<string, number>();
  for (const person of people) {
    participantCounts.set(person.challengeId, (participantCounts.get(person.challengeId) ?? 0) + 1);
  }
  const joined = new Set(
    userId
      ? (
          await db
            .select({ id: challengeParticipants.challengeId })
            .from(challengeParticipants)
            .where(eq(challengeParticipants.userId, userId))
        ).map((row) => row.id)
      : [],
  );
  const items = rows.map((row) =>
    summaryOf(
      row,
      today,
      promptCounts.get(row.id) ?? 0,
      participantCounts.get(row.id) ?? 0,
      joined.has(row.id),
    ),
  );
  // Running first (ending soonest), then upcoming (starting soonest), then ended (latest first).
  return items.sort((a, b) => {
    if (a.status !== b.status) return STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
    if (a.status === 'ended') return b.endsOn.localeCompare(a.endsOn);
    return a.status === 'upcoming'
      ? a.startsOn.localeCompare(b.startsOn)
      : a.endsOn.localeCompare(b.endsOn);
  });
}

async function promptsOf(db: DbOrTx, challengeId: string) {
  return db
    .select()
    .from(challengePrompts)
    .where(eq(challengePrompts.challengeId, challengeId))
    .orderBy(asc(challengePrompts.position));
}

/**
 * One challenge as a visitor (or a signed-in participant) sees it. See public-answers.ts for what
 * may be named; everything else is a count.
 */
export async function getChallenge(
  db: DbOrTx,
  id: string,
  viewerId: string | null,
  now = new Date(),
): Promise<ChallengeDetail> {
  const [row] = await db.select().from(challenges).where(eq(challenges.id, id));
  if (!row) throw notFound('Challenge');
  const today = utcDay(now);
  const prompts = await promptsOf(db, id);
  const people = await validParticipants(db)
    .where(eq(challengeParticipants.challengeId, id))
    .orderBy(desc(challengeParticipants.createdAt));
  const stillIn = new Set(people.map((person) => person.userId));
  const answerRows = await db
    .select({
      promptId: challengeAnswers.promptId,
      userId: challengeAnswers.userId,
      worldId: challengeAnswers.worldId,
      entityId: challengeAnswers.entityId,
      deletedAt: entities.deletedAt,
      typeId: entities.typeId,
      name: entities.name,
    })
    .from(challengeAnswers)
    .innerJoin(entities, eq(entities.id, challengeAnswers.entityId))
    .where(eq(challengeAnswers.challengeId, id));
  // An answer counts while its entry is out of the Trash and its person still takes part (with the
  // world they joined with: an answer is always from that world).
  const worldOf = new Map(people.map((person) => [person.userId, person.worldId]));
  const live = answerRows.filter(
    (answer) =>
      answer.deletedAt === null &&
      stillIn.has(answer.userId) &&
      worldOf.get(answer.userId) === answer.worldId,
  );
  const readable = await readableAnswers(
    db,
    live.map((answer) => ({ entityId: answer.entityId, worldId: answer.worldId })),
  );

  const promptViews: ChallengePromptView[] = prompts.map((prompt) => {
    const mine = live.filter((answer) => answer.promptId === prompt.id);
    const shown: ChallengePublicAnswer[] = [];
    let privateCount = 0;
    for (const answer of mine) {
      const open = readable.get(answer.entityId);
      if (open) {
        shown.push({
          worldName: open.worldName,
          worldSlug: open.worldSlug,
          entryId: answer.entityId,
          entryName: open.entryName,
          typeName: open.typeName,
        });
      } else if (answer.userId !== viewerId) {
        privateCount += 1;
      }
    }
    shown.sort(
      (a, b) => a.worldName.localeCompare(b.worldName) || a.entryName.localeCompare(b.entryName),
    );
    return { id: prompt.id, text: prompt.text, answers: shown, privateCount };
  });

  const participants: ChallengeParticipant[] = [];
  for (const person of people) {
    const own = live.filter((answer) => answer.userId === person.userId);
    const shownAnswers = own.filter((answer) => readable.has(answer.entityId)).length;
    if (shownAnswers === 0) continue;
    participants.push({
      worldName: person.worldName,
      worldSlug: person.worldSlug,
      shownAnswers,
      finished: prompts.length > 0 && new Set(own.map((a) => a.promptId)).size === prompts.length,
    });
  }

  let mine: ChallengeMine | null = null;
  const me = viewerId ? people.find((person) => person.userId === viewerId) : undefined;
  if (me) {
    const types = new Map(
      (
        await db
          .select({ id: entityTypes.id, name: entityTypes.name })
          .from(entityTypes)
          .where(eq(entityTypes.worldId, me.worldId))
      ).map((type) => [type.id, type.name]),
    );
    const position = new Map(prompts.map((prompt, at) => [prompt.id, at]));
    const own: ChallengeMyAnswer[] = live
      .filter((answer) => answer.userId === me.userId)
      .sort((a, b) => (position.get(a.promptId) ?? 0) - (position.get(b.promptId) ?? 0))
      .map((answer) => ({
        promptId: answer.promptId,
        entryId: answer.entityId,
        entryName: answer.name,
        typeName: types.get(answer.typeId) ?? '',
        shown: readable.has(answer.entityId),
      }));
    mine = {
      worldId: me.worldId,
      worldSlug: me.worldSlug,
      worldName: me.worldName,
      answers: own,
      finished: prompts.length > 0 && new Set(own.map((a) => a.promptId)).size === prompts.length,
    };
  }

  const joined = viewerId
    ? (
        await db
          .select({ id: challengeParticipants.userId })
          .from(challengeParticipants)
          .where(
            and(
              eq(challengeParticipants.challengeId, id),
              eq(challengeParticipants.userId, viewerId),
            ),
          )
      ).length > 0
    : false;
  return {
    ...summaryOf(row, today, prompts.length, people.length, joined),
    prompts: promptViews,
    participants: participants.slice(0, MAX_LISTED_PARTICIPANTS),
    otherParticipants: people.length - Math.min(participants.length, MAX_LISTED_PARTICIPANTS),
    mine,
  };
}

/* Taking part. */

async function ownRole(db: DbOrTx, worldId: string, userId: string): Promise<Role | null> {
  const [row] = await db
    .select({ role: worldMembers.role })
    .from(worldMembers)
    .innerJoin(worlds, eq(worlds.id, worldMembers.worldId))
    .where(
      and(
        eq(worldMembers.worldId, worldId),
        eq(worldMembers.userId, userId),
        isNull(worlds.deletedAt),
      ),
    );
  return row?.role ?? null;
}

async function runningChallenge(db: DbOrTx, id: string, now: Date): Promise<ChallengeRow> {
  const [row] = await db.select().from(challenges).where(eq(challenges.id, id));
  if (!row) throw notFound('Challenge');
  const status = challengeStatus(row.startsOn, row.endsOn, utcDay(now));
  if (status === 'upcoming') throw conflict('This challenge has not started yet');
  if (status === 'ended') throw conflict('This challenge has ended');
  return row;
}

export async function joinChallenge(
  db: DbOrTx,
  id: string,
  userId: string,
  worldId: string,
  now = new Date(),
): Promise<void> {
  await runningChallenge(db, id, now);
  // A world the person owns or co-GMs: anyone else gets the same answer as for a world that is
  // not there, so world ids cannot be probed.
  const role = await ownRole(db, worldId, userId);
  if (!role || !hasRole(role, 'editor')) throw notFound('World');
  const [taking] = await db
    .select({ worldId: challengeParticipants.worldId })
    .from(challengeParticipants)
    .where(
      and(eq(challengeParticipants.challengeId, id), eq(challengeParticipants.userId, userId)),
    );
  if (taking)
    throw conflict('You have already joined this challenge. Leave it first to use another world.');
  await db.insert(challengeParticipants).values({ challengeId: id, userId, worldId });
}

/** Leaving takes the person's answers with it. Allowed at any time, even after the end. */
export async function leaveChallenge(db: DbOrTx, id: string, userId: string): Promise<void> {
  await db
    .delete(challengeAnswers)
    .where(and(eq(challengeAnswers.challengeId, id), eq(challengeAnswers.userId, userId)));
  await db
    .delete(challengeParticipants)
    .where(
      and(eq(challengeParticipants.challengeId, id), eq(challengeParticipants.userId, userId)),
    );
}

async function participation(db: DbOrTx, id: string, userId: string) {
  const [row] = await db
    .select()
    .from(challengeParticipants)
    .where(
      and(eq(challengeParticipants.challengeId, id), eq(challengeParticipants.userId, userId)),
    );
  if (!row) throw notFound('Challenge');
  const role = await ownRole(db, row.worldId, userId);
  if (!role || !hasRole(role, 'editor')) throw notFound('Challenge');
  return row;
}

export async function setAnswer(
  db: DbOrTx,
  id: string,
  promptId: string,
  userId: string,
  entityId: string,
  now = new Date(),
): Promise<void> {
  await runningChallenge(db, id, now);
  const taking = await participation(db, id, userId);
  const [prompt] = await db
    .select({ id: challengePrompts.id })
    .from(challengePrompts)
    .where(and(eq(challengePrompts.id, promptId), eq(challengePrompts.challengeId, id)));
  if (!prompt) throw notFound('Prompt');
  const [entry] = await db
    .select({ id: entities.id })
    .from(entities)
    .where(
      and(
        eq(entities.id, entityId),
        eq(entities.worldId, taking.worldId),
        isNull(entities.deletedAt),
      ),
    );
  if (!entry) throw badRequest('Pick an entry from the world you joined with');
  await db
    .insert(challengeAnswers)
    .values({ promptId, userId, challengeId: id, worldId: taking.worldId, entityId })
    .onConflictDoUpdate({
      target: [challengeAnswers.promptId, challengeAnswers.userId],
      set: { entityId, worldId: taking.worldId, createdAt: new Date() },
    });
}

export async function clearAnswer(
  db: DbOrTx,
  id: string,
  promptId: string,
  userId: string,
  now = new Date(),
): Promise<void> {
  await runningChallenge(db, id, now);
  await participation(db, id, userId);
  await db
    .delete(challengeAnswers)
    .where(
      and(
        eq(challengeAnswers.challengeId, id),
        eq(challengeAnswers.promptId, promptId),
        eq(challengeAnswers.userId, userId),
      ),
    );
}

/** The running challenges a person joined, with their progress: what the worlds page shows. */
export async function myChallenges(
  db: DbOrTx,
  userId: string,
  now = new Date(),
): Promise<MyChallenge[]> {
  const today = utcDay(now);
  const mine = await validParticipants(db).where(eq(challengeParticipants.userId, userId));
  if (mine.length === 0) return [];
  const ids = mine.map((row) => row.challengeId);
  const rows = await db.select().from(challenges).where(inArray(challenges.id, ids));
  const promptCounts = new Map(
    (
      await db
        .select({ id: challengePrompts.challengeId, n: sql<number>`count(*)::int` })
        .from(challengePrompts)
        .where(inArray(challengePrompts.challengeId, ids))
        .groupBy(challengePrompts.challengeId)
    ).map((row) => [row.id, row.n]),
  );
  const answered = await db
    .select({
      challengeId: challengeAnswers.challengeId,
      promptId: challengeAnswers.promptId,
    })
    .from(challengeAnswers)
    .innerJoin(entities, eq(entities.id, challengeAnswers.entityId))
    .where(
      and(
        eq(challengeAnswers.userId, userId),
        inArray(challengeAnswers.challengeId, ids),
        isNull(entities.deletedAt),
      ),
    );
  const items: MyChallenge[] = [];
  for (const row of rows) {
    const status = challengeStatus(row.startsOn, row.endsOn, today);
    if (status !== 'running') continue;
    const person = mine.find((m) => m.challengeId === row.id)!;
    items.push({
      id: row.id,
      title: row.title,
      endsOn: row.endsOn,
      status,
      answered: answered.filter((a) => a.challengeId === row.id).length,
      promptCount: promptCounts.get(row.id) ?? 0,
      worldName: person.worldName,
    });
  }
  return items.sort((a, b) => a.endsOn.localeCompare(b.endsOn));
}

/* Featured worlds. */

export async function featureWorld(
  db: DbOrTx,
  slug: string,
  note: string,
  adminId: string,
): Promise<void> {
  // Only a world on the discover page can be picked. The answer is the same for a world that does
  // not exist, so the form cannot be used to find out about worlds that are not listed.
  if (!(await isListedNow(db, slug))) {
    throw badRequest('Only a world that is listed on the discover page can be featured');
  }
  const [world] = await db.select({ id: worlds.id }).from(worlds).where(eq(worlds.slug, slug));
  if (!world) throw badRequest('Only a world that is listed on the discover page can be featured');
  await db
    .insert(featuredWorlds)
    .values({ worldId: world.id, note, featuredBy: adminId })
    .onConflictDoUpdate({ target: featuredWorlds.worldId, set: { note } });
}

export async function unfeatureWorld(db: DbOrTx, slug: string): Promise<void> {
  const [world] = await db.select({ id: worlds.id }).from(worlds).where(eq(worlds.slug, slug));
  if (!world) return;
  await db.delete(featuredWorlds).where(eq(featuredWorlds.worldId, world.id));
}

/**
 * Every pick, for the administrator. A pick that no longer qualifies is listed by address only,
 * with no name: nothing about a world that is not on the discover page is shown, even to them.
 */
export async function listFeatured(db: DbOrTx): Promise<FeaturedWorldAdminItem[]> {
  const rows = await db
    .select({ slug: worlds.slug, name: worlds.name, note: featuredWorlds.note })
    .from(featuredWorlds)
    .innerJoin(worlds, eq(worlds.id, featuredWorlds.worldId))
    .where(isNull(worlds.deletedAt))
    .orderBy(desc(featuredWorlds.createdAt));
  const out: FeaturedWorldAdminItem[] = [];
  for (const row of rows) {
    const shown = await isFeaturedNow(db, row.slug);
    out.push({
      slug: row.slug,
      name: shown ? row.name : row.slug,
      note: shown ? row.note : '',
      shown,
    });
  }
  return out;
}
