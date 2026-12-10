/* eslint-disable @typescript-eslint/no-explicit-any -- packs are read back as plain JSON */
import { describe, expect, it } from 'vitest';
import { redactWorldExport } from './export-redact';
import { buildFoundryModule, foundryId, foundryModuleId, type FoundryAssets } from './foundry';
import { DEFAULT_RELIEF } from './heightfield';
import { findSrdMonster } from './srd-monsters';
import type { MapFeature, WorldExport } from './types';

const p = (value: string) => ({ type: 'paragraph', content: [{ type: 'text', text: value }] });
const doc = (...content: object[]) => ({ type: 'doc' as const, content });

const entity = (id: string, typeId: string, name: string, extra: object = {}) => ({
  id,
  typeId,
  name,
  aliases: [] as string[],
  summary: '',
  visibility: 'public' as const,
  scopeBookIds: [] as string[],
  fields: {},
  body: null,
  startDay: null,
  endDay: null,
  revealNodeId: null,
  tagIds: [] as string[],
  createdAt: '',
  updatedAt: '',
  ...extra,
});

const map = (id: string, name: string, extra: object = {}) => ({
  id,
  parentId: null,
  name,
  description: '',
  status: 'ready' as const,
  error: '',
  width: 4000,
  height: 2000,
  imageVersion: 1,
  scale: null,
  fogEnabled: false,
  heightVersion: null,
  relief: DEFAULT_RELIEF,
  entityId: null,
  entity: null,
  visibility: 'public' as const,
  featureCount: 0,
  createdAt: '',
  updatedAt: '',
  ...extra,
});

const feature = (id: string, mapId: string, extra: Partial<MapFeature> = {}): MapFeature => ({
  id,
  mapId,
  kind: 'pin',
  points: [[0.25, 0.5]],
  label: '',
  notes: '',
  gmNotes: '',
  layerId: null,
  entityId: null,
  entity: null,
  linkMapId: null,
  icon: null,
  color: null,
  size: 'md',
  lineStyle: 'solid',
  minZoom: 0,
  pointDays: null,
  validFromDay: null,
  validToDay: null,
  visibility: 'public',
  updatedAt: '',
  ...extra,
});

