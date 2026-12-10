import { describe, expect, it } from 'vitest';
import { worldToMarkdown } from './export-markdown';
import { redactWorldExport } from './export-redact';
import { fieldKindsCompatible, exposesValue } from './field-move';
import {
  describeFieldValue,
  fieldSchemaFor,
  fieldValuesFor,
  gmOnlyFieldKeys,
  parseFieldValues,
} from './fields';
import {
  GAME_SYSTEM_VARIABLE,
  isPackVariableName,
  srdAddSchema,
  systemPackSetSchema,
  USES_SRD_VARIABLE,
} from './system-pack';
import { variableNameSchema } from './schemas/variables';
import type { FieldDefinition } from './schemas/entity-type';
import { blankStatBlock } from './stat-block';
import type { WorldExport } from './types';

const statField: FieldDefinition = {
  key: 'stat_block',
  label: 'Stat block',
  type: 'statBlock',
  gmOnly: true,
};
const encounterField: FieldDefinition = { key: 'encounter', label: 'Encounter', type: 'encounter' };
const id = '3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b';

describe('the statBlock and encounter field types', () => {
  it('keep a valid value and refuse an invalid one', () => {
    const kept = parseFieldValues([statField], { stat_block: blankStatBlock() });
    expect(kept.stat_block).toMatchObject({ ac: 10, kind: 'Humanoid' });
    expect(() => parseFieldValues([statField], { stat_block: { ac: 'lots' } })).toThrow();
    expect(() => parseFieldValues([statField], { stat_block: 'a goblin' })).toThrow();
    expect(parseFieldValues([statField], { stat_block: '' })).toEqual({});

    const encounter = {
      creatures: [{ entityId: id, count: 2 }],
      party: [{ level: 3 }],
      target: 'low',
    };
    expect(parseFieldValues([encounterField], { encounter }).encounter).toMatchObject(encounter);
    expect(() =>
      parseFieldValues([encounterField], {
        encounter: { creatures: [{ entityId: 'x', count: 1 }] },
      }),
    ).toThrow();
  });

  it('are described in one line', () => {
    expect(describeFieldValue(blankStatBlock())).toBe('Medium Humanoid, AC 10, HP 4 (1d8), CR 0');
    expect(
      describeFieldValue({
        creatures: [
          { entityId: id, count: 2 },
          { entityId: id, count: 1 },
        ],
        party: [{ level: 1 }],
      }),
    ).toBe('3 creatures, party of 1');
    expect(describeFieldValue({ nonsense: true })).toBe('');
  });

  it('cannot be moved into text, numbers or other kinds', () => {
    expect(fieldKindsCompatible('statBlock', 'statBlock')).toBe(true);
    expect(fieldKindsCompatible('statBlock', 'text')).toBe(false);
    expect(fieldKindsCompatible('text', 'statBlock')).toBe(false);
    expect(fieldKindsCompatible('number', 'encounter')).toBe(false);
    expect(fieldKindsCompatible('encounter', 'statBlock')).toBe(false);
  });
});

describe('who sees a stat block and an encounter', () => {
  const schema = [
    statField,
    encounterField,
    { key: 'habitat', label: 'Habitat', type: 'text' as const },
  ];

  it('keeps a GM-only stat block from players, readers and the public', () => {
    for (const audience of ['player', 'reader', 'public'] as const) {
      expect(
        fieldSchemaFor(schema, audience).map((f) => f.key),
        audience,
      ).toEqual(['habitat']);
      const values = { stat_block: blankStatBlock(), habitat: 'bog' };
      expect(fieldValuesFor(schema, values, audience), audience).toEqual({ habitat: 'bog' });
    }
    expect(fieldSchemaFor(schema, 'gm')).toHaveLength(3);
  });

  it('shows a stat block the GM revealed (no GM-only flag)', () => {
    const revealed = [{ ...statField, gmOnly: undefined }];
    expect(fieldSchemaFor(revealed, 'player').map((f) => f.key)).toEqual(['stat_block']);
    expect(
      Object.keys(fieldValuesFor(revealed, { stat_block: blankStatBlock() }, 'player')),
    ).toEqual(['stat_block']);
  });

  it('keeps an encounter to the GM whatever the flag says', () => {
    expect(gmOnlyFieldKeys([encounterField])).toEqual(['encounter']);
    expect(fieldSchemaFor([{ ...encounterField, gmOnly: false }], 'player')).toEqual([]);
    expect(fieldValuesFor([encounterField], { encounter: { creatures: [] } }, 'reader')).toEqual(
      {},
    );
  });

  it('warns before a move that would show them to more people', () => {
    const open = { key: 'notes', label: 'Notes', type: 'long_text' as const };
    expect(exposesValue(statField, open)).toBe(true);
    expect(exposesValue(encounterField, open)).toBe(true);
    expect(exposesValue(statField, statField)).toBe(false);
  });

  it('leaves them out of audience exports, names included', () => {
    const data = {
      entityTypes: [{ id: 't1', fieldSchema: schema }],
      relationshipTypes: [],
      entities: [
        {
          id: 'e1',
          typeId: 't1',
          visibility: 'public',
          body: null,
          tagIds: [],
          fields: {
            stat_block: { ...blankStatBlock(), kind: 'Secretbeast' },
            encounter: { creatures: [{ entityId: id, count: 1 }], party: [], target: 'low' },
            habitat: 'bog',
          },
        },
      ],
      relationships: [],
      tags: [],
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
    } as unknown as WorldExport;
    for (const audience of ['player', 'reader', 'public'] as const) {
      const text = JSON.stringify(redactWorldExport(data, audience));
      expect(text, audience).not.toContain('Secretbeast');
      expect(text, audience).not.toContain('stat_block');
      expect(text, audience).not.toContain(id);
      expect(text, audience).toContain('bog');
    }
    expect(JSON.stringify(redactWorldExport(data, 'gm'))).toContain('Secretbeast');
  });
});

