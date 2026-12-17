import { describe, expect, it } from 'vitest';
import {
  appendLeftOutNote,
  exposedFieldKeys,
  exposesValue,
  fieldKindsCompatible,
  mappingProblem,
  remapChangedFields,
  remapFieldValues,
  suggestFieldMapping,
  typeMoveNotices,
} from './field-move';
import { resolveSpoilerBlocks, stripSecretBlocks, unwrapSpoilerBlocks } from './secret-blocks';
import type { FieldDefinition } from './schemas/entity-type';

const f = (
  key: string,
  type: FieldDefinition['type'],
  extra: Partial<FieldDefinition> = {},
): FieldDefinition => ({ key, label: key[0]!.toUpperCase() + key.slice(1), type, ...extra });

const source: FieldDefinition[] = [
  f('age', 'number'),
  f('rank', 'text'),
  f('mood', 'select', { options: ['Calm', 'Angry'] }),
  f('secret_plan', 'long_text', { gmOnly: true, label: 'Secret plan' }),
  f('wares', 'inventory'),
];

describe('fieldKindsCompatible', () => {
  it('lets the same kind through and anything go to long text', () => {
    expect(fieldKindsCompatible('number', 'number')).toBe(true);
    expect(fieldKindsCompatible('abilities', 'long_text')).toBe(true);
    expect(fieldKindsCompatible('boolean', 'long_text')).toBe(true);
  });
  it('lets simple kinds go to short text but not lists', () => {
    expect(fieldKindsCompatible('number', 'text')).toBe(true);
    expect(fieldKindsCompatible('select', 'text')).toBe(true);
    expect(fieldKindsCompatible('palette', 'text')).toBe(false);
    expect(fieldKindsCompatible('inventory', 'links')).toBe(false);
  });
  it('lets text be read as a number, choice, link or yes/no, but not the other way round', () => {
    for (const to of ['number', 'boolean', 'url', 'select', 'multi_select'] as const) {
      expect(fieldKindsCompatible('text', to)).toBe(true);
    }
    expect(fieldKindsCompatible('number', 'boolean')).toBe(false);
    expect(fieldKindsCompatible('url', 'number')).toBe(false);
    expect(fieldKindsCompatible('select', 'multi_select')).toBe(true);
    expect(fieldKindsCompatible('multi_select', 'select')).toBe(true);
  });
});

describe('suggestFieldMapping', () => {
  it('matches labels ignoring case, then keys, and only compatible kinds', () => {
    const target = [
      f('years', 'number', { label: 'AGE' }),
      f('rank', 'number', { label: 'Title' }),
      f('wares', 'text', { label: 'Goods' }),
      f('notes', 'long_text', { label: 'Mood' }),
    ];
    expect(suggestFieldMapping(source, target)).toEqual({
      age: 'years',
      rank: null, // the same key, but not the same kind
      mood: 'notes',
      secret_plan: null,
      wares: null,
    });
  });
  it('never suggests a GM-only field for a visible one, but keeps GM-only to GM-only', () => {
    const visible = [f('plan', 'long_text', { label: 'Secret plan' })];
    expect(suggestFieldMapping(source, visible).secret_plan).toBeNull();
    const hidden = [f('plan', 'long_text', { label: 'secret plan', gmOnly: true })];
    expect(suggestFieldMapping(source, hidden).secret_plan).toBe('plan');
  });
  it('uses each target field once', () => {
    const target = [f('a', 'text', { label: 'Rank' })];
    const mapping = suggestFieldMapping(
      [f('rank', 'text'), f('rank2', 'text', { label: 'rank' })],
      target,
    );
    expect(Object.values(mapping).filter(Boolean)).toEqual(['a']);
  });
});

describe('mappingProblem and exposedFieldKeys', () => {
  const target = [
    f('title', 'text'),
    f('plan', 'long_text'),
    f('hidden', 'long_text', { gmOnly: true }),
  ];
  it('accepts a good mapping and names what is wrong with a bad one', () => {
    expect(mappingProblem(source, target, { rank: 'title', age: null })).toBeNull();
    expect(mappingProblem(source, target, { nope: 'title' })).toMatch(/no field/);
    expect(mappingProblem(source, target, { rank: 'zzz' })).toMatch(/no field/);
    expect(mappingProblem(source, target, { wares: 'title' })).toMatch(/different kinds/);
    expect(mappingProblem(source, target, { rank: 'title', age: 'title' })).toMatch(/Two fields/);
  });
  it('lists the GM-only fields that would become visible', () => {
    expect(exposedFieldKeys(source, target, { secret_plan: 'plan', rank: 'title' })).toEqual([
      'secret_plan',
    ]);
    expect(exposedFieldKeys(source, target, { secret_plan: 'hidden' })).toEqual([]);
    expect(exposedFieldKeys(source, target, { secret_plan: null })).toEqual([]);
  });
});

