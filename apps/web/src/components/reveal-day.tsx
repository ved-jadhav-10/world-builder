import { Link } from 'react-router';
import { Controller, type Control, type FieldValues, type Path } from 'react-hook-form';
import { CalendarClock } from 'lucide-react';
import { DateField } from '@/components/date-field';
import { Label } from '@/components/ui/inputs';
import { useRevealStatus } from '@/lib/use-reveal-status';
import { useWorld } from '@/lib/world-context';

/** A small marker for an entry that waits for a date, at the top of the entry page. */
export function RevealDayMark({ day }: { day: number | null }) {
  const { base } = useWorld();
  const status = useRevealStatus(day);
  if (!status) return null;
  return (
    <p
      className={`mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm ${status.open ? 'text-muted-foreground' : 'text-amber-800 dark:text-amber-300'}`}
    >
      <CalendarClock className="size-4 shrink-0" />
      <span>{status.text}</span>
      {status.noToday ? (
        <Link to={`${base}/settings/calendar`} className="underline">
          Set today
        </Link>
      ) : null}
    </p>
  );
}

/** The date an entry is held back until, for the GM, with what that means right now. */
export function RevealDayField<T extends FieldValues>({
  control,
  name,
  disabled,
}: {
  control: Control<T>;
  name: Path<T>;
  disabled: boolean;
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <RevealDayInput
          value={(field.value as number | null) ?? null}
          onChange={field.onChange}
          disabled={disabled}
        />
      )}
    />
  );
}

function RevealDayInput({
  value,
  onChange,
  disabled,
}: {
  value: number | null;
  onChange: (day: number | null) => void;
  disabled: boolean;
}) {
  const status = useRevealStatus(value);
  return (
    <div className="space-y-1.5">
      <Label>Show to players from</Label>
      <DateField
        label="Show to players from"
        value={value}
        onChange={onChange}
        disabled={disabled}
      />
      <p className="text-xs text-muted-foreground">
        {status
          ? status.text
          : 'No date: shown as soon as its visibility allows. Pick a date to keep it hidden from players and readers until the world’s “today” reaches it.'}
      </p>
      <p className="text-xs text-muted-foreground">
        On the public wiki it appears once the reader’s chapter reaches that date.
      </p>
    </div>
  );
}
