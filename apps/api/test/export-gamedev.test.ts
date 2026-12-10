import { unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Entity, RelationshipType } from '@atlas/shared';
import { buildApp } from '../src/app';
import { apiClient, joinWorld, signUp, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const text = (data: Uint8Array) => new TextDecoder().decode(data);

/** A small world with something hidden at each level the export must respect. */
async function build() {
  const ctx = await signUpWithWorld(app, 'Aerth & Co');
  const { api, w } = ctx;
  const type = ctx.types.find((t) => t.key === 'character')!;
  const patched = await api.patch(`${w}/entity-types/${type.id}`, {
    fieldSchema: [
      { key: 'age', label: 'Age', type: 'number' },
      { key: 'role', label: 'Role', type: 'select', options: ['Hero', 'Villain'] },
      { key: 'true_name', label: 'True name', type: 'text', gmOnly: true },
    ],
  });
  expect(patched.statusCode, patched.body).toBe(200);
  const entity = async (name: string, visibility: string, extra: object = {}) => {
    const res = await api.post(`${w}/entities`, { typeId: type.id, name, visibility, ...extra });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<Entity>();
  };
  const mira = await entity('Mira Vey', 'public', {
    summary: 'Owner of the Eel.',
    aliases: ['The Eel'],
    fields: { age: 31, role: 'Hero', true_name: 'Zarahel' },
    body: {
      type: 'doc',
      content: [
        p('Mira drinks at Vesh.'),
        { type: 'secretBlock', content: [p('Mira is the Duke’s spy.')] },
        { type: 'conditionalBlock', attrs: { condition: 'act >= 2' }, content: [p('Act two.')] },
      ],
    },
  });
  const duke = await entity('Duke Morrow', 'gm', { summary: 'The hidden patron.' });
  const vesh = (
    await api.post(`${w}/entities`, {
      typeId: ctx.typeId('location'),
      name: 'Vesh',
      visibility: 'player',
    })
  ).json<Entity>();
  const rels = (await api.get(`${w}/relationship-types`)).json<RelationshipType[]>();
  const ally = rels.find((t) => t.key === 'ally_of')!.id;
  await api.post(`${w}/relationships`, { sourceId: mira.id, targetId: vesh.id, typeId: ally });
  await api.post(`${w}/relationships`, { sourceId: mira.id, targetId: duke.id, typeId: ally });
  return { ctx, mira, duke, vesh };
}

async function download(api: ReturnType<typeof apiClient>, w: string, audience?: string) {
  const res = await api.get(`${w}/export/gamedev${audience ? `?audience=${audience}` : ''}`);
  expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
  expect(res.headers['content-type']).toBe('application/zip');
  const files = unzipSync(new Uint8Array(res.rawPayload));
  return { res, files };
}

describe('game-dev export', () => {
  it('gives the GM a zip with a JSON file and schema per type, the manifest and the helpers', async () => {
    const { ctx, mira, duke, vesh } = await build();
    const { res, files } = await download(ctx.api, ctx.w);
    expect(res.headers['content-disposition']).toMatch(/filename="aerth-co(-[a-z0-9]+)?-gamedev-/);
    const root = Object.keys(files)[0]!.split('/')[0]!;
    expect(Object.keys(files).every((name) => name.startsWith(`${root}/`))).toBe(true);
    const names = Object.keys(files).map((name) => name.slice(root.length + 1));
    for (const expected of [
      'README.md',
      'manifest.json',
      'relationships.json',
      'calendar.json',
      'types/character.json',
      'types/location.json',
      'schema/character.schema.json',
      'schema/location.schema.json',
      'unity/AtlasInk.cs',
      'unity/AtlasTypes.cs',
      'godot/atlas_ink.gd',
      'godot/atlas_record.gd',
      'unreal/character.csv',
      'unreal/AtlasRows.h',
    ]) {
      expect(names, expected).toContain(expected);
    }
    // One type file for each type the world has, built-in or not.
    for (const type of ctx.types) expect(names).toContain(`types/${type.key}.json`);

    const read = (path: string) => JSON.parse(text(files[`${root}/${path}`]!));
    const manifest = read('manifest.json');
    expect(manifest).toMatchObject({
      format: 'atlas-ink.gamedev',
      formatVersion: 1,
      audience: 'gm',
      world: { id: ctx.world.id, name: 'Aerth & Co' },
    });
    expect(manifest.counts).toMatchObject({ entries: 3, relationships: 2 });
    expect(manifest.types.find((t: { key: string }) => t.key === 'character').count).toBe(2);

    const characters = read('types/character.json');
    expect(characters.map((r: { name: string }) => r.name).sort()).toEqual([
      'Duke Morrow',
      'Mira Vey',
    ]);
    const record = characters.find((r: { id: string }) => r.id === mira.id);
    expect(record).toMatchObject({
      type: 'character',
      aliases: ['The Eel'],
      summary: 'Owner of the Eel.',
      fields: { age: 31, role: 'Hero', true_name: 'Zarahel' },
    });
    expect(record.body.text).toContain('[Secret] Mira is the Duke’s spy.');
    expect(record.body.text).toContain('[Only when act >= 2]');
    expect(record.links.map((l: { targetId: string }) => l.targetId).sort()).toEqual(
      [duke.id, vesh.id].sort(),
    );
    expect(read('schema/character.schema.json').$schema).toBe(
      'https://json-schema.org/draft/2020-12/schema',
    );
    expect(read('relationships.json').relationships).toHaveLength(2);
    expect(read('calendar.json').months.length).toBeGreaterThan(0);
    expect(text(files[`${root}/unreal/character.csv`]!)).toContain('Mira_Vey_');
    expect(text(files[`${root}/README.md`]!)).toContain('GM copy');
  });

  it('gives an audience only what it can see, in every file', async () => {
    const { ctx, mira, duke, vesh } = await build();
    for (const audience of ['player', 'reader', 'public']) {
      const { res, files } = await download(ctx.api, ctx.w, audience);
      expect(res.headers['content-disposition']).toContain(`-gamedev-${audience}-`);
      const all = Object.values(files).map(text).join('\n');
      expect(all, audience).not.toContain('Duke Morrow');
      expect(all, audience).not.toContain('The hidden patron');
      expect(all, audience).not.toContain(duke.id);
      expect(all, audience).not.toContain('Zarahel');
      expect(all, audience).not.toContain('true_name');
      expect(all, audience).not.toContain('True name');
      expect(all, audience).not.toContain('Duke’s spy');
      expect(all, audience).not.toContain('Only when');
      expect(all, audience).not.toContain('Act two');
      const root = Object.keys(files)[0]!.split('/')[0]!;
      const manifest = JSON.parse(text(files[`${root}/manifest.json`]!));
      expect(manifest.audience).toBe(audience);
      const characters = JSON.parse(text(files[`${root}/types/character.json`]!));
      const locations = JSON.parse(text(files[`${root}/types/location.json`]!));
      if (audience === 'public') {
        expect(characters.map((r: { id: string }) => r.id)).toEqual([mira.id]);
        expect(locations).toEqual([]);
        expect(manifest.counts.relationships).toBe(0);
      } else if (audience === 'player') {
        expect(characters.map((r: { id: string }) => r.id)).toEqual([mira.id]);
        expect(locations.map((r: { id: string }) => r.id)).toEqual([vesh.id]);
        expect(manifest.counts.relationships).toBe(1);
        expect(characters[0].fields).toEqual({ age: 31, role: 'Hero' });
        expect(characters[0].body.text).toBe('Mira drinks at Vesh.');
      }
    }
  });

  it('is for editors only', async () => {
    const { ctx } = await build();
    const url = `${ctx.w}/export/gamedev`;
    const player = await joinWorld(app, ctx.world.id, 'player');
    expect((await player.api.get(url)).statusCode).toBe(403);
    const reader = await joinWorld(app, ctx.world.id, 'reader');
    expect((await reader.api.get(`${url}?audience=public`)).statusCode).toBe(403);
    const editor = await joinWorld(app, ctx.world.id, 'editor');
    expect((await editor.api.get(`${url}?audience=player`)).statusCode).toBe(200);
    const stranger = await signUp(app);
    expect((await stranger.api.get(url)).statusCode).toBe(404);
    const signedOut = await app.inject({ method: 'GET', url: `/api${url}` });
    expect(signedOut.statusCode).toBe(401);
    const preview = apiClient(app, ctx.cookie, { 'x-view-as': 'player' });
    expect((await preview.get(url)).statusCode).toBe(403);
    expect((await ctx.api.get(`${url}?audience=gm`)).statusCode).toBe(400);
  });

  it('is limited like the other exports', async () => {
    const limited = await buildApp({ rateLimits: true });
    try {
      const t = await signUpWithWorld(limited);
      const codes: number[] = [];
      for (let i = 0; i < 7; i++) codes.push((await t.api.get(`${t.w}/export/gamedev`)).statusCode);
      expect(codes.slice(0, 6).every((code) => code === 200)).toBe(true);
      expect(codes[6]).toBe(429);
    } finally {
      await limited.close();
    }
  });
});
