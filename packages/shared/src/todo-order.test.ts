import { describe, expect, it } from 'vitest';
import {
  TODO_KEY_LIMIT,
  compareKeys,
  evenKeys,
  isKey,
  keyBetween,
  lastKey,
  moveKey,
  sortTodos,
  type TodoPriority,
} from './todo-order';

/** Inserts keys one by one the way the server does and returns the final order. */
function insertAll(positions: ('first' | 'last' | number)[]): string[] {
  const keys: string[] = [];
  for (const where of positions) {
    const at = where === 'first' ? 0 : where === 'last' ? keys.length : where;
    const key = keyBetween(keys[at - 1] ?? null, keys[at] ?? null);
    expect(key).not.toBeNull();
    keys.splice(at, 0, key!);
  }
  return keys;
}

const sorted = (keys: string[]) => [...keys].sort(compareKeys);

describe('order keys', () => {
  it('makes a first key and keys before and after one', () => {
    const first = keyBetween(null, null)!;
    expect(isKey(first)).toBe(true);
    expect(compareKeys(keyBetween(first, null)!, first)).toBe(1);
    expect(compareKeys(keyBetween(null, first)!, first)).toBe(-1);
  });

  it('puts a key strictly between two others', () => {
    for (const [a, b] of [
      ['1', '2'],
      ['1', '11'],
      ['1V', '2'],
      ['00001V', '00002V'],
      ['Vz', 'W'],
      ['z', 'zV'],
      ['0V', '1'],
      ['1', '1V'],
    ] as const) {
      const key = keyBetween(a, b)!;
      expect(isKey(key), `${a} ${b} -> ${key}`).toBe(true);
      expect(compareKeys(a, key), `${a} < ${key}`).toBe(-1);
      expect(compareKeys(key, b), `${key} < ${b}`).toBe(-1);
    }
  });

  it('refuses keys that are equal, reversed or malformed', () => {
    expect(keyBetween('5', '5')).toBeNull();
    expect(keyBetween('6', '5')).toBeNull();
    expect(keyBetween('10', null)).toBeNull();
    expect(keyBetween('a b', null)).toBeNull();
    expect(isKey('')).toBe(false);
    expect(isKey('A0')).toBe(false);
  });

  it('keeps working when many are inserted at the same spot', () => {
    const atStart = insertAll(Array(200).fill('first'));
    expect(atStart).toEqual(sorted(atStart));
    expect(new Set(atStart).size).toBe(200);

    const atEnd = insertAll(Array(200).fill('last'));
    expect(atEnd).toEqual(sorted(atEnd));

    // Always squeezing in right after the first task is the worst case for key length.
    const squeeze = insertAll(['last', 'last', ...Array(200).fill(1)]);
    expect(squeeze).toEqual(sorted(squeeze));
    expect(new Set(squeeze).size).toBe(202);
    const longest = Math.max(...squeeze.map((k) => k.length));
    // The server renumbers past the limit, so reaching it takes a very long run in one spot.
    expect(longest).toBeGreaterThan(TODO_KEY_LIMIT);
  });

  it('makes evenly spaced keys for renumbering', () => {
    for (const n of [0, 1, 2, 10, 500]) {
      const keys = evenKeys(n);
      expect(keys).toHaveLength(n);
      expect(keys).toEqual(sorted(keys));
      expect(new Set(keys).size).toBe(n);
      expect(keys.every(isKey)).toBe(true);
    }
    // Room is left at both ends and between every pair.
    const keys = evenKeys(500);
    expect(keyBetween(null, keys[0]!)).not.toBeNull();
    expect(keyBetween(keys.at(-1)!, null)).not.toBeNull();
    expect(keyBetween(keys[0]!, keys[1]!)).not.toBeNull();
  });

  it('adds new tasks at the end', () => {
    expect(isKey(lastKey([]))).toBe(true);
    const todos = [
      { id: 'a', sortKey: 'V' },
      { id: 'b', sortKey: 'zz' },
    ];
    expect(compareKeys(lastKey(todos), 'zz')).toBe(1);
    // A task from before keys existed has an empty key; it is treated as the start.
    expect(isKey(lastKey([{ id: 'x', sortKey: '' }]))).toBe(true);
  });
});

