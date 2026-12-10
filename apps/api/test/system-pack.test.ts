import { inflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SRD_52_STATEMENT,
  type Entity,
  type EntityType,
  type SrdAddResult,
  type SrdList,
  type SystemPackRoster,
  type SystemPackState,
  type WikiEntry,
  type WorldExport,
  type WorldVariable,
  type VariableList,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { apiClient, joinWorld, signUp, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const statBlock = (kind = 'Fey (Goblinoid)') => ({
  size: 'Small',
  kind,
  alignment: 'Chaotic Neutral',
  ac: 15,
  acNote: 'leather armor, shield',
  hp: 10,
  hpFormula: '3d6',
  speed: '30 ft.',
  abilities: { str: 8, dex: 15, con: 10, int: 10, wis: 8, cha: 8 },
  skills: [{ skill: 'stealth', expertise: true }],
  cr: '1/4',
  actions: [
    {
      name: 'Scimitar',
      text: 'Melee Attack Roll: +4, reach 5 ft. Hit: 5 (1d6 + 2) Slashing damage.',
    },
  ],
});

/** The words drawn on a PDF's pages, read back from its (compressed) content streams. */
function pdfText(payload: Buffer): string {
  const raw = payload.toString('latin1');
  const pages: string[] = [];
  for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let stream: string;
    try {
      stream = inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1');
    } catch {
      continue;
    }
    if (!stream.includes(' TJ')) continue;
    const words: string[] = [];
    for (const array of stream.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
      for (const hex of array[1]!.matchAll(/<([0-9a-fA-F]*)>/g)) {
        words.push(Buffer.from(hex[1]!, 'hex').toString('latin1'));
      }
      words.push('\n');
    }
    pages.push(words.join(''));
  }
  return pages.join('\f');
}

async function build() {
  const gm = await signUpWithWorld(app, `Pack ${Math.random().toString(36).slice(2, 8)}`);
  const coGm = await joinWorld(app, gm.world.id, 'editor');
  const player = await joinWorld(app, gm.world.id, 'player');
  const reader = await joinWorld(app, gm.world.id, 'reader');
  const commenter = await joinWorld(app, gm.world.id, 'commenter');
  const stranger = await signUp(app);
  const preview = apiClient(app, gm.cookie, { 'x-view-as': 'player' });
  return { gm, coGm, player, reader, commenter, stranger, preview };
}

const types = async (ctx: Awaited<ReturnType<typeof build>>) =>
  (await ctx.gm.api.get(`${ctx.gm.w}/entity-types`)).json<EntityType[]>();
const turnOn = async (ctx: Awaited<ReturnType<typeof build>>, body: object = {}) => {
  const res = await ctx.gm.api.put(`${ctx.gm.w}/system-pack`, { system: 'dnd5e_2024', ...body });
  expect(res.statusCode, res.body).toBe(200);
  return res.json<SystemPackState>();
};

describe('turning the game system on and off', () => {
  it('starts as none, and a world with no pack is unchanged', async () => {
    const ctx = await build();
    const state = (await ctx.gm.api.get(`${ctx.gm.w}/system-pack`)).json<SystemPackState>();
    expect(state).toEqual({
      system: 'none',
      usesSrd: false,
      creatureTypeId: null,
      encounterTypeId: null,
      characterHasStatBlock: false,
    });
    const keys = (await types(ctx)).map((t) => t.key);
    expect(keys).not.toContain('creature');
    expect(keys).not.toContain('encounter');
  });

  it('lets the owner and a co-GM switch it, and no one else', async () => {
    const ctx = await build();
    const body = { system: 'dnd5e_2024' };
    for (const who of [ctx.player, ctx.reader, ctx.commenter]) {
      expect((await who.api.put(`${ctx.gm.w}/system-pack`, body)).statusCode).toBe(403);
      expect((await who.api.get(`${ctx.gm.w}/system-pack`)).statusCode).toBe(403);
      expect((await who.api.get(`${ctx.gm.w}/system-pack/roster`)).statusCode).toBe(403);
      expect((await who.api.get(`${ctx.gm.w}/system-pack/srd`)).statusCode).toBe(403);
      expect(
        (await who.api.post(`${ctx.gm.w}/system-pack/srd`, { keys: ['wolf'] })).statusCode,
      ).toBe(403);
    }
    // A GM previewing as a player cannot change it either.
    expect((await ctx.preview.put(`${ctx.gm.w}/system-pack`, body)).statusCode).toBe(403);
    expect((await ctx.stranger.api.put(`${ctx.gm.w}/system-pack`, body)).statusCode).toBe(404);
    const signedOut = await app.inject({
      method: 'PUT',
      url: `/api${ctx.gm.w}/system-pack`,
      payload: body,
    });
    expect(signedOut.statusCode).toBe(401);
    expect((await ctx.coGm.api.put(`${ctx.gm.w}/system-pack`, body)).statusCode).toBe(200);
    expect((await ctx.gm.api.get(`${ctx.gm.w}/system-pack`)).json<SystemPackState>().system).toBe(
      'dnd5e_2024',
    );
    expect(
      (await ctx.gm.api.put(`${ctx.gm.w}/system-pack`, { system: 'pathfinder' })).statusCode,
    ).toBe(400);
  });

  it('adds a Creature type with a GM-only stat block and an Encounter type', async () => {
    const ctx = await build();
    const state = await turnOn(ctx);
    expect(state.system).toBe('dnd5e_2024');
    const all = await types(ctx);
    const creature = all.find((t) => t.key === 'creature')!;
    const encounter = all.find((t) => t.key === 'encounter')!;
    expect(state.creatureTypeId).toBe(creature.id);
    expect(state.encounterTypeId).toBe(encounter.id);
    expect(creature.fieldSchema).toEqual([
      { key: 'stat_block', label: 'Stat block', type: 'statBlock', gmOnly: true },
    ]);
    expect(encounter.fieldSchema).toEqual([
      { key: 'encounter', label: 'Encounter', type: 'encounter', gmOnly: true },
    ]);
    // Characters are left alone unless asked.
    expect(
      all.find((t) => t.key === 'character')!.fieldSchema.some((f) => f.type === 'statBlock'),
    ).toBe(false);
  });

  it('is idempotent, never removes or renames, and reuses types the world has', async () => {
    const ctx = await build();
    const made = await ctx.gm.api.post(`${ctx.gm.w}/entity-types`, {
      name: 'Creature',
      fieldSchema: [{ key: 'habitat', label: 'Where it lives', type: 'text' }],
    });
    expect(made.statusCode, made.body).toBe(201);
    const mine = made.json<EntityType>();
    const encounterType = await ctx.gm.api.post(`${ctx.gm.w}/entity-types`, { name: 'Encounter' });
    const first = await turnOn(ctx, { statBlockOnCharacter: true });
    const snapshot = JSON.stringify(await types(ctx));
    const second = await turnOn(ctx, { statBlockOnCharacter: true });
    expect(second).toEqual(first);
    expect(JSON.stringify(await types(ctx))).toBe(snapshot);

    const all = await types(ctx);
    expect(all.filter((t) => t.name === 'Creature')).toHaveLength(1);
    expect(all.filter((t) => t.name === 'Encounter')).toHaveLength(1);
    expect(first.creatureTypeId).toBe(mine.id);
    expect(first.encounterTypeId).toBe(encounterType.json<EntityType>().id);
    const creature = all.find((t) => t.id === mine.id)!;
    expect(creature.name).toBe('Creature');
    expect(creature.fieldSchema.map((f) => f.key)).toEqual(['habitat', 'stat_block']);
    const character = all.find((t) => t.key === 'character')!;
    expect(character.fieldSchema.filter((f) => f.type === 'statBlock')).toHaveLength(1);
    expect(first.characterHasStatBlock).toBe(true);
  });

  it('switching off hides the tools but keeps every type, field and entry', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const creature = (await types(ctx)).find((t) => t.key === 'creature')!;
    const made = await ctx.gm.api.post(`${ctx.gm.w}/entities`, {
      typeId: creature.id,
      name: 'Goblin',
      fields: { stat_block: statBlock() },
    });
    expect(made.statusCode, made.body).toBe(201);
    const before = JSON.stringify(await types(ctx));
    const off = await ctx.gm.api.put(`${ctx.gm.w}/system-pack`, { system: 'none' });
    expect(off.statusCode).toBe(200);
    expect(off.json<SystemPackState>().system).toBe('none');
    expect(JSON.stringify(await types(ctx))).toBe(before);
    const again = (
      await ctx.gm.api.get(`${ctx.gm.w}/entities/${made.json<Entity>().id}`)
    ).json<Entity>();
    expect(again.fields.stat_block).toMatchObject({ ac: 15, cr: '1/4' });
    // The pack's tools refuse while it is off.
    expect((await ctx.gm.api.get(`${ctx.gm.w}/system-pack/roster`)).statusCode).toBe(400);
    expect((await ctx.gm.api.get(`${ctx.gm.w}/system-pack/srd`)).statusCode).toBe(400);
  });

  it('keeps its switches out of the variables, and the GM cannot make such a name', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const list = (await ctx.gm.api.get(`${ctx.gm.w}/variables`)).json<VariableList>();
    expect(list.variables).toEqual([]);
    const made = await ctx.gm.api.post(`${ctx.gm.w}/variables`, {
      name: '__game_system',
      kind: 'text',
      value: 'none',
    });
    expect(made.statusCode).toBe(400);
    const own = await ctx.gm.api.post(`${ctx.gm.w}/variables`, {
      name: 'war_started',
      kind: 'yes_no',
      value: 'yes',
    });
    expect(own.statusCode).toBe(201);
    const after = (await ctx.gm.api.get(`${ctx.gm.w}/variables`)).json<VariableList>();
    expect(after.variables.map((v: WorldVariable) => v.name)).toEqual(['war_started']);
  });
});

