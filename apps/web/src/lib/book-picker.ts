import { MAX_BOOK_ENTRIES } from '@atlas/shared';

/*
 * Choosing and ordering the entries of a book: pure list helpers, so the page stays simple and the
 * rules (no repeats, in the order given, a cap) can be tested.
 */

/** Adds entries to the end of the list, skipping any already there, up to the book's limit. */
export function addEntries(order: readonly string[], ids: readonly string[]): string[] {
  const have = new Set(order);
  const next = [...order];
  for (const id of ids) {
    if (next.length >= MAX_BOOK_ENTRIES) break;
    if (!have.has(id)) {
      have.add(id);
      next.push(id);
    }
  }
  return next;
}

export const removeEntry = (order: readonly string[], id: string): string[] =>
  order.filter((other) => other !== id);

/** Moves an entry one place up or down; at an end it stays put. */
export function moveEntry(order: readonly string[], id: string, direction: -1 | 1): string[] {
  const at = order.indexOf(id);
  const to = at + direction;
  if (at < 0 || to < 0 || to >= order.length) return [...order];
  const next = [...order];
  [next[at], next[to]] = [next[to]!, next[at]!];
  return next;
}

/** Keeps only entries that still exist (a saved choice may name one that was deleted). */
export function keepExisting(order: readonly string[], exists: ReadonlySet<string>): string[] {
  return order.filter((id) => exists.has(id));
}

/** Orders the entries by name, ignoring case. */
export function sortByName(order: readonly string[], nameOf: (id: string) => string): string[] {
  return [...order].sort((a, b) =>
    nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: 'base' }),
  );
}
