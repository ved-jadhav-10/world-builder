/*
 * Manual order for to-dos. Each task carries a short text key and the list is sorted by key, so
 * moving one task only changes that task's key: a new key is made that sorts between its two new
 * neighbours. The keys are digits and letters in plain character order (not locale order), and a
 * key never ends in "0", which is what always leaves room to fit another between any two keys.
 * The server makes every key; a client only says "after this task" or "before that one".
 */
import { dayIndex } from './writing-stats';

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length;

/** Keys longer than this are a sign of many inserts in one spot; the server renumbers then. */
export const TODO_KEY_LIMIT = 24;

/** Plain character-code order, the same in every browser and in the database. */
export const compareKeys = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    // Keep the digits both keys share, then split what is left.
    let n = 0;
    while ((a[n] ?? '0') === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const low = a ? DIGITS.indexOf(a[0]!) : 0;
  const high = b !== null ? DIGITS.indexOf(b[0]!) : BASE;
  if (high - low > 1) return DIGITS[Math.round((low + high) / 2)]!;
  // The first digits sit next to each other, so go one digit deeper.
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[low]! + midpoint(a.slice(1), null);
}

/**
 * A key that sorts strictly between `before` and `after`. Pass null for "nothing before" or
 * "nothing after". Returns null when no key fits (the two keys are equal or the wrong way round),
 * which the caller fixes by renumbering.
 */
export function keyBetween(before: string | null, after: string | null): string | null {
  if (before !== null && !isKey(before)) return null;
  if (after !== null && !isKey(after)) return null;
  if (before !== null && after !== null && compareKeys(before, after) >= 0) return null;
  return midpoint(before ?? '', after);
}

/** A well-formed key: not empty, only digits and letters, not ending in the lowest digit. */
export function isKey(value: string): boolean {
  return value.length > 0 && /^[0-9A-Za-z]+$/.test(value) && !value.endsWith('0');
}

/** `count` evenly spaced keys in order, for renumbering a whole list. */
export function evenKeys(count: number): string[] {
  const out: string[] = [];
  // Two digits give 3,844 places, far more than a world can hold.
  const step = Math.floor((BASE * BASE - 1) / (count + 1)) || 1;
  for (let i = 1; i <= count; i++) {
    const n = i * step;
    out.push(`${DIGITS[Math.floor(n / BASE)]}${DIGITS[n % BASE] === '0' ? '1' : DIGITS[n % BASE]}`);
  }
  return out;
}

export interface OrderedTodo {
  id: string;
  sortKey: string;
}

export interface TodoMove {
  /** Put the task right after this one. */
  afterId?: string | null;
  /** Put the task right before this one. */
  beforeId?: string | null;
}

/**
 * The key a moved task should get, given every task in the world with its current key. It sits
 * directly next to the task named in `move`, on that task's far side from the moved one. Returns
 * null when the move names nothing usable, "missing" when a named task is not in the list, and
 * "crowded" when the keys around the spot leave no room (the caller renumbers and tries again).
 */
export function moveKey(
  todos: readonly OrderedTodo[],
  id: string,
  move: TodoMove,
): string | 'missing' | 'crowded' | null {
  const anchorId = move.afterId ?? move.beforeId ?? null;
  if (!anchorId || anchorId === id) return null;
  const others = todos
    .filter((t) => t.id !== id)
    .sort((a, b) => compareKeys(a.sortKey, b.sortKey) || compareKeys(a.id, b.id));
  const at = others.findIndex((t) => t.id === anchorId);
  if (at < 0) return 'missing';
  const [lower, upper] =
    move.afterId != null
      ? [others[at]!, others[at + 1] ?? null]
      : [others[at - 1] ?? null, others[at]!];
  const key = keyBetween(lower?.sortKey ?? null, upper?.sortKey ?? null);
  return key ?? 'crowded';
}

/** The key for a task added at the end of the list. */
export function lastKey(todos: readonly OrderedTodo[]): string {
  const top = todos.reduce<string | null>(
    (best, t) => (best === null || compareKeys(t.sortKey, best) > 0 ? t.sortKey : best),
    null,
  );
  return keyBetween(top && isKey(top) ? top : null, null) ?? evenKeys(1)[0]!;
}

// ---- Sorting ----

export const TODO_PRIORITIES = ['low', 'normal', 'high'] as const;
export type TodoPriority = (typeof TODO_PRIORITIES)[number];

export const TODO_SORTS = ['order', 'due', 'priority'] as const;
export type TodoSort = (typeof TODO_SORTS)[number];

const PRIORITY_RANK: Record<TodoPriority, number> = { high: 0, normal: 1, low: 2 };

interface SortableTodo extends OrderedTodo {
  done: boolean;
  doneAt: string | null;
  dueOn: string | null;
  priority: TodoPriority;
}

/** Earlier dates first, tasks with no date last. Compares plain dates, so no time zone enters. */
function byDue(a: SortableTodo, b: SortableTodo): number {
  if (a.dueOn === b.dueOn) return 0;
  if (a.dueOn === null) return 1;
  if (b.dueOn === null) return -1;
  return dayIndex(a.dueOn) - dayIndex(b.dueOn);
}

const byOrder = (a: SortableTodo, b: SortableTodo) =>
  compareKeys(a.sortKey, b.sortKey) || compareKeys(a.id, b.id);

/**
 * Open tasks first, in the chosen order; finished ones after, the latest finished on top. Ties
 * always fall back to the manual order, so the result never depends on the input order.
 */
export function sortTodos<T extends SortableTodo>(todos: readonly T[], sort: TodoSort): T[] {
  const open = todos.filter((t) => !t.done);
  const done = todos.filter((t) => t.done);
  open.sort((a, b) => {
    if (sort === 'due') return byDue(a, b) || byOrder(a, b);
    if (sort === 'priority') {
      return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || byDue(a, b) || byOrder(a, b);
    }
    return byOrder(a, b);
  });
  done.sort(
    (a, b) =>
      (b.doneAt ? Date.parse(b.doneAt) : 0) - (a.doneAt ? Date.parse(a.doneAt) : 0) ||
      byOrder(a, b),
  );
  return [...open, ...done];
}
