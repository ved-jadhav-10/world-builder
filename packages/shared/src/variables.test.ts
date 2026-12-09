import { describe, expect, it } from 'vitest';
import {
  normalizeVariableValue,
  variableCreateSchema,
  variableNameSchema,
  variableValueOf,
  variableValuesOf,
} from './schemas/variables';

describe('variable names', () => {
  it('accepts simple identifiers', () => {
    for (const name of ['war_started', 'Year', '_x', 'a1', 'a'.repeat(40)]) {
      expect(variableNameSchema.safeParse(name).success, name).toBe(true);
    }
  });
  it('refuses anything else, and the words conditions are written with', () => {
    for (const name of [
      '',
      '1abc',
      'has space',
      'a-b',
      'é',
      'a'.repeat(41),
      'and',
      'NOT',
      'true',
      'yes',
    ]) {
      expect(variableNameSchema.safeParse(name).success, name).toBe(false);
    }
  });
});

describe('variable values', () => {
  it('normalises each kind', () => {
    expect(normalizeVariableValue('yes_no', ' Yes ')).toBe('true');
    expect(normalizeVariableValue('yes_no', 'off')).toBe('false');
    expect(normalizeVariableValue('yes_no', 'maybe')).toBeNull();
    expect(normalizeVariableValue('number', ' 3.50 ')).toBe('3.5');
    expect(normalizeVariableValue('number', '-2')).toBe('-2');
    expect(normalizeVariableValue('number', 'abc')).toBeNull();
    expect(normalizeVariableValue('number', '')).toBeNull();
    expect(normalizeVariableValue('text', 'Red')).toBe('Red');
    expect(normalizeVariableValue('text', 'x'.repeat(201))).toBeNull();
  });
  it('reads stored values for conditions', () => {
    expect(variableValueOf('yes_no', 'true')).toBe(true);
    expect(variableValueOf('number', '4')).toBe(4);
    expect(variableValueOf('text', 'Red')).toBe('Red');
    const map = variableValuesOf([{ name: 'War', kind: 'yes_no', value: 'false' }]);
    expect(map.get('war')).toBe(false);
  });
  it('checks a new variable as a whole', () => {
    const ok = variableCreateSchema.parse({ name: 'year', kind: 'number', value: ' 3 ' });
    expect(ok).toMatchObject({ value: '3', note: '' });
    expect(
      variableCreateSchema.safeParse({ name: 'year', kind: 'number', value: 'x' }).success,
    ).toBe(false);
  });
});