function world(): WorldExport {
  const type = {
    id: 't-char',
    key: 'character',
    name: 'Character',
    icon: 'user',
    color: '#e11d48',
    isBuiltin: true,
    sortOrder: 0,
    startLabel: 'Born',
    endLabel: 'Died',
    fieldSchema: [
      { key: 'age', label: 'Age', type: 'text' as const },
      { key: 'plan', label: 'Secret plan', type: 'long_text' as const, gmOnly: true },
    ],
  };
  const place = {
    ...type,
    id: 't-place',
    key: 'location',
    name: 'Location',
    color: '#0284c7',
    fieldSchema: [],
  };
  const empty = {
    ...type,
    id: 't-empty',
    key: 'item',
    name: 'Item',
    fieldSchema: [],
  };
  return {
    format: 'atlas-ink.world',
    version: 1,
    exportedAt: '2026-12-01T10:00:00.000Z',
    world: { id: 'w', name: 'Aerth & Co', slug: 'aerth', description: '', createdAt: '' },
    entityTypes: [type, place, empty],
    relationshipTypes: [
      { id: 'r1', key: 'ally', label: 'ally of', inverseLabel: 'ally of', isBuiltin: true },
    ],
    tags: [],
    entities: [
      entity('e-mira', 't-char', 'Mira Vey', {
        aliases: ['Mira'],
        summary: 'Owner of the Eel.',
        body: doc(p('She visits Vesh daily.'), {
          type: 'secretBlock',
          content: [p('She is a spy for the Duke.')],
        }),
        fields: { age: '41', plan: 'Burn the docks' },
        startDay: 0,
      }),
      entity('e-vesh', 't-place', 'Vesh'),
      entity('e-duke', 't-char', 'Duke Morrow', { visibility: 'gm' }),
    ],
    relationships: [
      {
        id: 'x1',
        sourceId: 'e-mira',
        targetId: 'e-vesh',
        typeId: 'r1',
        notes: '',
        validFromDay: null,
        validToDay: null,
      },
      {
        id: 'x2',
        sourceId: 'e-mira',
        targetId: 'e-duke',
        typeId: 'r1',
        notes: '',
        validFromDay: null,
        validToDay: null,
      },
    ],
    manuscript: [],
    atlas: {
      maps: [
        map('m1', 'Aerth', {
          description: 'The world.',
          scale: { width: 800, unit: 'mi', modes: [] },
          entityId: 'e-vesh',
        }),
        map('m2', 'Fogged isle', { fogEnabled: true }),
        map('m3', 'Duke’s vault', { visibility: 'gm' }),
      ],
      features: [
        feature('f1', 'm1', {
          label: 'Vesh',
          entityId: 'e-vesh',
          color: '#ff0000',
          notes: 'A port city.',
          gmNotes: 'Smugglers use the north quay.',
        }),
        feature('f2', 'm1', {
          label: 'Camp',
          notes: 'Smoke by day.',
          gmNotes: 'Bandits here.',
          points: [[1, 1]],
          size: 'lg',
        }),
        feature('f3', 'm1', { kind: 'label', label: 'The Reach', points: [[0.5, 0.5]] }),
        feature('f4', 'm1', {
          kind: 'path',
          points: [
            [0, 0],
            [1, 1],
          ],
        }),
        feature('f5', 'm1', { label: 'Hidden layer pin', layerId: 'l1' }),
        feature('f6', 'm1', { label: 'Duke tower', entityId: 'e-duke', visibility: 'gm' }),
        feature('f7', 'm2', { label: 'Fogged pin' }),
      ],
      layers: [{ id: 'l1', mapId: 'm1', name: 'Rumours', visibleByDefault: false, sortOrder: 0 }],
    },
    calendar: null,
    progressions: [],
    gallery: [
      {
        id: 'g1',
        entityId: 'e-mira',
        entityName: 'Mira Vey',
        caption: 'Mira at the docks',
        visibility: 'public',
        sceneId: null,
        day: null,
        isPortrait: true,
        width: 10,
        height: 10,
        bytes: 5,
        createdAt: '',
      },
      {
        id: 'g2',
        entityId: null,
        entityName: null,
        caption: 'A loose picture',
        visibility: 'public',
        sceneId: null,
        day: null,
        isPortrait: false,
        width: 10,
        height: 10,
        bytes: 5,
        createdAt: '',
      },
    ],
    rollTables: [
      {
        id: 'tb1',
        name: 'Weather',
        description: 'What the sky does.',
        visibility: 'public',
        rowCount: 3,
        updatedAt: '',
        createdAt: '',
        rows: [
          { id: 'r-a', weight: 3, text: 'Clear' },
          { id: 'r-b', weight: 3, text: 'Rain, then {{Loot}} in [[2d6]] days' },
          { id: 'r-c', weight: 4, text: 'Storm' },
        ],
      },
      {
        id: 'tb2',
        name: 'Loot',
        description: '',
        visibility: 'gm',
        rowCount: 1,
        updatedAt: '',
        createdAt: '',
        rows: [{ id: 'r-d', weight: 1, text: 'The Duke’s ledger' }],
      },
      {
        id: 'tb3',
        name: 'Nothing yet',
        description: '',
        visibility: 'public',
        rowCount: 0,
        updatedAt: '',
        createdAt: '',
        rows: [],
      },
    ],
    plotBoards: [],
    handouts: [
      {
        id: 'h1',
        title: 'Open letter',
        body: 'Dear Mira,\nCome soon.',
        visibility: 'player',
        revealedAt: null,
        hasImage: true,
        imageWidth: 10,
        imageHeight: 10,
        imageVersion: 1,
        entity: { id: 'e-mira', name: 'Mira Vey', typeId: 't-char' },
        scene: null,
        pin: null,
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'h2',
        title: 'Dukes orders',
        body: 'Burn it.',
        visibility: 'gm',
        revealedAt: null,
        hasImage: false,
        imageWidth: null,
        imageHeight: null,
        imageVersion: 0,
        entity: null,
        scene: null,
        pin: null,
        createdAt: '',
        updatedAt: '',
      },
    ],
    todos: [],
    boards: [],
    entryTemplates: [],
    comments: [],
    diplomacy: [],
  };
}