describe('the pack settings', () => {
  it('takes a system and whether characters get a stat block too', () => {
    expect(systemPackSetSchema.parse({ system: 'dnd5e_2024' })).toEqual({
      system: 'dnd5e_2024',
      statBlockOnCharacter: false,
    });
    expect(systemPackSetSchema.safeParse({ system: 'pathfinder' }).success).toBe(false);
  });

  it('takes a list of SRD monsters and what to do with ones already there', () => {
    expect(srdAddSchema.parse({ keys: ['wolf'] })).toEqual({ keys: ['wolf'], duplicate: 'skip' });
    expect(srdAddSchema.safeParse({ keys: [] }).success).toBe(false);
    expect(srdAddSchema.safeParse({ keys: ['wolf'], duplicate: 'replace' }).success).toBe(false);
  });

  it('keeps its switches out of the GM’s own variable names', () => {
    expect(isPackVariableName(GAME_SYSTEM_VARIABLE)).toBe(true);
    expect(isPackVariableName(USES_SRD_VARIABLE)).toBe(true);
    expect(isPackVariableName('war_started')).toBe(false);
    expect(variableNameSchema.safeParse('__game_system').success).toBe(false);
    expect(variableNameSchema.safeParse('_private').success).toBe(true);
  });
});

describe('a stat block in the Markdown export', () => {
  it('is written out in full under its own heading', () => {
    const block = {
      ...blankStatBlock(),
      kind: 'Fey (Goblinoid)',
      ac: 15,
      actions: [{ name: 'Scimitar', text: 'Melee Attack Roll: +4, reach 5 ft.' }],
    };
    const data = {
      exportedAt: '2026-10-11T10:00:00.000Z',
      world: { id: 'w', name: 'Aerth', slug: 'aerth', description: '', createdAt: '' },
      calendar: null,
      entityTypes: [
        {
          id: 't1',
          key: 'creature',
          name: 'Creature',
          startLabel: 'Born',
          endLabel: 'Died',
          fieldSchema: [statField, { key: 'habitat', label: 'Habitat', type: 'text' }],
        },
      ],
      entities: [
        {
          id: 'e1',
          typeId: 't1',
          name: 'Goblin',
          aliases: [],
          summary: '',
          visibility: 'gm',
          body: null,
          tagIds: [],
          startDay: null,
          endDay: null,
          fields: { stat_block: block, habitat: 'caves' },
        },
      ],
      relationships: [],
      relationshipTypes: [],
      tags: [],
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
    } as unknown as WorldExport;
    const note = worldToMarkdown(data).find((file) => file.path.endsWith('Goblin.md'))!.content;
    expect(note).toContain('## Stat block');
    expect(note).toContain('- **Armor Class:** 15');
    expect(note).toContain('- Scimitar. Melee Attack Roll: +4, reach 5 ft.');
    expect(note).toContain('- **Habitat:** caves');
    // The Details list holds the other fields only.
    expect(note).not.toContain('- **Stat block:**');
    expect(note).not.toContain('[object Object]');
  });
});
