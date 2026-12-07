import type { GroupRate, HighlightCategory, SceneRate } from '@atlas/shared';

/** The short names used for each kind of flagged word, in the legend and the breakdown. */
export const CATEGORY_LABELS: Record<HighlightCategory, string> = {
  avoid: 'Style Guide: avoid',
  watched: 'Your watch list',
  crutch: 'Crutch word',
  overused: 'Overused',
  adverb: 'Adverb',
  repeat: 'Close repeat',
};

/** Opens a scene with the marks on and the first use of the word selected. */
export const sceneHref = (base: string, sceneId: string, term: string) =>
  `${base}/manuscript/s/${sceneId}?word=${encodeURIComponent(term)}`;

/** How wide a bar is, as a percentage of the longest: a word that is used always shows a sliver. */
export function barPercent(value: number, max: number): number {
  if (value <= 0 || max <= 0) return 0;
  return Math.max(4, Math.min(100, (value / max) * 100));
}

export type BreakdownOrder = 'order' | 'most';

/** Keeps the manuscript order, or puts the most used first (then the densest, then the order). */
export function orderBy<T extends { count: number; perThousand: number }>(
  rates: readonly T[],
  order: BreakdownOrder,
): T[] {
  if (order === 'order') return [...rates];
  return rates
    .map((rate, position) => ({ rate, position }))
    .sort(
      (a, b) =>
        b.rate.count - a.rate.count ||
        b.rate.perThousand - a.rate.perThousand ||
        a.position - b.position,
    )
    .map((entry) => entry.rate);
}

export interface ChapterWithScenes extends GroupRate {
  /** Only the scenes that use the word, in the order asked for. */
  used: SceneRate[];
}

/** Chapters that use the word, each with its scenes that do, in the order asked for. */
export function chaptersUsing(
  groups: readonly GroupRate[],
  rates: readonly SceneRate[],
  order: BreakdownOrder,
): ChapterWithScenes[] {
  return orderBy(
    groups.filter((group) => group.count > 0),
    order,
  ).map((group) => ({
    ...group,
    used: orderBy(
      rates.filter((rate) => rate.groupId === group.id && rate.count > 0),
      order,
    ),
  }));
}

/** Words for a screen reader (and a tooltip) in place of the little bar chart. */
export function sparklineSummary(term: string, rates: readonly SceneRate[]): string {
  const using = rates.filter((rate) => rate.count > 0).length;
  const top = [...rates].sort((a, b) => b.count - a.count)[0];
  const busiest = top && top.count > 0 ? ` Most in "${top.title}", ${top.count}.` : '';
  return `"${term}" in ${rates.length} scenes, in order: used in ${using}.${busiest}`;
}
