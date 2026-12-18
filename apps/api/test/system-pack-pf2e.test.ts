import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { extractPack } from '@foundryvtt/foundryvtt-cli';
import { unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PF2E_ORC_WORK,
  type Entity,
  type EntityType,
  type RollLogEntry,
  type SystemPackRoster,
  type SystemPackState,
  type WikiEntry,
  type WorldExport,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { apiClient, joinWorld, signUp, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const pf2eBlock = (trait = 'Pf2eSecretTrait') => ({
  system: 'pf2e',
  level: 3,
  rarity: 'uncommon',
  size: 'Small',
  traits: ['Humanoid', trait],
  perception: 8,
  senses: 'darkvision',
  languages: 'Common, Goblin',
  skills: [{ name: 'Stealth', bonus: 10 }],
  abilityMods: { str: 0, dex: 4, con: 1, int: 0, wis: 1, cha: 1 },
  items: 'dagger',
  ac: 19,
  saves: { fortitude: 7, reflex: 10, will: 6 },
  hp: 40,
  speed: '25 feet',
  strikes: [
    {
      name: 'dagger',
      kind: 'melee',
      bonus: 10,
      traits: 'agile, finesse',
      damage: [{ dice: '1d4+4', type: 'piercing' }],
    },
  ],
  abilities: [{ name: 'Goblin Scuttle', cost: 'reaction', text: 'Steps when an ally moves.' }],
  actions: [{ name: 'Sneak Attack', cost: 'one', text: 'Extra 1d6 precision damage.' }],
  spellcasting: [{ name: 'Primal Innate Spells', dc: 19, attack: 9, text: 'Cantrips: light' }],
  source: 'Homebrew',
});

const dndBlock = () => ({
  size: 'Small',
  kind: 'Fey (Goblinoid)',
  ac: 15,
  hp: 10,
  hpFormula: '3d6',
  speed: '30 ft.',
  abilities: { str: 8, dex: 15, con: 10, int: 10, wis: 8, cha: 8 },
  cr: '1/4',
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

const unzipAll = (raw: Buffer) =>
  Object.values(unzipSync(new Uint8Array(raw)))
    .map((data) => new TextDecoder().decode(data))
    .join('\n');

/**
 * A Foundry module read back through Foundry's own tool: every document of every pack, as JSON
 * text (the packs themselves are compressed databases, so the zip cannot be searched directly).
 */
async function foundryText(ctx: Ctx, audience?: string): Promise<string> {
  const res = await ctx.gm.api.get(
    `${ctx.gm.w}/export/foundry${audience ? `?audience=${audience}` : ''}`,
  );
  expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
  const files = unzipSync(new Uint8Array(res.rawPayload));
  const dir = await mkdtemp(join(tmpdir(), 'atlas-foundry-pf2e-'));
  try {
    for (const [name, data] of Object.entries(files)) {
      const path = join(dir, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, data);
    }
    const root = (await readdir(dir))[0]!;
    const out: string[] = [
      new TextDecoder().decode(files[`${root}/README.md`] ?? new Uint8Array()),
    ];
    for (const pack of await readdir(join(dir, root, 'packs'))) {
      const dest = join(dir, 'extracted', pack);
      await mkdir(dest, { recursive: true });
      await extractPack(join(dir, root, 'packs', pack), dest);
      for (const file of await readdir(dest)) out.push(await readFile(join(dest, file), 'utf8'));
    }
    return out.join('\n');
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

async function build() {
  const gm = await signUpWithWorld(app, `Pf2e ${Math.random().toString(36).slice(2, 8)}`);
  const coGm = await joinWorld(app, gm.world.id, 'editor');
  const player = await joinWorld(app, gm.world.id, 'player');
  const reader = await joinWorld(app, gm.world.id, 'reader');
  const commenter = await joinWorld(app, gm.world.id, 'commenter');
  const stranger = await signUp(app);
  const preview = apiClient(app, gm.cookie, { 'x-view-as': 'player' });
  return { gm, coGm, player, reader, commenter, stranger, preview };
}
type Ctx = Awaited<ReturnType<typeof build>>;

const types = async (ctx: Ctx) =>
  (await ctx.gm.api.get(`${ctx.gm.w}/entity-types`)).json<EntityType[]>();
const turnOn = async (ctx: Ctx, system = 'pf2e_remaster', body: object = {}) => {
  const res = await ctx.gm.api.put(`${ctx.gm.w}/system-pack`, { system, ...body });
  expect(res.statusCode, res.body).toBe(200);
  return res.json<SystemPackState>();
};
const creatureType = async (ctx: Ctx) => (await types(ctx)).find((t) => t.key === 'creature')!;
const make = async (ctx: Ctx, name: string, fields: object, extra: object = {}) => {
  const res = await ctx.gm.api.post(`${ctx.gm.w}/entities`, {
    typeId: (await creatureType(ctx)).id,
    name,
    visibility: 'public',
    fields,
    ...extra,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<Entity>();
};

describe('switching to Pathfinder 2e', () => {
  it('lets the owner and a co-GM switch it, and no one else', async () => {
    const ctx = await build();
    const body = { system: 'pf2e_remaster' };
    for (const who of [ctx.player, ctx.reader, ctx.commenter]) {
      expect((await who.api.put(`${ctx.gm.w}/system-pack`, body)).statusCode).toBe(403);
      expect((await who.api.get(`${ctx.gm.w}/system-pack`)).statusCode).toBe(403);
    }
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
      'pf2e_remaster',
    );
  });

  it('adds a GM-only stat block to Creature and an Encounter type, once', async () => {
    const ctx = await build();
    const state = await turnOn(ctx, 'pf2e_remaster', { statBlockOnCharacter: true });
    expect(state).toMatchObject({
      system: 'pf2e_remaster',
      usesSrd: false,
      characterHasStatBlock: true,
    });
    const all = await types(ctx);
    const creature = all.find((t) => t.key === 'creature')!;
    expect(creature.fieldSchema).toEqual([
      expect.objectContaining({ key: 'stat_block', type: 'statBlock', gmOnly: true }),
    ]);
    expect(all.find((t) => t.key === 'encounter')!.fieldSchema[0]).toMatchObject({
      type: 'encounter',
      gmOnly: true,
    });
    await turnOn(ctx);
    const again = await types(ctx);
    expect(again.map((t) => t.key).sort()).toEqual(all.map((t) => t.key).sort());
    expect(again.find((t) => t.key === 'creature')!.fieldSchema).toHaveLength(1);
  });

  it('keeps every stat block when the system changes, and each stays for its own game', async () => {
    const ctx = await build();
    await turnOn(ctx, 'dnd5e_2024');
    const dnd = await make(ctx, 'Goblin 5e', { stat_block: dndBlock() }, { visibility: 'gm' });
    await turnOn(ctx, 'pf2e_remaster');
    const pf = await make(ctx, 'Goblin PF', { stat_block: pf2eBlock() }, { visibility: 'gm' });
    // A 5e stat block is still readable and savable in a Pathfinder world, and the other way round.
    expect((await make(ctx, 'Another 5e', { stat_block: dndBlock() })).id).toBeTruthy();
    await turnOn(ctx, 'none');
    await turnOn(ctx, 'dnd5e_2024');
    const read = async (id: string) =>
      (await ctx.gm.api.get(`${ctx.gm.w}/entities/${id}`)).json<Entity>().fields.stat_block;
    expect(await read(dnd.id)).toMatchObject({ kind: 'Fey (Goblinoid)', cr: '1/4' });
    expect(await read(dnd.id)).not.toHaveProperty('system');
    expect(await read(pf.id)).toMatchObject({ system: 'pf2e', level: 3, perception: 8 });
    expect((await types(ctx)).filter((t) => t.key === 'creature')).toHaveLength(1);
  });

  it('keeps the D&D monsters to the D&D system', async () => {
    const ctx = await build();
    await turnOn(ctx, 'pf2e_remaster');
    expect((await ctx.gm.api.get(`${ctx.gm.w}/system-pack/srd`)).statusCode).toBe(400);
    expect(
      (await ctx.gm.api.post(`${ctx.gm.w}/system-pack/srd`, { keys: ['wolf'] })).statusCode,
    ).toBe(400);
    await turnOn(ctx, 'dnd5e_2024');
    expect((await ctx.gm.api.get(`${ctx.gm.w}/system-pack/srd`)).statusCode).toBe(200);
  });

  it('copies the choice with the world', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const pf = await make(ctx, 'Goblin PF', { stat_block: pf2eBlock() }, { visibility: 'gm' });
    const copy = await ctx.gm.api.post('/worlds/copy', {
      sourceWorldId: ctx.gm.world.id,
      name: 'Second',
      mode: 'everything',
    });
    expect(copy.statusCode, copy.body).toBe(201);
    const id = copy.json<{ world: { id: string } }>().world.id;
    const state = (await ctx.gm.api.get(`/worlds/${id}/system-pack`)).json<SystemPackState>();
    expect(state.system).toBe('pf2e_remaster');
    const entities = (await ctx.gm.api.get(`/worlds/${id}/entities?limit=50`)).json<
      { items?: Entity[] } | Entity[]
    >();
    const list = Array.isArray(entities) ? entities : (entities.items ?? []);
    const copied = list.find((e) => e.name === pf.name);
    expect(copied).toBeDefined();
    const full = (await ctx.gm.api.get(`/worlds/${id}/entities/${copied!.id}`)).json<Entity>();
    expect(full.fields.stat_block).toMatchObject({ system: 'pf2e', level: 3 });
  });
});

describe('the Pathfinder 2e stat block field', () => {
  it('checks the value when an entry is saved', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const type = await creatureType(ctx);
    const post = (stat_block: unknown) =>
      ctx.gm.api.post(`${ctx.gm.w}/entities`, {
        typeId: type.id,
        name: 'X',
        fields: { stat_block },
      });
    expect((await post(pf2eBlock())).statusCode).toBe(201);
    expect((await post({ ...pf2eBlock(), level: 99 })).statusCode).toBe(400);
    expect((await post({ ...pf2eBlock(), extra: true })).statusCode).toBe(400);
    expect(
      (
        await post({
          ...pf2eBlock(),
          strikes: [{ name: 'x', bonus: 1, damage: [{ dice: 'lots', type: '' }] }],
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await post({ ...pf2eBlock(), actions: [{ name: 'x', cost: 'four' }] })).statusCode,
    ).toBe(400);
    // A 5e value with the Pathfinder marker is neither game's.
    expect((await post({ ...dndBlock(), system: 'pf2e' })).statusCode).toBe(400);
    // A 5e value still saves as it always did, and keeps no marker.
    const old = await post(dndBlock());
    expect(old.statusCode).toBe(201);
    expect(old.json<Entity>().fields.stat_block).not.toHaveProperty('system');
  });

  it('is never sent to players, readers, previews, exports, search or the wiki while GM-only', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const made = await ctx.gm.api.post(`${ctx.gm.w}/entities`, {
      typeId: (await creatureType(ctx)).id,
      name: 'Hidden Horror',
      visibility: 'public',
      body: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'It lurks.' }] }],
      },
      fields: { stat_block: pf2eBlock() },
    });
    expect(made.statusCode, made.body).toBe(201);
    const entity = made.json<Entity>();
    const url = `${ctx.gm.w}/entities/${entity.id}`;
    expect((await ctx.gm.api.get(url)).json<Entity>().fields.stat_block).toBeDefined();
    const secrets = ['Pf2eSecretTrait', 'Goblin Scuttle', 'Primal Innate', 'Perception'];
    for (const who of [ctx.player.api, ctx.reader.api, ctx.commenter.api, ctx.preview]) {
      const seen = (await who.get(url)).json<Entity>();
      expect(seen.name).toBe('Hidden Horror');
      expect(seen.fields).not.toHaveProperty('stat_block');
      expect((await who.get(`${ctx.gm.w}/entities`)).body).not.toContain('Pf2eSecretTrait');
      expect((await who.get(`${ctx.gm.w}/entity-types`)).body).not.toContain('stat_block');
      expect((await who.get(`${ctx.gm.w}/search?q=Pf2eSecretTrait`)).body).not.toContain(
        'Hidden Horror',
      );
    }
    expect((await ctx.gm.api.get(`${ctx.gm.w}/search?q=Pf2eSecretTrait`)).body).not.toContain(
      'Hidden Horror',
    );

    for (const audience of ['player', 'reader', 'public']) {
      const json = (await ctx.gm.api.get(`${ctx.gm.w}/export?audience=${audience}`)).body;
      expect(json, audience).toContain('Hidden Horror');
      for (const word of ['Pf2eSecretTrait', 'stat_block', '"system":"pf2e"']) {
        expect(json, audience).not.toContain(word);
      }
      for (const kind of ['markdown', 'gamedev']) {
        const res = await ctx.gm.api.get(`${ctx.gm.w}/export/${kind}?audience=${audience}`);
        expect(res.statusCode, `${kind} ${audience}`).toBe(200);
        const text = unzipAll(res.rawPayload);
        for (const word of secrets) expect(text, `${kind} ${audience}`).not.toContain(word);
      }
      const foundry = await foundryText(ctx, audience);
      expect(foundry, `foundry ${audience}`).toContain('Hidden Horror');
      for (const word of secrets) expect(foundry, `foundry ${audience}`).not.toContain(word);
    }

    // The GM's own copies carry it, in words.
    const full = (await ctx.gm.api.get(`${ctx.gm.w}/export`)).json<WorldExport>();
    expect(JSON.stringify(full)).toContain('Pf2eSecretTrait');
    const md = unzipAll((await ctx.gm.api.get(`${ctx.gm.w}/export/markdown`)).rawPayload);
    expect(md).toContain('Level 3; Uncommon, Small, Humanoid, Pf2eSecretTrait');
    expect(md).toContain('- **Perception:** +8; darkvision');
    expect(md).toContain('Melee (1 action) dagger +10 (agile, finesse), Damage 1d4+4 piercing');
    expect(md).toContain('Goblin Scuttle (reaction)');
    const gamedev = unzipAll((await ctx.gm.api.get(`${ctx.gm.w}/export/gamedev`)).rawPayload);
    expect(gamedev).toContain('Pf2eSecretTrait');
    expect(gamedev).toContain('Pathfinder 2e system pack');
    const foundry = await foundryText(ctx);
    expect(foundry).toContain('Pf2eSecretTrait');
    expect(foundry).toContain('Primal Innate Spells');

    // The book: players' copy has no stat block, the GM's has it in full.
    const playerBook = await ctx.gm.api.post(`${ctx.gm.w}/export/book.pdf`, {
      title: 'Bestiary',
      entryIds: [entity.id],
      audience: 'player',
    });
    expect(playerBook.statusCode, playerBook.body).toBe(200);
    expect(pdfText(playerBook.rawPayload)).toContain('Hidden Horror');
    expect(pdfText(playerBook.rawPayload)).not.toContain('Pf2eSecretTrait');
    expect(pdfText(playerBook.rawPayload)).not.toContain('Perception');
    const gmBook = await ctx.gm.api.post(`${ctx.gm.w}/export/book.pdf`, {
      title: 'Bestiary',
      entryIds: [entity.id],
      audience: 'gm',
    });
    const gmText = pdfText(gmBook.rawPayload);
    expect(gmText).toContain('Pf2eSecretTrait');
    expect(gmText).toContain('Perception');
    expect(gmText).toContain('Goblin Scuttle');

    expect(
      (await ctx.gm.api.patch(`${ctx.gm.w}/wiki-settings`, { enabled: true })).statusCode,
    ).toBe(200);
    const wiki = await app.inject({
      method: 'GET',
      url: `/api/wiki/${ctx.gm.world.slug}/entries/${entity.id}`,
    });
    expect(wiki.statusCode, wiki.body).toBe(200);
    expect(wiki.body).toContain('Hidden Horror');
    for (const word of ['Pf2eSecretTrait', 'stat_block', 'Perception']) {
      expect(wiki.body).not.toContain(word);
    }
  });

  it('can be shown on purpose: players see it, and the wiki shows a one-line summary', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const creature = await creatureType(ctx);
    const open = await ctx.gm.api.patch(`${ctx.gm.w}/entity-types/${creature.id}`, {
      fieldSchema: [{ key: 'stat_block', label: 'Stat block', type: 'statBlock' }],
    });
    expect(open.statusCode, open.body).toBe(200);
    const entity = await make(ctx, 'Friendly Goblin', { stat_block: pf2eBlock() });
    const seen = (await ctx.player.api.get(`${ctx.gm.w}/entities/${entity.id}`)).json<Entity>();
    expect(seen.fields.stat_block).toMatchObject({ system: 'pf2e', ac: 19 });
    await ctx.gm.api.patch(`${ctx.gm.w}/wiki-settings`, { enabled: true });
    const wiki = await app.inject({
      method: 'GET',
      url: `/api/wiki/${ctx.gm.world.slug}/entries/${entity.id}`,
    });
    expect(wiki.json<WikiEntry>().fields.map((f) => f.text)).toEqual([
      'Level 3 Small, AC 19, HP 40, Perception +8',
    ]);
    // The Foundry copy for players writes a shown block out as text (no actor for this game).
    const foundry = await foundryText(ctx, 'player');
    expect(foundry).toContain('Primal Innate Spells');
    expect(foundry).toContain('Friendly Goblin');
  });

  it('writes Pathfinder stat blocks into the GM Foundry copy as text, with a note', async () => {
    const ctx = await build();
    await turnOn(ctx);
    await make(ctx, 'Goblin PF', { stat_block: pf2eBlock() }, { visibility: 'gm' });
    const foundry = await foundryText(ctx);
    expect(foundry).toContain('Primal Innate Spells');
    expect(foundry).toContain('Goblin Scuttle (reaction)');
    expect(foundry).toContain('written out as text');
  });
});

