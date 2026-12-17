import { describe, expect, it } from 'vitest';
import { redactWorldExport } from './export-redact';
import type { WorldExport } from './types';

const base = {
  format: 'atlas-ink.world',
  version: 1,
  exportedAt: '2026-01-01T00:00:00.000Z',
  world: { id: 'w', name: 'W', slug: 'w', description: '', createdAt: '' },
  entityTypes: [],
  relationshipTypes: [],
  tags: [],
  entities: [],
  relationships: [],
  manuscript: [{ id: 'n' }],
  atlas: { maps: [], features: [], layers: [] },
  calendar: null,
  progressions: [],
  gallery: [],
  rollTables: [],
  plotBoards: [{ id: 'b' }],
  handouts: [],
  todos: [{ id: 't' }],
  boards: [],
  entryTemplates: [{ id: 'e' }],
  comments: [{ id: 'c' }],
  diplomacy: [{ id: 'd' }],
  partyBoard: [{ id: 'p', gmOnly: false, posts: [] }],
} as unknown as WorldExport;

const withMaps = (): WorldExport =>
  ({
    ...base,
    entities: [
      { id: 'e1', visibility: 'public', body: null, tagIds: [] },
      { id: 'e2', visibility: 'gm', body: null, tagIds: [] },
      { id: 'e3', visibility: 'public', revealDay: 100, body: null, tagIds: [] },
    ],
    atlas: {
      maps: [
        {
          id: 'open',
          visibility: 'player',
          fogEnabled: false,
          entityId: 'e2',
          entity: { id: 'e2' },
        },
        { id: 'fogged', visibility: 'player', fogEnabled: true, entityId: null, entity: null },
        { id: 'secret', visibility: 'gm', fogEnabled: false, entityId: null, entity: null },
      ],
      features: [
        {
          id: 'f1',
          mapId: 'open',
          visibility: 'player',
          gmNotes: 'ambush!',
          entityId: 'e2',
          entity: { id: 'e2' },
        },
        { id: 'f2', mapId: 'open', visibility: 'gm', gmNotes: '', entityId: null, entity: null },
        {
          id: 'f3',
          mapId: 'fogged',
          visibility: 'player',
          gmNotes: '',
          entityId: null,
          entity: null,
        },
        {
          id: 'f4',
          mapId: 'secret',
          visibility: 'player',
          gmNotes: '',
          entityId: null,
          entity: null,
        },
        // Tied to an entry the audience can see: kept, with its link.
        {
          id: 'f5',
          mapId: 'open',
          kind: 'pin',
          visibility: 'player',
          gmNotes: 'x',
          entityId: 'e1',
          entity: { id: 'e1' },
        },
        // Tied to an entry that waits for a date: gone until the world's today reaches it.
        {
          id: 'f6',
          mapId: 'open',
          kind: 'path',
          visibility: 'player',
          gmNotes: '',
          entityId: 'e3',
          entity: { id: 'e3' },
          label: 'Dated road',
        },
        {
          id: 'f7',
          mapId: 'open',
          kind: 'reveal',
          visibility: 'player',
          gmNotes: '',
          entityId: null,
          entity: null,
        },
      ],
      layers: [
        { id: 'l1', mapId: 'open' },
        { id: 'l2', mapId: 'fogged' },
      ],
    },
  }) as unknown as WorldExport;

describe('redactWorldExport', () => {
  it('returns the GM copy untouched', () => {
    const data = withMaps();
    expect(redactWorldExport(data, 'gm')).toBe(data);
  });

  it('keeps fogged maps bare, drops hidden maps and GM notes, and unlinks hidden entries', () => {
    const out = redactWorldExport(withMaps(), 'player');
    expect(out.atlas.maps.map((m) => m.id)).toEqual(['open', 'fogged']);
    expect(out.atlas.maps[0]).toMatchObject({ entityId: null, entity: null });
    // f1 is tied to a GM-only entry, f6 to one held by a date, f7 is fog-of-war: all dropped whole.
    expect(out.atlas.features.map((f) => f.id)).toEqual(['f5']);
    expect(out.atlas.features[0]).toMatchObject({ gmNotes: '', entityId: 'e1' });
    expect(out.atlas.layers.map((l) => l.id)).toEqual(['l1']);
    expect(JSON.stringify(out.atlas)).not.toContain('Dated road');
  });

  it('keeps a pin tied to a date-held entry once today has reached the date', () => {
    const before = redactWorldExport(withMaps(), 'player', null, 99);
    expect(before.atlas.features.map((f) => f.id)).toEqual(['f5']);
    const after = redactWorldExport(withMaps(), 'player', null, 100);
    expect(after.atlas.features.map((f) => f.id)).toEqual(['f5', 'f6']);
    expect(after.atlas.features[1]).toMatchObject({ entityId: 'e3' });
  });

  it('keeps the party board in the GM copy only', () => {
    expect(redactWorldExport(withMaps(), 'gm').partyBoard).toHaveLength(1);
    for (const audience of ['player', 'reader', 'public'] as const) {
      expect(redactWorldExport(withMaps(), audience).partyBoard).toEqual([]);
    }
  });

  it('always leaves out the author workspace', () => {
    const out = redactWorldExport(withMaps(), 'public');
    expect(out).toMatchObject({
      manuscript: [],
      plotBoards: [],
      todos: [],
      entryTemplates: [],
      comments: [],
      diplomacy: [],
      partyBoard: [],
    });
    expect(out.entities.map((e) => e.id)).toEqual(['e1']);
    expect(out.atlas.maps).toEqual([]);
  });
});

