import { QueryClient, dehydrate } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { MAX_AGE_MS, MAX_QUERIES, markStale, selectToKeep } from './query-persist';

function client(entries: [readonly unknown[], unknown, number][]) {
  const qc = new QueryClient();
  for (const [key, data, at] of entries) qc.setQueryData(key, data, { updatedAt: at });
  return qc;
}

describe('what is kept of the lists on the device', () => {
  const now = 1_000_000_000_000;

  it('keeps recent successful answers, newest first', () => {
    const qc = client([
      [['a'], 1, now - 3000],
      [['b'], 2, now - 1000],
      [['c'], 3, now - 2000],
    ]);
    const kept = selectToKeep(dehydrate(qc), now);
    expect(kept.queries.map((q) => q.queryKey[0])).toEqual(['b', 'c', 'a']);
  });

  it('drops answers older than a week', () => {
    const qc = client([
      [['old'], 1, now - MAX_AGE_MS - 1],
      [['new'], 2, now - 10],
    ]);
    expect(selectToKeep(dehydrate(qc), now).queries.map((q) => q.queryKey[0])).toEqual(['new']);
  });

  it('keeps no more than the most recent few hundred', () => {
    const qc = client(
      Array.from(
        { length: MAX_QUERIES + 5 },
        (_, i) => [['q', i], i, now - 1000 + i] as [readonly unknown[], unknown, number],
      ),
    );
    const kept = selectToKeep(dehydrate(qc), now);
    expect(kept.queries).toHaveLength(MAX_QUERIES);
    expect(kept.queries[0]!.queryKey[1]).toBe(MAX_QUERIES + 4);
  });

  it('keeps no calls that were still waiting', () => {
    const qc = client([[['done'], 1, now]]);
    void qc.prefetchQuery({ queryKey: ['waiting'], queryFn: () => new Promise(() => undefined) });
    expect(selectToKeep(dehydrate(qc), now).queries.map((q) => q.queryKey[0])).toEqual(['done']);
  });

  it('marks every restored answer out of date, so it is fetched again when it can be', () => {
    const state = markStale(selectToKeep(dehydrate(client([[['a'], 1, now]])), now));
    expect(state.queries.every((q) => q.state.isInvalidated)).toBe(true);
    expect(state.mutations).toEqual([]);
  });
});
