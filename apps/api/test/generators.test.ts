import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  Entity,
  EntityType,
  RollLogEntry,
  RollTable,
  Tag,
  TableQuestion,
  TableRollResult,
} from '@atlas/shared';
import { buildApp } from '../src/app';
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

/** A world with creatures and characters, some of them the players must never hear about. */
async function setup() {
  const ctx = await signUpWithWorld(app);
  const { api, w } = ctx;
  const player = await joinWorld(app, ctx.world.id, 'player');
  const commenter = await joinWorld(app, ctx.world.id, 'commenter');
  const reader = await joinWorld(app, ctx.world.id, 'reader');
  const coGm = await joinWorld(app, ctx.world.id, 'editor');
  const stranger = await signUp(app, 'Stranger');

  const made = await api.post(`${w}/entity-types`, {
    name: 'Creature',
    fieldSchema: [
      { key: 'habitat', label: 'Habitat', type: 'text' },
      { key: 'lair', label: 'Lair', type: 'text', gmOnly: true },
    ],
  });
  expect(made.statusCode, made.body).toBe(201);
  const creature = made.json<EntityType>();
  const character = ctx.types.find((t) => t.key === 'character')!;

  const tag = async (name: string) => (await api.post(`${w}/tags`, { name })).json<Tag>();
  const tags = {
    forest: await tag('forest'),
    swamp: await tag('swamp'),
    secret: await tag('secret'),
    elf: await tag('elf'),
    zed: await tag('zed'),
  };
  const entry = async (
    type: EntityType,
    name: string,
    visibility: 'gm' | 'player' | 'public' | 'reader',
    tagNames: (keyof typeof tags)[] = [],
    fields: Record<string, unknown> = {},
  ) => {
    const res = await api.post(`${w}/entities`, { typeId: type.id, name, visibility, fields });
    expect(res.statusCode, res.body).toBe(201);
    const entity = res.json<Entity>();
    for (const t of tagNames) {
      expect((await api.put(`${w}/entities/${entity.id}/tags/${tags[t].id}`)).statusCode).toBe(200);
    }
    return entity;
  };

  const wolf = await entry(creature, 'Wolf', 'player', ['forest'], { habitat: 'Forest' });
  const direWolf = await entry(creature, 'Dire Wolf', 'gm', ['forest'], {
    habitat: 'Forest',
    lair: 'Hollow Oak',
  });
  const bog = await entry(creature, 'Bog Beast', 'public', ['swamp'], { habitat: 'Swamp' });
  const hydra = await entry(creature, 'Hidden Hydra', 'gm', ['secret'], { habitat: 'Cave' });
  for (const name of ['Aelindra', 'Faelar', 'Silvanis', 'Thalion']) {
    await entry(character, name, 'player', ['elf']);
  }
  // Only the GM knows these names: their letters (z, q, x, j) are in no other name.
  for (const name of ['Zaqxjar', 'Qozjax', 'Xajqoz']) {
    await entry(character, name, 'gm', ['elf', 'zed']);
  }

  const table = async (name: string, rows: string[], extra: object = {}) => {
    const res = await api.post(`${w}/tables`, {
      name,
      rows: rows.map((text) => ({ weight: 1, text })),
      ...extra,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<RollTable>();
  };
  const roll = async (id: string, body: object = {}, who: ApiClient = api) => {
    const res = await who.post(`${w}/tables/${id}/roll`, body);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<RollLogEntry>().detail as TableRollResult;
  };
  return {
    ...ctx,
    player,
    commenter,
    reader,
    coGm,
    stranger,
    creature,
    character,
    tags,
    entry,
    entries: { wolf, direWolf, bog, hydra },
    table,
    roll,
  };
}

describe('picking entries from the world', () => {
  it('links the entry picked, among everything the GM can see', async () => {
    const { table, roll, entries } = await setup();
    const t = await table('Hunt', ['You find {{entry: Creature #secret}}.']);
    const result = await roll(t.id);
    expect(result.result).toBe('You find Hidden Hydra.');
    expect(result.parts).toContainEqual({ entry: { id: entries.hydra.id, name: 'Hidden Hydra' } });
  });

  it('never gives players a GM-only entry in a roll shown to them', async () => {
    const { api, w, table, roll, player, entries } = await setup();
    const t = await table('Hunt', ['{{entry: Creature}}']);
    for (let i = 0; i < 25; i++) {
      const result = await roll(t.id, { visibility: 'player' });
      expect(['Wolf', 'Bog Beast']).toContain(result.result);
      expect(result.result).not.toMatch(/Hydra|Dire/);
    }
    // Neither the log the players read, nor anything else they are sent, says the others exist.
    const asPlayer = (await player.api.get(`${w}/rolls?limit=50`)).body;
    expect(asPlayer).not.toMatch(/Hydra|Dire Wolf|Hollow/);
    expect(asPlayer).not.toContain(entries.hydra.id);
    expect(asPlayer).not.toContain(entries.direWolf.id);
    // A roll kept to the GM may use them, and the player never sees that roll.
    const secret = await table('Secret hunt', ['{{entry: Creature #secret}}']);
    const mine = await roll(secret.id, { visibility: 'gm' });
    expect(mine.result).toBe('Hidden Hydra');
    expect((await player.api.get(`${w}/rolls?limit=50`)).body).not.toMatch(/Hydra/);
    expect((await api.get(`${w}/rolls?limit=50`)).body).toMatch(/Hydra/);
  });

  it('answers a shared roll that could only match a hidden entry as if none existed', async () => {
    const { table, roll } = await setup();
    const t = await table('Hidden only', ['{{entry: Creature #secret}}']);
    const shared = await roll(t.id, { visibility: 'player' });
    expect(shared.result).toBe('(no matching entry)');
    expect(shared.inline).toEqual([
      { kind: 'none', source: '{{entry: Creature #secret}}', reason: 'No matching entry' },
    ]);
    expect(shared.parts).toBeUndefined();
    expect(JSON.stringify(shared)).not.toMatch(/Hydra/);
    // The same words, with a type that really does not exist, say something different.
    const typo = await table('Typo', ['{{entry: Monster}}']);
    expect((await roll(typo.id, { visibility: 'player' })).inline[0]).toMatchObject({
      kind: 'missing',
    });
  });

  it('filters by a field, but a field only the GM sees cannot be used by a shared roll', async () => {
    const { table, roll } = await setup();
    const open = await table('By habitat', ['{{entry: Creature where Habitat = swamp}}']);
    expect((await roll(open.id, { visibility: 'player' })).result).toBe('Bog Beast');
    const lair = await table('By lair', ['{{entry: Creature where Lair = hollow oak}}']);
    expect((await roll(lair.id)).result).toBe('Dire Wolf');
    // The players' roll cannot even tell that a Lair field exists.
    expect((await roll(lair.id, { visibility: 'player' })).result).toBe('(no matching entry)');
  });

  it('does not pick trashed entries', async () => {
    const { api, w, table, roll, entries } = await setup();
    const t = await table('Bogs', ['{{entry: Creature #swamp}}']);
    expect((await roll(t.id)).result).toBe('Bog Beast');
    await api.delete(`${w}/entities/${entries.bog.id}`);
    expect((await roll(t.id)).result).toBe('(no matching entry)');
  });
});

describe('asking questions', () => {
  it('lists the questions of a table and of the tables it chains to, with choices', async () => {
    const { api, w, table } = await setup();
    await table('Culture', ['Elvish', 'Dwarven']);
    await table('Inner', ['{{ask: Mood | calm, angry}}{{$Mood}}']);
    const t = await table('Outer', ['{{ask: Culture}}{{Inner}}']);
    const res = await api.get(`${w}/tables/${t.id}/questions`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<TableQuestion[]>()).toEqual([
      { name: 'Culture', choices: ['Elvish', 'Dwarven'] },
      { name: 'Mood', choices: ['calm', 'angry'] },
    ]);
    const plain = await table('Plain', ['Nothing to ask']);
    expect((await api.get(`${w}/tables/${plain.id}/questions`)).json()).toEqual([]);
  });

  it('uses the answers, in chained tables and filters, and answers a blank one itself', async () => {
    const { table, roll } = await setup();
    await table('Inner', ['a {{$Terrain}} place']);
    const t = await table('Meeting', [
      '{{ask: Terrain | forest, swamp}}{{entry: Creature #$Terrain}} in {{Inner}}',
    ]);
    expect((await roll(t.id, { answers: { Terrain: 'swamp' } })).result).toBe(
      'Bog Beast in a swamp place',
    );
    const blank = (await roll(t.id, { visibility: 'player' })).result;
    expect(['Wolf in a forest place', 'Bog Beast in a swamp place']).toContain(blank);
  });

  it('refuses too many or too long answers', async () => {
    const { api, w, table } = await setup();
    const t = await table('Plain', ['x']);
    const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`q${i}`, 'a']));
    expect((await api.post(`${w}/tables/${t.id}/roll`, { answers: many })).statusCode).toBe(400);
    expect(
      (await api.post(`${w}/tables/${t.id}/roll`, { answers: { q: 'a'.repeat(201) } })).statusCode,
    ).toBe(400);
  });
});