const assets = (): FoundryAssets => ({
  images: new Map([
    ['g1', 'assets/images/g1.webp'],
    ['g2', 'assets/images/g2.webp'],
  ]),
  handouts: new Map([['h1', 'assets/handouts/h1.webp']]),
  maps: new Map([
    [
      'm1',
      { path: 'assets/maps/m1.webp', width: 2000, height: 1000, thumb: 'assets/maps/m1-t.webp' },
    ],
    ['m2', { path: 'assets/maps/m2.webp', width: 100, height: 100 }],
    ['m3', { path: 'assets/maps/m3.webp', width: 100, height: 100 }],
  ]),
});

const ID = /^[a-zA-Z0-9]{16}$/;

/** Every document with its embedded ones, flattened. */
function allDocs(build: ReturnType<typeof buildFoundryModule>) {
  const out: Record<string, unknown>[] = [];
  const walk = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      if (typeof record._key === 'string') out.push(record);
      Object.values(record).forEach(walk);
    }
  };
  Object.values(build.packs).forEach(walk);
  return out;
}

describe('foundryId and the module id', () => {
  it('makes 16-character alphanumeric ids, the same every time and unique within a build', () => {
    const taken = new Set<string>();
    const a = foundryId('thing', taken);
    expect(a).toMatch(ID);
    expect(foundryId('thing')).toBe(a);
    const b = foundryId('thing', taken); // already taken: another id is found
    expect(b).toMatch(ID);
    expect(b).not.toBe(a);
    const many = new Set(Array.from({ length: 5000 }, (_, i) => foundryId(`seed-${i}`)));
    expect(many.size).toBe(5000);
  });

  it('derives a lower-case module id from the slug, apart per audience', () => {
    expect(foundryModuleId('The Gilded_Eel!!')).toBe('atlas-ink-the-gilded-eel');
    expect(foundryModuleId('aerth', 'player')).toBe('atlas-ink-aerth-player');
    expect(foundryModuleId('')).toBe('atlas-ink-world');
    expect(foundryModuleId('aerth')).toMatch(/^[a-z0-9-]+$/);
  });
});