describe('redactWorldExport and link types', () => {
  const withLinks = (): WorldExport =>
    ({
      ...base,
      relationshipTypes: [
        { id: 'r1', key: 'ally_of', label: 'ally of', inverseLabel: 'ally of' },
        { id: 'r2', key: 'sworn', label: 'sworn to the shadow', inverseLabel: 'shadow patron of' },
        { id: 'r3', key: 'idle', label: 'unused kind', inverseLabel: 'unused kind' },
      ],
      entities: [
        { id: 'e1', visibility: 'public', body: null, tagIds: [] },
        { id: 'e2', visibility: 'player', body: null, tagIds: [] },
        { id: 'e3', visibility: 'gm', body: null, tagIds: [] },
        { id: 'e4', visibility: 'hidden', body: null, tagIds: [] },
      ],
      relationships: [
        { id: 'l1', sourceId: 'e1', targetId: 'e2', typeId: 'r1' },
        { id: 'l2', sourceId: 'e1', targetId: 'e3', typeId: 'r2' },
        { id: 'l3', sourceId: 'e2', targetId: 'e4', typeId: 'r2' },
      ],
    }) as unknown as WorldExport;

  it('keeps every type in the GM copy', () => {
    const data = withLinks();
    expect(redactWorldExport(data, 'gm').relationshipTypes).toHaveLength(3);
  });

  it('keeps only the types a surviving link uses', () => {
    const player = redactWorldExport(withLinks(), 'player');
    expect(player.relationships.map((l) => l.id)).toEqual(['l1']);
    expect(player.relationshipTypes.map((t) => t.id)).toEqual(['r1']);
    expect(JSON.stringify(player)).not.toContain('sworn to the shadow');
    expect(JSON.stringify(player)).not.toContain('shadow patron of');
    const everyone = redactWorldExport(withLinks(), 'public');
    expect(everyone.relationships).toEqual([]);
    expect(everyone.relationshipTypes).toEqual([]);
  });

  it('keeps a type that is used on a link the audience can see', () => {
    const data = withLinks();
    data.entities.find((e) => e.id === 'e3')!.visibility = 'player';
    const player = redactWorldExport(data, 'player');
    expect(player.relationshipTypes.map((t) => t.id).sort()).toEqual(['r1', 'r2']);
  });
});

describe('redactWorldExport and GM-only fields', () => {
  it('drops the values and the definitions for everyone but the GM', () => {
    const data = {
      ...base,
      entityTypes: [
        {
          id: 't1',
          fieldSchema: [
            { key: 'age', label: 'Age', type: 'number' },
            { key: 'true_name', label: 'True name', type: 'text', gmOnly: true },
          ],
        },
      ],
      entities: [
        {
          id: 'e1',
          typeId: 't1',
          visibility: 'public',
          body: null,
          tagIds: [],
          fields: { age: 9, true_name: 'Zarahel' },
        },
      ],
      progressions: [
        {
          id: 'p1',
          entityId: 'e1',
          visibility: 'public',
          changes: { fields: { age: 10, true_name: 'Zed' } },
        },
      ],
    } as unknown as WorldExport;
    const out = redactWorldExport(data, 'player');
    expect(out.entities[0]!.fields).toEqual({ age: 9 });
    expect(out.entityTypes[0]!.fieldSchema.map((f) => f.key)).toEqual(['age']);
    expect(out.progressions[0]!.changes.fields).toEqual({ age: 10 });
    expect(JSON.stringify(out)).not.toContain('Zarahel');
    expect(JSON.stringify(out)).not.toContain('Zed');
    expect(redactWorldExport(data, 'gm')).toBe(data);
  });

  it('keeps a ware linked to a hidden entry, without the link', () => {
    const data = {
      ...base,
      entityTypes: [
        {
          id: 't1',
          fieldSchema: [{ key: 'wares', label: 'Wares for sale', type: 'inventory' }],
        },
      ],
      entities: [
        {
          id: 'shop',
          typeId: 't1',
          visibility: 'public',
          body: null,
          tagIds: [],
          fields: {
            wares: [
              { name: 'Rope', price: '1 gp', stock: null, note: '', entityId: 'rope' },
              { name: 'Cursed blade', price: '9 gp', stock: 1, note: '', entityId: 'blade' },
            ],
          },
        },
        { id: 'rope', typeId: 't1', visibility: 'public', body: null, tagIds: [], fields: {} },
        { id: 'blade', typeId: 't1', visibility: 'gm', body: null, tagIds: [], fields: {} },
      ],
    } as unknown as WorldExport;
    const wares = redactWorldExport(data, 'player').entities[0]!.fields.wares as {
      name: string;
      entityId?: string;
    }[];
    expect(wares.map((w) => w.name)).toEqual(['Rope', 'Cursed blade']);
    expect(wares[0]!.entityId).toBe('rope');
    expect(wares[1]!.entityId).toBeUndefined();
  });
});

