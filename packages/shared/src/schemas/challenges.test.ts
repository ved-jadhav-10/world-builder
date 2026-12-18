import { describe, expect, it } from 'vitest';
import {
  challengeCreateSchema,
  challengeStatus,
  daysLeft,
  daysLeftLabel,
  featuredInputSchema,
} from './challenges';

describe('challenge dates', () => {
  it('runs through the end date, on UTC days', () => {
    expect(challengeStatus('2027-02-10', '2027-02-12', '2027-02-09')).toBe('upcoming');
    expect(challengeStatus('2027-02-10', '2027-02-12', '2027-02-10')).toBe('running');
    expect(challengeStatus('2027-02-10', '2027-02-12', '2027-02-12')).toBe('running');
    expect(challengeStatus('2027-02-10', '2027-02-12', '2027-02-13')).toBe('ended');
  });

  it('counts the days left and words them plainly', () => {
    expect(daysLeft('2027-03-01', '2027-02-27')).toBe(2);
    expect(daysLeft('2027-03-01', '2027-03-02')).toBe(-1);
    expect(daysLeftLabel('2027-03-01', '2027-02-25')).toBe('4 days left');
    expect(daysLeftLabel('2027-03-01', '2027-02-28')).toBe('Ends tomorrow');
    expect(daysLeftLabel('2027-03-01', '2027-03-01')).toBe('Ends today');
    expect(daysLeftLabel('2027-03-01', '2027-03-02')).toBe('');
  });
});

describe('challenge input', () => {
  const ok = {
    title: 'Winter worlds',
    startsOn: '2027-01-01',
    endsOn: '2027-01-31',
    prompts: [{ builtIn: 'places-01' }, { text: 'Describe a frozen harbour in detail.' }],
  };

  it('accepts built-in and written prompts', () => {
    const parsed = challengeCreateSchema.safeParse(ok);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.description).toBe('');
  });

  it('refuses an end before the start, no prompts, and a bad date', () => {
    expect(challengeCreateSchema.safeParse({ ...ok, endsOn: '2026-12-31' }).success).toBe(false);
    expect(challengeCreateSchema.safeParse({ ...ok, prompts: [] }).success).toBe(false);
    expect(challengeCreateSchema.safeParse({ ...ok, startsOn: '1 January' }).success).toBe(false);
    expect(challengeCreateSchema.safeParse({ ...ok, title: '  ' }).success).toBe(false);
  });

  it('trims a featured note and defaults it to empty', () => {
    expect(featuredInputSchema.parse({}).note).toBe('');
    expect(featuredInputSchema.parse({ note: '  nice  ' }).note).toBe('nice');
    expect(featuredInputSchema.safeParse({ note: 'x'.repeat(201) }).success).toBe(false);
  });
});
