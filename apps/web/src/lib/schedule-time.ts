/*
 * Times for session scheduling. The server keeps every time as a moment in UTC; these helpers
 * turn what a person types (in the browser's own time zone) into that moment, and a moment into
 * words in the browser's own zone, with the zone's name so nobody has to guess.
 */

/** The browser's time zone name, such as "Europe/Paris", or "UTC" if it will not say. */
export function zoneName(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** What a `datetime-local` field holds ("2027-03-01T18:00", in the browser's zone) as a UTC moment. */
export function localToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** A UTC moment as a `datetime-local` value in the browser's zone. */
export function isoToLocal(iso: string): string {
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** A starting suggestion: 19:00 local time, a week from `from`. */
export function suggestedStart(from: Date = new Date()): string {
  const date = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 7, 19, 0);
  return isoToLocal(date.toISOString());
}

/** "Tue 5 Jan, 18:00 CET" in the browser's zone. */
export function formatWhen(iso: string): string {
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(iso));
}

/** "3 hours", "1 h 30 min". */
export function durationLabel(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  if (rest === 0) return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  return `${hours} h ${rest} min`;
}

/** The lengths offered when proposing a time. */
export const DURATION_CHOICES = [60, 90, 120, 150, 180, 210, 240, 300, 360] as const;
