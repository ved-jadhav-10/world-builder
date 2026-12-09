import {
  checkCondition,
  variableValuesOf,
  type VariableValues,
  type WorldVariable,
} from '@atlas/shared';

/*
 * What the editor says next to a "Show only when…" block: whether it shows right now, or what is
 * wrong with its condition. Pure, so the wording can be tested. Only a GM ever has the variables.
 */

export type ConditionState =
  | { tone: 'empty'; label: string; unknown: string[] }
  | { tone: 'error'; label: string; unknown: string[] }
  | { tone: 'shows' | 'hidden'; label: string; unknown: string[] };

/** The world's variables as a condition reads them (nothing, while they are still loading). */
export const valuesFromVariables = (variables: readonly WorldVariable[] | undefined) =>
  variableValuesOf(variables ?? []);

export function conditionState(condition: string, values: VariableValues): ConditionState {
  if (condition.trim() === '') {
    return {
      tone: 'empty',
      label: 'Write a condition: until then this is hidden from others',
      unknown: [],
    };
  }
  const result = checkCondition(condition, values);
  if (!result.ok) {
    return {
      tone: 'error',
      label: `${result.message}. Until it is fixed this is hidden from others`,
      unknown: [],
    };
  }
  return {
    tone: result.shows ? 'shows' : 'hidden',
    label: result.shows ? 'Shown right now' : 'Hidden right now',
    unknown: result.unknown,
  };
}

/** The warning for names the world has no variable for, or an empty string. */
export function unknownNote(unknown: readonly string[]): string {
  if (unknown.length === 0) return '';
  const names = unknown.join(', ');
  return unknown.length === 1
    ? `There is no variable called ${names}, so it counts as false`
    : `There are no variables called ${names}, so they count as false`;
}