describe('moving a task', () => {
  const list = [
    { id: 'a', sortKey: '1' },
    { id: 'b', sortKey: '2' },
    { id: 'c', sortKey: '3' },
  ];
  const apply = (id: string, move: { afterId?: string; beforeId?: string }) => {
    const key = moveKey(list, id, move);
    expect(typeof key).toBe('string');
    return list
      .map((t) => (t.id === id ? { ...t, sortKey: key as string } : t))
      .sort((x, y) => compareKeys(x.sortKey, y.sortKey))
      .map((t) => t.id);
  };

  it('puts a task after or before another', () => {
    expect(apply('a', { afterId: 'b' })).toEqual(['b', 'a', 'c']);
    expect(apply('a', { afterId: 'c' })).toEqual(['b', 'c', 'a']);
    expect(apply('c', { beforeId: 'a' })).toEqual(['c', 'a', 'b']);
    expect(apply('c', { beforeId: 'b' })).toEqual(['a', 'c', 'b']);
    expect(apply('b', { afterId: 'a' })).toEqual(['a', 'b', 'c']);
  });

  it('refuses a move that names nothing, itself, or a task that is not there', () => {
    expect(moveKey(list, 'a', {})).toBeNull();
    expect(moveKey(list, 'a', { afterId: 'a' })).toBeNull();
    expect(moveKey(list, 'a', { afterId: 'zzz' })).toBe('missing');
  });

  it('reports when the keys around the spot leave no room', () => {
    const same = [
      { id: 'a', sortKey: '' },
      { id: 'b', sortKey: '' },
      { id: 'c', sortKey: '' },
    ];
    expect(moveKey(same, 'c', { afterId: 'a' })).toBe('crowded');
  });
});

describe('sorting tasks', () => {
  const make = (
    id: string,
    sortKey: string,
    extra: Partial<{
      done: boolean;
      doneAt: string | null;
      dueOn: string | null;
      priority: TodoPriority;
    }> = {},
  ) => ({
    id,
    sortKey,
    done: false,
    doneAt: null,
    dueOn: null,
    priority: 'normal' as const,
    ...extra,
  });
  const todos = [
    make('a', '1', { dueOn: '2026-05-01', priority: 'low' }),
    make('b', '2', { dueOn: '2026-03-01', priority: 'normal' }),
    make('c', '3', { priority: 'high' }),
    make('d', '4', { dueOn: '2026-03-01', priority: 'high' }),
    make('e', '5', { done: true, doneAt: '2026-01-01T00:00:00Z', dueOn: '2020-01-01' }),
    make('f', '6', { done: true, doneAt: '2026-02-01T00:00:00Z' }),
  ];
  const ids = (sort: 'order' | 'due' | 'priority', input = todos) =>
    sortTodos(input, sort)
      .map((t) => t.id)
      .join('');

  it('sorts by the manual order, due date and priority, finished tasks last', () => {
    expect(ids('order')).toBe('abcdfe');
    expect(ids('due')).toBe('bdacfe');
    expect(ids('priority')).toBe('dcbafe');
  });

  it('does not depend on the order the tasks arrive in', () => {
    for (const sort of ['order', 'due', 'priority'] as const) {
      expect(ids(sort, [...todos].reverse())).toBe(ids(sort));
    }
  });

  it('compares dates as dates, so it is the same in every time zone', () => {
    const input = [
      make('x', '1', { dueOn: '2026-10-02' }),
      make('y', '2', { dueOn: '2026-09-30' }),
    ];
    expect(ids('due', input)).toBe('yx');
  });
});
