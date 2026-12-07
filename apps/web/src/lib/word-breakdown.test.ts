import { describe, expect, it } from 'vitest';
import { rollUpGroups, sceneRates, type BreakdownScene } from '@atlas/shared';
import { barPercent, chaptersUsing, orderBy, sceneHref, sparklineSummary } from './word-breakdown';

const scenes: BreakdownScene[] = [
  { id: 'a', title: 'A', groupId: 'c1', words: 1000, counts: { just: 2 } },
  { id: 'b', title: 'B', groupId: 'c1', words: 1000, counts: { just: 6 } },
  { id: 'c', title: 'C', groupId: 'c2', words: 100, counts: { just: 2 } },
  { id: 'd', title: 'D', groupId: 'c3', words: 500, counts: {} },
];
const groups = [
  { id: 'c1', title: 'One' },
  { id: 'c2', title: 'Two' },
  { id: 'c3', title: 'Three' },
];

describe('word breakdown helpers', () => {
  it('links to the scene with the word to find, encoded', () => {
    expect(sceneHref('/w/aerth', 's1', 'all of a sudden')).toBe(
      '/w/aerth/manuscript/s/s1?word=all%20of%20a%20sudden',
    );
    expect(sceneHref('/w/x', 's1', "don't")).toBe("/w/x/manuscript/s/s1?word=don't");
  });

  it('sizes bars against the longest, with a sliver for anything used', () => {
    expect(barPercent(5, 10)).toBe(50);
    expect(barPercent(10, 10)).toBe(100);
    expect(barPercent(0.1, 10)).toBe(4);
    expect(barPercent(0, 10)).toBe(0);
    expect(barPercent(3, 0)).toBe(0);
    expect(barPercent(20, 10)).toBe(100);
  });

  it('orders by manuscript order or by most used, steadily', () => {
    const rates = sceneRates(scenes, 'just');
    expect(orderBy(rates, 'order').map((r) => r.id)).toEqual(['a', 'b', 'c', 'd']);
    // c and a both use it twice; c is denser (20 per 1,000) so it comes first.
    expect(orderBy(rates, 'most').map((r) => r.id)).toEqual(['b', 'c', 'a', 'd']);
    expect(rates.map((r) => r.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('lists only the chapters and scenes that use the word', () => {
    const rates = sceneRates(scenes, 'just');
    const chapters = chaptersUsing(rollUpGroups(groups, rates), rates, 'order');
    expect(chapters.map((c) => [c.id, c.count, c.used.map((s) => s.id)])).toEqual([
      ['c1', 8, ['a', 'b']],
      ['c2', 2, ['c']],
    ]);
    const most = chaptersUsing(rollUpGroups(groups, rates), rates, 'most');
    expect(most.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(most[0]!.used.map((s) => s.id)).toEqual(['b', 'a']);
    expect(chaptersUsing(rollUpGroups(groups, sceneRates(scenes, 'x')), [], 'order')).toEqual([]);
  });

  it('describes the chart in words', () => {
    expect(sparklineSummary('just', sceneRates(scenes, 'just'))).toBe(
      '"just" in 4 scenes, in order: used in 3. Most in "B", 6.',
    );
    expect(sparklineSummary('x', sceneRates(scenes, 'x'))).toBe(
      '"x" in 4 scenes, in order: used in 0.',
    );
  });
});