describe('buildFoundryModule: the GM copy', () => {
  const build = buildFoundryModule(world(), { assets: assets() });

  it('writes a manifest with the packs, a version-13 compatibility and a private pack', () => {
    expect(build.moduleId).toBe('atlas-ink-aerth');
    expect(build.manifest).toMatchObject({
      id: 'atlas-ink-aerth',
      compatibility: { minimum: '13', verified: '13' },
    });
    const packs = build.manifest.packs as {
      name: string;
      path: string;
      type: string;
      ownership: object;
    }[];
    expect(packs.map((x) => [x.name, x.type, x.path])).toEqual([
      ['journal', 'JournalEntry', 'packs/journal'],
      ['scenes', 'Scene', 'packs/scenes'],
      ['tables', 'RollTable', 'packs/tables'],
      ['macros', 'Macro', 'packs/macros'],
    ]);
    expect(packs[0]!.ownership).toMatchObject({ PLAYER: 'NONE', ASSISTANT: 'OWNER' });
    expect(build.manifest.description).toContain('Aerth & Co');
    expect(build.manifest.description).not.toContain('&amp;');
  });

  it('gives every document a valid unique id and a key that matches its kind', () => {
    const docs = allDocs(build);
    expect(docs.length).toBeGreaterThan(10);
    const ids = new Set<string>();
    for (const d of docs) {
      expect(d._id as string).toMatch(ID);
      ids.add(d._id as string);
      expect(d._key as string).toMatch(
        /^!(journal|journal\.pages|scenes|scenes\.notes|tables|tables\.results|folders|macros)!/,
      );
    }
    expect(ids.size).toBe(docs.length);
    for (const entry of build.packs.journal.filter((d) => d._key.startsWith('!journal!'))) {
      expect(entry._key).toBe(`!journal!${entry._id}`);
      for (const page of entry.pages as { _key: string; _id: string }[]) {
        expect(page._key).toBe(`!journal.pages!${entry._id}.${page._id}`);
      }
    }
  });

  it('is the same every time, so an update replaces what was installed', () => {
    const again = buildFoundryModule(world(), { assets: assets() });
    expect(JSON.stringify(again.packs)).toBe(JSON.stringify(build.packs));
  });

  it('makes one journal entry per entry, in folders by type that have something in them', () => {
    const folders = build.packs.journal.filter((d) => d._key.startsWith('!folders!'));
    expect(folders.map((f) => f.name).sort()).toEqual([
      'Character',
      'Gallery',
      'Handouts',
      'Location',
      'Map notes',
    ]);
    expect(folders.every((f) => f.type === 'JournalEntry')).toBe(true);
    const entries = build.packs.journal.filter((d) => d._key.startsWith('!journal!'));
    const mira = entries.find((e) => e.name === 'Mira Vey')!;
    const characterFolder = folders.find((f) => f.name === 'Character')!;
    expect(mira.folder).toBe(characterFolder._id);
    expect(characterFolder.color).toBe('#e11d48');
    expect(mira.flags).toEqual({ 'atlas-ink-aerth': { id: 'e-mira' } });
  });

  it('writes text pages with HTML, a details page, relationships and a picture page', () => {
    const mira = build.packs.journal.find((e) => e.name === 'Mira Vey')!;
    const pages = mira.pages as Record<string, any>[];
    expect(pages.map((x) => [x.name, x.type])).toEqual([
      ['Mira Vey', 'text'],
      ['Details', 'text'],
      ['Relationships', 'text'],
      ['Mira at the docks', 'image'],
    ]);
    const overview = pages[0]!.text.content as string;
    expect(pages[0]!.text.format).toBe(1);
    expect(overview).toContain('<p><em>Owner of the Eel.</em></p>');
    // The body: a mention of another entry is a content link; the secret is a secret section.
    expect(overview).toMatch(
      /She visits @UUID\[Compendium\.atlas-ink-aerth\.journal\.JournalEntry\.[a-zA-Z0-9]{16}\]\{Vesh\} daily\./,
    );
    expect(overview).toContain(
      '<section class="secret"><p>She is a spy for the Duke.</p></section>',
    );
    const details = pages[1]!.text.content as string;
    expect(details).toContain('<th>Age</th><td>41</td>');
    expect(details).toContain('<th>Born</th>');
    expect(details).toContain(
      '<section class="secret"><p><strong>GM only</strong></p><table><tbody><tr><th>Secret plan</th><td>Burn the docks</td>',
    );
    expect(pages[2]!.text.content).toMatch(
      /^<ul><li>ally of @UUID\[Compendium\.atlas-ink-aerth\.journal\.JournalEntry\.\w{16}\]\{Vesh\}<\/li>/,
    );
    expect(pages[3]!.src).toBe('modules/atlas-ink-aerth/assets/images/g1.webp');
    expect(pages[3]!.image.caption).toBe('Mira at the docks');
    // Sort numbers rise in page order.
    const sorts = pages.map((x) => x.sort as number);
    expect([...sorts].sort((a, b) => a - b)).toEqual(sorts);
  });

  it('makes handouts journal entries with a text page and a picture page', () => {
    const handout = build.packs.journal.find((e) => e.name === 'Open letter')!;
    const pages = handout.pages as Record<string, any>[];
    expect(pages.map((x) => x.type)).toEqual(['text', 'image']);
    expect(pages[0]!.text.content).toContain('Dear Mira,<br>Come soon.');
    expect(pages[0]!.text.content).toContain(
      'About @UUID[Compendium.atlas-ink-aerth.journal.JournalEntry.',
    );
    expect(pages[1]!.src).toBe('modules/atlas-ink-aerth/assets/handouts/h1.webp');
    expect(handout.ownership).toEqual({ default: 2 });
    expect(build.packs.journal.find((e) => e.name === 'Dukes orders')!.ownership).toEqual({
      default: 0,
    });
  });

  it('makes rollable tables whose ranges come from the weights, with chained tables linked', () => {
    const weather = build.packs.tables.find((t) => t.name === 'Weather')!;
    expect(weather.formula).toBe('1d10');
    const results = weather.results as Record<string, any>[];
    expect(results.map((r) => [r.range, r.weight])).toEqual([
      [[1, 3], 3],
      [[4, 6], 3],
      [[7, 10], 4],
    ]);
    expect(results[0]!.type).toBe('text');
    expect(results[1]!.text).toMatch(
      /^Rain, then @UUID\[Compendium\.atlas-ink-aerth\.tables\.RollTable\.\w{16}\]\{Loot\} in \[\[\/r 2d6\]\] days$/,
    );
    expect(results[2]!._key).toBe(`!tables.results!${weather._id}.${results[2]!._id}`);
    expect(build.packs.tables.map((t) => t.name)).toEqual(['Weather', 'Loot']);
    expect(build.notes.join(' ')).toContain('1 rollable table has no rows');
  });

  it('makes scenes with the picture, no grid, the map scale, and pins as notes', () => {
    const scene = build.packs.scenes.find((s) => s.name === 'Aerth')! as Record<string, any>;
    expect(scene.background).toEqual({ src: 'modules/atlas-ink-aerth/assets/maps/m1.webp' });
    expect(scene.thumb).toBe('modules/atlas-ink-aerth/assets/maps/m1-t.webp');
    expect([scene.width, scene.height]).toEqual([2000, 1000]);
    // 800 miles across 2000 pixels, in squares of 100 pixels.
    expect(scene.grid).toEqual({ type: 0, size: 100, distance: 40, units: 'mi' });

    const notes = scene.notes as Record<string, any>[];
    const byText = Object.fromEntries(notes.map((n) => [n.text || '(entry)', n]));
    const vesh = notes.find((n) => n.text === 'Vesh')!;
    const veshEntry = build.packs.journal.find((e) => e.name === 'Vesh')!;
    expect(vesh.entryId).toBe(veshEntry._id);
    expect([vesh.x, vesh.y]).toEqual([500, 500]);
    expect(vesh.texture.tint).toBe('#ff0000');
    expect(vesh._key).toBe(`!scenes.notes!${scene._id}.${vesh._id}`);
    // A pin with only notes points at its own page in the map's notes entry.
    const camp = byText['Camp']!;
    const mapNotes = build.packs.journal.find((e) => e.name === 'Aerth: pins and notes')!;
    expect(camp.entryId).toBe(mapNotes._id);
    const campPage = (mapNotes.pages as Record<string, any>[]).find((x) => x._id === camp.pageId)!;
    expect(campPage.text.content).toContain(
      '<p>Smoke by day.</p><section class="secret"><p>Bandits here.</p></section>',
    );
    expect([camp.x, camp.y, camp.iconSize]).toEqual([2000, 1000, 56]);
    // A pin tied to an entry still opens the entry, and keeps its notes and GM notes on a page of
    // the map's notes entry, with the GM notes in a secret section.
    const veshPage = (mapNotes.pages as Record<string, any>[]).find((x) => x.name === 'Vesh')!;
    expect(veshPage.text.content).toContain(
      `<p>A port city.</p><section class="secret"><p>Smugglers use the north quay.</p></section>`,
    );
    expect(veshPage.text.content).toContain(
      `@UUID[Compendium.${build.moduleId}.journal.JournalEntry.${veshEntry._id}]{Vesh}`,
    );
    expect(byText['The Reach']!.entryId).toBeNull();
    // Paths are not notes, and the map says what it shows.
    expect(notes.map((n) => n.text)).not.toContain('');
    expect(scene.journal).toBe(mapNotes._id);
    expect(build.notes.join(' ')).toContain(
      '1 path, region, journey, arrow or circle was left out',
    );
    expect(build.counts).toMatchObject({ entries: 3, handouts: 2, maps: 3, tables: 2 });
  });

  it('includes the import macro with the module id and no stray quote problems', () => {
    const macro = build.packs.macros[0]!;
    expect(macro.type).toBe('script');
    expect(macro.command).toContain('"atlas-ink-aerth"');
    expect(macro.command).toContain('keepId: true');
    expect(macro.command).toContain('"Aerth & Co"');
    expect(build.readme).toContain('Data/modules/atlas-ink-aerth/module.json');
    expect(build.readme).toContain('journal entries, not actors');
    expect(build.readme).toContain('packs for the journal, the maps and the tables');
    expect(build.manifest.description).toContain(
      'journal entries, maps as scenes and rollable tables',
    );
  });

  it('leaves a picture out of the page when it was not included', () => {
    const none = buildFoundryModule(world());
    const mira = none.packs.journal.find((e) => e.name === 'Mira Vey')!;
    expect((mira.pages as { type: string }[]).some((x) => x.type === 'image')).toBe(false);
    expect(none.packs.scenes).toEqual([]);
    expect(none.notes.join(' ')).toContain('3 maps were left out');
  });
});

