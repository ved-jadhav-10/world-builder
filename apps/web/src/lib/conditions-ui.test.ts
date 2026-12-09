import { describe, expect, it } from 'vitest';
import type { WorldVariable } from '@atlas/shared';
import { conditionState, unknownNote, valuesFromVariables } from './conditions-ui';

const variable = (name: string, kind: WorldVariable['kind'], value: string): WorldVariable => ({
  id: name,
  name,
  kind,
  value,
  note: '',
  entryCount: 0,
  createdAt: '',
  updatedAt: '',
});
const values = valuesFromVariables([
  variable('war_started', 'yes_no', 'true'),
  variable('year', 'number', '3'),
]);

describe('what the editor says about a condition', () => {
  it('says whether it shows right now', () => {
    expect(conditionState('war_started', values)).toMatchObject({ tone: 'shows' });
    expect(conditionState('not war_started', values)).toMatchObject({
      tone: 'hidden',
      label: 'Hidden right now',
    });
    expect(conditionState('year >= 3 and war_started', values).tone).toBe('shows');
  });

  it('explains an empty or unreadable condition, and that others do not see it', () => {
    expect(conditionState('  ', values).tone).toBe('empty');
    const bad = conditionState('year >=', values);
    expect(bad.tone).toBe('error');
    expect(bad.label).toContain('ends too soon');
    expect(bad.label).toContain('hidden from others');
  });

  it('flags variables that do not exist', () => {
    const state = conditionState('peace or war_started', values);
    expect(state.unknown).toEqual(['peace']);
    expect(unknownNote(state.unknown)).toBe(
      'There is no variable called peace, so it counts as false',
    );
    expect(unknownNote(['a', 'b'])).toContain('no variables called a, b');
    expect(unknownNote([])).toBe('');
  });

  it('treats variables that have not loaded as unknown', () => {
    expect(conditionState('war_started', valuesFromVariables(undefined))).toMatchObject({
      tone: 'hidden',
      unknown: ['war_started'],
    });
  });
});
