import { Link2, UserRound, X } from 'lucide-react';
import { Fragment, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import {
  boardEntryLabel,
  displayToBoardBody,
  HIDDEN_ENTRY_TEXT,
  MAX_BOARD_POST_LENGTH,
  splitBoardBody,
  tokensToBoardDisplay,
  type BoardEntryLink,
  type BoardPerson,
  type BoardPickedEntry,
} from '@atlas/shared';
import { useEntity } from '@/api/queries';
import { EntityPicker } from '@/components/entity-picker';
import { MentionTextarea } from '@/components/mention-textarea';
import { Button } from '@/components/ui/button';
import { useSession } from '@/lib/auth-client';
import { useMyCharacter } from '@/lib/use-my-character';
import { cn } from '@/lib/utils';
import { useWorld } from '@/lib/world-context';

/**
 * A post's words as plain text in paragraphs. Mentions are highlighted (yours stronger) and a
 * link to an entry is a real link only if this reader can open it; otherwise it is plain words
 * that do not name the entry. Nothing here is HTML: it is drawn as text, so a post cannot carry markup.
 */
export function BoardBody({
  body,
  entries,
  className,
}: {
  body: string;
  entries: Record<string, BoardEntryLink>;
  className?: string;
}) {
  const { base } = useWorld();
  const { data: session } = useSession();
  return (
    <div className={cn('space-y-2 text-sm leading-relaxed', className)}>
      {splitBoardBody(body).map((paragraph, index) => (
        <p key={index} className="break-words">
          {paragraph.map((part, i) => {
            switch (part.type) {
              case 'text':
                return <Fragment key={i}>{part.text}</Fragment>;
              case 'break':
                return <br key={i} />;
              case 'mention':
                return (
                  <span
                    key={i}
                    className={cn(
                      'rounded bg-primary/10 px-1 font-medium text-primary',
                      part.id === session?.user.id && 'bg-primary/25',
                    )}
                  >
                    @{part.name}
                  </span>
                );
              case 'entry': {
                const entry = entries[part.id];
                return entry ? (
                  <Link
                    key={i}
                    to={`${base}/e/${part.id}`}
                    className="font-medium text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
                  >
                    {entry.name}
                  </Link>
                ) : (
                  <span key={i} className="italic text-muted-foreground">
                    {HIDDEN_ENTRY_TEXT}
                  </span>
                );
              }
            }
          })}
        </p>
      ))}
    </div>
  );
}

/** The entry a post is "as": a name with a link, and who really wrote it. */
export function PostAuthor({
  author,
  asCharacter,
  removed,
}: {
  author: BoardPerson | null;
  asCharacter: { id: string; name: string } | null;
  removed: boolean;
}) {
  const { base } = useWorld();
  if (removed) return <span className="font-medium text-muted-foreground">Post removed</span>;
  const who = author?.name ?? 'Someone';
  return asCharacter ? (
    <span className="flex flex-wrap items-baseline gap-x-1.5">
      <Link to={`${base}/e/${asCharacter.id}`} className="font-serif text-base font-semibold">
        {asCharacter.name}
      </Link>
      <span className="text-xs text-muted-foreground">played by {who}</span>
    </span>
  ) : (
    <span className="font-medium">{who}</span>
  );
}

/** "As my character": the entry this person chose on the companion page, if they can still open it. */
function MyCharacterButton({
  id,
  value,
  onChange,
  className,
}: {
  id: string;
  value: { id: string; name: string } | null;
  onChange: (next: { id: string; name: string }) => void;
  className?: string;
}) {
  const { world } = useWorld();
  const entry = useEntity(world.id, id);
  if (!entry.data) return null;
  const name = entry.data.name;
  return (
    <Button
      size="sm"
      variant={value?.id === id ? 'default' : 'outline'}
      className={className}
      aria-pressed={value?.id === id}
      onClick={() => onChange({ id, name })}
    >
      <UserRound /> {name}
    </Button>
  );
}

/** Who a post is written as: yourself, your own character, or another entry you can see. */
function PostAs({
  value,
  onChange,
  big,
}: {
  value: { id: string; name: string } | null;
  onChange: (next: { id: string; name: string } | null) => void;
  big: boolean;
}) {
  const { world } = useWorld();
  const mine = useMyCharacter(world.id);
  const size = big ? 'h-12 text-base' : undefined;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-muted-foreground">Post as</span>
      <Button
        size="sm"
        variant={value === null ? 'default' : 'outline'}
        className={size}
        aria-pressed={value === null}
        onClick={() => onChange(null)}
      >
        Myself
      </Button>
      {mine.id ? (
        <MyCharacterButton id={mine.id} value={value} onChange={onChange} className={size} />
      ) : null}
      <EntityPicker
        trigger={
          <Button
            size="sm"
            variant={value && value.id !== mine.id ? 'default' : 'outline'}
            className={size}
          >
            {value && value.id !== mine.id ? value.name : 'Another entry…'}
          </Button>
        }
        onSelect={(entity) => onChange({ id: entity.id, name: entity.name })}
      />
      {value ? (
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Post as myself"
          title="Post as myself"
          onClick={() => onChange(null)}
        >
          <X />
        </Button>
      ) : null}
    </div>
  );
}