describe('buildFoundryModule: the player copy', () => {
  const full = world();
  const data = redactWorldExport(full, 'player');
  const build = buildFoundryModule(data, { audience: 'player', assets: assets() });
  const text = JSON.stringify([build.packs, build.manifest, build.readme]);

  it('holds nothing that only the GM may see', () => {
    for (const secret of [
      'Duke Morrow',
      'spy for the Duke',
      'Burn the docks',
      'Secret plan',
      'Bandits here',
      'Smugglers',
      'Dukes orders',
      'Duke’s vault',
      'Duke tower',
      'ledger',
      'Loot',
      'Fogged',
      'Hidden layer pin',
      'GM only',
      'class=\\"secret\\"',
    ]) {
      expect(text, secret).not.toContain(secret);
    }
    expect(text).not.toContain('e-duke');
    expect(text).not.toContain('"tb2"');
  });

  it('keeps what players can see, apart in its own module', () => {
    expect(build.moduleId).toBe('atlas-ink-aerth-player');
    expect(
      build.packs.journal
        .filter((d) => d._key.startsWith('!journal!'))
        .map((e) => e.name)
        .sort(),
    ).toEqual(['Aerth: pins and notes', 'Gallery', 'Mira Vey', 'Open letter', 'Vesh']);
    expect(build.packs.scenes.map((s) => s.name)).toEqual(['Aerth']);
    expect(build.packs.tables.map((t) => t.name)).toEqual(['Weather']);
    const notes = (build.packs.scenes[0]!.notes as { text: string }[]).map((n) => n.text);
    expect(notes.sort()).toEqual(['Camp', 'The Reach', 'Vesh']);
    // A linked pin's plain notes stay (they are for everyone); its GM notes never go out.
    const pins = build.packs.journal.find((e) => e.name === 'Aerth: pins and notes')!;
    const veshPage = (pins.pages as { name: string; text: { content: string } }[]).find(
      (x) => x.name === 'Vesh',
    )!;
    expect(veshPage.text.content).toContain('A port city.');
    expect(veshPage.text.content).not.toContain('secret');
    // The pin of a hidden entry is gone from the scene, and a hidden table is not even named.
    const weather = build.packs.tables[0]!.results as { text: string }[];
    expect(weather[1]!.text).toBe('Rain, then (another table) in [[/r 2d6]] days');
  });

  it('is open to players inside Foundry and the packs are readable by them', () => {
    expect(build.manifest.packs).toSatisfy((packs: { ownership: { PLAYER: string } }[]) =>
      packs.every((x) => x.ownership.PLAYER === 'OBSERVER'),
    );
    const mira = build.packs.journal.find((e) => e.name === 'Mira Vey')!;
    expect(mira.ownership).toEqual({ default: 2 });
  });

  it('never exports a fogged map even if its picture is supplied', () => {
    // Built from the unredacted data on purpose: the builder is the last line of defence.
    const risky = buildFoundryModule(full, { audience: 'player', assets: assets() });
    expect(risky.packs.scenes.map((s) => s.name)).not.toContain('Fogged isle');
  });
});

