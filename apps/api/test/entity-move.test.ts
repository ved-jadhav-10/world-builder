import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MAX_BULK_ENTRIES,
  type Entity,
  type EntityMoveResult,
  type EntityRevisionContent,
  type Progression,
  type RelationshipType,
  type RevisionDetail,
  type RevisionSummary,
  type SearchResult,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { apiClient, joinWorld, signUp, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const secretText = 'Poisons the king';

async function setup() {
  const ctx = await signUpWithWorld(app);
  const { api, w } = ctx;
  const coGm = await joinWorld(app, ctx.world.id, 'editor');
  const player = await joinWorld(app, ctx.world.id, 'player');
  const character = ctx.types.find((t) => t.key === 'character')!;
  // A GM-only field on the character type, to check it never turns public by accident.
  const patched = await api.patch(`${w}/entity-types/${character.id}`, {
    fieldSchema: [
      ...character.fieldSchema,
      { key: 'plan', label: 'Secret plan', type: 'long_text', gmOnly: true },
    ],
  });
  expect(patched.statusCode, patched.body).toBe(200);
  const entity = async (name: string, fields: object = {}, extra: object = {}) => {
    const res = await api.post(`${w}/entities`, {
      typeId: character.id,
      name,
      fields,
      ...extra,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<Entity>();
  };
  const move = (body: object, client = api) =>
    client.post(`${w}/entities/move`, { targetTypeId: ctx.typeId('faction'), ...body });
  const get = async (id: string, client = api) =>
    (await client.get(`${w}/entities/${id}`)).json<Entity>();
  return { ...ctx, coGm, player, entity, move, get, character };
}

describe('moving entries to another type', () => {
  it('moves entries, carries the mapped fields and keeps the rest as a note', async () => {
    const { entity, move, get, typeId, api, w } = await setup();
    const a = await entity('Ann', { goals: 'Rule', fears: 'Fire', age: '30' });
    const b = await entity('Bo', { goals: 'Peace' });
    const res = await move({
      ids: [a.id, b.id],
      mapping: { goals: 'goals', fears: null },
    });
    expect(res.statusCode, res.body).toBe(200);
    const result = res.json<EntityMoveResult>();
    expect(result).toMatchObject({ moved: 2, dryRun: false, notes: 1 });
    expect(result.fields.find((f) => f.key === 'fears')).toMatchObject({
      filled: 1,
      leftOut: 1,
      mappedTo: null,
    });
    expect(result.fields.find((f) => f.key === 'goals')).toMatchObject({ filled: 2, leftOut: 0 });

    const moved = await get(a.id);
    expect(moved.typeId).toBe(typeId('faction'));
    expect(moved.fields).toEqual({ goals: 'Rule' });
    const note = JSON.stringify(moved.body);
    expect(note).toContain('Left over from Character');
    expect(note).toContain('Fears: Fire');
    expect(note).toContain('Age: 30');
    // An entry with no history gets one version from before the move and one from after.
    const history = (await api.get(`${w}/entities/${a.id}/revisions`)).json<{ label: string }[]>();
    expect(history.map((h) => h.label).sort()).toEqual([
      'Before moving to Faction',
      'Moved to Faction',
    ]);
    // Bo had nothing left out, so the article is untouched.
    expect((await get(b.id)).body).toBeNull();
    // The new type's list has them, the old one does not.
    const list = (await api.get(`${w}/entities?typeId=${typeId('faction')}`)).json<{
      items: Entity[];
    }>();
    expect(list.items.map((e) => e.name).sort()).toEqual(['Ann', 'Bo']);
  });

  it('leaves the note out when asked, and the left-out values with it', async () => {
    const { entity, move, get } = await setup();
    const a = await entity('Ann', { fears: 'Fire' });
    const res = await move({ ids: [a.id], mapping: {}, keepLeftOut: false });
    expect(res.json<EntityMoveResult>().notes).toBe(0);
    const moved = await get(a.id);
    expect(moved.fields).toEqual({});
    expect(moved.body).toBeNull();
  });

  it('changes nothing on a dry run, and says what would happen', async () => {
    const { entity, move, get, typeId } = await setup();
    const a = await entity('Ann', { goals: 'Rule', fears: 'Fire' });
    const res = await move({ ids: [a.id], mapping: { goals: 'goals' }, dryRun: true });
    expect(res.statusCode, res.body).toBe(200);
    const result = res.json<EntityMoveResult>();
    expect(result).toMatchObject({ dryRun: true, moved: 1, notes: 1 });
    expect(result.fields.map((f) => [f.key, f.leftOut])).toEqual([
      ['goals', 0],
      ['fears', 1],
    ]);
    const after = await get(a.id);
    expect(after.typeId).toBe(typeId('character'));
    expect(after.fields).toEqual({ goals: 'Rule', fears: 'Fire' });
  });

  it('keeps tags, visibility, dates, relationships and the search index', async () => {
    const { entity, move, get, api, w, typeId } = await setup();
    const a = await entity('Ann', { goals: 'Rule' }, { visibility: 'player', startDay: 3 });
    const b = await entity('Bo');
    const tag = (await api.post(`${w}/tags`, { name: 'guild' })).json<{ id: string }>();
    await api.put(`${w}/entities/${a.id}/tags/${tag.id}`);
    const relTypes = (await api.get(`${w}/relationship-types`)).json<RelationshipType[]>();
    const link = await api.post(`${w}/relationships`, {
      sourceId: a.id,
      targetId: b.id,
      typeId: relTypes[0]!.id,
    });
    expect(link.statusCode, link.body).toBe(201);

    await move({ ids: [a.id], mapping: { goals: 'goals' } });
    const moved = await get(a.id);
    expect(moved).toMatchObject({ visibility: 'player', startDay: 3 });
    expect(moved.tags.map((t) => t.name)).toEqual(['guild']);
    const links = (await api.get(`${w}/entities/${a.id}/relationships`)).json<unknown[]>();
    expect(links).toHaveLength(1);
    const found = (await api.get(`${w}/search?q=Rule`)).json<SearchResult[]>();
    expect(found.map((r) => [r.id, r.typeId])).toEqual([[a.id, typeId('faction')]]);
  });

  it('turns text into a number or a choice when it fits, and leaves it out when it does not', async () => {
    const { entity, move, get, typeId, api, w } = await setup();
    const session = typeId('session');
    const a = await entity('Ann', { age: '12', goals: 'x' });
    const b = await entity('Bo', { age: 'old', goals: 'y' });
    const res = await move({
      targetTypeId: session,
      ids: [a.id, b.id],
      mapping: { age: 'number' },
      keepLeftOut: true,
    });
    expect(res.statusCode, res.body).toBe(200);
    const result = res.json<EntityMoveResult>();
    expect(result.fields.find((f) => f.key === 'age')).toMatchObject({ filled: 2, leftOut: 1 });
    expect((await get(a.id)).fields).toEqual({ number: 12 });
    const bo = await get(b.id);
    expect(bo.fields).toEqual({});
    expect(JSON.stringify(bo.body)).toContain('Age: old');
    // Entering the session type is worth a word.
    expect(result.warnings.join(' ')).toMatch(/Sessions page/);
    expect(
      (await api.get(`${w}/entities?typeId=${session}`)).json<{ items: unknown[] }>().items,
    ).toHaveLength(2);
  });

  describe('GM-only fields', () => {
    it('refuses to put a GM-only value into a visible field unless it is confirmed', async () => {
      const { entity, move, get, typeId } = await setup();
      const a = await entity('Ann', { plan: secretText });
      const res = await move({ ids: [a.id], mapping: { plan: 'resources' } });
      expect(res.statusCode).toBe(400);
      expect(res.json<{ message: string }>().message).toMatch(/Secret plan.*GM only/);
      expect((await get(a.id)).typeId).toBe(typeId('character'));

      const ok = await move({
        ids: [a.id],
        mapping: { plan: 'resources' },
        revealGmOnly: ['plan'],
      });
      expect(ok.statusCode, ok.body).toBe(200);
      expect((await get(a.id)).fields).toEqual({ resources: secretText });
    });

    it('keeps a left-out GM-only value secret: it goes in a secret block of the note', async () => {
      const { entity, move, get, player, w, api } = await setup();
      const a = await entity('Ann', { plan: secretText, fears: 'Fire' }, { visibility: 'player' });
      const res = await move({ ids: [a.id], mapping: {} });
      expect(res.statusCode, res.body).toBe(200);
      const asGm = JSON.stringify((await get(a.id)).body);
      expect(asGm).toContain(secretText);
      expect(asGm).toContain('secretBlock');
      const asPlayer = JSON.stringify((await get(a.id, player.api)).body);
      expect(asPlayer).toContain('Fire');
      expect(asPlayer).not.toContain(secretText);
      // And it cannot be found by a player's search.
      const found = await player.api.get(`${w}/search?q=poisons`);
      expect(found.json<SearchResult[]>()).toEqual([]);
      expect((await api.get(`${w}/search?q=poisons`)).json<SearchResult[]>()).toEqual([]);
    });

    it('moves a GM-only value into another GM-only field without any confirmation', async () => {
      const { entity, move, get, player, typeId, api, w } = await setup();
      const faction = typeId('faction');
      const type = (await api.get(`${w}/entity-types`)).json<
        { id: string; fieldSchema: object[] }[]
      >();
      const target = type.find((t) => t.id === faction)!;
      await api.patch(`${w}/entity-types/${faction}`, {
        fieldSchema: [
          ...target.fieldSchema,
          { key: 'agenda', label: 'Agenda', type: 'long_text', gmOnly: true },
        ],
      });
      const a = await entity('Ann', { plan: secretText }, { visibility: 'player' });
      const res = await move({ ids: [a.id], mapping: { plan: 'agenda' } });
      expect(res.statusCode, res.body).toBe(200);
      expect((await get(a.id)).fields).toEqual({ agenda: secretText });
      expect((await get(a.id, player.api)).fields).toEqual({});
    });

    it('does not carry a GM-only value into a visible field through the suggestion of an unconfirmed move', async () => {
      const { entity, move, get } = await setup();
      const a = await entity('Ann', { plan: secretText });
      // Not mapped at all: left out, as a secret.
      await move({ ids: [a.id], mapping: { plan: null } });
      expect(JSON.stringify((await get(a.id)).fields)).not.toContain(secretText);
    });
  });

  describe('who may move, and which entries', () => {
    it('lets a co-GM move, and refuses players, a preview and signed-out visitors', async () => {
      const { entity, move, coGm, player, get, typeId, cookie, w } = await setup();
      const a = await entity('Ann', {}, { visibility: 'player' });
      expect((await move({ ids: [a.id] }, player.api)).statusCode).toBe(403);
      const preview = apiClient(app, cookie, { 'x-view-as': 'player' });
      expect((await move({ ids: [a.id] }, preview)).statusCode).toBe(403);
      const anon = apiClient(app, '');
      expect((await anon.post(`${w}/entities/move`, { ids: [a.id] })).statusCode).toBe(401);
      expect((await get(a.id)).typeId).toBe(typeId('character'));
      expect((await move({ ids: [a.id] }, coGm.api)).statusCode).toBe(200);
      expect((await get(a.id)).typeId).toBe(typeId('faction'));
    });

    it('treats entries and types of another world as missing, and moves nothing', async () => {
      const mine = await setup();
      const other = await signUpWithWorld(app, 'Elsewhere');
      const stranger = await other.api.post(`${other.w}/entities`, {
        typeId: other.typeId('character'),
        name: 'Stranger',
      });
      const strangerId = stranger.json<Entity>().id;
      const a = await mine.entity('Ann');
      const res = await mine.move({ ids: [a.id, strangerId] });
      expect(res.statusCode).toBe(404);
      expect((await mine.get(a.id)).typeId).toBe(mine.typeId('character'));
      // Another world's type is just as missing.
      const wrongType = await mine.move({ ids: [a.id], targetTypeId: other.typeId('faction') });
      expect(wrongType.statusCode).toBe(404);
      // And a stranger who is in neither world cannot reach this one at all.
      const outsider = await signUp(app);
      const blocked = await outsider.api.post(`${mine.w}/entities/move`, {
        ids: [a.id],
        targetTypeId: mine.typeId('faction'),
      });
      expect([403, 404]).toContain(blocked.statusCode);
    });

    it('refuses trashed entries, and entries of different types, without moving the others', async () => {
      const { entity, move, get, api, w, typeId } = await setup();
      const a = await entity('Ann');
      const b = await entity('Bo');
      await api.delete(`${w}/entities/${b.id}`);
      const trashed = await move({ ids: [a.id, b.id] });
      expect(trashed.statusCode).toBe(400);
      expect(trashed.json<{ message: string }>().message).toMatch(/Bo.*Trash/);
      const place = (
        await api.post(`${w}/entities`, { typeId: typeId('location'), name: 'Mere' })
      ).json<Entity>();
      const mixed = await move({ ids: [a.id, place.id] });
      expect(mixed.statusCode).toBe(400);
      expect(mixed.json<{ message: string }>().message).toMatch(/one type/);
      expect((await get(a.id)).typeId).toBe(typeId('character'));
      expect((await get(place.id)).typeId).toBe(typeId('location'));
    });

    it('refuses a move to the type they already have', async () => {
      const { entity, move, typeId } = await setup();
      const a = await entity('Ann');
      const res = await move({ ids: [a.id], targetTypeId: typeId('character') });
      expect(res.statusCode).toBe(400);
    });

    it('caps how many move at once', async () => {
      const { entity, move } = await setup();
      const a = await entity('Ann');
      const ids = Array.from({ length: MAX_BULK_ENTRIES + 1 }, () => a.id.replace(/.$/, '0'));
      expect((await move({ ids })).statusCode).toBe(400);
      expect((await move({ ids: [] })).statusCode).toBe(400);
    });
  });

  describe('a bad mapping', () => {
    it('is refused with a reason, and nothing has moved', async () => {
      const { entity, move, get, typeId } = await setup();
      const a = await entity('Ann', { goals: 'Rule', abilities: [{ name: 'Fly' }] });
      const b = await entity('Bo', { goals: 'Peace' });
      const cases: [object, RegExp][] = [
        [{ nope: 'goals' }, /no field/],
        [{ goals: 'nope' }, /no field/],
        [{ abilities: 'motto' }, /different kinds/],
        [{ goals: 'resources', fears: 'resources' }, /Two fields/],
      ];
      for (const [mapping, message] of cases) {
        const res = await move({ ids: [a.id, b.id], mapping });
        expect(res.statusCode, res.body).toBe(400);
        expect(res.json<{ message: string }>().message).toMatch(message);
      }
      expect((await get(a.id)).typeId).toBe(typeId('character'));
      expect((await get(b.id)).typeId).toBe(typeId('character'));
    });
  });

  describe('versions', () => {
    it('keeps the entry as it was before and after, and a restore does not bring old fields back', async () => {
      const { entity, move, get, api, w, typeId } = await setup();
      const a = await entity('Ann', { goals: 'Rule', fears: 'Fire' });
      await api.patch(`${w}/entities/${a.id}`, { summary: 'Before the move' });
      await move({ ids: [a.id], mapping: { goals: 'goals' } });
      const history = (await api.get(`${w}/entities/${a.id}/revisions`)).json<RevisionSummary[]>();
      const labels = history.map((h) => h.label);
      expect(labels).toContain('Moved to Faction');
      // The edit just before the move was already the newest version, so no extra copy was needed.
      const before = history.find((h) => h.label !== 'Moved to Faction')!;
      const detail = (await api.get(`${w}/entities/${a.id}/revisions/${before.id}`)).json<
        RevisionDetail<EntityRevisionContent>
      >();
      expect(detail.content.typeId).toBe(typeId('character'));
      expect(detail.content.fields).toEqual({ goals: 'Rule', fears: 'Fire' });

      // Edit after the move, then restore the pre-move version: the text comes back, the fields
      // stay those of the faction, and the entry stays a faction.
      await api.patch(`${w}/entities/${a.id}`, { summary: 'After', fields: { motto: 'Hail' } });
      const restored = await api.post(`${w}/entities/${a.id}/revisions/${before.id}/restore`);
      expect(restored.statusCode, restored.body).toBe(200);
      const now = await get(a.id);
      expect(now.summary).toBe('Before the move');
      expect(now.typeId).toBe(typeId('faction'));
      expect(now.fields).toEqual({ motto: 'Hail' });
    });
  });

  it('remaps the field changes of an entry’s progressions', async () => {
    const { entity, move, api, w } = await setup();
    const a = await entity('Ann', { goals: 'Rule' });
    const made = await api.post(`${w}/entities/${a.id}/progressions`, {
      title: 'Crowned',
      day: 5,
      changes: { fields: { goals: 'Reign', fears: 'Fire', plan: secretText } },
    });
    expect(made.statusCode, made.body).toBe(201);
    const preview = await move({ ids: [a.id], mapping: { goals: 'resources' }, dryRun: true });
    expect(preview.json<EntityMoveResult>().warnings.join(' ')).toMatch(/2 changes/);
    const res = await move({ ids: [a.id], mapping: { goals: 'resources' } });
    expect(res.statusCode, res.body).toBe(200);
    const list = (await api.get(`${w}/entities/${a.id}/progressions`)).json<Progression[]>();
    expect(list[0]!.changes.fields).toEqual({ resources: 'Reign' });
  });

  it('is atomic: a failure part-way moves no entry', async () => {
    const { entity, move, get, typeId } = await setup();
    const a = await entity('Ann');
    const ghost = '00000000-0000-4000-8000-000000000000';
    const res = await move({ ids: [a.id, ghost] });
    expect(res.statusCode).toBe(404);
    expect((await get(a.id)).typeId).toBe(typeId('character'));
  });
});
