import { describe, expect, it } from 'vitest';
import { dateToDay, DEFAULT_CALENDAR } from './calendar';
import { redactWorldExport } from './export-redact';
import { safeName, worldToMarkdown } from './export-markdown';
import { DEFAULT_RELIEF } from './heightfield';
import type { BoardDoc } from './schemas/boards';
import type { WorldExport } from './types';

const day = (year: number, month: number, d: number) =>
  dateToDay(DEFAULT_CALENDAR, { year, month, day: d });
const doc = (text: string) => ({
  type: 'doc' as const,
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

/** A small world with a bit of everything, including awkward names. */
function world(): WorldExport {
  const characterType = {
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
      { key: 'alive', label: 'Alive', type: 'boolean' as const },
      { key: 'moods', label: 'Moods', type: 'multi_select' as const, options: ['calm', 'tense'] },
    ],
  };
  const placeType = {
    ...characterType,
    id: 't-place',
    key: 'location',
    name: 'Location',
    startLabel: 'Founded',
    endLabel: 'Abandoned',
    fieldSchema: [],
  };
  const entity = (id: string, typeId: string, name: string, extra: object = {}) => ({
    id,
    typeId,
    name,
    aliases: [] as string[],
    summary: '',
    visibility: 'gm' as const,
    scopeBookIds: [] as string[],
    fields: {},
    body: null,
    startDay: null,
    endDay: null,
    revealNodeId: null,
    tagIds: [] as string[],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  });
  const node = (
    id: string,
    kind: 'book' | 'part' | 'chapter' | 'scene',
    parentId: string | null,
    title: string,
    sortOrder = 0,
    extra: object = {},
  ) => ({
    id,
    kind,
    parentId,
    title,
    summary: '',
    sortOrder,
    wordCount: 0,
    povId: null,
    locationId: null,
    inWorldDate: '',
    inWorldDay: null,
    updatedAt: '2026-01-01T00:00:00.000Z',
    body: null,
    ...extra,
  });
  return {
    format: 'atlas-ink.world',
    version: 1,
    exportedAt: '2026-10-11T10:00:00.000Z',
    world: {
      id: 'w',
      name: 'Aerth',
      slug: 'aerth',
      description: 'A stormy archipelago.',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    entityTypes: [characterType, placeType],
    relationshipTypes: [
      {
        id: 'r-member',
        key: 'member_of',
        label: 'member of',
        inverseLabel: 'has member',
        isBuiltin: true,
      },
    ],
    tags: [{ id: 'tag1', name: 'Main cast', color: '#e11d48' }],
    entities: [
      entity('e-mira', 't-char', 'Mira Vey', {
        aliases: ['Mira', 'The "Barkeep"'],
        summary: 'Owner of the Eel.\nA former pilot.',
        fields: { age: '41', alive: true, moods: ['calm', 'tense'] },
        body: doc('She counts the ships *every* morning.'),
        startDay: day(273, 2, 9),
        tagIds: ['tag1'],
        visibility: 'player',
      }),
      entity('e-eel', 't-place', 'The Gilded Eel: a tavern?'),
      entity('e-eel2', 't-place', 'the gilded eel: a tavern?'), // same name once cleaned, other case
      entity('e-guild', 't-place', 'CON'), // a reserved name on Windows
    ],
    relationships: [
      {
        id: 'rel1',
        sourceId: 'e-mira',
        targetId: 'e-guild',
        typeId: 'r-member',
        notes: 'Left on bad terms',
        validFromDay: day(291, 0, 1),
        validToDay: day(306, 4, 20),
      },
    ],
    manuscript: [
      node('b1', 'book', null, 'The Salt Road'),
      node('c2', 'chapter', 'b1', 'Second: "Rising"', 1),
      node('c1', 'chapter', 'b1', 'First', 0),
      node('s1', 'scene', 'c1', 'At the docks', 0, {
        body: doc('Fog rolled in.'),
        povId: 'e-mira',
        locationId: 'e-eel',
        inWorldDay: day(314, 9, 3),
        wordCount: 3,
      }),
      node('s2', 'scene', 'c1', 'At the docks', 1, { wordCount: 0 }), // same title twice
    ],
    atlas: {
      maps: [
        {
          id: 'm1',
          parentId: null,
          name: 'Aerth',
          description: 'The whole world.',
          status: 'ready',
          error: '',
          width: 4000,
          height: 3000,
          imageVersion: 1,
          scale: null,
          fogEnabled: false,
          heightVersion: null,
          relief: DEFAULT_RELIEF,
          entityId: null,
          entity: null,
          visibility: 'player',
          featureCount: 1,
          createdAt: '',
          updatedAt: '',
        },
        {
          id: 'm2',
          parentId: 'm1',
          name: 'Vesh',
          description: '',
          status: 'ready',
          error: '',
          width: 1000,
          height: 1000,
          imageVersion: 1,
          scale: null,
          fogEnabled: false,
          heightVersion: null,
          relief: DEFAULT_RELIEF,
          entityId: 'e-eel',
          entity: null,
          visibility: 'gm',
          featureCount: 0,
          createdAt: '',
          updatedAt: '',
        },
      ],
      features: [
        {
          id: 'f1',
          mapId: 'm1',
          kind: 'pin',
          points: [[0.25, 0.5]],
          label: 'Vesh',
          notes: '',
          gmNotes: '',
          layerId: null,
          entityId: 'e-eel',
          entity: null,
          linkMapId: 'm2',
          icon: null,
          color: null,
          size: 'md',
          lineStyle: 'solid',
          minZoom: 0,
          pointDays: null,
          validFromDay: null,
          validToDay: null,
          visibility: 'gm',
          updatedAt: '',
        },
      ],
      layers: [],
    },
    calendar: null,
    progressions: [
      {
        id: 'p1',
        entityId: 'e-mira',
        title: 'Buys the Eel',
        note: "Spent her pilot's purse.",
        sceneId: null,
        day: day(306, 4, 20),
        changes: { fields: { age: '33', alive: null }, summary: 'x' },
        visibility: 'gm',
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'p2',
        entityId: 'e-mira',
        title: 'Seen at dawn',
        note: '',
        sceneId: 's1',
        day: null,
        changes: {},
        visibility: 'gm',
        createdAt: '',
        updatedAt: '',
      },
    ],
    handouts: [
      {
        id: 'h1',
        title: 'The map scrap',
        body: 'Follow the river.',
        visibility: 'player',
        revealedAt: '2026-01-01T00:00:00.000Z',
        hasImage: true,
        imageWidth: 100,
        imageHeight: 100,
        imageVersion: 1,
        entity: null,
        scene: null,
        pin: null,
        createdAt: '',
        updatedAt: '',
      },
    ],
    entryTemplates: [],
    comments: [],
    diplomacy: [],
    boards: [],
    todos: [
      {
        id: 't1',
        title: 'Rename the harbour',
        notes: 'Too\nsimilar to Havenmouth.',
        done: false,
        doneAt: null,
        entity: { id: 'e1', name: 'Port Ardel', typeId: 'ty1' },
        dueOn: '2026-03-03',
        priority: 'high',
        sortKey: '1',
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 't2',
        title: 'Draw the north coast',
        notes: '',
        done: true,
        doneAt: '2026-01-02T00:00:00.000Z',
        entity: null,
        dueOn: null,
        priority: 'normal',
        sortKey: '2',
        createdAt: '',
        updatedAt: '',
      },
    ],
    plotBoards: [
      {
        id: 'pb1',
        name: 'Book one',
        templateKey: 'kishotenketsu',
        updatedAt: '',
        beats: [
          { id: 'be1', title: 'Ki', description: 'Introduce things.' },
          { id: 'be2', title: 'Ten', description: '' },
        ],
        threads: [
          { id: 'th1', name: 'Main plot', color: '#6366f1' },
          { id: 'th2', name: 'Romance', color: '#ef4444' },
        ],
        cards: [
          {
            id: 'c1',
            beatId: 'be1',
            threadId: 'th1',
            title: 'Mira counts ships',
            text: 'Her routine.\nThe missing ship.',
            sceneId: null,
            scene: null,
            color: null,
          },
          {
            id: 'c2',
            beatId: 'be1',
            threadId: 'th2',
            title: 'A stranger',
            text: '',
            sceneId: 'a-scene-that-was-deleted',
            scene: null,
            color: null,
          },
        ],
      },
    ],
    rollTables: [
      {
        id: 't1',
        name: 'Weather',
        description: 'Roll each morning.',
        visibility: 'player',
        rowCount: 3,
        rows: [
          { id: 'r1', weight: 3, text: 'Rain | heavy' },
          { id: 'r2', weight: 1, text: 'Fog' },
        ],
        createdAt: '',
        updatedAt: '',
      },
    ],
    gallery: [
      {
        id: 'img1',
        entityId: 'e-mira',
        entityName: 'Mira Vey',
        caption: 'Mira, aged 41',
        visibility: 'gm',
        sceneId: null,
        day: null,
        isPortrait: true,
        width: 10,
        height: 10,
        bytes: 1,
        createdAt: '',
      },
      {
        id: 'img2',
        entityId: null,
        entityName: null,
        caption: '',
        visibility: 'gm',
        sceneId: null,
        day: null,
        isPortrait: false,
        width: 10,
        height: 10,
        bytes: 1,
        createdAt: '',
      },
    ],
  };
}

const imagePaths = new Map([
  ['img1', 'Gallery/img1.webp'],
  ['img2', 'Gallery/img2.webp'],
]);
const byPath = (files: { path: string; content: string }[]) =>
  new Map(files.map((f) => [f.path, f.content]));

describe('safeName', () => {
  it('removes characters that are not allowed in file names', () => {
    expect(safeName('a<b>c:d"e/f\\g|h?i*j')).toBe('a-b-c-d-e-f-g-h-i-j');
    expect(safeName('  spaced   out  ')).toBe('spaced out');
    expect(safeName('trailing dots...')).toBe('trailing dots');
    expect(safeName('.hidden')).toBe('hidden');
    expect(safeName('')).toBe('Untitled');
    expect(safeName('???', 'Fallback')).toBe('---');
    expect(safeName('nul')).toBe('nul_');
    expect(safeName('x'.repeat(200))).toHaveLength(80);
  });
});

describe('worldToMarkdown: link types', () => {
  it('never names a link type that only a link to a hidden entry uses in an audience copy', () => {
    const data = world();
    data.relationshipTypes.push({
      id: 'r-secret',
      key: 'sworn',
      label: 'sworn to the shadow',
      inverseLabel: 'shadow patron of',
      isBuiltin: false,
    } as WorldExport['relationshipTypes'][number]);
    // Mira is visible to players; the guild entry is GM-only.
    data.relationships.find((link) => link.id === 'rel1')!.typeId = 'r-secret';
    const all = (copy: WorldExport) =>
      worldToMarkdown(copy, { imagePaths })
        .map((file) => file.content)
        .join('\n');
    expect(all(data)).toContain('sworn to the shadow');
    const player = all(redactWorldExport(data, 'player'));
    expect(player).not.toContain('sworn to the shadow');
    expect(player).not.toContain('shadow patron of');
    expect(player).toContain('Mira Vey');
  });
});

describe('worldToMarkdown', () => {
  it('writes one note per entry in a folder per type, with front-matter', () => {
    const files = byPath(worldToMarkdown(world(), { imagePaths }));
    const mira = files.get('aerth/Codex/Character/Mira Vey.md')!;
    expect(mira).toBeDefined();
    expect(mira.startsWith('---\nid: "e-mira"\n')).toBe(true);
    expect(mira).toContain('type: "Character"');
    expect(mira).toContain('aliases: ["Mira","The \\"Barkeep\\""]'); // quotes escaped for YAML
    expect(mira).toContain('tags: ["Main cast"]');
    expect(mira).toContain('visibility: "player"');
    expect(mira).toContain('born: "9 Seedtide, 273 AF"');
    expect(mira).toContain('born_day: ');
    expect(mira).toContain('fields:\n  age: "41"\n  alive: true\n  moods: ["calm","tense"]');
    // The body: heading, quoted summary, text.
    expect(mira).toContain(
      '# Mira Vey\n\n> Owner of the Eel.\n> A former pilot.\n\nShe counts the ships \\*every\\* morning.',
    );
    expect(mira).toContain(
      '## Details\n\n- **Age:** 41\n- **Alive:** Yes\n- **Moods:** calm, tense',
    );
  });

  it('writes each plot board beat by beat, with cards under their storylines', () => {
    const note = byPath(worldToMarkdown(world())).get('aerth/Plot/Book one.md')!;
    expect(note).toBe(
      [
        '# Book one',
        '',
        'Storylines: Main plot, Romance.',
        '',
        '## Ki',
        '',
        'Introduce things.',
        '',
        '### Main plot',
        '',
        '- **Mira counts ships**',
        '  Her routine.',
        '  The missing ship.',
        '',
        '### Romance',
        '',
        '- **A stranger** (scene: a deleted scene)',
        '',
        '## Ten',
        '',
        '*No cards yet.*',
        '',
      ].join('\n'),
    );
  });

  it('writes each rollable table with its roll ranges', () => {
    const files = byPath(worldToMarkdown(world()));
    expect(files.get('aerth/Tables/Weather.md')).toBe(
      '---\nvisibility: player\n---\n\n# Weather\n\nRoll each morning.\n\n| Roll | Result |\n| --- | --- |\n| 1-3 | Rain \\| heavy |\n| 4 | Fog |\n',
    );
  });

  it('lists relationships with periods, changes over time, maps and the gallery', () => {
    const mira = byPath(worldToMarkdown(world(), { imagePaths })).get(
      'aerth/Codex/Character/Mira Vey.md',
    )!;
    expect(mira).toContain(
      '- member of [[Codex/Location/CON_|CON]] (1 Frostmoon, 291 AF to 20 Greenwane, 306 AF) — Left on bad terms',
    );
    expect(mira).toContain('## Changes over time');
    expect(mira).toContain(
      "- **Buys the Eel** (20 Greenwane, 306 AF) — Age: 33; Alive cleared; summary changed\n  Spent her pilot's purse.",
    );
    expect(mira).toContain(
      '- **Seen at dawn** ([[Manuscript/01 The Salt Road/01 First/01 At the docks|At the docks]])',
    );
    expect(mira).toContain('## Gallery\n\n![[Gallery/img1.webp]]\n*Mira, aged 41*');
  });

  it('shows a link from both ends, using the inverse label from the far side', () => {
    const guild = byPath(worldToMarkdown(world())).get('aerth/Codex/Location/CON_.md')!;
    expect(guild).toContain(
      '- has member [[Codex/Character/Mira Vey|Mira Vey]] (1 Frostmoon, 291 AF to 20 Greenwane, 306 AF)',
    );
  });

  it('keeps names safe and unique, even when entries clash', () => {
    const paths = worldToMarkdown(world()).map((f) => f.path);
    // ":" and "?" are not allowed; two names that clean to the same text, ignoring case, get a
    // number, and the same one every time (the one with the lower ID keeps the plain name).
    expect(paths).toContain('aerth/Codex/Location/The Gilded Eel- a tavern-.md');
    expect(paths).toContain('aerth/Codex/Location/the gilded eel- a tavern- (2).md');
    expect(paths).toContain('aerth/Codex/Location/CON_.md');
    expect(new Set(paths.map((p) => p.toLowerCase())).size).toBe(paths.length);
    expect(paths.every((p) => !/[<>:"\\|?*]/.test(p.replace('aerth/', '')))).toBe(true);
  });

  it('writes the manuscript in reading order, numbered, with contents', () => {
    const files = byPath(worldToMarkdown(world()));
    const scene = files.get('aerth/Manuscript/01 The Salt Road/01 First/01 At the docks.md')!;
    expect(scene).toContain('chapter: "First"');
    expect(scene).toContain('pov: "Mira Vey"');
    expect(scene).toContain('date: "3 Rimewane, 314 AF"');
    expect(scene).toContain('# At the docks\n\nFog rolled in.');
    expect(scene).toContain('Point of view: [[Codex/Character/Mira Vey|Mira Vey]]');
    // Same title twice in a chapter: both survive, in order.
    expect(files.has('aerth/Manuscript/01 The Salt Road/01 First/02 At the docks.md')).toBe(true);
    expect(files.has('aerth/Manuscript/01 The Salt Road/02 Second- -Rising-')).toBe(false);
    const contents = files.get('aerth/Manuscript/Contents.md')!;
    expect(contents).toContain('- The Salt Road\n  - First\n  - Second: "Rising"');
    expect(contents).toContain('3 words in 2 scenes');
  });

  it('describes maps with their pins, and notes that images are left out', () => {
    const files = byPath(worldToMarkdown(world()));
    const aerth = files.get('aerth/Atlas/Aerth.md')!;
    expect(aerth).toContain('visibility: "player"');
    expect(aerth).toContain('The map image is not included');
    expect(aerth).toContain(
      '- **Vesh** (pin) at 25% across, 50% down, about [[Codex/Location/The Gilded Eel- a tavern-|The Gilded Eel: a tavern?]], opens [[Atlas/Vesh|Vesh]]',
    );
    expect(files.get('aerth/Atlas/Vesh.md')).toContain('Inside: [[Atlas/Aerth|Aerth]]');
  });

  it('includes a map’s scale, layers and GM prep notes', () => {
    const data = world();
    data.atlas.maps[0]!.scale = {
      width: 900,
      unit: 'mi',
      modes: [{ name: 'On foot', perDay: 24 }],
    };
    data.atlas.layers = [
      { id: 'l1', mapId: 'm1', name: 'Borders', visibleByDefault: true, sortOrder: 0 },
    ];
    data.atlas.features[0]!.layerId = 'l1';
    data.atlas.features[0]!.gmNotes = 'The cult meets here.\nTrap on the door.';
    const aerth = byPath(worldToMarkdown(data)).get('aerth/Atlas/Aerth.md')!;
    expect(aerth).toContain('The map is 900 mi wide. Travel per day: On foot 24 mi.');
    expect(aerth).toContain('**Vesh** (pin, layer: Borders)');
    expect(aerth).toContain('(GM notes: The cult meets here. Trap on the door.)');
  });

  it('lists handouts with who can see them', () => {
    const note = byPath(worldToMarkdown(world())).get('aerth/Handouts.md')!;
    expect(note).toContain('## The map scrap');
    expect(note).toContain('Visible to: player (has a picture, not included)');
    expect(note).toContain('Follow the river.');
  });

  it('writes the to-do list as a checklist', () => {
    const note = byPath(worldToMarkdown(world())).get('aerth/To-do.md')!;
    expect(note).toContain(
      '- [ ] Rename the harbour (Port Ardel) [due 2026-03-03, high priority] — Too similar to Havenmouth.',
    );
    expect(note).toContain('- [x] Draw the north coast');
  });

  it('writes a timeline in date order, grouped by year', () => {
    const timeline = byPath(worldToMarkdown(world())).get('aerth/Timeline.md')!;
    expect(timeline).toContain(
      '## 273 AF\n\n- 9 Seedtide, 273 AF — **Born:** [[Codex/Character/Mira Vey|Mira Vey]] (Character)',
    );
    expect(timeline).toContain(
      '## 314 AF\n\n- 3 Rimewane, 314 AF — **Scene:** [[Manuscript/01 The Salt Road/01 First/01 At the docks|At the docks]]',
    );
    expect(timeline.indexOf('273 AF')).toBeLessThan(timeline.indexOf('314 AF'));
  });

  it('describes the calendar and gives an overview', () => {
    const files = byPath(worldToMarkdown(world()));
    expect(files.get('aerth/Calendar.md')).toContain('1. Frostmoon: 30 days');
    expect(files.get('aerth/Calendar.md')).toContain('- Age of Founding (AF): year 1 is year 1');
    const readme = files.get('aerth/README.md')!;
    expect(readme).toContain('# Aerth');
    expect(readme).toContain('4 entries');
    expect(readme).toContain('2 scenes');
    expect(readme).toContain('2 maps');
  });

  it('writes the currencies, and mentions them in the overview, only when there are some', () => {
    const none = byPath(worldToMarkdown(world()));
    expect(none.has('aerth/Currencies.md')).toBe(false);
    expect(none.get('aerth/README.md')).not.toContain('Currencies.md');
    const files = byPath(
      worldToMarkdown({
        ...world(),
        currencies: [
          {
            id: 'gold',
            name: 'Gold',
            rate: 1,
            hidden: false,
            units: [
              { name: 'gold piece', abbreviation: 'gp', value: 1 },
              { name: 'silver piece', abbreviation: 'sp', value: 0.1 },
            ],
          },
          {
            id: 'token',
            name: 'Guild token',
            rate: 25,
            hidden: true,
            units: [{ name: 'token', abbreviation: '', value: 1 }],
          },
        ],
      }),
    );
    const note = files.get('aerth/Currencies.md')!;
    expect(note).toContain('## Gold');
    expect(note).toContain('- silver piece (sp): worth 0.1 of the main coin');
    expect(note).toContain('- token: worth 1 of the main coin');
    expect(note).toContain('## Guild token\n\nWorth 25 in the world');
    expect(note).toContain('Hidden from players.');
    expect(files.get('aerth/README.md')).toContain('**Currencies.md**');
  });

  it('includes pictures only when their files are being included', () => {
    const without = byPath(worldToMarkdown(world()));
    expect(without.get('aerth/Codex/Character/Mira Vey.md')).not.toContain('## Gallery');
    expect(without.has('aerth/Gallery/Gallery.md')).toBe(false);
    const withImages = byPath(worldToMarkdown(world(), { imagePaths }));
    expect(withImages.get('aerth/Gallery/Gallery.md')).toContain('![[Gallery/img2.webp]]');
  });

  it('only links to notes that exist', () => {
    const files = worldToMarkdown(world(), { imagePaths });
    const known = new Set(files.map((f) => f.path.replace(/^aerth\//, '').replace(/\.md$/, '')));
    const broken: string[] = [];
    for (const file of files) {
      for (const [, target] of file.content.matchAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)) {
        // Image embeds point at files that are added separately.
        if (/\.(webp|png|jpe?g)$/.test(target!)) continue;
        if (!known.has(target!)) broken.push(`${file.path} -> ${target}`);
      }
    }
    expect(broken).toEqual([]);
  });

  describe('boards', () => {
    const box = { x: 0, y: 0, w: 100, h: 60 };
    const board = (
      id: string,
      name: string,
      shared: boolean,
      items: object[],
      links: object[] = [],
    ) => ({
      id,
      name,
      kind: 'canvas' as const,
      shared,
      doc: {
        items: items.map((item) => ({ gmOnly: false, ...item })),
        links: links.map((link) => ({ label: '', ...link })),
      } as BoardDoc,
      createdAt: '',
      updatedAt: '',
    });
    const withBoards = (): WorldExport => ({
      ...world(),
      boards: [
        board(
          'b1',
          'Who knows what: a plan?',
          true,
          [
            { ...box, id: 'f', type: 'frame', title: 'The bar', w: 600, h: 400 },
            { ...box, id: 'c1', type: 'entry', entityId: 'e-mira', x: 20, y: 40 },
            { ...box, id: 'c2', type: 'entry', entityId: 'e-eel', x: 200, y: 40 },
            { ...box, id: 'c3', type: 'entry', entityId: 'e-gone', x: 20, y: 200 },
            { ...box, id: 'n1', type: 'note', text: 'Secret plan', gmOnly: true, x: 200, y: 200 },
            { ...box, id: 'n2', type: 'note', text: 'Open plan', x: 900, y: 0 },
          ],
          [
            { id: 'l1', from: 'c1', to: 'c2', label: 'owns' },
            { id: 'l2', from: 'c1', to: 'c3' },
          ],
        ),
        board('b2', 'GM scratch', false, [{ ...box, id: 'n', type: 'note', text: 'Scratch' }]),
      ],
    });

    it('writes an outline per board in a Boards folder, linking entries the usual way', () => {
      const files = byPath(worldToMarkdown(withBoards(), { imagePaths }));
      const note = files.get('aerth/Boards/Who knows what- a plan-.md')!;
      expect(note).toBeDefined();
      expect(
        note.startsWith(
          '---\nid: "b1"\nkind: "canvas"\nshared: true\n---\n\n# Who knows what: a plan?',
        ),
      ).toBe(true);
      expect(note).toContain('- Open plan');
      expect(note).toContain('## The bar');
      expect(note).toContain('- [[Codex/Character/Mira Vey|Mira Vey]] (Character)');
      expect(note).toContain(
        '- [[Codex/Location/The Gilded Eel- a tavern-|The Gilded Eel: a tavern?]] (Location)',
      );
      expect(note).toContain('- Secret plan *(GM only)*');
      expect(note).toContain('## Arrows');
      expect(note).toContain(
        'Mira Vey]] → [[Codex/Location/The Gilded Eel- a tavern-|The Gilded Eel: a tavern?]] (owns)',
      );
      // The card for an entry that is not in the world is left out, and so is its arrow.
      expect(note).not.toContain('e-gone');
      expect(note.match(/→/g)).toHaveLength(1);
      expect(files.get('aerth/Boards/GM scratch.md')).toContain('shared: false');
      expect(files.get('aerth/README.md')).toContain('2 boards');
    });

    it('keeps GM-only boards, items and cards for hidden entries out of a player copy', () => {
      const data = withBoards();
      // Even handed the GM's full data by mistake, a player copy filters again.
      const files = worldToMarkdown(
        { ...data, entities: data.entities.filter((e) => e.id !== 'e-eel') },
        { audience: 'player' },
      );
      const paths = files.map((f) => f.path);
      expect(paths).toContain('aerth/Boards/Who knows what- a plan-.md');
      expect(paths).not.toContain('aerth/Boards/GM scratch.md');
      const all = files.map((f) => f.content).join('\n');
      expect(all).not.toContain('Secret plan');
      expect(all).not.toContain('Scratch');
      expect(all).not.toContain('GM only');
      expect(all).not.toContain('shared:');
      const note = files.find((f) => f.path.endsWith('a plan-.md'))!.content;
      expect(note).toContain('Open plan');
      expect(note).not.toContain('Gilded Eel');
      expect(note).not.toContain('→');
      expect(files.find((f) => f.path.endsWith('README.md'))!.content).toContain('1 board');
    });

    it('writes no Boards folder when there are none', () => {
      const paths = worldToMarkdown(world()).map((f) => f.path);
      expect(paths.some((path) => path.includes('/Boards/'))).toBe(false);
    });
  });

  it('copes with an empty world', () => {
    const empty: WorldExport = {
      ...world(),
      entities: [],
      relationships: [],
      manuscript: [],
      atlas: { maps: [], features: [], layers: [] },
      progressions: [],
      gallery: [],
      rollTables: [],
      plotBoards: [],
      handouts: [],
      todos: [],
      boards: [],
      entryTemplates: [],
      comments: [],
      diplomacy: [],
    };
    const paths = worldToMarkdown(empty)
      .map((f) => f.path)
      .sort();
    expect(paths).toEqual(['aerth/Calendar.md', 'aerth/README.md']);
  });
});