describe('remapFieldValues', () => {
  const target = [
    f('years', 'number', { label: 'Age' }),
    f('title', 'text'),
    f('feeling', 'select', { options: ['calm', 'Happy'] }),
    f('plan', 'long_text', { gmOnly: true }),
    f('open', 'long_text'),
  ];
  const values = {
    age: 31,
    rank: 'Captain',
    mood: 'Calm',
    secret_plan: 'Poison the king',
    wares: [],
  };

  it('carries mapped values over and leaves out what is not mapped', () => {
    const { fields, leftOut } = remapFieldValues({
      source,
      target,
      mapping: { age: 'years', rank: 'title', mood: 'feeling', secret_plan: 'plan' },
      values,
    });
    expect(fields).toEqual({
      years: 31,
      title: 'Captain',
      feeling: 'calm',
      plan: 'Poison the king',
    });
    expect(leftOut).toEqual([]);
  });

  it('reports a value that has no field, in words', () => {
    const { fields, leftOut } = remapFieldValues({
      source,
      target,
      mapping: { age: 'years' },
      values,
    });
    expect(fields).toEqual({ years: 31 });
    expect(leftOut.map((l) => [l.key, l.text, l.reason, l.gmOnly])).toEqual([
      ['rank', 'Captain', 'not_mapped', false],
      ['mood', 'Calm', 'not_mapped', false],
      ['secret_plan', 'Poison the king', 'not_mapped', true],
    ]);
  });

  it('ignores empty values: nothing to carry or to lose', () => {
    const { fields, leftOut } = remapFieldValues({
      source,
      target,
      mapping: {},
      values: { age: null, rank: '', wares: [] },
    });
    expect(fields).toEqual({});
    expect(leftOut).toEqual([]);
  });

  it('holds a GM-only value back from a visible field unless it was revealed on purpose', () => {
    const mapping = { secret_plan: 'open' };
    const held = remapFieldValues({ source, target, mapping, values });
    expect(held.fields).toEqual({});
    expect(held.leftOut.find((l) => l.key === 'secret_plan')).toMatchObject({
      key: 'secret_plan',
      reason: 'gm_only',
      gmOnly: true,
    });
    const shown = remapFieldValues({
      source,
      target,
      mapping,
      values,
      revealGmOnly: ['secret_plan'],
    });
    expect(shown.fields).toEqual({ open: 'Poison the king' });
    expect(shown.leftOut.find((l) => l.key === 'secret_plan')).toBeUndefined();
  });

  it('leaves out a value the new field cannot hold', () => {
    const { fields, leftOut } = remapFieldValues({
      source,
      target,
      mapping: { rank: 'years', mood: 'feeling' },
      values: { rank: 'Captain', mood: 'Angry' },
    });
    expect(fields).toEqual({});
    expect(leftOut.map((l) => [l.key, l.reason])).toEqual([
      ['rank', 'does_not_fit'],
      ['mood', 'does_not_fit'],
    ]);
  });

  it('reads text as a number, and turns a number into text', () => {
    const a = remapFieldValues({
      source,
      target,
      mapping: { rank: 'years', age: 'title' },
      values: { rank: '1,200', age: 31 },
    });
    expect(a.fields).toEqual({ years: 1200, title: '31' });
  });

  it('writes lists out as long text and keeps the part of a multiple choice that fits', () => {
    const multi = [f('tags', 'multi_select', { options: ['a', 'b', 'c'] })];
    const to = [f('tags', 'multi_select', { options: ['A', 'c'] }), f('long', 'long_text')];
    const r = remapFieldValues({
      source: [...multi, f('wares', 'inventory')],
      target: to,
      mapping: { tags: 'tags', wares: 'long' },
      values: {
        tags: ['a', 'b', 'c'],
        wares: [{ name: 'Sword', price: '5 gp', stock: 2, description: '' }],
      },
    });
    expect(r.fields).toEqual({ tags: ['A', 'c'], long: 'Sword (5 gp, 2 in stock)' });
    expect(r.leftOut).toMatchObject([{ key: 'tags', text: 'b', reason: 'does_not_fit' }]);
  });

  it('keeps links, abilities and other lists as they are when the kind is the same', () => {
    const list = [{ name: 'Sword', price: '5 gp', stock: 2, description: '' }];
    const r = remapFieldValues({
      source: [f('wares', 'inventory')],
      target: [f('goods', 'inventory')],
      mapping: { wares: 'goods' },
      values: { wares: list },
    });
    expect(r.fields).toEqual({ goods: list });
  });
});

