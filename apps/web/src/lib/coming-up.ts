import { useMemo } from 'react';
import {
  remindersPassed,
  upcomingReminders,
  type CalendarDef,
  type DatedMoment,
  type EntityType,
  type Reminder,
  type TimelineEntity,
} from '@atlas/shared';
import { useCalendar, useTimelineQuietly } from '@/api/timeline-queries';

/** How many in-world days ahead the badge on the Timeline link looks. */
export const COMING_UP_DAYS = 7;

/** Every start and end date on the timeline's entries, named by their type's own labels. */
export function momentsFromTimeline(
  entities: readonly TimelineEntity[],
  typeById: ReadonlyMap<string, Pick<EntityType, 'startLabel' | 'endLabel'>>,
): DatedMoment[] {
  return entities.flatMap((entity) => {
    const type = typeById.get(entity.typeId);
    const who = { id: entity.id, name: entity.name, typeId: entity.typeId };
    return [
      ...(entity.startDay !== null
        ? [{ ...who, day: entity.startDay, label: type?.startLabel ?? 'Starts' }]
        : []),
      ...(entity.endDay !== null
        ? [{ ...who, day: entity.endDay, label: type?.endLabel ?? 'Ends' }]
        : []),
    ];
  });
}

/** How many reminders fall within the next `days` days from today, today included. */
export function comingUpCount(
  calendar: CalendarDef,
  moments: readonly DatedMoment[],
  today: number | null,
  days: number = COMING_UP_DAYS,
): number {
  if (today === null) return 0;
  return upcomingReminders(calendar, moments, today, days).length;
}

/** What to tell the GM when moving today forward passed some reminders; null if it passed none. */
export function passedReminderMessage(reminders: readonly Reminder[]): string | null {
  if (reminders.length === 0) return null;
  const named = reminders
    .slice(0, 3)
    .map((r) => `${r.name} (${r.label.toLowerCase()}${r.anniversary ? ', yearly' : ''})`);
  const more = reminders.length - named.length;
  const list = more > 0 ? `${named.join(', ')} and ${more} more` : named.join(', ');
  return `${reminders.length === 1 ? '1 reminder' : `${reminders.length} reminders`} passed: ${list}`;
}

/** The message for moving today from one day to another, or null when it passed nothing. */
export function passedBetween(
  calendar: CalendarDef,
  moments: readonly DatedMoment[],
  from: number | null,
  to: number | null,
): string | null {
  if (from === null || to === null) return null;
  return passedReminderMessage(remindersPassed(calendar, moments, from, to));
}

/**
 * How many things are coming up in the next week of the world's story, for the badge on the
 * Timeline link. Asks for nothing until the world has a "today" set.
 */
export function useComingUpCount(
  worldId: string,
  typeById: ReadonlyMap<string, Pick<EntityType, 'startLabel' | 'endLabel'>>,
): number {
  const { data: calendar } = useCalendar(worldId);
  const today = calendar?.today ?? null;
  const { data: timeline } = useTimelineQuietly(worldId, today !== null);
  return useMemo(() => {
    if (!calendar || today === null || !timeline) return 0;
    return comingUpCount(
      calendar.definition,
      momentsFromTimeline(timeline.entities, typeById),
      today,
    );
  }, [calendar, today, timeline, typeById]);
}
