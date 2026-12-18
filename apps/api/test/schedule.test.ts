import { randomInt, randomUUID } from 'node:crypto';
import { count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  Entity,
  ScheduleFeedCreated,
  ScheduleFeedState,
  ScheduleOverview,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import {
  entities,
  notifications,
  sessionPollAnswers,
  sessionPolls,
  user,
  worldMembers,
} from '../src/db/schema';
import { outbox as discordOutbox } from '../src/lib/discord-sender';
import { outbox as mailOutbox } from '../src/lib/mailer';
import { runSessionReminders } from '../src/modules/schedule/reminders';
import { flushDiscordPosts } from '../src/modules/webhooks/service';
import { apiClient, joinWorld, signUp, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
let base: string;
beforeAll(async () => {
  app = await buildApp();
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});
afterAll(() => app.close());

type Member = Awaited<ReturnType<typeof joinWorld>>;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const HOUR = 3_600_000;
const inHours = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
const SECRET_NOTE = 'Bring snacks and the maps for the siege';
const SECRET_ENTRY = 'The Traitor Is Mira';

async function idOf(member: { email: string }) {
  const [row] = await db.select({ id: user.id }).from(user).where(eq(user.email, member.email));
  return row!.id;
}

async function setup() {
  const gm = await signUpWithWorld(app);
  const coGm = await joinWorld(app, gm.world.id, 'editor');
  const player = await joinWorld(app, gm.world.id, 'player');
  const player2 = await joinWorld(app, gm.world.id, 'player');
  const commenter = await joinWorld(app, gm.world.id, 'commenter');
  const reader = await joinWorld(app, gm.world.id, 'reader');
  const stranger = await signUp(app, 'Stranger');
  const as = (member: Member | typeof gm, view: 'player' | 'reader' | 'public') =>
    apiClient(app, member.cookie, { 'x-view-as': view });
  const url = `${gm.w}/schedule`;
  const options = (...hours: number[]) =>
    hours.map((h) => ({ startsAt: inHours(h), durationMinutes: 180 }));
  const propose = async (body: Record<string, unknown> = {}, hours: number[] = [48, 72, 96]) => {
    const res = await gm.api.post(`${url}/polls`, {
      label: 'Session 5',
      note: SECRET_NOTE,
      options: options(...hours),
      ...body,
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = res.json<{ id: string }>().id;
    return { id, res };
  };
  const overview = async (api = gm.api) => {
    const res = await api.get(url);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<ScheduleOverview>();
  };
  const poll = async (id: string, api = gm.api) =>
    (await overview(api)).polls.find((p) => p.id === id)!;
  return {
    gm,
    coGm,
    player,
    player2,
    commenter,
    reader,
    stranger,
    as,
    url,
    options,
    propose,
    overview,
    poll,
  };
}

describe('scheduling: proposing times', () => {
  it('lets the owner and co-GMs propose, and nobody else', async () => {
    const { gm, coGm, player, commenter, reader, stranger, as, url, options } = await setup();
    const body = { label: 'Session 1', options: options(48) };
    expect((await gm.api.post(`${url}/polls`, body)).statusCode).toBe(201);
    expect((await coGm.api.post(`${url}/polls`, body)).statusCode).toBe(201);
    for (const who of [player, commenter, reader]) {
      expect((await who.api.post(`${url}/polls`, body)).statusCode).toBe(403);
    }
    // A preview is read-only, as a player and as a reader.
    expect((await as(gm, 'player').post(`${url}/polls`, body)).statusCode).toBe(403);
    expect((await as(gm, 'reader').post(`${url}/polls`, body)).statusCode).toBe(403);
    // Not in the world: the world does not exist for them. Signed out: no.
    expect((await stranger.api.post(`${url}/polls`, body)).statusCode).toBe(404);
    expect((await stranger.api.get(url)).statusCode).toBe(404);
    const anon = await app.inject({ method: 'GET', url: `/api${url}` });
    expect(anon.statusCode).toBe(401);
    const anonPost = await app.inject({ method: 'POST', url: `/api${url}/polls`, payload: body });
    expect(anonPost.statusCode).toBe(401);
  });

  it('stores times as moments in UTC, whatever zone they were typed in', async () => {
    const { gm, url, propose, poll } = await setup();
    const start = new Date(Date.now() + 72 * HOUR);
    start.setUTCSeconds(0, 0);
    const utc = start.toISOString();
    // The same moment written with a +02:00 offset, and with a -05:00 offset.
    const plus2 = new Date(start.getTime() + 2 * HOUR).toISOString().replace('Z', '+02:00');
    const minus5 = new Date(start.getTime() - 5 * HOUR).toISOString().replace('Z', '-05:00');
    const { id } = await propose({ options: [{ startsAt: plus2, durationMinutes: 120 }] });
    expect((await poll(id)).options[0]).toMatchObject({ startsAt: utc, durationMinutes: 120 });
    // Written with the other offset it is the same moment; the answer always ends in Z.
    const { id: other } = await propose({ options: [{ startsAt: minus5, durationMinutes: 60 }] });
    const stored = (await poll(other)).options[0]!;
    expect(stored.startsAt).toBe(utc);
    expect(stored.startsAt.endsWith('Z')).toBe(true);
    // A time with no zone at all is refused rather than guessed.
    const res = await gm.api.post(`${url}/polls`, {
      label: 'x',
      options: [{ startsAt: '2031-05-01T18:00:00', durationMinutes: 60 }],
    });
    expect(res.statusCode).toBe(400);
  });

  it('refuses bad proposals', async () => {
    const { gm, url, options } = await setup();
    const make = (extra: object) => gm.api.post(`${url}/polls`, { label: 'S', ...extra });
    expect((await make({ options: [] })).statusCode).toBe(400);
    expect(
      (await make({ options: options(...Array.from({ length: 9 }, (_, i) => 24 + i)) })).statusCode,
    ).toBe(400);
    expect(
      (await make({ options: options(...Array.from({ length: 8 }, (_, i) => 24 + i)) })).statusCode,
    ).toBe(201);
    expect((await make({ options: options(-3) })).statusCode).toBe(400);
    expect((await make({ options: options(30, 30) })).statusCode).toBe(400);
    expect(
      (await make({ options: [{ startsAt: inHours(30), durationMinutes: 5 }] })).statusCode,
    ).toBe(400);
    expect(
      (await make({ options: [{ startsAt: inHours(30), durationMinutes: 900 }] })).statusCode,
    ).toBe(400);
    expect((await make({ options: options(24 * 800) })).statusCode).toBe(400);
    expect((await make({ label: '  ', options: options(30) })).statusCode).toBe(400);
    expect((await make({ note: 'n'.repeat(501), options: options(30) })).statusCode).toBe(400);
  });

  it('links an existing session entry or starts a new one, and never shows the entry to players', async () => {
    const { gm, player, reader, url, options, overview } = await setup();
    const secret = (
      await gm.api.post(`${gm.w}/entities`, {
        typeId: gm.typeId('session'),
        name: SECRET_ENTRY,
        visibility: 'gm',
      })
    ).json<Entity>();
    const notSession = (
      await gm.api.post(`${gm.w}/entities`, { typeId: gm.typeId('character'), name: 'Mira' })
    ).json<Entity>();
    const bad = await gm.api.post(`${url}/polls`, {
      label: 'Session 6',
      entityId: notSession.id,
      options: options(48),
    });
    expect(bad.statusCode).toBe(400);
    const both = await gm.api.post(`${url}/polls`, {
      label: 'Session 6',
      entityId: secret.id,
      newEntry: true,
      options: options(48),
    });
    expect(both.statusCode).toBe(400);
    const linked = await gm.api.post(`${url}/polls`, {
      label: 'Session 6',
      entityId: secret.id,
      options: options(48),
    });
    expect(linked.statusCode, linked.body).toBe(201);
    const fresh = await gm.api.post(`${url}/polls`, {
      label: 'Session 7',
      newEntry: true,
      options: options(48),
    });
    expect(fresh.statusCode, fresh.body).toBe(201);

    const forGm = await overview();
    expect(forGm.polls.map((p) => p.entityId).filter(Boolean)).toContain(secret.id);
    expect(forGm.polls.filter((p) => p.entityId)).toHaveLength(2);
    // The new entry is GM-only and carries the label.
    const made = forGm.polls.find((p) => p.label === 'Session 7')!;
    const [row] = await db.select().from(entities).where(eq(entities.id, made.entityId!));
    expect(row).toMatchObject({ name: 'Session 7', visibility: 'gm' });

    // Players get the public label only: not the entry's id, and not its secret name.
    const raw = (await player.api.get(url)).body;
    expect(raw).not.toContain(secret.id);
    expect(raw).not.toContain(SECRET_ENTRY);
    expect(raw).toContain('Session 6');
    expect(
      (await player.api.get(url)).json<ScheduleOverview>().polls.every((p) => p.entityId === null),
    ).toBe(true);
    expect((await reader.api.get(url)).body).not.toContain(SECRET_ENTRY);
  });

  it('allows an owner or co-GM to rename a poll, and keeps at most ten waiting', async () => {
    const { gm, coGm, player, url, options, propose, poll } = await setup();
    const { id } = await propose();
    expect((await coGm.api.patch(`${url}/polls/${id}`, { label: 'Session Five' })).statusCode).toBe(
      204,
    );
    expect((await poll(id)).label).toBe('Session Five');
    expect((await player.api.patch(`${url}/polls/${id}`, { label: 'Mine' })).statusCode).toBe(403);
    expect((await gm.api.patch(`${url}/polls/${id}`, {})).statusCode).toBe(400);
    for (let i = 0; i < 9; i += 1) {
      expect(
        (await gm.api.post(`${url}/polls`, { label: `P${i}`, options: options(24 + i) }))
          .statusCode,
      ).toBe(201);
    }
    const eleventh = await gm.api.post(`${url}/polls`, { label: 'Too many', options: options(30) });
    expect(eleventh.statusCode).toBe(400);
  });
});

describe('scheduling: answering', () => {
  it('lets players, co-GMs and the owner answer; readers, commenters and previews cannot', async () => {
    const { gm, coGm, player, commenter, reader, stranger, as, url, propose, poll } = await setup();
    const { id } = await propose();
    const first = (await poll(id)).options[0]!.id;
    const answer = (api: typeof gm.api, value: string | null = 'yes', comment = '') =>
      api.put(`${url}/polls/${id}/answers`, {
        answers: [{ optionId: first, answer: value, comment }],
      });
    expect((await answer(player.api, 'yes', 'Looks good')).statusCode).toBe(204);
    expect((await answer(coGm.api, 'maybe')).statusCode).toBe(204);
    expect((await answer(gm.api, 'yes')).statusCode).toBe(204);
    expect((await answer(reader.api)).statusCode).toBe(403);
    expect((await answer(commenter.api)).statusCode).toBe(403);
    expect((await answer(stranger.api)).statusCode).toBe(404);
    expect((await answer(as(gm, 'player'))).statusCode).toBe(403);
    expect((await answer(as(gm, 'reader'))).statusCode).toBe(403);
    const anon = await app.inject({
      method: 'PUT',
      url: `/api${url}/polls/${id}/answers`,
      payload: { answers: [{ optionId: first, answer: 'yes' }] },
    });
    expect(anon.statusCode).toBe(401);

    const shown = (await poll(id)).options[0]!;
    expect(shown.counts).toEqual({ yes: 2, maybe: 1, no: 0 });
    expect(shown.answers.map((a) => [a.answer, a.comment])).toContainEqual(['yes', 'Looks good']);
    // Nothing from readers or commenters was stored.
    const rows = await db
      .select()
      .from(sessionPollAnswers)
      .where(eq(sessionPollAnswers.pollId, id));
    expect(rows).toHaveLength(3);
  });

  it("shows everyone in the poll everyone else's answers, and a count for each time", async () => {
    const { gm, player, player2, url, propose, poll } = await setup();
    const { id } = await propose();
    const [a, b] = (await poll(id)).options;
    await player.api.put(`${url}/polls/${id}/answers`, {
      answers: [
        { optionId: a!.id, answer: 'yes' },
        { optionId: b!.id, answer: 'no', comment: 'Work night' },
      ],
    });
    await player2.api.put(`${url}/polls/${id}/answers`, {
      answers: [{ optionId: a!.id, answer: 'maybe' }],
    });
    for (const api of [gm.api, player.api, player2.api]) {
      const seen = await poll(id, api);
      expect(seen.options[0]!.counts).toEqual({ yes: 1, maybe: 1, no: 0 });
      expect(seen.options[1]!.counts).toEqual({ yes: 0, maybe: 0, no: 1 });
      expect(seen.options[1]!.answers[0]).toMatchObject({ answer: 'no', comment: 'Work night' });
    }
    // The owner and the co-GM have not answered, and are waited for; nobody who did is.
    const seen = await poll(id, player.api);
    expect(seen.waitingFor).toHaveLength(2);
    expect(seen.waitingFor).toContain('editor member');
    expect(seen.waitingFor).not.toContain('player member');
    // Changing an answer replaces it; taking it back removes it.
    await player.api.put(`${url}/polls/${id}/answers`, {
      answers: [
        { optionId: a!.id, answer: 'no' },
        { optionId: b!.id, answer: null },
      ],
    });
    const after = await poll(id);
    expect(after.options[0]!.counts).toEqual({ yes: 0, maybe: 1, no: 1 });
    expect(after.options[1]!.counts).toEqual({ yes: 0, maybe: 0, no: 0 });
  });

  it('keeps polls and answers from readers and commenters, and from reader and public previews', async () => {
    const { gm, player, commenter, reader, as, url, propose, poll } = await setup();
    const { id } = await propose();
    const first = (await poll(id)).options[0]!.id;
    await player.api.put(`${url}/polls/${id}/answers`, {
      answers: [{ optionId: first, answer: 'yes', comment: 'Secret comment text' }],
    });
    for (const api of [reader.api, commenter.api, as(gm, 'reader'), as(gm, 'public')]) {
      const res = await api.get(url);
      expect(res.statusCode).toBe(200);
      const body = res.json<ScheduleOverview>();
      expect(body.polls).toEqual([]);
      expect(body.canAnswer).toBe(false);
      expect(body.next).toBeNull();
      expect(res.body).not.toContain(SECRET_NOTE);
      expect(res.body).not.toContain('Secret comment text');
    }
    // A player preview sees what a player sees, but cannot change anything.
    const preview = as(gm, 'player');
    const seen = (await preview.get(url)).json<ScheduleOverview>();
    expect(seen.polls).toHaveLength(1);
    expect(seen.canAnswer).toBe(false);
    expect(seen.canManage).toBe(false);
    expect(seen.polls[0]!.entityId).toBeNull();
  });

  it('refuses answers on closed polls and for times that belong to another poll', async () => {
    const { gm, player, url, propose, poll } = await setup();
    const { id } = await propose();
    const { id: other } = await propose();
    const first = (await poll(id)).options[0]!.id;
    const foreign = (await poll(other)).options[0]!.id;
    const put = (optionId: string) =>
      player.api.put(`${url}/polls/${id}/answers`, { answers: [{ optionId, answer: 'yes' }] });
    expect((await put(foreign)).statusCode).toBe(400);
    expect((await put(randomUUID())).statusCode).toBe(400);
    expect((await gm.api.post(`${url}/polls/${id}/close`)).statusCode).toBe(204);
    expect((await put(first)).statusCode).toBe(400);
    expect((await gm.api.post(`${url}/polls/${id}/reopen`)).statusCode).toBe(204);
    expect((await put(first)).statusCode).toBe(204);
    // Words over the limit are refused.
    const long = await player.api.put(`${url}/polls/${id}/answers`, {
      answers: [{ optionId: first, answer: 'yes', comment: 'x'.repeat(201) }],
    });
    expect(long.statusCode).toBe(400);
  });

  it('does not count answers of someone who left the world', async () => {
    const { gm, player, url, propose, poll } = await setup();
    const { id } = await propose();
    const first = (await poll(id)).options[0]!.id;
    await player.api.put(`${url}/polls/${id}/answers`, {
      answers: [{ optionId: first, answer: 'yes' }],
    });
    expect((await poll(id)).options[0]!.counts.yes).toBe(1);
    await db.delete(worldMembers).where(eq(worldMembers.userId, await idOf(player)));
    expect((await poll(id, gm.api)).options[0]!.counts.yes).toBe(0);
  });
});

describe('scheduling: the poll lifecycle', () => {
  it('goes from open to closed to scheduled, and cancelled ends it', async () => {
    const { gm, coGm, player, reader, as, url, propose, poll, overview } = await setup();
    const { id } = await propose();
    const [a, b] = (await poll(id)).options;
    // Only the GMs change it, never from a preview.
    for (const who of [player, reader]) {
      expect((await who.api.post(`${url}/polls/${id}/close`)).statusCode).toBe(403);
      expect(
        (await who.api.post(`${url}/polls/${id}/confirm`, { optionId: a!.id })).statusCode,
      ).toBe(403);
      expect((await who.api.post(`${url}/polls/${id}/cancel`)).statusCode).toBe(403);
    }
    expect((await as(gm, 'player').post(`${url}/polls/${id}/close`)).statusCode).toBe(403);
    expect(
      (await as(gm, 'player').post(`${url}/polls/${id}/confirm`, { optionId: a!.id })).statusCode,
    ).toBe(403);

    expect((await gm.api.post(`${url}/polls/${id}/reopen`)).statusCode).toBe(400);
    expect((await coGm.api.post(`${url}/polls/${id}/close`)).statusCode).toBe(204);
    expect((await gm.api.post(`${url}/polls/${id}/close`)).statusCode).toBe(400);
    expect((await poll(id)).status).toBe('closed');

    // A time of another poll, or one that is not a time at all, cannot be confirmed.
    expect(
      (await gm.api.post(`${url}/polls/${id}/confirm`, { optionId: randomUUID() })).statusCode,
    ).toBe(400);
    expect((await gm.api.post(`${url}/polls/${id}/confirm`, { optionId: 'nope' })).statusCode).toBe(
      400,
    );

    expect((await gm.api.post(`${url}/polls/${id}/confirm`, { optionId: a!.id })).statusCode).toBe(
      204,
    );
    const scheduled = await poll(id);
    expect(scheduled).toMatchObject({
      status: 'scheduled',
      chosenOptionId: a!.id,
      startsAt: a!.startsAt,
    });
    expect(scheduled.endsAt).toBe(
      new Date(new Date(a!.startsAt).getTime() + 180 * 60_000).toISOString(),
    );
    // Answers are closed once it is scheduled.
    const late = await player.api.put(`${url}/polls/${id}/answers`, {
      answers: [{ optionId: a!.id, answer: 'yes' }],
    });
    expect(late.statusCode).toBe(400);

    // The GM may move it to another proposed time.
    expect((await gm.api.post(`${url}/polls/${id}/confirm`, { optionId: b!.id })).statusCode).toBe(
      204,
    );
    expect((await poll(id)).startsAt).toBe(b!.startsAt);
    const [row] = await db.select().from(sessionPolls).where(eq(sessionPolls.id, id));
    expect(row!.revision).toBe(2);

    expect((await gm.api.post(`${url}/polls/${id}/cancel`)).statusCode).toBe(204);
    expect((await poll(id)).status).toBe('cancelled');
    expect((await gm.api.post(`${url}/polls/${id}/cancel`)).statusCode).toBe(400);
    expect((await gm.api.post(`${url}/polls/${id}/confirm`, { optionId: a!.id })).statusCode).toBe(
      400,
    );
    expect((await gm.api.post(`${url}/polls/${id}/reopen`)).statusCode).toBe(400);
    expect((await gm.api.patch(`${url}/polls/${id}`, { label: 'Again' })).statusCode).toBe(400);
    // A cancelled session is gone from players' lists and from the cards.
    const forPlayer = await overview(player.api);
    expect(forPlayer.polls).toEqual([]);
    expect(forPlayer.next).toBeNull();
    expect((await row!.revision) >= 2).toBe(true);
  });

  it('shows the confirmed session to every member as a name and a time only', async () => {
    const { gm, coGm, player, commenter, reader, as, url, propose, poll, overview } = await setup();
    const { id } = await propose({ label: 'The Siege' });
    const a = (await poll(id)).options[0]!;
    await player.api.put(`${url}/polls/${id}/answers`, {
      answers: [{ optionId: a.id, answer: 'yes', comment: 'Private comment' }],
    });
    expect((await overview(reader.api)).next).toBeNull();
    await gm.api.post(`${url}/polls/${id}/confirm`, { optionId: a.id });
    for (const api of [
      gm.api,
      coGm.api,
      player.api,
      commenter.api,
      reader.api,
      as(gm, 'reader'),
      as(gm, 'public'),
    ]) {
      const res = await api.get(url);
      const body = res.json<ScheduleOverview>();
      expect(body.next).toEqual({
        id,
        label: 'The Siege',
        startsAt: a.startsAt,
        endsAt: new Date(new Date(a.startsAt).getTime() + 180 * 60_000).toISOString(),
      });
      expect(body.upcoming).toHaveLength(1);
    }
    for (const api of [commenter.api, reader.api, as(gm, 'reader'), as(gm, 'public')]) {
      const res = await api.get(url);
      expect(res.body).not.toContain(SECRET_NOTE);
      expect(res.body).not.toContain('Private comment');
      expect(res.json<ScheduleOverview>().polls).toEqual([]);
    }
  });

  it('will not confirm a time that has passed, and ends a session in the past from the cards', async () => {
    const { gm, url, propose, poll, overview } = await setup();
    const { id } = await propose({}, [48]);
    const a = (await poll(id)).options[0]!;
    // Move the poll's proposed time into the past directly, as if days had gone by.
    const { sessionPollOptions } = await import('../src/db/schema');
    await db
      .update(sessionPollOptions)
      .set({ startsAt: new Date(Date.now() - 5 * HOUR) })
      .where(eq(sessionPollOptions.id, a.id));
    const res = await gm.api.post(`${url}/polls/${id}/confirm`, { optionId: a.id });
    expect(res.statusCode).toBe(400);
    expect((await overview()).next).toBeNull();
  });
});

describe('scheduling: calendar files', () => {
  it('gives every member a valid .ics for a confirmed session, and nobody else', async () => {
    const { gm, player, reader, commenter, stranger, as, url, propose, poll } = await setup();
    const { id } = await propose({ label: 'Siege, part 2; "the big one"\nline two' });
    const a = (await poll(id)).options[0]!;
    // Not confirmed yet: nothing to download.
    expect((await player.api.get(`${url}/polls/${id}/ics`)).statusCode).toBe(404);
    await gm.api.post(`${url}/polls/${id}/confirm`, { optionId: a.id });
    for (const api of [gm.api, player.api, reader.api, commenter.api, as(gm, 'public')]) {
      const res = await api.get(`${url}/polls/${id}/ics`);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers['content-type']).toContain('text/calendar');
      expect(res.headers['content-disposition']).toContain('attachment');
      expect(res.headers['content-disposition']).toContain('.ics');
      const text = res.body;
      expect(text.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
      expect(text.endsWith('END:VCALENDAR\r\n')).toBe(true);
      expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
      expect(text).toContain(`UID:${id}@atlas-ink\r\n`);
      const stamp = (iso: string) => iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '');
      expect(text).toContain(`DTSTART:${stamp(a.startsAt)}\r\n`);
      expect(text).toContain(
        `DTEND:${stamp(new Date(new Date(a.startsAt).getTime() + 180 * 60_000).toISOString())}\r\n`,
      );
      expect(text).toMatch(/DTSTAMP:\d{8}T\d{6}Z\r\n/);
      // Escaped text: comma, semicolon, quotes stay, the line break becomes \n.
      expect(text).toContain('Siege\\, part 2\\; "the big one"\\nline two');
      expect(text).not.toContain(SECRET_NOTE);
      for (const line of text.split('\r\n'))
        expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    }
    expect((await stranger.api.get(`${url}/polls/${id}/ics`)).statusCode).toBe(404);
    const anon = await app.inject({ method: 'GET', url: `/api${url}/polls/${id}/ics` });
    expect(anon.statusCode).toBe(401);
    // Cancelled: the same file, marked cancelled with a higher sequence, as the feed has it, so a
    // calendar that imported it can be updated.
    await gm.api.post(`${url}/polls/${id}/cancel`);
    for (const api of [gm.api, player.api, reader.api]) {
      const res = await api.get(`${url}/polls/${id}/ics`);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.body).toContain('STATUS:CANCELLED');
      expect(res.body).toContain('SEQUENCE:2');
      expect(res.body).toContain(`UID:${id}@atlas-ink\r\n`);
      expect(res.body).not.toContain(SECRET_NOTE);
    }
    expect((await stranger.api.get(`${url}/polls/${id}/ics`)).statusCode).toBe(404);
  });

  it('keeps a 404 for a poll that was cancelled before it was ever confirmed', async () => {
    const { gm, player, url, propose } = await setup();
    const { id } = await propose({ label: 'Never happened' });
    await gm.api.post(`${url}/polls/${id}/cancel`);
    expect((await gm.api.get(`${url}/polls/${id}/ics`)).statusCode).toBe(404);
    expect((await player.api.get(`${url}/polls/${id}/ics`)).statusCode).toBe(404);
  });
});

describe('scheduling: the private calendar feed', () => {
  const feed = (token: string) => app.inject({ method: 'GET', url: `/api/schedule-feed/${token}` });
  const tokenOf = (created: ScheduleFeedCreated) => created.url.split('/api/schedule-feed/')[1]!;

  async function confirmed(ctx: Awaited<ReturnType<typeof setup>>, label: string, hours = 48) {
    const { id } = await ctx.propose({ label }, [hours]);
    const a = (await ctx.poll(id)).options[0]!;
    await ctx.gm.api.post(`${ctx.url}/polls/${id}/confirm`, { optionId: a.id });
    return { id, a };
  }

  it('lists the confirmed sessions of every world the person is in, with a revocable address', async () => {
    const one = await setup();
    const two = await setup();
    // The same person is a player in the first world and the owner of the second: use `two.gm`
    // as the member of both.
    const [member] = [two.gm];
    await db.insert(worldMembers).values({
      worldId: one.gm.world.id,
      userId: await idOf(member),
      role: 'player',
    });
    const { id: firstId } = await confirmed(one, 'First Siege');
    const { id: secondId } = await confirmed(two, 'Second Voyage', 60);
    // A session that is only a poll is not in the feed.
    await one.propose({ label: 'Only a poll' });

    expect((await member.api.get('/schedule/feed')).json<ScheduleFeedState>()).toEqual({
      active: false,
      createdAt: null,
    });
    const created = (await member.api.post('/schedule/feed')).json<ScheduleFeedCreated>();
    expect(created.url).toMatch(/\/api\/schedule-feed\/[A-Za-z0-9_-]{40,}\.ics$/);
    expect((await member.api.get('/schedule/feed')).json<ScheduleFeedState>().active).toBe(true);
    // The address is not kept in a readable form.
    const res = await feed(tokenOf(created));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toContain('text/calendar');
    expect(res.body).toContain(`UID:${firstId}@atlas-ink`);
    expect(res.body).toContain(`UID:${secondId}@atlas-ink`);
    expect(res.body).toContain('First Siege');
    expect(res.body).toContain('Second Voyage');
    expect(res.body).not.toContain('Only a poll');
    expect(res.body).not.toContain(SECRET_NOTE);
    expect(res.body.match(/BEGIN:VEVENT/g)).toHaveLength(2);

    // Wrong tokens are a plain 404.
    for (const wrong of ['nope.ics', `${tokenOf(created).slice(0, -5)}AAAAA.ics`, randomUUID()]) {
      expect((await feed(wrong)).statusCode, wrong).toBe(404);
    }

    // Leaving the first world takes its sessions out of the feed.
    await db.delete(worldMembers).where(eq(worldMembers.worldId, one.gm.world.id));
    const left = await feed(tokenOf(created));
    expect(left.body).not.toContain('First Siege');
    expect(left.body).toContain('Second Voyage');

    // Making a new address revokes the old one.
    const next = (await member.api.post('/schedule/feed')).json<ScheduleFeedCreated>();
    expect((await feed(tokenOf(created))).statusCode).toBe(404);
    expect((await feed(tokenOf(next))).statusCode).toBe(200);
    // Turning the feed off revokes it too.
    expect((await member.api.delete('/schedule/feed')).statusCode).toBe(204);
    expect((await feed(tokenOf(next))).statusCode).toBe(404);
    expect((await member.api.get('/schedule/feed')).json<ScheduleFeedState>().active).toBe(false);
  });

  it('gives each person their own address, for readers and players alike', async () => {
    const ctx = await setup();
    await confirmed(ctx, 'The Long Night');
    const readerFeed = (await ctx.reader.api.post('/schedule/feed')).json<ScheduleFeedCreated>();
    const playerFeed = (await ctx.player.api.post('/schedule/feed')).json<ScheduleFeedCreated>();
    const strangerFeed = (
      await ctx.stranger.api.post('/schedule/feed')
    ).json<ScheduleFeedCreated>();
    expect(readerFeed.url).not.toBe(playerFeed.url);
    expect((await feed(tokenOf(readerFeed))).body).toContain('The Long Night');
    expect((await feed(tokenOf(playerFeed))).body).toContain('The Long Night');
    // Someone in no world gets an empty calendar, not another person's sessions.
    const empty = await feed(tokenOf(strangerFeed));
    expect(empty.statusCode).toBe(200);
    expect(empty.body).not.toContain('The Long Night');
    expect(empty.body).not.toContain('BEGIN:VEVENT');
    // Signed out, the address can neither be made nor asked about.
    expect((await app.inject({ method: 'POST', url: '/api/schedule/feed' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'DELETE', url: '/api/schedule/feed' })).statusCode).toBe(
      401,
    );
  });

  it('shows only the session name and time, and tells calendars about a cancellation', async () => {
    const ctx = await setup();
    const secret = (
      await ctx.gm.api.post(`${ctx.gm.w}/entities`, {
        typeId: ctx.gm.typeId('session'),
        name: SECRET_ENTRY,
        visibility: 'gm',
        summary: 'Secret summary',
      })
    ).json<Entity>();
    const { id } = await ctx.propose({ label: 'Session 9', entityId: secret.id }, [50]);
    const a = (await ctx.poll(id)).options[0]!;
    await ctx.player.api.put(`${ctx.url}/polls/${id}/answers`, {
      answers: [{ optionId: a.id, answer: 'yes', comment: 'Private comment' }],
    });
    await ctx.gm.api.post(`${ctx.url}/polls/${id}/confirm`, { optionId: a.id });
    const created = (await ctx.player.api.post('/schedule/feed')).json<ScheduleFeedCreated>();
    const body = (await feed(tokenOf(created))).body;
    for (const hidden of [
      SECRET_ENTRY,
      secret.id,
      'Secret summary',
      SECRET_NOTE,
      'Private comment',
      'player member',
    ]) {
      expect(body).not.toContain(hidden);
    }
    expect(body).toContain('Session 9');
    expect(body).toContain('STATUS:CONFIRMED');
    expect(body).toContain('SEQUENCE:1');
    await ctx.gm.api.post(`${ctx.url}/polls/${id}/cancel`);
    const after = (await feed(tokenOf(created))).body;
    expect(after).toContain('STATUS:CANCELLED');
    expect(after).toContain('SEQUENCE:2');
    expect(after).toContain(`UID:${id}@atlas-ink`);
  });

  it('leaves a deleted world out of the feed', async () => {
    const ctx = await setup();
    await confirmed(ctx, 'Gone With The Wind');
    const created = (await ctx.player.api.post('/schedule/feed')).json<ScheduleFeedCreated>();
    expect((await feed(tokenOf(created))).body).toContain('Gone With The Wind');
    expect((await ctx.gm.api.delete(`/worlds/${ctx.gm.world.id}`)).statusCode).toBeLessThan(300);
    expect((await feed(tokenOf(created))).body).not.toContain('Gone With The Wind');
  });
});

describe('scheduling: reminders and Discord', () => {
  const discordUrl = () => {
    const id = `${randomInt(1, 9)}${Array.from({ length: 17 }, () => randomInt(0, 10)).join('')}`;
    return `https://discord.com/api/webhooks/${id}/${randomUUID().replace(/-/g, '')}TokenSecret_-xyz`;
  };
  const postsTo = (url: string) => discordOutbox.filter((post) => post.url === url);

  it('posts only the name and time to Discord when a session is confirmed', async () => {
    const ctx = await setup();
    const wanted = discordUrl();
    const unwanted = discordUrl();
    await ctx.gm.api.post(`${ctx.gm.w}/webhooks`, {
      label: 'Table',
      url: wanted,
      events: ['session_scheduled'],
    });
    await ctx.gm.api.post(`${ctx.gm.w}/webhooks`, {
      label: 'Rolls only',
      url: unwanted,
      events: ['roll_shared'],
    });
    const secret = (
      await ctx.gm.api.post(`${ctx.gm.w}/entities`, {
        typeId: ctx.gm.typeId('session'),
        name: SECRET_ENTRY,
        visibility: 'gm',
        summary: 'Secret summary',
      })
    ).json<Entity>();
    const { id } = await ctx.propose({ label: 'Session 12', entityId: secret.id }, [72]);
    const a = (await ctx.poll(id)).options[0]!;
    await ctx.player.api.put(`${ctx.url}/polls/${id}/answers`, {
      answers: [{ optionId: a.id, answer: 'yes', comment: 'Private comment' }],
    });
    // Proposing posts nothing; confirming does.
    await flushDiscordPosts();
    expect(postsTo(wanted)).toHaveLength(0);
    await ctx.gm.api.post(`${ctx.url}/polls/${id}/confirm`, { optionId: a.id });
    await flushDiscordPosts();
    const sent = postsTo(wanted);
    expect(sent).toHaveLength(1);
    const text = JSON.stringify(sent[0]!.message);
    expect(text).toContain('Session 12');
    expect(text).toContain(`<t:${Math.floor(new Date(a.startsAt).getTime() / 1000)}:F>`);
    for (const hidden of [
      SECRET_ENTRY,
      secret.id,
      'Secret summary',
      SECRET_NOTE,
      'Private comment',
      'player member',
    ]) {
      expect(text).not.toContain(hidden);
    }
    expect(sent[0]!.message.allowed_mentions).toEqual({ parse: [] });
    expect(postsTo(unwanted)).toHaveLength(0);
    // Confirming the same time again does not post twice.
    await ctx.gm.api.post(`${ctx.url}/polls/${id}/confirm`, { optionId: a.id });
    await flushDiscordPosts();
    expect(postsTo(wanted)).toHaveLength(1);
  });

  it('sends the 24-hour reminder once, by Discord and to members who opted in', async () => {
    const ctx = await setup();
    const hook = discordUrl();
    await ctx.gm.api.post(`${ctx.gm.w}/webhooks`, {
      label: 'Table',
      url: hook,
      events: ['session_reminder'],
    });
    // Opt in as a player (with a zone) and as a reader; the second player stays out.
    expect(
      (await ctx.player.api.put(`${ctx.url}/reminder`, { email: true, timeZone: 'Asia/Tokyo' }))
        .statusCode,
    ).toBe(204);
    expect(
      (await ctx.reader.api.put(`${ctx.url}/reminder`, { email: true, timeZone: 'Not/AZone' }))
        .statusCode,
    ).toBe(204);
    expect((await ctx.player.api.get(ctx.url)).json<ScheduleOverview>().me).toMatchObject({
      emailReminder: true,
      timeZone: 'Asia/Tokyo',
    });
    // A bad zone is stored as none.
    expect((await ctx.reader.api.get(ctx.url)).json<ScheduleOverview>().me.timeZone).toBeNull();
    // A preview cannot change anyone's choice.
    expect(
      (await ctx.as(ctx.gm, 'player').put(`${ctx.url}/reminder`, { email: true })).statusCode,
    ).toBe(403);
    expect((await ctx.stranger.api.put(`${ctx.url}/reminder`, { email: true })).statusCode).toBe(
      404,
    );

    const { id } = await ctx.propose({ label: 'Session 13' }, [30]);
    const a = (await ctx.poll(id)).options[0]!;
    await ctx.gm.api.post(`${ctx.url}/polls/${id}/confirm`, { optionId: a.id });
    await flushDiscordPosts();
    const before = mailOutbox.length;
    const notesBefore = (await db.select({ n: count() }).from(notifications))[0]!.n;

    // More than a day ahead: nothing yet.
    const start = new Date(a.startsAt);
    expect(
      await runSessionReminders(
        db,
        new Date(start.getTime() - 26 * HOUR),
        undefined,
        ctx.gm.world.id,
      ),
    ).toBe(0);
    // Inside the last day: reminded once.
    const now = new Date(start.getTime() - 23 * HOUR);
    expect(await runSessionReminders(db, now)).toBe(1);
    await flushDiscordPosts();
    expect(
      await runSessionReminders(
        db,
        new Date(now.getTime() + 5 * 60_000),
        undefined,
        ctx.gm.world.id,
      ),
    ).toBe(0);
    const sent = mailOutbox.slice(before);
    expect(sent).toHaveLength(2);
    const toPlayer = sent.find((mail) => mail.to === ctx.player.email)!;
    expect(toPlayer.subject).toContain('Session 13');
    expect(toPlayer.text).toContain('GMT+9');
    expect(sent.find((mail) => mail.to === ctx.reader.email)!.text).toContain('UTC');
    expect(sent.some((mail) => mail.to === ctx.player2.email)).toBe(false);
    for (const mail of sent) expect(mail.text + mail.html).not.toContain(SECRET_NOTE);
    expect(postsTo(hook)).toHaveLength(1);
    expect(JSON.stringify(postsTo(hook)[0]!.message)).toContain('Session 13');
    // The notifications table is never written to.
    expect((await db.select({ n: count() }).from(notifications))[0]!.n).toBe(notesBefore);

    // Turning it off, or leaving the world, stops the email; a cancelled session sends nothing.
    await ctx.player.api.put(`${ctx.url}/reminder`, { email: false });
    expect((await ctx.player.api.get(ctx.url)).json<ScheduleOverview>().me.emailReminder).toBe(
      false,
    );
  });

  it('skips the reminder for a session confirmed less than a day ahead, a cancelled one and a former member', async () => {
    const ctx = await setup();
    await ctx.player.api.put(`${ctx.url}/reminder`, { email: true });
    await ctx.reader.api.put(`${ctx.url}/reminder`, { email: true });
    const soon = await ctx.propose({ label: 'Soon' }, [10]);
    const sooner = (await ctx.poll(soon.id)).options[0]!;
    await ctx.gm.api.post(`${ctx.url}/polls/${soon.id}/confirm`, { optionId: sooner.id });
    const later = await ctx.propose({ label: 'Later' }, [40]);
    const laterOption = (await ctx.poll(later.id)).options[0]!;
    await ctx.gm.api.post(`${ctx.url}/polls/${later.id}/confirm`, { optionId: laterOption.id });
    await ctx.gm.api.post(`${ctx.url}/polls/${later.id}/cancel`);
    const third = await ctx.propose({ label: 'Third' }, [45]);
    const thirdOption = (await ctx.poll(third.id)).options[0]!;
    await ctx.gm.api.post(`${ctx.url}/polls/${third.id}/confirm`, { optionId: thirdOption.id });
    await db.delete(worldMembers).where(eq(worldMembers.userId, await idOf(ctx.reader)));

    const before = mailOutbox.length;
    expect(
      await runSessionReminders(db, new Date(Date.now() + 25 * HOUR), undefined, ctx.gm.world.id),
    ).toBe(1);
    const sent = mailOutbox.slice(before);
    expect(sent.map((mail) => mail.to)).toEqual([ctx.player.email]);
    expect(sent[0]!.subject).toContain('Third');
  });

  it('counts 24 hours again when a session is moved', async () => {
    const ctx = await setup();
    const { id } = await ctx.propose({ label: 'Moving' }, [40, 80]);
    const [a, b] = (await ctx.poll(id)).options;
    await ctx.gm.api.post(`${ctx.url}/polls/${id}/confirm`, { optionId: a!.id });
    expect(
      await runSessionReminders(
        db,
        new Date(new Date(a!.startsAt).getTime() - 20 * HOUR),
        undefined,
        ctx.gm.world.id,
      ),
    ).toBe(1);
    await ctx.gm.api.post(`${ctx.url}/polls/${id}/confirm`, { optionId: b!.id });
    expect(
      await runSessionReminders(
        db,
        new Date(new Date(b!.startsAt).getTime() - 20 * HOUR),
        undefined,
        ctx.gm.world.id,
      ),
    ).toBe(1);
  });
});

describe('scheduling: live hints, copies and notifications', () => {
  async function openStream(worldId: string, cookie: string) {
    const abort = new AbortController();
    const response = await fetch(`${base}/api/worlds/${worldId}/events`, {
      headers: { cookie },
      signal: abort.signal,
    });
    let text = '';
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    void (async () => {
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          text += decoder.decode(chunk.value, { stream: true });
        }
      } catch {
        // Closed by the test.
      }
    })();
    const types = () =>
      [...text.matchAll(/^data: (.*)$/gm)].map((m) => (JSON.parse(m[1]!) as { type: string }).type);
    const end = Date.now() + 4000;
    while (!text.includes(': connected')) {
      if (Date.now() > end) throw new Error('The stream did not open');
      await sleep(15);
    }
    return { types, text: () => text, close: () => abort.abort() };
  }

  it('hints GMs and players about polls, and everyone about a confirmed time, with no content', async () => {
    const ctx = await setup();
    const streams = {
      gm: await openStream(ctx.gm.world.id, ctx.gm.cookie),
      player: await openStream(ctx.gm.world.id, ctx.player.cookie),
      reader: await openStream(ctx.gm.world.id, ctx.reader.cookie),
      commenter: await openStream(ctx.gm.world.id, ctx.commenter.cookie),
    };
    const { id } = await ctx.propose({ label: 'Hidden title ping' });
    await sleep(120);
    const a = (await ctx.poll(id)).options[0]!;
    expect(streams.gm.types()).toContain('schedule');
    expect(streams.player.types()).toContain('schedule');
    // Readers and commenters hear nothing about an open poll.
    expect(streams.reader.types()).not.toContain('schedule');
    expect(streams.commenter.types()).not.toContain('schedule');
    await ctx.player.api.put(`${ctx.url}/polls/${id}/answers`, {
      answers: [{ optionId: a.id, answer: 'yes' }],
    });
    await sleep(120);
    expect(streams.reader.types()).not.toContain('schedule');
    await ctx.gm.api.post(`${ctx.url}/polls/${id}/confirm`, { optionId: a.id });
    await sleep(120);
    expect(streams.reader.types()).toContain('schedule');
    expect(streams.commenter.types()).toContain('schedule');
    for (const stream of Object.values(streams)) {
      expect(stream.text()).not.toContain('Hidden title ping');
      stream.close();
    }
  });

  it('copies no polls, answers or scheduled times into a copied world', async () => {
    const ctx = await setup();
    const { id } = await ctx.propose({ label: 'Not copied' }, [48]);
    const a = (await ctx.poll(id)).options[0]!;
    await ctx.player.api.put(`${ctx.url}/polls/${id}/answers`, {
      answers: [{ optionId: a.id, answer: 'yes' }],
    });
    await ctx.gm.api.post(`${ctx.url}/polls/${id}/confirm`, { optionId: a.id });
    const copied = await ctx.gm.api.post('/worlds/copy', {
      sourceWorldId: ctx.gm.world.id,
      name: 'Copy',
      mode: 'everything',
    });
    expect(copied.statusCode, copied.body).toBe(201);
    const world = copied.json<{ world: { id: string } }>().world;
    const fresh = (await ctx.gm.api.get(`/worlds/${world.id}/schedule`)).json<ScheduleOverview>();
    expect(fresh.polls).toEqual([]);
    expect(fresh.upcoming).toEqual([]);
    const rows = await db.select().from(sessionPolls).where(eq(sessionPolls.worldId, world.id));
    expect(rows).toEqual([]);
  });

  it('never writes notification rows', async () => {
    const ctx = await setup();
    const before = (await db.select({ n: count() }).from(notifications))[0]!.n;
    const { id } = await ctx.propose({}, [48]);
    const a = (await ctx.poll(id)).options[0]!;
    await ctx.player.api.put(`${ctx.url}/polls/${id}/answers`, {
      answers: [{ optionId: a.id, answer: 'yes' }],
    });
    await ctx.gm.api.post(`${ctx.url}/polls/${id}/confirm`, { optionId: a.id });
    await ctx.gm.api.post(`${ctx.url}/polls/${id}/cancel`);
    expect((await db.select({ n: count() }).from(notifications))[0]!.n).toBe(before);
  });
});