describe('the stat block field', () => {
  it('checks the value when an entry is saved', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const creature = (await types(ctx)).find((t) => t.key === 'creature')!;
    const post = (fields: object) =>
      ctx.gm.api.post(`${ctx.gm.w}/entities`, { typeId: creature.id, name: 'X', fields });
    expect((await post({ stat_block: statBlock() })).statusCode).toBe(201);
    expect((await post({ stat_block: { ...statBlock(), cr: '99' } })).statusCode).toBe(400);
    expect((await post({ stat_block: { ...statBlock(), hpFormula: 'lots' } })).statusCode).toBe(
      400,
    );
    expect((await post({ stat_block: 'a goblin' })).statusCode).toBe(400);
  });

  it('is never sent to players, readers, previews, exports or the wiki while it is GM-only', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const creature = (await types(ctx)).find((t) => t.key === 'creature')!;
    const made = await ctx.gm.api.post(`${ctx.gm.w}/entities`, {
      typeId: creature.id,
      name: 'Hidden Horror',
      visibility: 'public',
      body: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'It lurks.' }] }],
      },
      fields: { stat_block: statBlock('Aberrationzzz') },
    });
    expect(made.statusCode, made.body).toBe(201);
    const entity = made.json<Entity>();
    const url = `${ctx.gm.w}/entities/${entity.id}`;

    expect((await ctx.gm.api.get(url)).json<Entity>().fields.stat_block).toBeDefined();
    for (const who of [ctx.player.api, ctx.reader.api, ctx.commenter.api, ctx.preview]) {
      const seen = (await who.get(url)).json<Entity>();
      expect(seen.name).toBe('Hidden Horror');
      expect(seen.fields).not.toHaveProperty('stat_block');
      const list = (await who.get(`${ctx.gm.w}/entities`)).body;
      expect(list).not.toContain('Aberrationzzz');
      const typeList = (await who.get(`${ctx.gm.w}/entity-types`)).body;
      expect(typeList).not.toContain('stat_block');
      expect((await who.get(`${ctx.gm.w}/search?q=Aberrationzzz`)).body).not.toContain(
        'Hidden Horror',
      );
    }
    // Not even in the GM's search: words of a GM-only field are not indexed.
    expect((await ctx.gm.api.get(`${ctx.gm.w}/search?q=Aberrationzzz`)).body).not.toContain(
      'Hidden Horror',
    );

    // Exports for each audience.
    for (const audience of ['player', 'reader', 'public']) {
      const json = (await ctx.gm.api.get(`${ctx.gm.w}/export?audience=${audience}`)).body;
      expect(json, audience).toContain('Hidden Horror');
      expect(json, audience).not.toContain('Aberrationzzz');
      expect(json, audience).not.toContain('stat_block');
      const md = await ctx.gm.api.get(`${ctx.gm.w}/export/markdown?audience=${audience}`);
      expect(md.statusCode).toBe(200);
      expect(md.rawPayload.toString('latin1'), audience).not.toContain('Aberrationzzz');
    }
    const full = (await ctx.gm.api.get(`${ctx.gm.w}/export`)).json<WorldExport>();
    expect(JSON.stringify(full)).toContain('Aberrationzzz');

    // The book: players' copy has no stat block, the GM's has it in full.
    const playerBook = await ctx.gm.api.post(`${ctx.gm.w}/export/book.pdf`, {
      title: 'Bestiary',
      entryIds: [entity.id],
      audience: 'player',
    });
    expect(playerBook.statusCode, playerBook.body).toBe(200);
    expect(pdfText(playerBook.rawPayload)).toContain('Hidden Horror');
    expect(pdfText(playerBook.rawPayload)).not.toContain('Aberrationzzz');
    expect(pdfText(playerBook.rawPayload)).not.toContain('Armor Class');
    const gmBook = await ctx.gm.api.post(`${ctx.gm.w}/export/book.pdf`, {
      title: 'Bestiary',
      entryIds: [entity.id],
      audience: 'gm',
    });
    const gmText = pdfText(gmBook.rawPayload);
    expect(gmText).toContain('Armor Class');
    expect(gmText).toContain('Aberrationzzz');
    expect(gmText).toContain('Scimitar');

    // The public wiki.
    expect(
      (await ctx.gm.api.patch(`${ctx.gm.w}/wiki-settings`, { enabled: true })).statusCode,
    ).toBe(200);
    const wiki = await app.inject({
      method: 'GET',
      url: `/api/wiki/${ctx.gm.world.slug}/entries/${entity.id}`,
    });
    expect(wiki.statusCode, wiki.body).toBe(200);
    expect(wiki.body).toContain('Hidden Horror');
    expect(wiki.body).not.toContain('Aberrationzzz');
    expect(wiki.body).not.toContain('stat_block');
  });

  it('can be shown on purpose: players then see it, with the wiki showing a one-line summary', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const creature = (await types(ctx)).find((t) => t.key === 'creature')!;
    const open = await ctx.gm.api.patch(`${ctx.gm.w}/entity-types/${creature.id}`, {
      fieldSchema: [{ key: 'stat_block', label: 'Stat block', type: 'statBlock' }],
    });
    expect(open.statusCode, open.body).toBe(200);
    const made = await ctx.gm.api.post(`${ctx.gm.w}/entities`, {
      typeId: creature.id,
      name: 'Friendly Beast',
      visibility: 'public',
      fields: { stat_block: statBlock() },
    });
    const entity = made.json<Entity>();
    const seen = (await ctx.player.api.get(`${ctx.gm.w}/entities/${entity.id}`)).json<Entity>();
    expect(seen.fields.stat_block).toMatchObject({ ac: 15 });
    await ctx.gm.api.patch(`${ctx.gm.w}/wiki-settings`, { enabled: true });
    const wiki = await app.inject({
      method: 'GET',
      url: `/api/wiki/${ctx.gm.world.slug}/entries/${entity.id}`,
    });
    const entry = wiki.json<WikiEntry>();
    expect(entry.fields.map((f) => f.text)).toEqual([
      'Small Fey (Goblinoid), AC 15, HP 10 (3d6), CR 1/4',
    ]);
  });

  it('makes a new stat block field GM-only when the request does not say', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const made = await ctx.gm.api.post(`${ctx.gm.w}/entity-types`, {
      name: 'Foe',
      fieldSchema: [{ key: 'blk', label: 'Block', type: 'statBlock' }],
    });
    expect(made.statusCode, made.body).toBe(201);
    const foe = made.json<EntityType>();
    expect(foe.fieldSchema[0]).toMatchObject({ key: 'blk', gmOnly: true });
    // A field turned into a stat block later gets the same default; one already a stat block
    // keeps what the GM chose.
    const patched = await ctx.gm.api.patch(`${ctx.gm.w}/entity-types/${foe.id}`, {
      fieldSchema: [
        { key: 'blk', label: 'Block', type: 'statBlock' },
        { key: 'extra', label: 'Extra', type: 'statBlock' },
      ],
    });
    expect(patched.statusCode, patched.body).toBe(200);
    const fields = patched.json<EntityType>().fieldSchema;
    expect(fields[0]!.gmOnly).toBeUndefined();
    expect(fields[1]).toMatchObject({ key: 'extra', gmOnly: true });
  });

  it('keeps an encounter to the GM even if the field is not flagged GM-only', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const encounterType = (await types(ctx)).find((t) => t.key === 'encounter')!;
    const flip = await ctx.gm.api.patch(`${ctx.gm.w}/entity-types/${encounterType.id}`, {
      fieldSchema: [{ key: 'encounter', label: 'Encounter', type: 'encounter', gmOnly: false }],
    });
    expect(flip.statusCode, flip.body).toBe(200);
    const goblin = await ctx.gm.api.post(`${ctx.gm.w}/entities`, {
      typeId: (await types(ctx)).find((t) => t.key === 'creature')!.id,
      name: 'Goblin',
      fields: { stat_block: statBlock() },
    });
    const goblinId = goblin.json<Entity>().id;
    const made = await ctx.gm.api.post(`${ctx.gm.w}/entities`, {
      typeId: encounterType.id,
      name: 'Ambush at the ford',
      visibility: 'player',
      fields: {
        encounter: {
          creatures: [{ entityId: goblinId, count: 3 }],
          party: [{ level: 3, name: 'Mira' }],
          target: 'moderate',
        },
      },
    });
    expect(made.statusCode, made.body).toBe(201);
    const id = made.json<Entity>().id;
    expect(
      (await ctx.gm.api.get(`${ctx.gm.w}/entities/${id}`)).json<Entity>().fields.encounter,
    ).toBeDefined();
    for (const who of [ctx.player.api, ctx.preview]) {
      const seen = (await who.get(`${ctx.gm.w}/entities/${id}`)).json<Entity>();
      expect(seen.fields).not.toHaveProperty('encounter');
    }
    const slice = (await ctx.gm.api.get(`${ctx.gm.w}/export?audience=player`)).body;
    expect(slice).not.toContain(goblinId);
    const bad = await ctx.gm.api.post(`${ctx.gm.w}/entities`, {
      typeId: encounterType.id,
      name: 'Bad',
      fields: { encounter: { creatures: [{ entityId: goblinId, count: 0 }] } },
    });
    expect(bad.statusCode).toBe(400);
  });
});