describe('making names', () => {
  it('learns from a table of names and is not a copy of one', async () => {
    const { table, roll } = await setup();
    const names = ['Aelindra', 'Faelar', 'Silvanis', 'Thalion', 'Elowen', 'Caelith'];
    await table('Elvish names', names);
    const t = await table('Elf', ['{{name: Elvish names}}']);
    for (let i = 0; i < 10; i++) {
      const { result } = await roll(t.id);
      expect(result).toMatch(/^\p{Lu}\p{Ll}+$/u);
      expect(names.map((n) => n.toLowerCase())).not.toContain(result.toLowerCase());
    }
  });

  it('learns from entries, but only from names the roll may see', async () => {
    const { table, roll } = await setup();
    const t = await table('Elf name', ['{{name: entries Character #elf}}']);
    // Shared with the players: trained on the four elves they know. The GM-only elves have the
    // letters z, q, x and j, which no player-visible name has, so they can never show up.
    for (let i = 0; i < 30; i++) {
      const { result } = await roll(t.id, { visibility: 'player' });
      expect(result).toMatch(/^\p{Lu}\p{Ll}+$/u);
      expect(result.toLowerCase()).not.toMatch(/[zqxj]/);
    }
    // Only the GM-only names carry the tag zed: kept to the GM they are the training...
    const hidden = await table('Hidden name', ['{{name: entries Character #zed}}']);
    const mine = await roll(hidden.id);
    expect(mine.result.toLowerCase()).toMatch(/^[zaqxjor]+$/);
    // ... and a shared roll finds nothing to learn from, and says nothing about why.
    const shared = await roll(hidden.id, { visibility: 'player' });
    expect(shared.inline[0]).toMatchObject({ kind: 'missing' });
    expect(JSON.stringify(shared)).not.toMatch(/Zaqxjar|Qozjax|Xajqoz/);
  });

  it('makes a name from the table the answer picks', async () => {
    const { table, roll } = await setup();
    await table('Dwarven names', ['Thorgrim', 'Dagna', 'Brokk', 'Hilde']);
    const t = await table('NPC', [
      '{{ask: Culture | Dwarven}}{{name: $Culture names}} ({{$Culture}})',
    ]);
    expect((await roll(t.id, { answers: { culture: 'Dwarven' } })).result).toMatch(
      /^\p{Lu}\p{Ll}+ \(Dwarven\)$/u,
    );
  });
});

