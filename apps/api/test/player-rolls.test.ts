import { randomInt, randomUUID } from 'node:crypto';
import { count, eq } from 'drizzle-orm';
import { unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ROLL_LOG_LIMIT,
  type Entity,
  type EntityType,
  type RollLogEntry,
  type RollTable,
  type TableQuestion,
  type TableRollResult,
  type WorldExport,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { rolls } from '../src/db/schema';
import { outbox } from '../src/lib/discord-sender';
import { subscribeWorld, type WorldEvent } from '../src/lib/world-events';
import { flushDiscordPosts } from '../src/modules/webhooks/service';
import {
  apiClient,
  joinWorld,
  signUp,
  signUpWithWorld,
  type ApiClient,
  type TestApp,
} from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const goblin = {
  size: 'Small',
  kind: 'Fey (Goblinoid)',
  alignment: 'Chaotic Neutral',
  ac: 15,
  hp: 10,
  hpFormula: '3d6',
  speed: '30 ft.',
  abilities: { str: 8, dex: 15, con: 10, int: 10, wis: 8, cha: 8 },
  cr: '1/4',
  actions: [
    {
      name: 'Scimitar',
      text: 'Melee Attack Roll: +4, reach 5 ft. Hit: 5 (1d6 + 2) Slashing damage.',
    },
  ],
};

/** A world with a table shared with players, tables kept from them, and creatures of both kinds. */
async function setup() {
  const ctx = await signUpWithWorld(app);
  const { api, w } = ctx;
  const player = await joinWorld(app, ctx.world.id, 'player');
  const other = await joinWorld(app, ctx.world.id, 'player');
  const reader = await joinWorld(app, ctx.world.id, 'reader');
  const commenter = await joinWorld(app, ctx.world.id, 'commenter');
  const coGm = await joinWorld(app, ctx.world.id, 'editor');
  const stranger = await signUp(app, 'Stranger');
  const preview = apiClient(app, ctx.cookie, { 'x-view-as': 'player' });

  const made = await api.post(`${w}/entity-types`, {
    name: 'Creature',
    fieldSchema: [
      { key: 'stat_block', label: 'Stat block', type: 'statBlock', gmOnly: false },
      { key: 'secret_block', label: 'Lair stats', type: 'statBlock', gmOnly: true },
      { key: 'lair', label: 'Lair', type: 'text', gmOnly: true },
    ],
  });
  expect(made.statusCode, made.body).toBe(201);
  const creature = made.json<EntityType>();
  const entry = async (name: string, visibility: string, fields: Record<string, unknown> = {}) => {
    const res = await api.post(`${w}/entities`, { typeId: creature.id, name, visibility, fields });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<Entity>();
  };
  const table = async (name: string, rows: string[], visibility = 'gm') => {
    const res = await api.post(`${w}/tables`, {
      name,
      visibility,
      rows: rows.map((text) => ({ weight: 1, text })),
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<RollTable>();
  };
  const log = async (who: ApiClient) =>
    (await who.get(`${w}/rolls?limit=100`)).json<RollLogEntry[]>();
  return {
    ...ctx,
    player,
    other,
    reader,
    commenter,
    coGm,
    stranger,
    preview,
    creature,
    entry,
    table,
    log,
  };
}

const detail = (res: { json: <T>() => T }) => res.json<RollLogEntry>().detail as TableRollResult;

describe('a player rolls a shared table', () => {
  it('logs the roll as theirs, shown to the table, and tells everyone', async () => {
    const s = await setup();
    const t = await s.table('Rumours', ['The well is poisoned'], 'player');
    const heard: WorldEvent[] = [];
    const stop = subscribeWorld(s.world.id, (event) => heard.push(event));
    const res = await s.player.api.post(`${s.w}/tables/${t.id}/player-roll`, {});
    stop();
    expect(res.statusCode, res.body).toBe(200);
    const roll = res.json<RollLogEntry>();
    expect(roll).toMatchObject({
      kind: 'table',
      visibility: 'player',
      label: 'Rumours',
      rolledBy: { name: 'player member' },
    });
    expect(detail(res).result).toBe('The well is poisoned');
    // The GM, the roller and another player read it; a reader does not (the log is for the game).
    for (const who of [s.api, s.coGm.api, s.player.api, s.other.api]) {
      expect((await s.log(who)).map((r) => r.id)).toContain(roll.id);
    }
    expect(await s.log(s.reader.api)).toEqual([]);
    expect(heard.some((event) => event.type === 'rolls' && !event.gmOnly)).toBe(true);
  });

  it('can be kept to the GM, who alone hears of it', async () => {
    const s = await setup();
    const t = await s.table('Rumours', ['A rumour'], 'player');
    const heard: WorldEvent[] = [];
    const stop = subscribeWorld(s.world.id, (event) => heard.push(event));
    const res = await s.player.api.post(`${s.w}/tables/${t.id}/player-roll`, { visibility: 'gm' });
    stop();
    expect(res.statusCode, res.body).toBe(200);
    const id = res.json<RollLogEntry>().id;
    expect((await s.log(s.api)).map((r) => r.id)).toContain(id);
    for (const who of [s.player.api, s.other.api, s.reader.api]) {
      expect((await s.log(who)).map((r) => r.id)).not.toContain(id);
    }
    expect(heard.filter((event) => event.type === 'rolls').every((event) => event.gmOnly)).toBe(
      true,
    );
    expect(heard.some((event) => event.type === 'rolls')).toBe(true);
  });

  it('also works for a table that is public, and takes answers to its questions', async () => {
    const s = await setup();
    const t = await s.table(
      'Greeting',
      ['{{ask: Mood | calm, angry}}They are {{$Mood}}'],
      'public',
    );
    const questions = await s.player.api.get(`${s.w}/tables/${t.id}/questions`);
    expect(questions.statusCode, questions.body).toBe(200);
    expect(questions.json<TableQuestion[]>()).toEqual([
      { name: 'Mood', choices: ['calm', 'angry'] },
    ]);
    const res = await s.player.api.post(`${s.w}/tables/${t.id}/player-roll`, {
      answers: { Mood: 'angry' },
    });
    expect(detail(res).result).toBe('They are angry');
  });

  it('follows chains into other shared tables', async () => {
    const s = await setup();
    await s.table('Colours', ['red'], 'player');
    const t = await s.table('Cloaks', ['A {{Colours}} cloak'], 'player');
    const res = await s.player.api.post(`${s.w}/tables/${t.id}/player-roll`, {});
    expect(detail(res).result).toBe('A red cloak');
  });

  it('is refused for anyone who is not a player, and for tables players cannot see', async () => {
    const s = await setup();
    const shared = await s.table('Rumours', ['x'], 'player');
    const secret = await s.table('Secret plots', ['The duke did it']);
    const readerTable = await s.table('Reader lore', ['y'], 'reader');
    const url = (id: string) => `${s.w}/tables/${id}/player-roll`;
    for (const who of [s.reader.api, s.commenter.api]) {
      expect((await who.post(url(shared.id), {})).statusCode).toBe(403);
      expect((await who.get(`${s.w}/tables/${shared.id}/questions`)).statusCode).toBe(403);
    }
    // The GM and co-GMs have their own route; this one is the player audience's.
    expect((await s.api.post(url(shared.id), {})).statusCode).toBe(403);
    expect((await s.coGm.api.post(url(shared.id), {})).statusCode).toBe(403);
    // A GM previewing as a player may not roll.
    expect((await s.preview.post(url(shared.id), {})).statusCode).toBe(403);
    // Not a member, and not signed in.
    expect((await s.stranger.api.post(url(shared.id), {})).statusCode).toBe(404);
    const signedOut = await app.inject({
      method: 'POST',
      url: `/api${url(shared.id)}`,
      payload: {},
    });
    expect(signedOut.statusCode).toBe(401);
    // A table kept from players, or shared with readers only, answers like a missing one.
    for (const id of [secret.id, readerTable.id, randomUUID()]) {
      expect((await s.player.api.post(url(id), {})).statusCode).toBe(404);
      expect((await s.player.api.get(`${s.w}/tables/${id}/questions`)).statusCode).toBe(404);
    }
    // The GM's own route is still closed to players, and a player cannot try a roll.
    expect((await s.player.api.post(`${s.w}/tables/${shared.id}/roll`, {})).statusCode).toBe(403);
    expect(
      await db.select({ n: count() }).from(rolls).where(eq(rolls.worldId, s.world.id)),
    ).toEqual([{ n: 0 }]);
  });

  it('is limited per person, more tightly than the GM', async () => {
    const limited = await buildApp({ rateLimits: true });
    try {
      const gm = await signUpWithWorld(limited);
      const player = await joinWorld(limited, gm.world.id, 'player');
      const t = (
        await gm.api.post(`${gm.w}/tables`, {
          name: 'Rumours',
          visibility: 'player',
          rows: [{ weight: 1, text: 'x' }],
        })
      ).json<RollTable>();
      const codes: number[] = [];
      for (let i = 0; i < 62; i++) {
        codes.push((await player.api.post(`${gm.w}/tables/${t.id}/player-roll`, {})).statusCode);
      }
      expect(codes.slice(0, 60).every((code) => code === 200)).toBe(true);
      expect(codes.slice(60)).toEqual([429, 429]);
      // Another person at the same table is counted on their own.
      const second = await joinWorld(limited, gm.world.id, 'player');
      expect((await second.api.post(`${gm.w}/tables/${t.id}/player-roll`, {})).statusCode).toBe(
        200,
      );
    } finally {
      await limited.close();
    }
  });

  it('prunes the roll log like any other roll', async () => {
    const s = await setup();
    const t = await s.table('Rumours', ['x'], 'player');
    await db.insert(rolls).values(
      Array.from({ length: ROLL_LOG_LIMIT }, (_, i) => ({
        worldId: s.world.id,
        kind: 'dice',
        label: `old${i}`,
        summary: 's',
        detail: {},
        createdAt: new Date(Date.now() - 1_000_000 + i),
      })),
    );
    expect((await s.player.api.post(`${s.w}/tables/${t.id}/player-roll`, {})).statusCode).toBe(200);
    const stored = await db
      .select({ label: rolls.label })
      .from(rolls)
      .where(eq(rolls.worldId, s.world.id));
    expect(stored).toHaveLength(ROLL_LOG_LIMIT);
    expect(stored.some((r) => r.label === 'old0')).toBe(false);
    expect(stored.some((r) => r.label === 'Rumours')).toBe(true);
  });

  it('posts a shared roll to Discord, and nothing for a roll kept to the GM', async () => {
    const s = await setup();
    const t = await s.table('Rumours', ['The well is poisoned'], 'player');
    const id = `${randomInt(1, 9)}${Array.from({ length: 17 }, () => randomInt(0, 10)).join('')}`;
    const url = `https://discord.com/api/webhooks/${id}/${randomUUID().replace(/-/g, '')}TokenSecret_-xyz`;
    const hook = await s.api.post(`${s.w}/webhooks`, {
      label: 'Table channel',
      url,
      events: ['roll_shared'],
    });
    expect(hook.statusCode, hook.body).toBe(201);
    await s.player.api.post(`${s.w}/tables/${t.id}/player-roll`, { visibility: 'gm' });
    await flushDiscordPosts();
    expect(outbox.filter((post) => post.url === url)).toHaveLength(0);
    await s.player.api.post(`${s.w}/tables/${t.id}/player-roll`, {});
    await flushDiscordPosts();
    const sent = outbox.filter((post) => post.url === url);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.message.content).toBe('player member rolled on Rumours: The well is poisoned');
  });
});

describe('what a player roll can never reveal', () => {
  it('shows a neutral note for a chain into a table kept from the player', async () => {
    const s = await setup();
    await s.table('Secret plots', ['The duke did it']);
    const t = await s.table('Omens', ['A whisper: {{Secret plots}}'], 'player');

    const res = await s.player.api.post(`${s.w}/tables/${t.id}/player-roll`, {});
    expect(res.statusCode, res.body).toBe(200);
    const result = detail(res);
    expect(result.result).toBe('A whisper: (nothing comes up)');
    expect(result.inline).toEqual([
      { kind: 'none', source: '{{Secret plots}}', reason: 'Nothing comes up' },
    ]);
    expect(res.body).not.toMatch(/duke/i);
    // The log the players read has no trace of the GM-only table's rows.
    expect(JSON.stringify(await s.log(s.other.api))).not.toMatch(/duke/i);

    // A chain into a table that does not exist reads exactly the same: no hint which is which.
    const typo = await s.table('Typos', ['A whisper: {{No such table}}'], 'player');
    const same = detail(await s.player.api.post(`${s.w}/tables/${typo.id}/player-roll`, {}));
    expect(same.result).toBe('A whisper: (nothing comes up)');
    expect(same.inline[0]).toMatchObject({ kind: 'none', reason: 'Nothing comes up' });

    // The GM rolling the same table does use the hidden one.
    const gm = await s.api.post(`${s.w}/tables/${t.id}/roll`, {});
    expect(detail(gm).result).toBe('A whisper: The duke did it');
  });

  it('keeps a hidden table out of names and question choices too', async () => {
    const s = await setup();
    await s.table('Secret plots', ['Mordain', 'Valdrix', 'Corbett', 'Ysolde']);
    const names = await s.table('Names', ['{{name: Secret plots}}'], 'player');
    const res = await s.player.api.post(`${s.w}/tables/${names.id}/player-roll`, {});
    expect(res.statusCode, res.body).toBe(200);
    // The same neutral note as a chain into a hidden table, not the literal `{{name: …}}` text.
    expect(detail(res).result).toBe('(nothing comes up)');
    expect(detail(res).inline[0]).toMatchObject({ kind: 'none', reason: 'Nothing comes up' });
    expect(res.body).not.toMatch(/Mordain|Valdrix|Corbett|Ysolde/);
    // A name list from a table that does not exist reads exactly the same.
    const typo = await s.table('Typo names', ['{{name: No such table}}'], 'player');
    const same = await s.player.api.post(`${s.w}/tables/${typo.id}/player-roll`, {});
    expect(detail(same).result).toBe('(nothing comes up)');

    const asking = await s.table('Asking', ['{{ask: Who | Secret plots}}{{$Who}}'], 'player');
    const questions = await s.player.api.get(`${s.w}/tables/${asking.id}/questions`);
    expect(questions.statusCode).toBe(200);
    expect(questions.body).not.toMatch(/Mordain|Valdrix|Corbett|Ysolde/);
    // The GM is offered the real choices.
    const gmQuestions = (await s.api.get(`${s.w}/tables/${asking.id}/questions`)).json<
      TableQuestion[]
    >();
    expect(gmQuestions[0]!.choices).toEqual(['Mordain', 'Valdrix', 'Corbett', 'Ysolde']);
  });

  it('picks entries only among the ones the player can see, even in a roll kept to the GM', async () => {
    const s = await setup();
    await s.entry('Wolf', 'player', { stat_block: goblin });
    await s.entry('Bog Beast', 'public');
    const hydra = await s.entry('Hidden Hydra', 'gm', { lair: 'Hollow Oak' });
    const direWolf = await s.entry('Dire Wolf', 'gm');
    const onlyHidden = await s.table(
      'Hidden hunt',
      ['{{entry: Creature where Lair = hollow oak}}'],
      'player',
    );
    const t = await s.table('Hunt', ['You meet {{entry: Creature}}.'], 'player');
    for (let i = 0; i < 20; i++) {
      for (const visibility of ['player', 'gm']) {
        const res = await s.player.api.post(`${s.w}/tables/${t.id}/player-roll`, { visibility });
        const result = detail(res);
        expect(['You meet Wolf.', 'You meet Bog Beast.']).toContain(result.result);
        expect(res.body).not.toMatch(/Hydra|Dire/);
      }
    }
    // A pick that could only match a GM-only entry or a GM-only field comes up empty.
    const none = await s.player.api.post(`${s.w}/tables/${onlyHidden.id}/player-roll`, {});
    expect(detail(none).result).toBe('(no matching entry)');
    expect(none.body).not.toMatch(/Hydra|Hollow/);
    for (const who of [s.player.api, s.other.api]) {
      const seen = JSON.stringify(await s.log(who));
      expect(seen).not.toContain(hydra.id);
      expect(seen).not.toContain(direWolf.id);
      expect(seen).not.toMatch(/Hydra|Dire/);
    }
  });
});

describe('trying a table without logging it', () => {
  it('shows a result for a GM and a co-GM, and writes nothing, announces nothing, posts nothing', async () => {
    const s = await setup();
    const t = await s.table('Loot', ['A gold ring']);
    const heard: WorldEvent[] = [];
    const stop = subscribeWorld(s.world.id, (event) => heard.push(event));
    const url = `https://discord.com/api/webhooks/${randomInt(1, 9)}${'1'.repeat(17)}/${randomUUID().replace(/-/g, '')}TokenSecret_-xyz`;
    await s.api.post(`${s.w}/webhooks`, { label: 'Table', url, events: ['roll_shared'] });
    for (const who of [s.api, s.coGm.api]) {
      // Even one marked to be shown to the players is only a try.
      for (const visibility of [undefined, 'player']) {
        const res = await who.post(`${s.w}/tables/${t.id}/roll`, { test: true, visibility });
        expect(res.statusCode, res.body).toBe(200);
        const entry = res.json<RollLogEntry>();
        expect(entry).toMatchObject({ kind: 'table', label: 'Loot', visibility: 'gm' });
        expect((entry.detail as TableRollResult).result).toBe('A gold ring');
      }
    }
    await flushDiscordPosts();
    stop();
    expect(
      await db.select({ n: count() }).from(rolls).where(eq(rolls.worldId, s.world.id)),
    ).toEqual([{ n: 0 }]);
    expect(await s.log(s.api)).toEqual([]);
    expect(heard.filter((event) => event.type === 'rolls')).toEqual([]);
    expect(outbox.filter((post) => post.url === url)).toHaveLength(0);

    // A real roll right after still logs and tells.
    const real = await s.api.post(`${s.w}/tables/${t.id}/roll`, {});
    expect(real.statusCode).toBe(200);
    expect(await s.log(s.api)).toHaveLength(1);
  });

  it('can use everything the GM can see, answers questions, and a failure is still an error', async () => {
    const s = await setup();
    await s.entry('Hidden Hydra', 'gm');
    const t = await s.table('Hunt', ['{{entry: Creature}} and {{ask: Who | Ann}}{{$Who}}']);
    const res = await s.api.post(`${s.w}/tables/${t.id}/roll`, {
      test: true,
      answers: { Who: 'Bo' },
    });
    expect(detail(res).result).toBe('Hidden Hydra and Bo');
    const empty = await s.table('Empty', []);
    expect((await s.api.post(`${s.w}/tables/${empty.id}/roll`, { test: true })).statusCode).toBe(
      400,
    );
  });

  it('is not a way for a player to roll without being logged', async () => {
    const s = await setup();
    const t = await s.table('Rumours', ['x'], 'player');
    expect((await s.player.api.post(`${s.w}/tables/${t.id}/roll`, { test: true })).statusCode).toBe(
      403,
    );
    expect((await s.reader.api.post(`${s.w}/tables/${t.id}/roll`, { test: true })).statusCode).toBe(
      403,
    );
    expect((await s.preview.post(`${s.w}/tables/${t.id}/roll`, { test: true })).statusCode).toBe(
      403,
    );
    // A test flag on a player's own roll is ignored: it is logged like any other.
    const res = await s.player.api.post(`${s.w}/tables/${t.id}/player-roll`, { test: true });
    expect(res.statusCode).toBe(200);
    expect(await s.log(s.player.api)).toHaveLength(1);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api${s.w}/tables/${t.id}/roll`,
          payload: { test: true },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (await s.stranger.api.post(`${s.w}/tables/${t.id}/roll`, { test: true })).statusCode,
    ).toBe(404);
  });
});

describe('a player rolls from a stat block', () => {
  const url = (s: { w: string }, id: string) => `${s.w}/entities/${id}/stat-roll`;
  const body = { expression: '1d20+4', what: 'Scimitar attack' };

  it('logs the roll as theirs, with the creature and what was rolled, for the whole table', async () => {
    const s = await setup();
    const wolf = await s.entry('Goblin Warrior', 'player', { stat_block: goblin });
    const res = await s.player.api.post(url(s, wolf.id), body);
    expect(res.statusCode, res.body).toBe(200);
    const roll = res.json<RollLogEntry>();
    expect(roll).toMatchObject({
      kind: 'dice',
      visibility: 'player',
      label: 'Goblin Warrior: Scimitar attack',
      rolledBy: { name: 'player member' },
    });
    expect(roll.summary).toContain('1d20+4');
    for (const who of [s.api, s.other.api, s.player.api]) {
      expect((await s.log(who)).map((r) => r.label)).toContain('Goblin Warrior: Scimitar attack');
    }
    expect(await s.log(s.reader.api)).toEqual([]);
    // Kept to the GM, the label stays, and only the GM reads the roll.
    const quiet = await s.player.api.post(url(s, wolf.id), { ...body, visibility: 'gm' });
    expect(quiet.json<RollLogEntry>()).toMatchObject({
      visibility: 'gm',
      label: 'Goblin Warrior: Scimitar attack',
    });
    expect((await s.log(s.other.api)).filter((r) => r.visibility === 'gm')).toEqual([]);
    expect((await s.log(s.api)).filter((r) => r.visibility === 'gm')).toHaveLength(1);
  });

  it('names the creature itself, whatever the player sends, and cuts it to the label length', async () => {
    const s = await setup();
    await s.entry('Secret Lich', 'gm', { stat_block: goblin });
    const shown = await s.entry('A'.repeat(100), 'public', { stat_block: goblin });
    const res = await s.player.api.post(url(s, shown.id), {
      expression: 'd20',
      what: 'Dex save',
      label: 'Secret Lich: Dex save',
      name: 'Secret Lich',
    });
    expect(res.statusCode, res.body).toBe(200);
    const label = res.json<RollLogEntry>().label;
    expect(label.length).toBeLessThanOrEqual(80);
    expect(label.startsWith('AAAA')).toBe(true);
    expect(label).not.toMatch(/Lich/);
  });

  it('never rolls from a stat block, an entry or a stat block the GM kept back', async () => {
    const s = await setup();
    const secretEntry = await s.entry('Dragon Lich', 'gm', { stat_block: goblin });
    const secretField = await s.entry('Visible Lich', 'player', { secret_block: goblin });
    const noBlock = await s.entry('Plain creature', 'player', { lair: 'Cave' });
    const readerOnly = await s.entry('Reader creature', 'reader', { stat_block: goblin });
    for (const id of [secretEntry.id, secretField.id, noBlock.id, readerOnly.id, randomUUID()]) {
      const res = await s.player.api.post(url(s, id), body);
      expect(res.statusCode, `${id}: ${res.body}`).toBe(404);
    }
    expect(await s.log(s.api)).toEqual([]);
    // Another world's entry is not reachable either.
    const elsewhere = await signUpWithWorld(app, 'Elsewhere');
    const theirs = await elsewhere.api.post(`${elsewhere.w}/entities`, {
      typeId: elsewhere.typeId('character'),
      name: 'Foreign',
      visibility: 'player',
    });
    expect((await s.player.api.post(url(s, theirs.json<Entity>().id), body)).statusCode).toBe(404);
  });

  it('rolls from a GM-only stat block the GM showed on this entry, until it is hidden again', async () => {
    const s = await setup();
    const lich = await s.entry('Visible Lich', 'player', { secret_block: goblin });
    expect((await s.player.api.post(url(s, lich.id), body)).statusCode).toBe(404);
    const shown = await s.api.patch(`${s.w}/entities/${lich.id}`, {
      revealedFields: ['secret_block'],
    });
    expect(shown.statusCode, shown.body).toBe(200);
    const res = await s.player.api.post(url(s, lich.id), body);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<RollLogEntry>().label).toBe('Visible Lich: Scimitar attack');
    await s.api.patch(`${s.w}/entities/${lich.id}`, { revealedFields: [] });
    expect((await s.player.api.post(url(s, lich.id), body)).statusCode).toBe(404);
  });

  it('is for players: refused for readers, commenters, GMs, previews, strangers and signed-out callers', async () => {
    const s = await setup();
    const wolf = await s.entry('Goblin Warrior', 'public', { stat_block: goblin });
    for (const who of [s.reader.api, s.commenter.api, s.api, s.coGm.api, s.preview]) {
      expect((await who.post(url(s, wolf.id), body)).statusCode).toBe(403);
    }
    expect((await s.stranger.api.post(url(s, wolf.id), body)).statusCode).toBe(404);
    const out = await app.inject({ method: 'POST', url: `/api${url(s, wolf.id)}`, payload: body });
    expect(out.statusCode).toBe(401);
    expect(await s.log(s.api)).toEqual([]);
  });

  it('refuses bad dice and a missing note', async () => {
    const s = await setup();
    const wolf = await s.entry('Goblin Warrior', 'player', { stat_block: goblin });
    expect(
      (await s.player.api.post(url(s, wolf.id), { ...body, expression: 'nope' })).statusCode,
    ).toBe(400);
    expect((await s.player.api.post(url(s, wolf.id), { expression: 'd20' })).statusCode).toBe(400);
    expect(
      (await s.player.api.post(url(s, wolf.id), { ...body, what: 'x'.repeat(61) })).statusCode,
    ).toBe(400);
  });
});

describe('currencies in the world export', () => {
  const gold = {
    id: 'gold',
    name: 'Gold',
    rate: 1,
    hidden: false,
    units: [
      { name: 'gold piece', abbreviation: 'gp', value: 1 },
      { name: 'silver piece', abbreviation: 'sp', value: 0.1 },
    ],
  };
  const token = {
    id: 'token',
    name: 'Guild token',
    rate: 25,
    hidden: true,
    units: [{ name: 'token', abbreviation: 'tk', value: 1 }],
  };

  const exportFor = async (api: ApiClient, w: string, audience?: string) => {
    const res = await api.get(`${w}/export${audience ? `?audience=${audience}` : ''}`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<WorldExport>();
  };

  it('is in the GM copy, hidden ones included, and an empty list when there are none', async () => {
    const s = await setup();
    expect((await exportFor(s.api, s.w)).currencies).toEqual([]);
    expect((await s.api.put(`${s.w}/currencies`, { currencies: [gold, token] })).statusCode).toBe(
      200,
    );
    const data = await exportFor(s.api, s.w);
    expect(data.currencies?.map((c) => [c.id, c.hidden, c.units.length])).toEqual([
      ['gold', false, 2],
      ['token', true, 1],
    ]);
    expect(data.currencies![0]).toMatchObject({ name: 'Gold', rate: 1 });
    // A co-GM exports it the same.
    expect((await exportFor(s.coGm.api, s.w)).currencies).toHaveLength(2);
    // The calendar in the same export is unchanged, and carries no currencies of its own.
    expect(JSON.stringify(data.calendar)).not.toContain('currencies');
  });

  it('leaves hidden currencies out of every audience copy, as it does for the app', async () => {
    const s = await setup();
    await s.api.put(`${s.w}/currencies`, { currencies: [gold, token] });
    for (const audience of ['player', 'reader', 'public']) {
      const data = await exportFor(s.api, s.w, audience);
      expect(
        data.currencies?.map((c) => c.id),
        audience,
      ).toEqual(['gold']);
      expect(JSON.stringify(data), audience).not.toMatch(/Guild token|tk\b/);
    }
    // Players and readers cannot export at all.
    expect((await s.player.api.get(`${s.w}/export?audience=player`)).statusCode).toBe(403);
    expect((await s.reader.api.get(`${s.w}/export?audience=reader`)).statusCode).toBe(403);
  });

  it('adds a Currencies note to the Markdown copy, and the same JSON inside it', async () => {
    const s = await setup();
    await s.api.put(`${s.w}/currencies`, { currencies: [gold, token] });
    const files = async (audience?: string) => {
      const res = await s.api.get(
        `${s.w}/export/markdown${audience ? `?audience=${audience}` : ''}`,
      );
      expect(res.statusCode, res.body).toBe(200);
      return Object.fromEntries(
        Object.entries(unzipSync(new Uint8Array(res.rawPayload))).map(([name, bytes]) => [
          name,
          new TextDecoder().decode(bytes),
        ]),
      );
    };
    const gm = await files();
    const note = Object.entries(gm).find(([name]) => name.endsWith('Currencies.md'))![1];
    expect(note).toContain('## Gold');
    expect(note).toContain('silver piece (sp): worth 0.1');
    expect(note).toContain('## Guild token');
    expect(note).toContain('Hidden from players.');
    const player = await files('player');
    const playerNote = Object.entries(player).find(([name]) => name.endsWith('Currencies.md'))![1];
    expect(playerNote).toContain('## Gold');
    expect(Object.values(player).join('\n')).not.toMatch(/Guild token/);

    // A world without currencies has no note at all.
    const bare = await signUpWithWorld(app);
    const res = await bare.api.get(`${bare.w}/export/markdown`);
    expect(
      Object.keys(unzipSync(new Uint8Array(res.rawPayload))).some((n) =>
        n.endsWith('Currencies.md'),
      ),
    ).toBe(false);
  });
});
