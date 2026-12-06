import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AtlasMap,
  ContinuityReport,
  Entity,
  EntityType,
  ManuscriptNode,
  RelationshipType,
  RichTextDoc,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { tilingIdle } from '../src/modules/atlas/tiling';
import { apiClient, joinWorld, multipartForm, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const doc = (text: string): RichTextDoc => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

async function setup() {
  const ctx = await signUpWithWorld(app);
  const { api, w } = ctx;
  const coGm = await joinWorld(app, ctx.world.id, 'editor');
  const player = await joinWorld(app, ctx.world.id, 'player');
  const rels = (await api.get(`${w}/relationship-types`)).json<RelationshipType[]>();
  const rel = (key: string) => rels.find((r) => r.key === key)!;
  const entity = async (type: string, name: string, extra: object = {}) =>
    (await api.post(`${w}/entities`, { typeId: ctx.typeId(type), name, ...extra })).json<Entity>();
  const link = async (a: Entity, key: string, b: Entity) =>
    (
      await api.post(`${w}/relationships`, { sourceId: a.id, targetId: b.id, typeId: rel(key).id })
    ).json<{ id: string }>();
  const book = (
    await api.post(`${w}/manuscript/nodes`, { kind: 'book', title: 'Book' })
  ).json<ManuscriptNode>();
  const chapter = (
    await api.post(`${w}/manuscript/nodes`, { kind: 'chapter', title: 'Ch', parentId: book.id })
  ).json<ManuscriptNode>();
  /** A scene on a day, with some text (names in it become mentions) and optionally a narrator. */
  const scene = async (title: string, day: number | null, text = '', extra: object = {}) => {
    const made = (
      await api.post(`${w}/manuscript/nodes`, { kind: 'scene', title, parentId: chapter.id })
    ).json<ManuscriptNode>();
    await api.patch(`${w}/manuscript/nodes/${made.id}`, { inWorldDay: day, ...extra });
    if (text) await api.put(`${w}/manuscript/scenes/${made.id}/body`, { body: doc(text) });
    return made;
  };
  /** A map 1000 by 500 px; with a scale, 400 mi across, a horse doing 40 mi a day. */
  const map = async (name: string, withScale = true) => {
    const data = await sharp({
      create: { width: 1000, height: 500, channels: 3, background: '#3a7a5a' },
    })
      .png()
      .toBuffer();
    const form = multipartForm({ name }, { name: 'map.png', type: 'image/png', data });
    const made = await app.inject({
      method: 'POST',
      url: `/api${w}/maps`,
      headers: { cookie: ctx.cookie, ...form.headers },
      payload: form.payload,
    });
    expect(made.statusCode, made.body).toBe(201);
    await tilingIdle();
    const id = made.json<AtlasMap>().id;
    if (withScale) {
      const scale = { width: 400, unit: 'mi', modes: [{ name: 'Horse', perDay: 40 }] };
      expect((await api.patch(`${w}/maps/${id}`, { scale })).statusCode).toBe(200);
    }
    return id;
  };
  const place = async (mapId: string, e: Entity, x: number, kind = 'pin', points?: number[][]) => {
    const res = await api.post(`${w}/maps/${mapId}/features`, {
      kind,
      points: points ?? [[x, 0.5]],
      entityId: e.id,
    });
    expect(res.statusCode, res.body).toBe(201);
  };
  const report = async (client = api) => {
    const res = await client.get(`${w}/continuity`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<ContinuityReport>();
  };
  return { ...ctx, coGm, player, entity, link, scene, report, map, place };
}

describe('continuity checker', () => {
  it('finds nothing wrong in a world with nothing wrong', async () => {
    const { report, entity, scene } = await setup();
    await entity('character', 'Mira', { startDay: 0, endDay: 5000 });
    await scene('Fine', 100, 'Mira walks the docks.');
    const r = await report();
    expect(r.findings).toEqual([]);
    expect(r.dismissed).toEqual([]);
    expect(r.checked).toMatchObject({ entries: 1, scenes: 1, links: 0 });
  });

  it('finds a dead character who is mentioned in a later scene, from the scene text', async () => {
    const { report, entity, scene } = await setup();
    const mira = await entity('character', 'Mira', { startDay: 0, endDay: 1000 });
    await scene('Before', 900, 'Mira laughs.');
    const late = await scene('After', 1500, 'Everyone thought of Mira.');
    const r = await report();
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({
      rule: 'after_end',
      severity: 'warning',
      entityIds: [mira.id],
      sceneIds: [late.id],
      days: [1000],
    });
    // Names for what it mentions come along, so the page needs no more calls.
    expect(r.entities).toEqual([{ id: mira.id, name: 'Mira', typeId: expect.any(String) }]);
    expect(r.scenes).toEqual([{ id: late.id, title: 'After' }]);
  });

  it('is only a notice for a place that fell, and reads GM-only entries too', async () => {
    const { report, entity, scene } = await setup();
    await entity('location', 'Old Vesh', { startDay: 0, endDay: 100, visibility: 'gm' });
    await scene('Ruins', 500, 'They rode through Old Vesh.');
    const r = await report();
    expect(r.findings.map((f) => [f.rule, f.severity])).toEqual([['after_end', 'notice']]);
  });

  it('finds a narrator outside their life, and the same character in two places on a day', async () => {
    const { report, entity, scene } = await setup();
    const mira = await entity('character', 'Mira', { startDay: 100, endDay: 1000 });
    const docks = await entity('location', 'Docks');
    const palace = await entity('location', 'Palace');
    await scene('Too late', 2000, '', { povId: mira.id });
    await scene('Morning', 500, '', { povId: mira.id, locationId: docks.id });
    await scene('Evening', 500, '', { povId: mira.id, locationId: palace.id });
    const r = await report();
    expect(r.findings.map((f) => f.rule).sort()).toEqual(['pov_outside_life', 'two_places']);
    const places = r.findings.find((f) => f.rule === 'two_places')!;
    expect(places.severity).toBe('notice');
    expect(places.entityIds[0]).toBe(mira.id);
  });

  it('checks families, links outside a life, and items with two owners', async () => {
    const { report, entity, link, api, w } = await setup();
    const dad = await entity('character', 'Dad', { startDay: 5000 });
    const kid = await entity('character', 'Kid', { startDay: 4000 });
    await link(dad, 'parent_of', kid);
    const a = await entity('character', 'Ann', { startDay: 0, endDay: 800 });
    const b = await entity('character', 'Bo', { startDay: 0 });
    const marriage = await link(a, 'spouse_of', b);
    await api.patch(`${w}/relationships/${marriage.id}`, { validFromDay: 900 });
    const sword = await entity('item', 'The Sword');
    await link(a, 'owns', sword);
    await link(b, 'owns', sword);
    const rules = (await report()).findings.map((f) => f.rule).sort();
    expect(rules).toEqual(['link_outside_life', 'parent_after_child', 'two_owners']);
    const r = await report();
    expect(Object.values(r.linkLabels)).toContain('spouse of');
  });

  describe('travel too fast', () => {
    async function journey(withScale = true) {
      const t = await setup();
      const kestrel = await t.entity('character', 'Kestrel');
      const brightwater = await t.entity('location', 'Brightwater');
      const ironhold = await t.entity('location', 'Ironhold');
      const mapId = await t.map('Map of the North', withScale);
      await t.place(mapId, brightwater, 0.1);
      await t.place(mapId, ironhold, 0.5);
      const a = await t.scene('Arrival', 12, '', { povId: kestrel.id, locationId: brightwater.id });
      const b = await t.scene('Siege', 13, '', { povId: kestrel.id, locationId: ironhold.id });
      return { ...t, kestrel, brightwater, ironhold, mapId, a, b };
    }

    it('finds a trip the days between two scenes cannot cover, using the map’s scale', async () => {
      const t = await journey();
      const r = await t.report();
      expect(r.findings).toHaveLength(1);
      const f = r.findings[0]!;
      expect(f).toMatchObject({
        rule: 'too_fast_travel',
        severity: 'notice',
        entityIds: [t.kestrel.id, t.brightwater.id, t.ironhold.id],
        sceneIds: [t.a.id, t.b.id].sort(),
        days: [12, 13],
        travel: { mapId: t.mapId, mapName: 'Map of the North', unit: 'mi', paceName: 'Horse' },
      });
      expect(f.travel!.distance).toBeCloseTo(160);
      expect(f.travel!.travelDays).toBeCloseTo(4);
      // Names come along for the places, the narrator and the scenes.
      expect(r.entities.map((e) => e.name).sort()).toEqual(['Brightwater', 'Ironhold', 'Kestrel']);
      expect(r.scenes.map((s) => s.title).sort()).toEqual(['Arrival', 'Siege']);
    });

    it('is quiet once the scenes are far enough apart, and without a scale', async () => {
      const t = await journey();
      await t.api.patch(`${t.w}/manuscript/nodes/${t.b.id}`, { inWorldDay: 16 });
      expect((await t.report()).findings).toEqual([]);
      await t.api.patch(`${t.w}/manuscript/nodes/${t.b.id}`, { inWorldDay: 15 });
      expect((await t.report()).findings.map((f) => f.rule)).toEqual(['too_fast_travel']);
      // Taking the scale away leaves nothing to measure with.
      await t.api.patch(`${t.w}/maps/${t.mapId}`, { scale: null });
      expect((await t.report()).findings).toEqual([]);
      expect((await (await journey(false)).report()).findings).toEqual([]);
    });

    it('measures from the middle of an area, ignores places not drawn, and can be dismissed', async () => {
      const t = await journey();
      // A second map where only one place is drawn does not matter.
      const lonely = await t.map('Lonely');
      await t.place(lonely, t.ironhold, 0.5);
      // Replace Ironhold's pin on the main map with a square area around the same spot.
      const features = (await t.api.get(`${t.w}/maps/${t.mapId}/features`)).json<
        { id: string; entityId: string | null }[]
      >();
      for (const f of features.filter((f) => f.entityId === t.ironhold.id)) {
        await t.api.delete(`${t.w}/maps/${t.mapId}/features/${f.id}`);
      }
      await t.place(t.mapId, t.ironhold, 0, 'region', [
        [0.4, 0.4],
        [0.6, 0.4],
        [0.6, 0.6],
        [0.4, 0.6],
      ]);
      const [f] = (await t.report()).findings;
      expect(f!.travel!.mapId).toBe(t.mapId);
      expect(f!.travel!.distance).toBeCloseTo(160);
      expect((await t.api.post(`${t.w}/continuity/dismissals`, { key: f!.key })).statusCode).toBe(
        204,
      );
      const r = await t.report();
      expect(r.findings).toEqual([]);
      expect(r.dismissed.map((d) => d.key)).toEqual([f!.key]);
      // The same facts give the same key, so a dismissal holds across checks.
      expect((await t.report()).dismissed[0]!.key).toBe(f!.key);
    });

    it('leaves the place alone when its map pin is trashed with the entry', async () => {
      const t = await journey();
      await t.api.delete(`${t.w}/entities/${t.ironhold.id}`);
      expect((await t.report()).findings.map((f) => f.rule)).not.toContain('too_fast_travel');
    });

    it('is the GM’s alone', async () => {
      const t = await journey();
      expect((await t.player.api.get(`${t.w}/continuity`)).statusCode).toBe(403);
    });
  });

  describe('older than their kind lives', () => {
    // The default calendar has 360-day years.
    const years = (n: number) => n * 360;

    it('finds a person older than their species, reading the Lifespan field and the link', async () => {
      const { report, entity, link, scene } = await setup();
      const elf = await entity('species', 'Elf', { fields: { lifespan: 'about 300 years' } });
      const aldric = await entity('character', 'Aldric', { startDay: 0 });
      await link(aldric, 'of_species', elf);
      await scene('Chapter 9', years(412), 'Aldric draws his sword.');
      await scene('Chapter 1', years(20), 'Aldric is young.');
      const r = await report();
      expect(r.findings).toHaveLength(1);
      expect(r.findings[0]).toMatchObject({
        rule: 'outlives_lifespan',
        severity: 'warning',
        entityIds: [aldric.id, elf.id],
        days: [0, years(412)],
        lifespan: { ageYears: 412, lifespanYears: 300, atEnd: false },
      });
      expect(r.scenes.map((s) => s.title)).toEqual(['Chapter 9']);
      expect(r.entities.map((e) => e.name).sort()).toEqual(['Aldric', 'Elf']);
    });

    it('uses the end date of someone who has died, and stays quiet within the lifespan', async () => {
      const { report, entity, link } = await setup();
      const elf = await entity('species', 'Elf', { fields: { lifespan: '300' } });
      const aldric = await entity('character', 'Aldric', { startDay: 0, endDay: years(299) });
      const brea = await entity('character', 'Brea', { startDay: 0, endDay: years(301) });
      await link(aldric, 'of_species', elf);
      await link(brea, 'of_species', elf);
      const r = await report();
      expect(r.findings).toHaveLength(1);
      expect(r.findings[0]).toMatchObject({
        entityIds: [brea.id, elf.id],
        sceneIds: [],
        lifespan: { ageYears: 301, atEnd: true },
      });
    });

    it('reads a Lifespan field by its label on a species type of the world’s own making', async () => {
      const { report, entity, link, scene, api, w } = await setup();
      const created = await api.post(`${w}/entity-types`, {
        name: 'Creature',
        fieldSchema: [{ key: 'years', label: ' LIFESPAN ', type: 'number' }],
      });
      expect(created.statusCode, created.body).toBe(201);
      const drake = (
        await api.post(`${w}/entities`, {
          typeId: created.json<EntityType>().id,
          name: 'Drake',
          fields: { years: 50 },
        })
      ).json<Entity>();
      const rider = await entity('character', 'Rider', { startDay: 0 });
      await link(rider, 'of_species', drake);
      await scene('Late', years(60), 'The Rider lands.');
      const [f] = (await report()).findings;
      expect(f).toMatchObject({ rule: 'outlives_lifespan', lifespan: { lifespanYears: 50 } });
    });

    it('says nothing for species without a readable lifespan, or for other links', async () => {
      const { report, entity, link, scene } = await setup();
      const blank = await entity('species', 'Blank');
      const vague = await entity('species', 'Vague', { fields: { lifespan: 'a long time' } });
      const forever = await entity('species', 'Spirit', { fields: { lifespan: 'Immortal' } });
      const faction = await entity('faction', 'Guild');
      for (const [name, target] of [
        ['Ann', blank],
        ['Bo', vague],
        ['Cy', forever],
      ] as const) {
        const person = await entity('character', name, { startDay: 0 });
        await link(person, 'of_species', target);
        await scene(`${name} late`, years(5000), `${name} is still here.`);
      }
      const dee = await entity('character', 'Dee', { startDay: 0 });
      await link(dee, 'member_of', faction);
      await scene('Dee late', years(5000), 'Dee too.');
      expect((await report()).findings).toEqual([]);
    });

    it('ignores a species link that has been trashed', async () => {
      const { report, entity, link, scene, api, w } = await setup();
      const elf = await entity('species', 'Elf', { fields: { lifespan: '300' } });
      const aldric = await entity('character', 'Aldric', { startDay: 0 });
      const l = await link(aldric, 'of_species', elf);
      await scene('Late', years(400), 'Aldric still.');
      expect((await report()).findings).toHaveLength(1);
      await api.delete(`${w}/relationships/${l.id}`);
      expect((await report()).findings).toEqual([]);
    });

    it('can be dismissed, and comes back when the facts change', async () => {
      const { report, entity, link, scene, api, w } = await setup();
      const elf = await entity('species', 'Elf', { fields: { lifespan: '300' } });
      const aldric = await entity('character', 'Aldric', { startDay: 0 });
      await link(aldric, 'of_species', elf);
      await scene('Late', years(400), 'Aldric still.');
      const [first] = (await report()).findings;
      await api.post(`${w}/continuity/dismissals`, { key: first!.key });
      expect((await report()).findings).toEqual([]);
      await scene('Later', years(450), 'Aldric yet again.');
      const [again] = (await report()).findings;
      expect(again!.key).not.toBe(first!.key);
    });

    it('is the GM’s alone, and a species the player cannot see is not leaked', async () => {
      const { w, player, entity, link, scene } = await setup();
      const elf = await entity('species', 'Elf', { visibility: 'gm', fields: { lifespan: '300' } });
      const aldric = await entity('character', 'Aldric', { startDay: 0 });
      await link(aldric, 'of_species', elf);
      await scene('Late', years(400), 'Aldric still.');
      expect((await player.api.get(`${w}/continuity`)).statusCode).toBe(403);
    });
  });

  it('ignores trashed entries and trashed links', async () => {
    const { report, entity, scene, api, w } = await setup();
    const mira = await entity('character', 'Mira', { startDay: 0, endDay: 1000 });
    await scene('After', 1500, 'Mira again.');
    expect((await report()).findings).toHaveLength(1);
    await api.delete(`${w}/entities/${mira.id}`);
    expect((await report()).findings).toEqual([]);
  });

  it('lets the author dismiss a finding, and bring it back', async () => {
    const { report, entity, scene, api, w } = await setup();
    await entity('character', 'Mira', { startDay: 0, endDay: 1000 });
    await scene('Flashback', 1500, 'Mira, as remembered.');
    const [finding] = (await report()).findings;
    const dismissed = await api.post(`${w}/continuity/dismissals`, { key: finding!.key });
    expect(dismissed.statusCode).toBe(204);
    // Dismissing twice is harmless.
    expect((await api.post(`${w}/continuity/dismissals`, { key: finding!.key })).statusCode).toBe(
      204,
    );
    let r = await report();
    expect(r.findings).toEqual([]);
    expect(r.dismissed.map((f) => f.key)).toEqual([finding!.key]);
    // Names are still there, so a dismissed finding can be shown.
    expect(r.entities.map((e) => e.name)).toEqual(['Mira']);

    expect(
      (await api.delete(`${w}/continuity/dismissals?key=${encodeURIComponent(finding!.key)}`))
        .statusCode,
    ).toBe(204);
    r = await report();
    expect(r.findings.map((f) => f.key)).toEqual([finding!.key]);
    expect(r.dismissed).toEqual([]);
  });

  it('brings a dismissed finding back when a new scene makes it worse', async () => {
    const { report, entity, scene, api, w } = await setup();
    await entity('character', 'Mira', { startDay: 0, endDay: 1000 });
    await scene('Flashback', 1500, 'Mira, as remembered.');
    const [first] = (await report()).findings;
    await api.post(`${w}/continuity/dismissals`, { key: first!.key });
    await scene('Another', 1800, 'Mira once more.');
    const r = await report();
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]!.key).not.toBe(first!.key);
    expect(r.findings[0]!.sceneIds).toHaveLength(2);
    expect(r.dismissed).toEqual([]);
  });

  it('refuses keys that are not finding keys', async () => {
    const { api, w } = await setup();
    for (const key of [
      '',
      'x',
      'no colon here',
      'rule:has spaces',
      'RULE:upper',
      'a:' + 'b'.repeat(250),
    ]) {
      expect((await api.post(`${w}/continuity/dismissals`, { key })).statusCode, key).toBe(400);
    }
    expect((await api.delete(`${w}/continuity/dismissals`)).statusCode).toBe(400);
  });

  it('is the GM’s alone, and dismissals are shared between co-GMs', async () => {
    const { w, report, entity, scene, player, coGm, cookie, api } = await setup();
    await entity('character', 'Mira', { startDay: 0, endDay: 1000 });
    await scene('After', 1500, 'Mira again.');
    expect((await player.api.get(`${w}/continuity`)).statusCode).toBe(403);
    expect(
      (await player.api.post(`${w}/continuity/dismissals`, { key: 'after_end:x:y' })).statusCode,
    ).toBe(403);
    expect(
      (await player.api.delete(`${w}/continuity/dismissals?key=after_end:x:y`)).statusCode,
    ).toBe(403);
    const preview = apiClient(app, cookie, { 'x-view-as': 'player' });
    expect((await preview.get(`${w}/continuity`)).statusCode).toBe(403);
    // A co-GM sees the same findings, and dismissing as one clears it for both.
    const [finding] = (await report(coGm.api)).findings;
    expect(finding).toBeDefined();
    await coGm.api.post(`${w}/continuity/dismissals`, { key: finding!.key });
    expect((await report(api)).findings).toEqual([]);
  });

  it('is private to its world', async () => {
    const mine = await setup();
    await mine.entity('character', 'Mira', { startDay: 0, endDay: 1000 });
    await mine.scene('After', 1500, 'Mira again.');
    const other = await signUpWithWorld(app, 'Elsewhere');
    expect((await other.api.get(`${mine.w}/continuity`)).statusCode).toBe(404);
    expect(
      (await other.api.post(`${mine.w}/continuity/dismissals`, { key: 'after_end:a:b' }))
        .statusCode,
    ).toBe(404);
    expect(
      (await other.api.get(`${other.w}/continuity`)).json<ContinuityReport>().findings,
    ).toEqual([]);
    // Another world's dismissal key does nothing here.
    const [finding] = (await mine.report()).findings;
    await other.api.post(`${other.w}/continuity/dismissals`, { key: finding!.key });
    expect((await mine.report()).findings).toHaveLength(1);
  });
});
