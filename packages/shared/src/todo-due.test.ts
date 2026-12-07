import { describe, expect, it } from 'vitest';
import {
  formatDueDate,
  isCalendarDate,
  isOverdue,
  isValidDueDate,
  localToday,
  todoDueState,
} from './todo-due';

describe('due dates', () => {
  it('accepts only real dates inside the allowed range', () => {
    expect(isCalendarDate('2026-03-03')).toBe(true);
    expect(isCalendarDate('2028-02-29')).toBe(true);
    for (const bad of [
      '2027-02-29',
      '2026-13-01',
      '2026-00-10',
      '2026-3-3',
      '03/03/2026',
      '',
      'x',
    ]) {
      expect(isCalendarDate(bad), bad).toBe(false);
    }
    expect(isValidDueDate('2000-01-01')).toBe(true);
    expect(isValidDueDate('2100-12-31')).toBe(true);
    expect(isValidDueDate('1999-12-31')).toBe(false);
    expect(isValidDueDate('2101-01-01')).toBe(false);
  });

  it('writes a date short, adding the year only when it is not this year', () => {
    expect(formatDueDate('2026-03-03', '2026-12-06')).toBe('Mar 3');
    expect(formatDueDate('2027-01-15', '2026-12-06')).toBe('Jan 15, 2027');
  });

  it('labels a date against today', () => {
    const today = '2026-12-06';
    expect(todoDueState(null, today)).toEqual({ kind: 'none', days: null, label: '' });
    expect(todoDueState('2026-03-03', today)).toMatchObject({
      kind: 'overdue',
      label: 'Overdue, due Mar 3',
    });
    expect(todoDueState('2026-12-05', today)).toMatchObject({ kind: 'overdue', days: -1 });
    expect(todoDueState('2026-12-06', today)).toEqual({
      kind: 'today',
      days: 0,
      label: 'Due today',
    });
    expect(todoDueState('2026-12-07', today)).toMatchObject({
      kind: 'tomorrow',
      label: 'Due tomorrow',
    });
    expect(todoDueState('2026-12-13', today)).toMatchObject({ kind: 'soon', label: 'Due Dec 13' });
    expect(todoDueState('2026-12-14', today)).toMatchObject({ kind: 'later', label: 'Due Dec 14' });
    expect(todoDueState('2027-01-02', today).label).toBe('Due Jan 2, 2027');
  });

  it('counts across month, year and leap-day edges', () => {
    expect(todoDueState('2027-01-01', '2026-12-31').kind).toBe('tomorrow');
    expect(todoDueState('2028-03-01', '2028-02-28').days).toBe(2);
    expect(todoDueState('2028-02-29', '2028-03-01').kind).toBe('overdue');
  });

  it('never calls a finished task overdue', () => {
    expect(todoDueState('2026-03-03', '2026-12-06', true)).toMatchObject({
      kind: 'done',
      label: 'Was due Mar 3',
    });
    expect(isOverdue({ dueOn: '2026-03-03', done: true }, '2026-12-06')).toBe(false);
    expect(isOverdue({ dueOn: '2026-03-03', done: false }, '2026-12-06')).toBe(true);
    expect(isOverdue({ dueOn: '2026-12-06', done: false }, '2026-12-06')).toBe(false);
    expect(isOverdue({ dueOn: null, done: false }, '2026-12-06')).toBe(false);
  });

  it('reads today from the local parts of a clock', () => {
    expect(localToday(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
    expect(localToday(new Date(2026, 11, 31, 0, 0))).toBe('2026-12-31');
  });
});