describe('the roster for the encounter builder', () => {
  it('lists creatures with a stat block and characters with their level', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const all = await types(ctx);
    const creature = all.find((t) => t.key === 'creature')!;
    await ctx.gm.api.post(`${ctx.gm.w}/entities`, {
      typeId: creature.id,
      name: 'Goblin',
      fields: { stat_block: statBlock() },
    });
    await ctx.gm.api.post(`${ctx.gm.w}/entities`, { typeId: creature.id, name: 'Blank beast' });
    const character = all.find((t) => t.key === 'character')!;
    const none = (await ctx.gm.api.get(`${ctx.gm.w}/system-pack/roster`)).json<SystemPackRoster>();
    expect(none.levelFieldLabel).toBeNull();
    const addLevel = await ctx.gm.api.patch(`${ctx.gm.w}/entity-types/${character.id}`, {
      fieldSchema: [...character.fieldSchema, { key: 'level', label: 'Level', type: 'number' }],
    });
    expect(addLevel.statusCode, addLevel.body).toBe(200);
    await ctx.gm.api.post(`${ctx.gm.w}/entities`, {
      typeId: character.id,
      name: 'Mira',
      fields: { level: 5 },
    });
    await ctx.gm.api.post(`${ctx.gm.w}/entities`, { typeId: character.id, name: 'Orlo' });
    const roster = (
      await ctx.gm.api.get(`${ctx.gm.w}/system-pack/roster`)
    ).json<SystemPackRoster>();
    expect(roster.creatures).toHaveLength(1);
    expect(roster.creatures[0]).toMatchObject({
      name: 'Goblin',
      cr: '1/4',
      xp: 50,
      ac: 15,
      hp: 10,
      initiativeBonus: 2,
    });
    expect(roster.levelFieldLabel).toBe('Level');
    expect(roster.characters).toEqual([
      expect.objectContaining({ name: 'Mira', level: 5 }),
      expect.objectContaining({ name: 'Orlo', level: null }),
    ]);
  });
});

