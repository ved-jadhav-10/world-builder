import { describe, expect, it } from 'vitest';
import { durationLabel, formatWhen, isoToLocal, localToIso, suggestedStart } from './schedule-time';

describe('schedule times', () => {
  it('turns what is typed in the local zone into a UTC moment', () => {
    // The same wall-clock time is read in whatever zone the test runs in.
    expect(localToIso('2027-03-01T18:00')).toBe(new Date(2027, 2, 1, 18, 0).toISOString());
    expect(localToIso('2027-03-01T18:00')!.endsWith('Z')).toBe(true);
    expect(localToIso('')).toBeNull();
    expect(localToIso('tomorrow')).toBeNull();
    expect(localToIso('2027-13-45T99:99')).toBeNull();
  });

  it('turns a UTC moment back into the same local field value', () => {
    const iso = new Date(2027, 5, 9, 7, 5).toISOString();
    expect(isoToLocal(iso)).toBe('2027-06-09T07:05');
    expect(localToIso(isoToLocal(iso))).toBe(iso);
  });

  it('suggests 19:00 a week ahead', () => {
    expect(suggestedStart(new Date(2027, 0, 1, 10, 30))).toBe('2027-01-08T19:00');
    expect(suggestedStart(new Date(2027, 0, 28, 23, 0))).toBe('2027-02-04T19:00');
  });

  it('names lengths and times', () => {
    expect(durationLabel(60)).toBe('1 hour');
    expect(durationLabel(180)).toBe('3 hours');
    expect(durationLabel(90)).toBe('1 h 30 min');
    expect(durationLabel(45)).toBe('45 min');
    expect(formatWhen('2027-03-01T18:00:00.000Z')).toMatch(/\d/);
  });
});
