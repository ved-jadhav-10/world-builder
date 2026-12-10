/* eslint-disable @typescript-eslint/no-explicit-any -- packs are read back as plain JSON */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { extractPack } from '@foundryvtt/foundryvtt-cli';
import { unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { foundryModuleId, type Entity, type EntityType } from '@atlas/shared';
import { buildApp } from '../src/app';
import { signUpWithWorld, type ApiClient, type TestApp } from './helpers';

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
  acNote: 'leather armor, shield',
  hp: 10,
  hpFormula: '3d6',
  speed: '30 ft.',
  abilities: { str: 8, dex: 15, con: 10, int: 10, wis: 8, cha: 8 },
  skills: [{ skill: 'stealth', expertise: true }],
  senses: 'Darkvision 60 ft.',
  languages: 'Common, Goblin',
  cr: '1/4',
  actions: [
    {
      name: 'Scimitar',
      text: 'Melee Attack Roll: +4, reach 5 ft. Hit: 5 (1d6 + 2) Slashing damage.',
    },
  ],
};
const ogre = {
  ...goblin,
  size: 'Large',
  kind: 'Giant',
  alignment: 'Chaotic Evil',
  hp: 68,
  hpFormula: '8d10 + 24',
  cr: '2',
  actions: [
    {
      name: 'Greatclub',
      text: 'Melee Attack Roll: +6, reach 5 ft. Hit: 13 (2d8 + 4) Bludgeoning damage.',
    },
  ],
};
const lich = {
  ...goblin,
  kind: 'Undead',
  alignment: 'Lawful Evil',
  actions: [
    { name: 'Paralysing Touch', text: 'Melee Attack Roll: +12. Hit: 10 (3d6) Cold damage.' },
  ],
};

/** A world with the D&D pack on: a GM-only creature, a creature shown on purpose, a hidden one. */
async function build(on = true) {
  const ctx = await signUpWithWorld(app, `Actors ${Math.random().toString(36).slice(2, 8)}`);
  const { api, w } = ctx;
  if (on) {
    expect((await api.put(`${w}/system-pack`, { system: 'dnd5e_2024' })).statusCode).toBe(200);
  }
  const types = (await api.get(`${w}/entity-types`)).json<EntityType[]>();
  const creatureId = types.find((t) => t.key === 'creature')?.id;
  const encounterId = types.find((t) => t.key === 'encounter')?.id;
  const shown = await api.post(`${w}/entity-types`, {
    name: 'Monster',
    fieldSchema: [{ key: 'stat_block', label: 'Stat block', type: 'statBlock', gmOnly: false }],
  });
  expect(shown.statusCode, shown.body).toBe(201);
  const shownId = shown.json<EntityType>().id;
  const make = async (typeId: string, name: string, visibility: string, extra: object = {}) => {
    const res = await api.post(`${w}/entities`, { typeId, name, visibility, ...extra });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<Entity>();
  };
  const out = { ctx, creatureId, encounterId, shownId, make };
  if (!on) return { ...out, gob: null, ogr: null, enc: null };
  const gob = await make(creatureId!, 'Goblin Warrior', 'public', {
    summary: 'A sneaky one.',
    fields: { stat_block: goblin },
  });
  const ogr = await make(shownId, 'Ogre', 'public', { fields: { stat_block: ogre } });
  await make(creatureId!, 'Dragon Lich', 'gm', { fields: { stat_block: lich } });
  const enc = await make(encounterId!, 'Bridge ambush', 'public', {
    fields: {
      encounter: {
        creatures: [
          { entityId: gob.id, count: 4 },
          { entityId: ogr.id, count: 1 },
        ],
        party: [
          { name: 'A', level: 3 },
          { name: 'B', level: 3 },
        ],
        target: 'moderate',
      },
    },
  });
  return { ...out, gob, ogr, enc };
}

async function download(api: ApiClient, w: string, audience?: string) {
  const res = await api.get(`${w}/export/foundry${audience ? `?audience=${audience}` : ''}`);
  expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
  return unzipSync(new Uint8Array(res.rawPayload));
}

