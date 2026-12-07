import type { RevisionComparison } from '@atlas/shared';

/** What can be picked in one comparison: numbered passages and single values. */
export interface Ticks {
  hunks: Set<number>;
  parts: Set<string>;
}

export const emptyPick = (): Ticks => ({ hunks: new Set(), parts: new Set() });
export const pickSize = (pick: Ticks) => pick.hunks.size + pick.parts.size;

function toggled<T>(set: ReadonlySet<T>, value: T): Set<T> {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

export const togglePassage = (pick: Ticks, index: number): Ticks => ({
  ...pick,
  hunks: toggled(pick.hunks, index),
});
export const togglePart = (pick: Ticks, key: string): Ticks => ({
  ...pick,
  parts: toggled(pick.parts, key),
});

export const hasPickable = (comparison: RevisionComparison) =>
  comparison.parts.length > 0 || comparison.segments.some((s) => s.kind === 'hunk');
