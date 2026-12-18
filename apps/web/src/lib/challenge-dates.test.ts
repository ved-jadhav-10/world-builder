import { describe, expect, it } from 'vitest';
import { challengeDates, todayUtc } from './challenge-dates';

describe('challenge dates', () => {
  it('writes one date for a one-day challenge and a range otherwise', () => {
    const single = challengeDates({ startsOn: '2027-02-03', endsOn: '2027-02-03' });
    const range = challengeDates({ startsOn: '2027-02-03', endsOn: '2027-02-09' });
    expect(single).not.toContain(' to ');
    expect(single).toContain('2027');
    expect(range).toContain(' to ');
    expect(range.startsWith(single)).toBe(true);
  });

  it('gives today as a UTC date', () => {
    expect(todayUtc()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(todayUtc()).toBe(new Date().toISOString().slice(0, 10));
  });
});
