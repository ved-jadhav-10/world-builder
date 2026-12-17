import { useCalendar } from '@/api/timeline-queries';
import { useDates } from '@/lib/use-dates';
import { useWorld } from '@/lib/world-context';

/**
 * Where a thing that waits for an in-world date stands at the table: open, still ahead, or
 * stuck because the world has no "today". Only the GM's side shows these, since players are never
 * told what is held back. `day` is the date it waits for.
 */
export function useRevealStatus(day: number | null | undefined) {
  const { world } = useWorld();
  const dates = useDates();
  const { data: calendar } = useCalendar(world.id);
  const today = calendar?.today ?? null;
  if (day === null || day === undefined) return null;
  const from = dates.date(day);
  if (today === null) {
    return {
      open: false,
      noToday: true,
      text: `Shown to players from ${from}. The world has no “today” yet, so it stays hidden.`,
    };
  }
  return today >= day
    ? { open: true, noToday: false, text: `Shown to players from ${from}. Open now.` }
    : {
        open: false,
        noToday: false,
        text: `Shown to players from ${from}. Today is ${dates.date(today)}, so it is hidden for now.`,
      };
}