describe('who can roll, ask and save', () => {
  it('lets the GM and a co-GM, and nobody else, roll a table that reads the world', async () => {
    const s = await setup();
    const t = await s.table('Hunt', ['{{entry: Creature}}']);
    const url = `${s.w}/tables/${t.id}/roll`;
    for (const who of [s.api, s.coGm.api]) {
      expect((await who.post(url, {})).statusCode).toBe(200);
      expect((await who.get(`${s.w}/tables/${t.id}/questions`)).statusCode).toBe(200);
    }
    for (const who of [s.player.api, s.commenter.api, s.reader.api]) {
      expect((await who.post(url, {})).statusCode).toBe(403);
    }
    // Questions are asked of whoever may roll: a player is told nothing of a table kept from them.
    expect((await s.player.api.get(`${s.w}/tables/${t.id}/questions`)).statusCode).toBe(404);
    for (const who of [s.commenter.api, s.reader.api]) {
      expect((await who.get(`${s.w}/tables/${t.id}/questions`)).statusCode).toBe(403);
    }
    const outsider = s.stranger.api;
    expect((await outsider.post(url, {})).statusCode).toBe(404);
    expect((await outsider.get(`${s.w}/tables/${t.id}/questions`)).statusCode).toBe(404);
    const signedOut = apiClient(app, '');
    expect((await signedOut.post(url, {})).statusCode).toBe(401);
    expect((await signedOut.get(`${s.w}/tables/${t.id}/questions`)).statusCode).toBe(401);
  });

  it('does not let a GM previewing the world as a player roll or ask', async () => {
    const s = await setup();
    const t = await s.table('Hunt', ['{{entry: Creature}}']);
    const preview = apiClient(app, s.cookie, { 'x-view-as': 'player' });
    expect((await preview.post(`${s.w}/tables/${t.id}/roll`, {})).statusCode).toBe(403);
    expect((await preview.get(`${s.w}/tables/${t.id}/questions`)).statusCode).toBe(403);
    expect((await preview.get(`${s.w}/tables/examples`)).statusCode).toBe(403);
  });

  it('saves a roll as an entry: summary, linked body, GM-only, for GMs only', async () => {
    const s = await setup();
    const t = await s.table('Hunt', [
      'A hunter finds {{entry: Creature #swamp}}.\nIt is [[1d4]] hours old.',
    ]);
    const rolled = (await s.api.post(`${s.w}/tables/${t.id}/roll`, {})).json<RollLogEntry>();
    const url = `${s.w}/rolls/${rolled.id}/entry`;
    const typeId = s.typeId('lore_article');

    for (const who of [s.player.api, s.commenter.api, s.reader.api]) {
      expect((await who.post(url, { typeId, name: 'X' })).statusCode).toBe(403);
    }
    expect((await s.stranger.api.post(url, { typeId, name: 'X' })).statusCode).toBe(404);
    expect((await apiClient(app, '').post(url, { typeId, name: 'X' })).statusCode).toBe(401);
    const preview = apiClient(app, s.cookie, { 'x-view-as': 'player' });
    expect((await preview.post(url, { typeId, name: 'X' })).statusCode).toBe(403);

    expect((await s.api.post(url, { typeId, name: '  ' })).statusCode).toBe(400);
    expect((await s.api.post(url, { name: 'X' })).statusCode).toBe(400);
    expect(
      (await s.api.post(url, { typeId: '11111111-1111-4111-8111-111111111111', name: 'X' }))
        .statusCode,
    ).toBe(404);

    const res = await s.coGm.api.post(url, { typeId, name: 'A day at the bog' });
    expect(res.statusCode, res.body).toBe(201);
    const entity = res.json<Entity>();
    expect(entity).toMatchObject({
      name: 'A day at the bog',
      typeId,
      visibility: 'gm',
      summary: 'A hunter finds Bog Beast.',
    });
    const body = JSON.stringify(entity.body);
    expect(body).toContain(`/w/${s.world.slug}/e/${s.entries.bog.id}`);
    expect(body).toMatch(/It is [1-4] hours old./);
    // The new entry opens, and a player cannot see it.
    expect((await s.api.get(`${s.w}/entities/${entity.id}`)).statusCode).toBe(200);
    expect((await s.player.api.get(`${s.w}/entities/${entity.id}`)).statusCode).toBe(404);
  });

  it('saves a short plain result as a summary alone, and refuses dice and other worlds', async () => {
    const s = await setup();
    const t = await s.table('Weather', ['Rain']);
    const rolled = (await s.api.post(`${s.w}/tables/${t.id}/roll`, {})).json<RollLogEntry>();
    const typeId = s.typeId('lore_article');
    const res = await s.api.post(`${s.w}/rolls/${rolled.id}/entry`, { typeId, name: 'Weather' });
    expect(res.statusCode).toBe(201);
    expect(res.json<Entity>()).toMatchObject({ summary: 'Rain', body: null });

    const dice = (await s.api.post(`${s.w}/dice/roll`, { expression: 'd6' })).json<RollLogEntry>();
    expect(
      (await s.api.post(`${s.w}/rolls/${dice.id}/entry`, { typeId, name: 'X' })).statusCode,
    ).toBe(404);

    const other = await signUpWithWorld(app, 'Other');
    expect(
      (
        await other.api.post(`${other.w}/rolls/${rolled.id}/entry`, {
          typeId: other.typeId('lore_article'),
          name: 'X',
        })
      ).statusCode,
    ).toBe(404);
  });

  it('can save a roll the GM showed the players, which holds only what they can see', async () => {
    const s = await setup();
    const t = await s.table('Hunt', ['{{entry: Creature}}']);
    const rolled = (
      await s.api.post(`${s.w}/tables/${t.id}/roll`, { visibility: 'player' })
    ).json<RollLogEntry>();
    const res = await s.api.post(`${s.w}/rolls/${rolled.id}/entry`, {
      typeId: s.typeId('lore_article'),
      name: 'Seen',
    });
    expect(res.statusCode).toBe(201);
    expect(res.body).not.toMatch(/Hydra|Dire Wolf/);
  });
});

