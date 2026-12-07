import { describe, expect, it } from 'vitest';
import type { EntityType } from '@atlas/shared';
import { partLabel, partValue } from './revision-text';

const type = {
  startLabel: 'Born',
  endLabel: null,
  fieldSchema: [{ key: 'rank', label: 'Rank' }],
} as unknown as EntityType;

describe('naming single values that can be brought back', () => {
  it('uses the type’s labels for fields and dates', () => {
    expect(partLabel('field:rank', type)).toBe('Rank');
    expect(partLabel('startDay', type)).toBe('Born');
    expect(partLabel('endDay', type)).toBe('Ends');
  });

  it('falls back to plain names without a type, and to the key for an unknown field', () => {
    expect(partLabel('name')).toBe('Name');
    expect(partLabel('title')).toBe('Title');
    expect(partLabel('field:motto', type)).toBe('motto');
    expect(partLabel('aliases')).toBe('Also known as');
  });

  it('reads values the way the writer would', () => {
    expect(partValue('summary', 'A fisher.')).toBe('A fisher.');
    expect(partValue('aliases', ['Fisher', 'Mira'])).toBe('Fisher, Mira');
    expect(partValue('startDay', 12)).toBe('day 12');
    expect(partValue('field:rank', null)).toBe('empty');
    expect(partValue('field:rank', '')).toBe('empty');
    expect(partValue('field:alive', true)).toBe('yes');
  });
});