describe('fields held back until a chapter', () => {
  const held = f('fate', 'text', { revealChapterId: 'ch3' });
  const plain = f('fate', 'text');
  it('count as exposed when the target is not held back until that chapter', () => {
    expect(exposesValue(held, plain)).toBe(true);
    expect(exposesValue(held, f('x', 'text', { revealChapterId: 'ch4' }))).toBe(true);
    expect(exposesValue(held, f('x', 'text', { revealChapterId: 'ch3' }))).toBe(false);
    expect(exposesValue(held, f('x', 'text', { gmOnly: true }))).toBe(false);
    expect(exposesValue(plain, held)).toBe(false);
    expect(exposedFieldKeys([held], [plain], { fate: 'fate' })).toEqual(['fate']);
  });

  it('are not suggested for a field that shows them sooner', () => {
    expect(suggestFieldMapping([held], [plain])).toEqual({ fate: null });
    expect(suggestFieldMapping([held], [held])).toEqual({ fate: 'fate' });
  });

  it('stay out of an exposing field unless confirmed, and then carry over', () => {
    const left = remapFieldValues({
      source: [held],
      target: [plain],
      mapping: { fate: 'fate' },
      values: { fate: 'Drowned' },
    });
    expect(left.fields).toEqual({});
    expect(left.leftOut[0]).toMatchObject({ reason: 'held_back', revealChapterId: 'ch3' });
    const carried = remapFieldValues({
      source: [held],
      target: [plain],
      mapping: { fate: 'fate' },
      values: { fate: 'Drowned' },
      revealGmOnly: ['fate'],
    });
    expect(carried.fields).toEqual({ fate: 'Drowned' });
    expect(
      remapChangedFields({
        source: [held],
        target: [plain],
        mapping: { fate: 'fate' },
        changes: { fate: 'Saved' },
      }),
    ).toEqual({ fields: {}, dropped: 1 });
  });

  it('wait for their chapter in the note of left-out values', () => {
    const { leftOut } = remapFieldValues({
      source: [held],
      target: [],
      mapping: {},
      values: { fate: 'Drowned' },
    });
    const note = appendLeftOutNote({ type: 'doc', content: [] }, leftOut, 'Character')!;
    expect(JSON.stringify(note)).toContain('Fate: Drowned');
    // A reader who has not reached chapter 3 gets none of it, and one who has gets the words only.
    const before = JSON.stringify(resolveSpoilerBlocks(note, () => false));
    expect(before).not.toContain('Drowned');
    const after = JSON.stringify(resolveSpoilerBlocks(note, (id) => id === 'ch3'));
    expect(after).toContain('Fate: Drowned');
    expect(after).not.toContain('ch3');
  });
});

describe('appendLeftOutNote', () => {
  const leftOut = [
    { key: 'rank', label: 'Rank', gmOnly: false, text: 'Captain', reason: 'not_mapped' as const },
    { key: 'plan', label: 'Plan', gmOnly: true, text: 'Poison', reason: 'not_mapped' as const },
  ];
  const body = { type: 'doc' as const, content: [{ type: 'paragraph' }] };

  it('adds a note at the end and keeps the article', () => {
    const next = appendLeftOutNote(body, leftOut.slice(0, 1), 'Character')!;
    expect(next.content![0]).toEqual({ type: 'paragraph' });
    expect(JSON.stringify(next)).toContain('Left over from Character');
    expect(JSON.stringify(next)).toContain('Rank: Captain');
  });

  it('puts GM-only values in a secret block, so a player never sees them', () => {
    const next = appendLeftOutNote(body, leftOut, 'Character')!;
    const player = JSON.stringify(stripSecretBlocks(next));
    expect(player).toContain('Rank: Captain');
    expect(player).not.toContain('Poison');
    expect(JSON.stringify(next)).toContain('Plan: Poison');
  });

  it('makes a document of an empty article, and changes nothing when nothing was left out', () => {
    expect(appendLeftOutNote(null, leftOut.slice(0, 1), 'X')?.type).toBe('doc');
    expect(appendLeftOutNote(body, [], 'X')).toBe(body);
    expect(appendLeftOutNote(null, [], 'X')).toBeNull();
  });
});

