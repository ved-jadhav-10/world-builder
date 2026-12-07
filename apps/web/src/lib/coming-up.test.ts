import { describe, expect, it } from 'vitest';
import { dateToDay, DEFAULT_CALENDAR as cal, type TimelineEntity } from '@atlas/shared';
import {
  comingUpCount,
  momentsFromTimeline,
  passedBetween,
  passedReminderMessage,
} from './coming-up';

const day = (year: number, month: number, d: number) =>
  dateToDay(cal, { year, month: month - 1, day: d });

const types = new Map([['person', { startLabel: 'Born', endLabel: 'Died' }]]);
const entity = (
  id: string,
  startDay: number | null,
  endDay: number | null,
  typeId = 'person',
): TimelineEntity => ({ id, name: id, typeId, tagIds: [], startDay, endDay });

describe('momentsFromTimeline', () => {
  it('makes a moment for each date, named by the type', () => {
    const moments = momentsFromTimeline(
      [entity('Mira', 10, 20), entity('Keep', 5, null, 'unknown'), entity('Nobody', null, null)],
      types,
    );
    expect(moments.map((m) => [m.id, m.day, m.label])).toEqual([
      ['Mira', 10, 'Born'],
      ['Mira', 20, 'Died'],
      ['Keep', 5, 'Starts'],
    ]);
  });
});

describe('comingUpCount', () => {
  const today = day(300, 4, 10);
  const moments = momentsFromTimeline(
    [
      entity('today', today, null),
      entity('soon', day(300, 4, 16), null),
      entity('later', day(300, 4, 18), null),
      entity('anniversary', day(250, 4, 12), null),
    ],
    types,
  );

  it('counts what falls in the next days, today and yearly returns included', () => {
    expect(comingUpCount(cal, moments, today, 7)).toBe(3);
    expect(comingUpCount(cal, moments, today, 30)).toBe(4);
  });

  it('is zero when the world has no today', () => {
    expect(comingUpCount(cal, moments, null)).toBe(0);
  });
});

describe('passed reminders', () => {
  const moments = momentsFromTimeline(
    [entity('Mira', day(250, 4, 12), null), entity('Keep', null, day(300, 4, 14))],
    types,
  );

  it('says nothing when nothing was passed or time did not move forward', () => {
    expect(passedBetween(cal, moments, day(300, 4, 10), day(300, 4, 11))).toBeNull();
    expect(passedBetween(cal, moments, day(300, 4, 20), day(300, 4, 10))).toBeNull();
    expect(passedBetween(cal, moments, null, day(300, 4, 20))).toBeNull();
    expect(passedBetween(cal, moments, day(300, 4, 10), null)).toBeNull();
  });

  it('names what was passed', () => {
    expect(passedBetween(cal, moments, day(300, 4, 10), day(300, 4, 13))).toBe(
      '1 reminder passed: Mira (born, yearly)',
    );
    expect(passedBetween(cal, moments, day(300, 4, 10), day(300, 4, 15))).toBe(
      '2 reminders passed: Mira (born, yearly), Keep (died)',
    );
  });

  it('shortens a long list', () => {
    const many = Array.from({ length: 5 }, (_, i) => ({
      id: `p${i}`,
      name: `P${i}`,
      typeId: 't',
      label: 'Born',
      day: i + 1,
      inDays: 0,
      anniversary: false,
      years: 0,
    }));
    expect(passedReminderMessage(many)).toBe(
      '5 reminders passed: P0 (born), P1 (born), P2 (born) and 2 more',
    );
    expect(passedReminderMessage([])).toBeNull();
  });
});
