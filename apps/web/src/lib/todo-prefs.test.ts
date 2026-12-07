import { describe, expect, it } from 'vitest';
import { DEFAULT_TODO_PREFS, parseTodoPrefs } from './todo-prefs';

describe('to-do preferences', () => {
  it('reads saved choices', () => {
    expect(parseTodoPrefs('{"sort":"due","filter":"overdue"}')).toEqual({
      sort: 'due',
      filter: 'overdue',
    });
  });

  it('falls back to the defaults for nothing, junk or unknown values', () => {
    expect(parseTodoPrefs(null)).toEqual(DEFAULT_TODO_PREFS);
    expect(parseTodoPrefs('not json')).toEqual(DEFAULT_TODO_PREFS);
    expect(parseTodoPrefs('{"sort":"random","filter":5}')).toEqual(DEFAULT_TODO_PREFS);
    expect(parseTodoPrefs('{"sort":"priority"}')).toEqual({ sort: 'priority', filter: 'all' });
  });
});