/**
 * The box for a post. Typing @ offers the people who can read the thread; "Link an entry" adds
 * one the writer can open. The box holds `@Name` and `[[Entry]]`; the stored form is made on
 * send (see `displayToBoardBody`). Editing starts from the stored text, naming links by `names`.
 */
export function BoardComposer({
  people,
  names = {},
  initialBody = '',
  initialCharacter = null,
  placeholder,
  submitLabel,
  busy,
  big = false,
  autoFocus,
  postAs = true,
  onSubmit,
  onCancel,
}: {
  people: readonly BoardPerson[];
  /** Entry ids to names for what the writer can already see, to show links in a post being edited. */
  names?: Record<string, string>;
  initialBody?: string;
  initialCharacter?: { id: string; name: string } | null;
  placeholder: string;
  submitLabel: string;
  busy: boolean;
  big?: boolean;
  autoFocus?: boolean;
  postAs?: boolean;
  onSubmit: (body: string, asCharacterId: string | null) => void;
  onCancel?: () => void;
}) {
  const { data: session } = useSession();
  const pickable = people.filter((person) => person.id !== session?.user.id);
  const [start] = useState(() => tokensToBoardDisplay(initialBody, names));
  const [text, setText] = useState(start.text);
  const [pickedPeople, setPickedPeople] = useState<BoardPerson[]>(start.people);
  const [pickedEntries, setPickedEntries] = useState<BoardPickedEntry[]>(start.entries);
  const [character, setCharacter] = useState(initialCharacter);

  function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!text.trim()) return;
    // Names typed out in full count as mentions even if they were not picked from the list.
    const body = displayToBoardBody(text, [...pickedPeople, ...people], pickedEntries);
    onSubmit(body, character?.id ?? null);
  }

  function addEntry(entity: { id: string; name: string }) {
    const label = boardEntryLabel(entity.name);
    setPickedEntries((list) => [
      ...list.filter((e) => e.id !== entity.id),
      { id: entity.id, name: label },
    ]);
    setText((current) => `${current}${current && !/\s$/.test(current) ? ' ' : ''}[[${label}]] `);
  }

  return (
    <form onSubmit={submit} className="space-y-2">
      <MentionTextarea
        value={text}
        people={pickable}
        rows={big ? 4 : 3}
        maxLength={MAX_BOARD_POST_LENGTH}
        placeholder={placeholder}
        aria-label={placeholder}
        autoFocus={autoFocus}
        className={big ? 'text-base' : undefined}
        onChange={setText}
        onPick={(person) =>
          setPickedPeople((list) => [...list.filter((p) => p.id !== person.id), person])
        }
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) submit();
        }}
      />
      {postAs ? <PostAs value={character} onChange={setCharacter} big={big} /> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          size={big ? 'lg' : 'sm'}
          className={big ? 'h-12' : undefined}
          disabled={busy || !text.trim()}
        >
          {submitLabel}
        </Button>
        {onCancel ? (
          <Button
            type="button"
            size={big ? 'lg' : 'sm'}
            className={big ? 'h-12' : undefined}
            variant="ghost"
            onClick={onCancel}
          >
            Cancel
          </Button>
        ) : null}
        <EntityPicker
          trigger={
            <Button
              size={big ? 'lg' : 'sm'}
              className={big ? 'h-12' : undefined}
              variant="ghost"
              title="Add a link to an entry you can open"
            >
              <Link2 /> Link an entry
            </Button>
          }
          onSelect={addEntry}
        />
        {pickable.length > 0 ? (
          <span className="ml-auto text-xs text-muted-foreground">Type @ to mention someone</span>
        ) : null}
      </div>
    </form>
  );
}