describe('ready-made tables', () => {
  it('lists them for the GM only, and adds one with the tables it uses', async () => {
    const s = await setup();
    const list = await s.api.get(`${s.w}/tables/examples`);
    expect(list.statusCode).toBe(200);
    expect(list.json<{ key: string; tables: string[] }[]>().map((e) => e.key)).toEqual([
      'encounter-by-terrain',
      'tavern',
      'npc-by-culture',
    ]);
    for (const who of [s.player.api, s.commenter.api, s.reader.api]) {
      expect((await who.get(`${s.w}/tables/examples`)).statusCode).toBe(403);
      expect((await who.post(`${s.w}/tables/examples/tavern`)).statusCode).toBe(403);
    }
    expect((await s.stranger.api.post(`${s.w}/tables/examples/tavern`)).statusCode).toBe(404);
    expect((await apiClient(app, '').post(`${s.w}/tables/examples/tavern`)).statusCode).toBe(401);
    expect((await s.api.post(`${s.w}/tables/examples/nonsense`)).statusCode).toBe(404);

    const added = await s.api.post(`${s.w}/tables/examples/tavern`);
    expect(added.statusCode, added.body).toBe(201);
    const body = added.json<{
      created: { id: string; name: string; visibility: string }[];
      reused: string[];
    }>();
    expect(body.created.map((t) => t.name)).toEqual([
      'Tavern',
      'Tavern place',
      'Tavern sign',
      'Tavern speciality',
      'Innkeeper names',
    ]);
    expect(new Set(body.created.map((t) => t.visibility))).toEqual(new Set(['gm']));
    expect(body.reused).toEqual([]);
    // The players are not told about GM-only tables.
    expect((await s.player.api.get(`${s.w}/tables`)).json<unknown[]>()).toEqual([]);

    const tavern = body.created[0]!;
    const result = (await s.api.post(`${s.w}/tables/${tavern.id}/roll`, {})).json<RollLogEntry>();
    const detail = result.detail as TableRollResult;
    expect(detail.inline.filter((i) => i.kind === 'missing')).toEqual([]);
    expect(detail.result).not.toMatch(/\{\{/);
  });

  it('refuses a second copy of the main table, and keeps tables you already have', async () => {
    const s = await setup();
    expect((await s.api.post(`${s.w}/tables/examples/tavern`)).statusCode).toBe(201);
    const again = await s.api.post(`${s.w}/tables/examples/tavern`);
    expect(again.statusCode).toBe(409);
    expect(again.json<{ message?: string; error?: string }>().message ?? again.body).toMatch(
      /Tavern/,
    );

    await s.table('Elvish names', ['Aelindra', 'Faelar', 'Silvanis', 'Thalion']);
    const npc = await s.api.post(`${s.w}/tables/examples/npc-by-culture`);
    expect(npc.statusCode, npc.body).toBe(201);
    const made = npc.json<{ created: { id: string; name: string }[]; reused: string[] }>();
    expect(made.reused).toEqual(['Elvish names']);
    expect(made.created.map((t) => t.name)).not.toContain('Elvish names');

    const questions = (await s.api.get(`${s.w}/tables/${made.created[0]!.id}/questions`)).json<
      TableQuestion[]
    >();
    expect(questions).toEqual([
      { name: 'Culture', choices: ['Elvish', 'Dwarven', 'Human', 'Halfling'] },
    ]);
    const rolled = (
      await s.api.post(`${s.w}/tables/${made.created[0]!.id}/roll`, {
        answers: { Culture: 'Halfling' },
      })
    ).json<RollLogEntry>();
    expect((rolled.detail as TableRollResult).result).toMatch(/\(Halfling\)/);
  });

  it('adds an encounter table that picks the creatures tagged for the terrain', async () => {
    const s = await setup();
    const added = (await s.api.post(`${s.w}/tables/examples/encounter-by-terrain`)).json<{
      created: { id: string }[];
    }>();
    const id = added.created[0]!.id;
    for (let i = 0; i < 12; i++) {
      const rolled = await s.roll(id, { answers: { Terrain: 'swamp' }, visibility: 'player' });
      expect(rolled.result).not.toMatch(/Dire Wolf|Hydra|Wolf/);
      expect(rolled.inline.filter((x) => x.kind === 'missing')).toEqual([]);
    }
  });
});