describe('typeMoveNotices', () => {
  it('says when entries leave or join a type the app lists specially', () => {
    expect(typeMoveNotices('character', 'item')).toHaveLength(1);
    expect(typeMoveNotices('item', 'quest')[0]).toMatch(/Quests page/);
    expect(typeMoveNotices('item', 'place')).toEqual([]);
  });
});

describe('remapChangedFields', () => {
  const target = [f('years', 'number', { label: 'Age' }), f('open', 'long_text')];
  it('renames mapped changes, keeps a null as "no longer has", and drops the rest', () => {
    const r = remapChangedFields({
      source,
      target,
      mapping: { age: 'years', rank: null, secret_plan: 'open' },
      changes: { age: 40, rank: 'General', mood: null, secret_plan: 'x' },
    });
    expect(r.fields).toEqual({ years: 40 });
    expect(r.dropped).toBe(3);
  });
  it('carries a null change and a revealed GM-only change', () => {
    const r = remapChangedFields({
      source,
      target,
      mapping: { age: 'years', secret_plan: 'open' },
      changes: { age: null, secret_plan: 'x' },
      revealGmOnly: ['secret_plan'],
    });
    expect(r.fields).toEqual({ years: null, open: 'x' });
    expect(r.dropped).toBe(0);
  });
});

describe('fields held back until an in-world day', () => {
  const held = f('plan', 'text', { revealDay: 100 });
  const plain = f('plan', 'text');
  it('count as exposed when the target opens on an earlier day or none', () => {
    expect(exposesValue(held, plain)).toBe(true);
    expect(exposesValue(held, f('x', 'text', { revealDay: 50 }))).toBe(true);
    expect(exposesValue(held, f('x', 'text', { revealDay: 100 }))).toBe(false);
    expect(exposesValue(held, f('x', 'text', { revealDay: 200 }))).toBe(false);
    expect(exposesValue(held, f('x', 'text', { gmOnly: true }))).toBe(false);
    expect(exposesValue(plain, held)).toBe(false);
    expect(exposedFieldKeys([held], [plain], { plan: 'plan' })).toEqual(['plan']);
  });

  it('wait for their day in the note of left-out values', () => {
    const { leftOut } = remapFieldValues({
      source: [held],
      target: [],
      mapping: {},
      values: { plan: 'Flee at dawn' },
    });
    const note = appendLeftOutNote({ type: 'doc', content: [] }, leftOut, 'Character')!;
    // A player before the day gets none of it; from the day on, the words only.
    expect(JSON.stringify(unwrapSpoilerBlocks(note, 99))).not.toContain('Flee at dawn');
    expect(JSON.stringify(unwrapSpoilerBlocks(note, null))).not.toContain('Flee at dawn');
    const after = JSON.stringify(unwrapSpoilerBlocks(note, 100));
    expect(after).toContain('Plan: Flee at dawn');
    expect(after).not.toMatch(/revealDay|spoilerBlock/);
  });

  it('wait for a chapter and a day together when the old field had both', () => {
    const both = f('plan', 'text', { revealChapterId: 'ch3', revealDay: 100 });
    const { leftOut } = remapFieldValues({
      source: [both],
      target: [],
      mapping: {},
      values: { plan: 'Flee at dawn' },
    });
    const note = appendLeftOutNote(null, leftOut, 'Character')!;
    const seen = (chapter: boolean, today: number) =>
      JSON.stringify(
        resolveSpoilerBlocks(note, (id, day) => (day === null ? chapter : today >= day)),
      );
    expect(seen(true, 99)).not.toContain('Flee at dawn');
    expect(seen(false, 100)).not.toContain('Flee at dawn');
    expect(seen(true, 100)).toContain('Flee at dawn');
  });
});