/** Compiles back to JSON with Foundry's own tool; actors come back with their items inside. */
async function extractPacks(files: Record<string, Uint8Array>) {
  const dir = await mkdtemp(join(tmpdir(), 'atlas-foundry-actors-'));
  try {
    for (const [name, data] of Object.entries(files)) {
      const path = join(dir, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, data);
    }
    const out: Record<string, Record<string, any>[]> = {};
    const root = (await readdir(dir))[0]!;
    for (const pack of await readdir(join(dir, root, 'packs'))) {
      const dest = join(dir, 'extracted', pack);
      await mkdir(dest, { recursive: true });
      await extractPack(join(dir, root, 'packs', pack), dest);
      out[pack] = await Promise.all(
        (await readdir(dest)).map(async (file) =>
          JSON.parse(await readFile(join(dest, file), 'utf8')),
        ),
      );
    }
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

const text = (data: Uint8Array) => new TextDecoder().decode(data);
const manifestOf = (files: Record<string, Uint8Array>, root: string) =>
  JSON.parse(text(files[`${root}/module.json`]!));

describe('Foundry export: actors', () => {
  it('gives the GM an Actors pack read back through Foundry’s own tool', async () => {
    const { ctx } = await build();
    const files = await download(ctx.api, ctx.w);
    const root = foundryModuleId(ctx.world.slug);
    expect(
      Object.keys(files).some(
        (n) => n.startsWith(`${root}/packs/actors/`) && n.endsWith('CURRENT'),
      ),
    ).toBe(true);
    const manifest = manifestOf(files, root);
    expect(manifest.packs.find((x: any) => x.name === 'actors')).toMatchObject({
      type: 'Actor',
      system: 'dnd5e',
    });
    expect(manifest.relationships.systems[0]).toMatchObject({ id: 'dnd5e', type: 'system' });

    const packs = await extractPacks(files);
    const actors = packs.actors!;
    expect(actors.map((a) => a.name).sort()).toEqual(['Dragon Lich', 'Goblin Warrior', 'Ogre']);
    const gob = actors.find((a) => a.name === 'Goblin Warrior')!;
    expect(gob.type).toBe('npc');
    expect(gob.system.attributes.hp).toMatchObject({ value: 10, formula: '3d6' });
    expect(gob.system.details.cr).toBe(0.25);
    expect(gob.system.skills.ste.value).toBe(2);
    // The embedded items survive the pack: the scimitar with an attack activity of +4, 1d6 + 2.
    const scimitar = gob.items.find((i: any) => i.name === 'Scimitar');
    expect(scimitar.type).toBe('feat');
    const [attack] = Object.values<any>(scimitar.system.activities);
    expect(attack.attack.bonus).toBe('4');
    expect(attack.damage.parts[0]).toMatchObject({
      number: 1,
      denomination: 6,
      bonus: '2',
      types: ['slashing'],
    });
    expect(gob.system.details.biography.value).toContain('A sneaky one.');
    // A GM-only stat block is closed to players even in the GM's copy.
    expect(gob.ownership).toEqual({ default: 0 });
    expect(actors.find((a) => a.name === 'Ogre')!.ownership).toEqual({ default: 2 });
    expect(packs.macros![0]!.command).toContain('"actors"');
  });

  it('lists an encounter as a GM-only journal page that links to the actors', async () => {
    const { ctx } = await build();
    const packs = await extractPacks(await download(ctx.api, ctx.w));
    const ambush = packs.journal!.find((d) => d.name === 'Bridge ambush')!;
    const page = ambush.pages.find((x: any) => x.name === 'Encounter');
    const goblinActor = packs.actors!.find((a) => a.name === 'Goblin Warrior')!;
    expect(page.text.content).toContain(`.actors.Actor.${goblinActor._id}]`);
    expect(page.text.content).toContain('<td>4</td>');
    expect(page.text.content).toContain('class="secret"');
  });

  it('keeps a GM-only stat block, its encounters and hidden entries out of a player copy', async () => {
    const { ctx } = await build();
    const files = await download(ctx.api, ctx.w, 'player');
    const root = foundryModuleId(ctx.world.slug, 'player');
    const packs = await extractPacks(files);
    // Only the creature whose stat block was shown on purpose, and it is open to players.
    expect(packs.actors!.map((a) => a.name)).toEqual(['Ogre']);
    expect(packs.actors![0]!.ownership).toEqual({ default: 2 });
    const everything =
      JSON.stringify(packs) +
      Object.entries(files)
        .map(([n, d]) => (/\.(json|md)$/.test(n) ? `${n}\n${text(d)}` : n))
        .join('\n');
    for (const secret of [
      'Dragon Lich',
      'Paralysing Touch',
      'Lawful Evil',
      'Scimitar',
      'Chaotic Neutral',
      'Total XP',
      'XP budget',
    ]) {
      expect(everything, secret).not.toContain(secret);
    }
    // The goblin's entry is public, so it is a journal entry, but without its stat block row.
    const entry = packs.journal!.find((d) => d.name === 'Goblin Warrior')!;
    expect(JSON.stringify(entry)).not.toContain('Stat block');
    const manifest = manifestOf(files, root);
    expect(manifest.packs.find((x: any) => x.name === 'actors').ownership.PLAYER).toBe('OBSERVER');
  });

  it('gives readers and the public no actor unless a stat block was shown to them', async () => {
    const { ctx, shownId, make } = await build();
    for (const audience of ['reader', 'public']) {
      const packs = await extractPacks(await download(ctx.api, ctx.w, audience));
      expect(packs.actors?.map((a) => a.name) ?? []).toEqual(['Ogre']);
      expect(JSON.stringify(packs)).not.toContain('Chaotic Neutral');
    }
    // A creature shown on purpose but hidden from the audience is never there.
    await make(shownId, 'Hidden Ogre', 'player', { fields: { stat_block: ogre } });
    const reader = await extractPacks(await download(ctx.api, ctx.w, 'reader'));
    expect(reader.actors!.map((a) => a.name)).toEqual(['Ogre']);
    const player = await extractPacks(await download(ctx.api, ctx.w, 'player'));
    expect(player.actors!.map((a) => a.name).sort()).toEqual(['Hidden Ogre', 'Ogre']);
  });

  it('has no Actors pack and no system relationship when there are no stat blocks', async () => {
    const plain = await build(false);
    const files = await download(plain.ctx.api, plain.ctx.w);
    const root = foundryModuleId(plain.ctx.world.slug);
    const manifest = manifestOf(files, root);
    expect(manifest.packs).toEqual([]);
    expect(manifest.relationships).toBeUndefined();

    // The game system on, but no creature written yet: still exactly as before.
    const on = await build(true);
    await on.ctx.api.delete(`${on.ctx.w}/entities/${on.gob!.id}`);
    for (const e of [on.ogr, on.enc]) await on.ctx.api.delete(`${on.ctx.w}/entities/${e!.id}`);
    const left = await download(on.ctx.api, on.ctx.w, 'player');
    const leftRoot = foundryModuleId(on.ctx.world.slug, 'player');
    expect(manifestOf(left, leftRoot).packs.map((x: any) => x.name)).not.toContain('actors');
    expect(manifestOf(left, leftRoot).relationships).toBeUndefined();
    expect(Object.keys(left).some((n) => n.includes('/packs/actors/'))).toBe(false);
  });
});