describe('buildFoundryModule: link types', () => {
  it('never names a link type that only a GM-only link uses in a player copy', () => {
    const data = world();
    data.relationshipTypes.push({
      id: 'r-secret',
      key: 'sworn',
      label: 'sworn to the shadow',
      inverseLabel: 'shadow patron of',
      isBuiltin: false,
    } as WorldExport['relationshipTypes'][number]);
    data.relationships.find((link) => link.id === 'x2')!.typeId = 'r-secret';
    const text = (build: ReturnType<typeof buildFoundryModule>) =>
      JSON.stringify([build.packs, build.manifest, build.readme]);
    expect(text(buildFoundryModule(data, { audience: 'gm' }))).toContain('sworn to the shadow');
    const player = buildFoundryModule(redactWorldExport(data, 'player'), { audience: 'player' });
    expect(text(player)).not.toContain('sworn to the shadow');
    expect(text(player)).not.toContain('shadow patron of');
    expect(text(player)).toContain('ally of');
  });
});

describe('buildFoundryModule: actors', () => {
  const GOBLIN = '11111111-1111-4111-8111-111111111111';
  const OGRE = '22222222-2222-4222-8222-222222222222';
  const VESH = '33333333-3333-4333-8333-333333333333';
  const stat = (key: string) => findSrdMonster(key)!.statBlock;
  const creatureType = (id: string, key: string, gmOnly: boolean) => ({
    id,
    key,
    name: key,
    icon: 'skull',
    color: '#16a34a',
    isBuiltin: false,
    sortOrder: 0,
    startLabel: '',
    endLabel: '',
    fieldSchema: [{ key: 'stat_block', label: 'Stat block', type: 'statBlock' as const, gmOnly }],
  });
  const encounterType = {
    ...creatureType('t-enc', 'encounter', false),
    fieldSchema: [{ key: 'encounter', label: 'Encounter', type: 'encounter' as const }],
  };

  function withActors(): WorldExport {
    const base = world();
    return {
      ...base,
      entityTypes: [
        ...base.entityTypes,
        creatureType('t-secret', 'creature', true),
        creatureType('t-shown', 'monster', false),
        encounterType,
      ],
      entities: [
        ...base.entities,
        entity(GOBLIN, 't-secret', 'Goblin Warrior', {
          summary: 'A sneaky one.',
          body: doc(p('Lives under the bridge.')),
          fields: { stat_block: stat('goblin_warrior') },
        }),
        entity(OGRE, 't-shown', 'Ogre', {
          fields: { stat_block: stat('ogre') },
        }),
        entity('e-lich', 't-secret', 'Hidden Dragon', {
          visibility: 'gm',
          fields: { stat_block: stat('adult_red_dragon') },
        }),
        entity('e-broken', 't-secret', 'Broken Thing', {
          fields: { stat_block: { size: 'Huge' } },
        }),
        entity(VESH, 't-place', 'Old cart'),
        entity('e-ambush', 't-enc', 'Bridge ambush', {
          fields: {
            encounter: {
              creatures: [
                { entityId: GOBLIN, count: 4 },
                { entityId: OGRE, count: 1 },
                { entityId: VESH, count: 1 },
              ],
              party: [
                { name: 'A', level: 3 },
                { name: 'B', level: 3 },
              ],
              target: 'moderate',
            },
          },
        }),
      ],
    };
  }
  const full = withActors();
  const gm = buildFoundryModule(full, { audience: 'gm' });

  it('makes an NPC actor for every readable stat block, with the entry text as its biography', () => {
    expect(gm.packs.actors.map((a) => a.name).sort()).toEqual([
      'Goblin Warrior',
      'Hidden Dragon',
      'Ogre',
    ]);
    const goblin = gm.packs.actors.find((a) => a.name === 'Goblin Warrior') as any;
    expect(goblin.type).toBe('npc');
    expect(goblin._key).toBe(`!actors!${goblin._id}`);
    expect(goblin.system.attributes.hp).toMatchObject({ value: 10, max: 10, formula: '3d6' });
    expect(goblin.system.details.biography.value).toContain('A sneaky one.');
    expect(goblin.system.details.biography.value).toContain('Lives under the bridge.');
    expect(goblin._stats).toMatchObject({ systemId: 'dnd5e', systemVersion: '5.3.3' });
    // Public entry, GM-only stat block: closed to players even in the GM copy.
    expect(goblin.ownership).toEqual({ default: 0 });
    expect((gm.packs.actors.find((a) => a.name === 'Ogre') as any).ownership).toEqual({
      default: 2,
    });
    const item = goblin.items.find((i: any) => i.name === 'Scimitar');
    expect(item._key).toBe(`!actors.items!${goblin._id}.${item._id}`);
    expect(item.type).toBe('feat');
    expect(goblin.prototypeToken).toMatchObject({ width: 1, actorLink: false });
    expect(gm.counts.actors).toBe(3);
    // A stat block that cannot be read is named in the notes, not turned into an empty actor.
    expect(gm.notes.join(' ')).toContain('1 stat block could not be read and was left out');
  });

  it('is deterministic, so a new export keeps the ids', () => {
    const again = buildFoundryModule(withActors(), { audience: 'gm' });
    expect(again.packs.actors.map((a) => a._id)).toEqual(gm.packs.actors.map((a) => a._id));
  });

  it('declares the Actors pack for dnd5e, and only when there are actors', () => {
    const pack = (gm.manifest.packs as any[]).find((x) => x.name === 'actors');
    expect(pack).toMatchObject({ type: 'Actor', system: 'dnd5e', path: 'packs/actors' });
    expect(gm.manifest.relationships).toMatchObject({
      systems: [{ id: 'dnd5e', type: 'system', compatibility: { minimum: '5.0.0' } }],
    });
    expect(gm.readme).toContain('NPC actor');
    // The text names the Actors pack only when there is one.
    expect(gm.manifest.description).toContain('NPC actors for dnd5e');
    expect(gm.readme).toContain('packs for the journal, the tables and the actors');
    expect(gm.readme).not.toContain('three packs');
    expect(gm.packs.macros[0]!.command).toContain('"actors"');

    const plain = buildFoundryModule(world(), { audience: 'gm' });
    expect(plain.packs.actors).toEqual([]);
    expect((plain.manifest.packs as any[]).map((x) => x.name)).not.toContain('actors');
    expect(plain.manifest).not.toHaveProperty('relationships');
    expect(plain.readme).toContain('journal entries, not actors');
    expect(plain.manifest.description).not.toContain('actors');
    expect(plain.readme).toContain('packs for the journal and the tables');
    expect(plain.readme).not.toContain('the actors');
    expect(plain.packs.macros[0]!.command).toContain('["journal", "scenes", "tables"]');
    expect(plain.counts.actors).toBe(0);
  });

  it('links the entry to its actor and lists an encounter with links, in the GM copy only', () => {
    const goblin = gm.packs.actors.find((a) => a.name === 'Goblin Warrior')!;
    const link = `@UUID[Compendium.${gm.moduleId}.actors.Actor.${goblin._id}]`;
    const entry = gm.packs.journal.find((e) => e.name === 'Goblin Warrior')!;
    const details = (entry.pages as any[]).find((x) => x.name === 'Details');
    expect(details.text.content).toContain(link);
    // The stat block row of a GM-only field sits in a secret section.
    expect(details.text.content).toMatch(/<section class="secret">.*Stat block/s);

    const ambush = gm.packs.journal.find((e) => e.name === 'Bridge ambush')!;
    const page = (ambush.pages as any[]).find((x) => x.name === 'Encounter');
    expect(page.text.content).toContain(link);
    expect(page.text.content).toContain('<td>4</td>');
    // 4 goblins at 50 XP and an ogre at 450: 650. Two level 3s have 450 at moderate and 800 at high.
    expect(page.text.content).toContain('Total XP: 650');
    expect(page.text.content).toContain('Total XP: 650. High.');
    expect(page.text.content).toContain('XP budget: low 300, moderate 450, high 800');
    expect(page.text.content).toContain('class="secret"');
    // Something with no stat block is listed by its entry, not dropped.
    expect(page.text.content).toContain('Old cart');
  });

  it('never carries a GM-only stat block, or a hidden entry, into a player copy', () => {
    const redacted = redactWorldExport(full, 'player');
    const player = buildFoundryModule(redacted, { audience: 'player' });
    // The ogre's stat block was revealed on purpose; the goblin's and the dragon's were not.
    expect(player.packs.actors.map((a) => a.name)).toEqual(['Ogre']);
    const text = JSON.stringify([player.packs, player.manifest, player.readme]);
    // The goblin's entry is public and so is in the journal; its stat block is not.
    for (const secret of [
      'Hidden Dragon',
      'Chaotic Neutral',
      'Scimitar',
      'Medium or Small',
      'Total XP',
      'XP budget',
      'class=\\"secret\\"',
    ]) {
      expect(text, secret).not.toContain(secret);
    }
    expect(player.packs.actors[0]!.ownership).toEqual({ default: 2 });
    expect((player.manifest.packs as any[]).map((x) => x.name)).toContain('actors');
  });

  it('leaves a GM-only stat block out even if the builder is handed unredacted data', () => {
    const risky = buildFoundryModule(full, { audience: 'player' });
    expect(risky.packs.actors.map((a) => a.name)).toEqual(['Ogre']);
    expect(risky.packs.actors.some((a) => a.name === 'Goblin Warrior')).toBe(false);
    expect(risky.packs.actors.some((a) => a.name === 'Broken Thing')).toBe(false);
  });

  it('gives a world with a game system but no stat blocks an unchanged module', () => {
    const none = buildFoundryModule(
      {
        ...world(),
        entityTypes: [...world().entityTypes, creatureType('t-secret', 'creature', true)],
      },
      { audience: 'gm' },
    );
    expect(none.packs.actors).toEqual([]);
    expect(none.manifest).not.toHaveProperty('relationships');
  });
});