describe('rolling from a Pathfinder 2e stat block', () => {
  const url = (ctx: Ctx, id: string) => `${ctx.gm.w}/entities/${id}/stat-roll`;
  const strike = {
    expression: '1d20+6',
    what: 'dagger strike, 2nd attack (-4)',
  };

  it('lets a player roll from a block they can see, labelled with the entry and the penalty', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const creature = await creatureType(ctx);
    await ctx.gm.api.patch(`${ctx.gm.w}/entity-types/${creature.id}`, {
      fieldSchema: [{ key: 'stat_block', label: 'Stat block', type: 'statBlock' }],
    });
    const pf = await make(ctx, 'Goblin Warrior', { stat_block: pf2eBlock() });
    const res = await ctx.player.api.post(url(ctx, pf.id), strike);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<RollLogEntry>()).toMatchObject({
      kind: 'dice',
      visibility: 'player',
      label: 'Goblin Warrior: dagger strike, 2nd attack (-4)',
    });
    const log = (await ctx.gm.api.get(`${ctx.gm.w}/rolls?limit=10`)).json<RollLogEntry[]>();
    expect(log.map((r) => r.label)).toContain('Goblin Warrior: dagger strike, 2nd attack (-4)');
  });

  it('never rolls from a GM-only block, until the GM shows it on that entry', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const pf = await make(ctx, 'Hidden Goblin', { stat_block: pf2eBlock() });
    expect((await ctx.player.api.post(url(ctx, pf.id), strike)).statusCode).toBe(404);
    const shown = await ctx.gm.api.patch(`${ctx.gm.w}/entities/${pf.id}`, {
      revealedFields: ['stat_block'],
    });
    expect(shown.statusCode, shown.body).toBe(200);
    expect((await ctx.player.api.post(url(ctx, pf.id), strike)).statusCode).toBe(200);
    // Only players roll: not readers, commenters, GMs, previews, strangers or signed-out callers.
    for (const who of [ctx.reader.api, ctx.commenter.api, ctx.gm.api, ctx.coGm.api, ctx.preview]) {
      expect((await who.post(url(ctx, pf.id), strike)).statusCode).toBe(403);
    }
    expect((await ctx.stranger.api.post(url(ctx, pf.id), strike)).statusCode).toBe(404);
    const out = await app.inject({
      method: 'POST',
      url: `/api${url(ctx, pf.id)}`,
      payload: strike,
    });
    expect(out.statusCode).toBe(401);
  });

  it('lets the GM roll with a label that stays with the GM', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const res = await ctx.gm.api.post(`${ctx.gm.w}/dice/roll`, {
      expression: '1d20+10',
      visibility: 'gm',
      label: 'Goblin PF: dagger strike',
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<RollLogEntry>().label).toBe('Goblin PF: dagger strike');
    // Shown to the table, the label is dropped, so a GM-only name never reaches players.
    const open = await ctx.gm.api.post(`${ctx.gm.w}/dice/roll`, {
      expression: '1d20+10',
      visibility: 'player',
      label: 'Goblin PF: dagger strike',
    });
    expect(open.json<RollLogEntry>().label).toBe('1d20+10');
  });
});