describe('reveals by in-world date in an audience copy', () => {
  const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const data = {
    ...base,
    entityTypes: [
      {
        id: 't1',
        fieldSchema: [
          { key: 'role', label: 'Role', type: 'text' },
          { key: 'plan', label: 'Plan', type: 'text', revealDay: 100 },
          { key: 'secret', label: 'Secret', type: 'text', gmOnly: true },
        ],
      },
    ],
    entities: [
      {
        id: 'open',
        typeId: 't1',
        visibility: 'public',
        revealDay: null,
        revealedFields: ['secret'],
        tagIds: [],
        fields: { role: 'Duke', plan: 'flee', secret: 'is a spy' },
        body: {
          type: 'doc',
          content: [
            p('Hello'),
            {
              type: 'spoilerBlock',
              attrs: { chapterId: '', revealDay: 100 },
              content: [p('Late')],
            },
          ],
        },
      },
      {
        id: 'later',
        typeId: 't1',
        visibility: 'public',
        revealDay: 100,
        tagIds: [],
        fields: {},
        body: null,
      },
    ],
  } as unknown as WorldExport;
  const ids = (copy: WorldExport) => copy.entities.map((e) => e.id);

  it('leaves out an entry whose day has not come, and with no today leaves it out too', () => {
    expect(ids(redactWorldExport(data, 'player', null, 99))).toEqual(['open']);
    expect(ids(redactWorldExport(data, 'player', null, null))).toEqual(['open']);
    expect(ids(redactWorldExport(data, 'player', null, 100))).toEqual(['open', 'later']);
    // The GM's copy is the whole export.
    expect(redactWorldExport(data, 'gm', null, 0)).toBe(data);
  });

  it('holds back date fields and blocks, and shows a GM-only field only to a player copy', () => {
    const before = redactWorldExport(data, 'player', null, 99);
    expect(before.entities[0]!.fields).toEqual({ role: 'Duke', secret: 'is a spy' });
    expect(JSON.stringify(before.entities[0]!.body)).not.toContain('Late');
    expect(before.entityTypes[0]!.fieldSchema.map((f) => f.key)).toEqual(['role', 'secret']);
    const after = redactWorldExport(data, 'player', null, 100);
    expect(after.entities[0]!.fields).toEqual({ role: 'Duke', plan: 'flee', secret: 'is a spy' });
    expect(JSON.stringify(after.entities[0]!.body)).toContain('Late');
    // A reader copy never gets what was shown to players.
    const reader = redactWorldExport(data, 'reader', null, 100);
    expect(reader.entities[0]!.fields).toEqual({ role: 'Duke', plan: 'flee' });
    expect(reader.entityTypes[0]!.fieldSchema.map((f) => f.key)).toEqual(['role', 'plan']);
  });

  it('does not carry the day or the shown fields into the copy', () => {
    const copy = redactWorldExport(data, 'player', null, 100);
    expect(JSON.stringify(copy)).not.toMatch(/revealDay|revealedFields/);
  });
});

describe('redactWorldExport: currencies', () => {
  const coin = (id: string, hidden: boolean) => ({
    id,
    name: id,
    rate: 1,
    hidden,
    units: [{ name: id, abbreviation: '', value: 1 }],
  });
  const data = { ...base, currencies: [coin('gold', false), coin('token', true)] } as WorldExport;

  it('leaves hidden currencies out of every audience copy', () => {
    for (const audience of ['player', 'reader', 'public'] as const) {
      expect(redactWorldExport(data, audience).currencies?.map((c) => c.id)).toEqual(['gold']);
    }
  });

  it('copes with an export made before currencies were included', () => {
    expect(redactWorldExport(base, 'player').currencies).toBeUndefined();
  });
});