describe('the SRD compendium', () => {
  it('lists the creatures with the licence and the attribution', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const list = (await ctx.gm.api.get(`${ctx.gm.w}/system-pack/srd`)).json<SrdList>();
    expect(list.monsters.length).toBeGreaterThanOrEqual(36);
    expect(list.attribution).toBe(SRD_52_STATEMENT);
    expect(list.licence).toContain('Creative Commons Attribution 4.0');
    expect(list.monsters.every((m) => m.existingId === null)).toBe(true);
    const goblin = list.monsters.find((m) => m.key === 'goblin_warrior')!;
    expect(goblin).toMatchObject({ name: 'Goblin Warrior', cr: '1/4', size: 'Small' });
  });

  it('refuses while no system is on, and for unknown names', async () => {
    const ctx = await build();
    expect(
      (await ctx.gm.api.post(`${ctx.gm.w}/system-pack/srd`, { keys: ['wolf'] })).statusCode,
    ).toBe(400);
    await turnOn(ctx);
    expect(
      (await ctx.gm.api.post(`${ctx.gm.w}/system-pack/srd`, { keys: ['beholder'] })).statusCode,
    ).toBe(400);
    expect((await ctx.gm.api.post(`${ctx.gm.w}/system-pack/srd`, { keys: [] })).statusCode).toBe(
      400,
    );
  });

  it('adds GM-only Creature entries with a stat block and the attribution in their text', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const res = await ctx.coGm.api.post(`${ctx.gm.w}/system-pack/srd`, {
      keys: ['goblin_warrior', 'adult_red_dragon'],
    });
    expect(res.statusCode, res.body).toBe(201);
    const result = res.json<SrdAddResult>();
    expect(result.added.map((a) => a.name)).toEqual(['Goblin Warrior', 'Adult Red Dragon']);
    expect(result.skipped).toEqual([]);

    const entity = (
      await ctx.gm.api.get(`${ctx.gm.w}/entities/${result.added[0]!.entityId}`)
    ).json<Entity>();
    expect(entity.visibility).toBe('gm');
    expect(entity.fields.stat_block).toMatchObject({
      ac: 15,
      hp: 10,
      hpFormula: '3d6',
      cr: '1/4',
      source: 'SRD 5.2.1',
    });
    const note = (entity.body as { content: { content: { text: string }[] }[] }).content[0]!
      .content[0]!;
    expect(note.text).toBe(SRD_52_STATEMENT);
    expect(entity.summary).not.toMatch(/\d/);
    expect((await ctx.gm.api.get(`${ctx.gm.w}/system-pack`)).json<SystemPackState>().usesSrd).toBe(
      true,
    );

    // The list now shows what is already there; players cannot see these entries at all.
    const list = (await ctx.gm.api.get(`${ctx.gm.w}/system-pack/srd`)).json<SrdList>();
    expect(list.monsters.find((m) => m.key === 'goblin_warrior')!.existingId).toBe(
      result.added[0]!.entityId,
    );
    expect(
      (await ctx.player.api.get(`${ctx.gm.w}/entities/${result.added[0]!.entityId}`)).statusCode,
    ).toBe(404);
  });

  it('offers to skip or copy a creature that is already there', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const url = `${ctx.gm.w}/system-pack/srd`;
    const first = (await ctx.gm.api.post(url, { keys: ['wolf'] })).json<SrdAddResult>();
    expect(first.added).toHaveLength(1);
    const skipped = (await ctx.gm.api.post(url, { keys: ['wolf', 'zombie'] })).json<SrdAddResult>();
    expect(skipped.added.map((a) => a.name)).toEqual(['Zombie']);
    expect(skipped.skipped).toEqual([{ key: 'wolf', name: 'Wolf' }]);
    const copy = (
      await ctx.gm.api.post(url, { keys: ['wolf'], duplicate: 'copy' })
    ).json<SrdAddResult>();
    expect(copy.added.map((a) => a.name)).toEqual(['Wolf (2)']);
    const again = (
      await ctx.gm.api.post(url, { keys: ['wolf'], duplicate: 'copy' })
    ).json<SrdAddResult>();
    expect(again.added.map((a) => a.name)).toEqual(['Wolf (3)']);
    const list = (await ctx.gm.api.get(url)).json<SrdList>();
    expect(list.monsters.find((m) => m.key === 'wolf')!.existingId).toBe(first.added[0]!.entityId);
  });

  it('puts the SRD attribution on the Legal page of a book automatically', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const added = (
      await ctx.gm.api.post(`${ctx.gm.w}/system-pack/srd`, { keys: ['owlbear'] })
    ).json<SrdAddResult>();
    const body = {
      title: 'Bestiary',
      entryIds: [added.added[0]!.entityId],
      audience: 'gm',
      licences: {},
    };
    const withSrd = await ctx.gm.api.post(`${ctx.gm.w}/export/book.pdf`, body);
    expect(withSrd.statusCode, withSrd.body).toBe(200);
    const text = pdfText(withSrd.rawPayload);
    expect(text).toContain('Legal');
    expect(text).toContain('System Reference Document 5.2.1');
    expect(text).toContain('Wizards of the Coast LLC');
    expect(text).toContain('Owlbear');
    // Even the players' copy of the book carries it.
    const forPlayers = await ctx.gm.api.post(`${ctx.gm.w}/export/book.pdf`, {
      ...body,
      audience: 'player',
    });
    // The owlbear is a GM-only entry, so the book of it is refused for players; nothing leaks.
    expect(forPlayers.statusCode).toBe(400);

    // A world that never added SRD material has no Legal page unless the GM asks for one.
    const other = await build();
    await turnOn(other);
    const made = await other.gm.api.post(`${other.gm.w}/entities`, {
      typeId: (await types(other)).find((t) => t.key === 'creature')!.id,
      name: 'Homebrew horror',
      fields: { stat_block: statBlock() },
    });
    const plain = await other.gm.api.post(`${other.gm.w}/export/book.pdf`, {
      title: 'Mine',
      entryIds: [made.json<Entity>().id],
    });
    expect(pdfText(plain.rawPayload)).not.toContain('System Reference Document');
  });

  it('copies the pack and the SRD mark with the world', async () => {
    const ctx = await build();
    await turnOn(ctx);
    await ctx.gm.api.post(`${ctx.gm.w}/system-pack/srd`, { keys: ['wolf'] });
    const copy = await ctx.gm.api.post('/worlds/copy', {
      sourceWorldId: ctx.gm.world.id,
      name: 'Second',
      mode: 'everything',
    });
    expect(copy.statusCode, copy.body).toBe(201);
    const id = copy.json<{ world: { id: string } }>().world.id;
    const state = (await ctx.gm.api.get(`/worlds/${id}/system-pack`)).json<SystemPackState>();
    expect(state.system).toBe('dnd5e_2024');
    expect(state.usesSrd).toBe(true);
  });
});