describe('the roster and the encounter for Pathfinder 2e', () => {
  it('lists Pathfinder creatures by level, with Perception as initiative, beside D&D ones', async () => {
    const ctx = await build();
    await turnOn(ctx);
    await make(ctx, 'Goblin PF', { stat_block: pf2eBlock() }, { visibility: 'gm' });
    await make(ctx, 'Goblin 5e', { stat_block: dndBlock() }, { visibility: 'gm' });
    const roster = (
      await ctx.gm.api.get(`${ctx.gm.w}/system-pack/roster`)
    ).json<SystemPackRoster>();
    const pf = roster.creatures.find((c) => c.name === 'Goblin PF')!;
    expect(pf).toMatchObject({
      system: 'pf2e',
      level: 3,
      ac: 19,
      hp: 40,
      initiativeBonus: 8,
      cr: '',
      xp: 0,
    });
    expect(roster.creatures.find((c) => c.name === 'Goblin 5e')).toMatchObject({
      system: 'dnd5e',
      level: null,
      cr: '1/4',
      xp: 50,
      initiativeBonus: 2,
    });
    for (const who of [ctx.player.api, ctx.reader.api, ctx.preview]) {
      expect((await who.get(`${ctx.gm.w}/system-pack/roster`)).statusCode).toBe(403);
    }
  });

  it('keeps a Pathfinder target apart from the D&D one, and stays the GM’s', async () => {
    const ctx = await build();
    await turnOn(ctx);
    const goblin = await make(ctx, 'Goblin', { stat_block: pf2eBlock() }, { visibility: 'gm' });
    const encounterType = (await types(ctx)).find((t) => t.key === 'encounter')!;
    const value = {
      creatures: [{ entityId: goblin.id, count: 2 }],
      party: ['Mira', 'Bo', 'Cy', 'Di'].map((name) => ({ level: 3, name })),
      target: 'high',
      pf2eTarget: 'severe',
    };
    const made = await ctx.gm.api.post(`${ctx.gm.w}/entities`, {
      typeId: encounterType.id,
      name: 'Ambush',
      visibility: 'player',
      fields: { encounter: value },
    });
    expect(made.statusCode, made.body).toBe(201);
    const id = made.json<Entity>().id;
    expect(
      (await ctx.gm.api.get(`${ctx.gm.w}/entities/${id}`)).json<Entity>().fields.encounter,
    ).toMatchObject({ target: 'high', pf2eTarget: 'severe' });
    for (const who of [ctx.player.api, ctx.preview]) {
      const seen = (await who.get(`${ctx.gm.w}/entities/${id}`)).json<Entity>();
      expect(seen.fields).not.toHaveProperty('encounter');
    }
    const slice = (await ctx.gm.api.get(`${ctx.gm.w}/export?audience=player`)).body;
    expect(slice).not.toContain(goblin.id);
    expect(slice).not.toContain('severe');
    const bad = await ctx.gm.api.post(`${ctx.gm.w}/entities`, {
      typeId: encounterType.id,
      name: 'Bad',
      fields: { encounter: { ...value, pf2eTarget: 'deadly' } },
    });
    expect(bad.statusCode).toBe(400);
    // The GM's Foundry copy measures the fight with Pathfinder's budget.
    const foundry = await foundryText(ctx);
    expect(foundry).toContain(
      'XP budget: trivial 40, low 60, moderate 80, severe 120, extreme 160',
    );
    expect(foundry).toContain('Aiming for severe');
    expect(foundry).toContain('Total XP: 80. Moderate.');
  });
});

