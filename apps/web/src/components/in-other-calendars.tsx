import { CalendarDays } from 'lucide-react';
import { useMemo } from 'react';
import { formatInCalendars } from '@atlas/shared';
import { useCalendar, useExtraCalendars } from '@/api/timeline-queries';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useWorld } from '@/lib/world-context';

/**
 * A small button beside an in-world date that opens "the same day in the other calendars": the
 * world's main calendar and each further one it keeps. Every calendar counts the same day numbers,
 * so this only writes the day out again. Draws nothing when the world has just one calendar.
 */
export function InOtherCalendars({ day, label }: { day: number; label?: string }) {
  const { world } = useWorld();
  const { data: main } = useCalendar(world.id);
  const { data: extras } = useExtraCalendars(world.id);

  const rows = useMemo(() => {
    if (!main || !extras || extras.length === 0) return [];
    return formatInCalendars(
      [{ id: 'main', name: main.name, definition: main.definition }, ...extras],
      day,
      { weekday: true },
    );
  }, [main, extras, day]);

  if (rows.length === 0) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          title="See this date in the other calendars"
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <CalendarDays className="size-3.5" />
          <span className="sr-only">{label ?? 'This date'} in other calendars</span>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-80 space-y-2 p-3" aria-label="The same day in other calendars">
        <p className="text-xs font-medium text-muted-foreground">The same day in…</p>
        <dl className="space-y-1.5 text-sm">
          {rows.map((row) => (
            <div key={row.id}>
              <dt className="text-xs text-muted-foreground">{row.name}</dt>
              <dd>{row.text}</dd>
            </div>
          ))}
        </dl>
      </PopoverContent>
    </Popover>
  );
}
