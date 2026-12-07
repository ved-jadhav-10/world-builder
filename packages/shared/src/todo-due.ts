/*
 * Due dates on to-dos. A due date is a plain calendar date ("YYYY-MM-DD") with no time and no time
 * zone: "Friday" means the same Friday for everyone. Whether a task is overdue depends on what
 * "today" is, which only the person looking knows, so "today" is always passed in (the browser
 * works it out from its own clock) and nothing here reads the clock or the machine's time zone.
 */
import { addDays, dayIndex } from './writing-stats';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const TODO_DUE_MIN = '2000-01-01';
export const TODO_DUE_MAX = '2100-12-31';

/** True for a real calendar date written "YYYY-MM-DD" (no 31st of February). */
export function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** A real date inside the range a to-do may use. */
export function isValidDueDate(value: string): boolean {
  return isCalendarDate(value) && value >= TODO_DUE_MIN && value <= TODO_DUE_MAX;
}

/** "Mar 3", or "Mar 3, 2027" when the year is not the current one. */
export function formatDueDate(dueOn: string, today: string): string {
  const [y, m, d] = dueOn.split('-').map(Number);
  const base = `${MONTHS[m! - 1]} ${d}`;
  return y === Number(today.slice(0, 4)) ? base : `${base}, ${y}`;
}

/** Today's date from a browser clock, in the person's own time zone. */
export function localToday(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export type TodoDueKind = 'none' | 'overdue' | 'today' | 'tomorrow' | 'soon' | 'later' | 'done';

export interface TodoDueState {
  kind: TodoDueKind;
  /** Whole days from today to the due date; negative when it has passed. Null with no date. */
  days: number | null;
  /** What to show next to the task; empty with no date. */
  label: string;
}

/**
 * How a task's due date reads on `today`. A finished task is never overdue, so its date is shown
 * quietly. Dates within a week are "soon".
 */
export function todoDueState(
  dueOn: string | null,
  today: string,
  done: boolean = false,
): TodoDueState {
  if (!dueOn) return { kind: 'none', days: null, label: '' };
  const days = dayIndex(dueOn) - dayIndex(today);
  const date = formatDueDate(dueOn, today);
  if (done) return { kind: 'done', days, label: `Was due ${date}` };
  if (days < 0) return { kind: 'overdue', days, label: `Overdue, due ${date}` };
  if (days === 0) return { kind: 'today', days, label: 'Due today' };
  if (days === 1) return { kind: 'tomorrow', days, label: 'Due tomorrow' };
  return { kind: days <= 7 ? 'soon' : 'later', days, label: `Due ${date}` };
}

/** Whether an open task is past its due date on `today`. */
export function isOverdue(todo: { dueOn: string | null; done: boolean }, today: string): boolean {
  return !todo.done && todo.dueOn !== null && todo.dueOn < today;
}

/** The date the day after `today`, used by the quick "tomorrow" button. */
export const tomorrowOf = (today: string) => addDays(today, 1);