describe('the Legal page of a book', () => {
  const book = async (ctx: Ctx, entryId: string) => {
    const res = await ctx.gm.api.post(`${ctx.gm.w}/export/book.pdf`, {
      title: 'Bestiary',
      entryIds: [entryId],
      audience: 'player',
    });
    expect(res.statusCode, res.body).toBe(200);
    return pdfText(res.rawPayload);
  };

  it('carries the ORC Notice and the credit to Paizo for a Pathfinder world, and not otherwise', async () => {
    const ctx = await build();
    const plain = await ctx.gm.api.post(`${ctx.gm.w}/entities`, {
      typeId: ctx.gm.typeId('character'),
      name: 'Plain entry',
      visibility: 'public',
    });
    const entity = plain.json<Entity>();
    expect(await book(ctx, entity.id)).not.toContain('ORC License');
    await turnOn(ctx);
    const text = await book(ctx, entity.id);
    expect(text).toContain('ORC License');
    expect(text).toContain('TX 9-307-067');
    expect(text).toContain('Paizo Inc.');
    expect(text).toContain(PF2E_ORC_WORK.title.slice(0, 20));
    // Switching to the other system takes it away again (the SRD note works the same way).
    await turnOn(ctx, 'dnd5e_2024');
    expect(await book(ctx, entity.id)).not.toContain('ORC License');
  });
});
