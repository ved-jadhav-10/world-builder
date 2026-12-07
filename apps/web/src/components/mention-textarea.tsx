import { useEffect, useId, useMemo, useRef, useState, type ComponentProps } from 'react';
import { mentionName, mentionQueryAt, type MentionPerson } from '@atlas/shared';
import { Textarea } from '@/components/ui/inputs';
import { setMentionPickerOpen } from '@/lib/mention-picker-state';
import { cn } from '@/lib/utils';

/** Up to this many people are listed at once. */
const MAX_SHOWN = 6;

function rank(people: readonly MentionPerson[], query: string): MentionPerson[] {
  const needle = query.toLowerCase();
  return people
    .filter((person) => person.name.toLowerCase().includes(needle))
    .sort((a, b) => {
      const aStarts = a.name.toLowerCase().startsWith(needle) ? 0 : 1;
      const bStarts = b.name.toLowerCase().startsWith(needle) ? 0 : 1;
      return aStarts - bStarts || a.name.localeCompare(b.name);
    })
    .slice(0, MAX_SHOWN);
}

/**
 * A text box where typing `@` opens a list of people who can be mentioned. Up and Down move
 * through it, Enter or Tab picks, Escape closes it. The box holds plain `@Name` text; the parent
 * turns the names into stored mentions when it sends (see `displayToTokens`).
 */
export function MentionTextarea({
  value,
  onChange,
  people,
  onPick,
  className,
  onKeyDown,
  ...props
}: Omit<ComponentProps<typeof Textarea>, 'value' | 'onChange'> & {
  value: string;
  onChange: (value: string) => void;
  people: readonly MentionPerson[];
  onPick?: (person: MentionPerson) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  // The `@` that Escape was pressed on, so the list stays shut for it until typing moves on.
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);

  const query = mentionQueryAt(value, caret);
  const matches = useMemo(
    () => (query && query.start !== dismissedAt ? rank(people, query.query) : []),
    [people, query, dismissedAt],
  );
  const open = matches.length > 0;
  const current = Math.min(active, Math.max(matches.length - 1, 0));

  useEffect(() => {
    setMentionPickerOpen(open);
    return () => setMentionPickerOpen(false);
  }, [open]);

  function pick(person: MentionPerson) {
    if (!query) return;
    const insert = `@${mentionName(person.name)} `;
    const next = value.slice(0, query.start) + insert + value.slice(caret);
    const at = query.start + insert.length;
    onChange(next);
    onPick?.(person);
    setActive(0);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(at, at);
      setCaret(at);
    });
  }

  return (
    <div className="relative">
      <Textarea
        ref={ref}
        {...props}
        className={className}
        value={value}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${current}` : undefined}
        onChange={(event) => {
          onChange(event.target.value);
          const at = event.target.selectionStart;
          setCaret(at);
          setActive(0);
          if (!mentionQueryAt(event.target.value, at)) setDismissedAt(null);
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onKeyDown={(event) => {
          if (open) {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              const step = event.key === 'ArrowDown' ? 1 : -1;
              setActive((current + step + matches.length) % matches.length);
              return;
            }
            if (
              (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) ||
              event.key === 'Tab'
            ) {
              event.preventDefault();
              pick(matches[current]!);
              return;
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setDismissedAt(query?.start ?? null);
              return;
            }
          }
          onKeyDown?.(event);
        }}
      />
      {open ? (
        <ul
          id={listId}
          role="listbox"
          aria-label="People to mention"
          className="absolute left-0 top-full z-20 mt-1 max-h-56 w-64 overflow-y-auto rounded-md border bg-card p-1 shadow-lg"
        >
          {matches.map((person, index) => (
            <li
              key={person.id}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === current}
              // Mouse down, not click, so the box keeps its focus and caret.
              onMouseDown={(event) => {
                event.preventDefault();
                pick(person);
              }}
              className={cn(
                'cursor-pointer truncate rounded px-2 py-1.5 text-sm',
                index === current && 'bg-accent text-accent-foreground',
              )}
            >
              {person.name}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
