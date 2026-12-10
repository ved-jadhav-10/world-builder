import { ChevronDown, ExternalLink, Swords, UserRound } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import {
  isRevealed,
  parseDice,
  type EntitySummary,
  type FieldDefinition,
  type Handout,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useEntity, useEntityList } from '@/api/queries';
import { handoutImageUrl } from '@/api/handout-queries';
import { useMyJournals } from '@/api/journal-queries';
import { useRollDice, usePlayerRoll, useRolls } from '@/api/table-queries';
import { EntityPortrait } from '@/components/entity-gallery';
import { FieldRenderer } from '@/components/field-renderer';
import { HandoutRevealButton, HandoutViewer } from '@/components/handout-parts';
import { JournalPanel } from '@/components/journal-panel';
import { RichTextView } from '@/components/rich-text-view';
import { RollResult } from '@/components/roll-panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/inputs';
import { Badge, EmptyState, Spinner } from '@/components/ui/misc';
import { isNewHandout, newestHandoutsFirst } from '@/lib/companion';
import { queryGone } from '@/lib/query-gone';
import { useMyCharacter } from '@/lib/use-my-character';
import type { CompanionFight, CompanionHandouts } from '@/lib/use-companion';
import { useOnline } from '@/lib/use-online';
import { cn, timeAgo } from '@/lib/utils';
import { useWorld } from '@/lib/world-context';

/*
 * The tabs of the "At the table" page (routes/companion-page.tsx). Each one is a plain list of big
 * touch targets, built from what the person's own audience is sent: the entry, the handouts, the
 * roll log, the shared initiative and the notes all come from the same endpoints the full app uses.
 */

/** A big, full-width row that is also a button. */
const rowButton =
  'flex min-h-14 w-full items-center gap-3 rounded-xl border bg-card px-4 py-3 text-left text-base active:bg-muted';

// ---- Character -----------------------------------------------------------------------------

const isEmptyValue = (value: unknown) =>
  value === null ||
  value === undefined ||
  value === '' ||
  value === false ||
  (Array.isArray(value) && value.length === 0);

/** Short values read as plain text; the rest (stat blocks, lists, dates) use the field's own view. */
function FieldValue({
  def,
  value,
  entity,
}: {
  def: FieldDefinition;
  value: unknown;
  entity: { id: string; name: string };
}) {
  switch (def.type) {
    case 'text':
    case 'long_text':
    case 'select':
      return <p className="whitespace-pre-wrap">{String(value)}</p>;
    case 'number':
      return <p className="tabular-nums">{String(value)}</p>;
    case 'boolean':
      return <p>Yes</p>;
    case 'multi_select':
      return (
        <div className="flex flex-wrap gap-1.5">
          {(value as string[]).map((item) => (
            <Badge key={item} className="bg-muted text-sm">
              {item}
            </Badge>
          ))}
        </div>
      );
    case 'url':
      return (
        <a
          href={String(value)}
          target="_blank"
          rel="noopener noreferrer"
          className="break-all text-primary underline"
        >
          {String(value)}
        </a>
      );
    default:
      return (
        <FieldRenderer
          id={`companion-field-${def.key}`}
          field={def}
          value={value}
          onChange={() => undefined}
          disabled
          entry={entity}
        />
      );
  }
}

function CharacterPicker({ onDone }: { onDone: () => void }) {
  const { world, typeByKey } = useWorld();
  const mine = useMyCharacter(world.id);
  const characterType = typeByKey.get('character');
  const list = useEntityList(world.id, { typeId: characterType?.id, limit: 100 });
  const [filter, setFilter] = useState('');
  const items: EntitySummary[] = useMemo(
    () => list.data?.pages.flatMap((page) => page.items) ?? [],
    [list.data],
  );
  const shown = items.filter((item) =>
    item.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );

  if (!characterType) {
    return (
      <EmptyState title="No characters in this world">
        This world has no Character type, so there is nothing to choose.
      </EmptyState>
    );
  }
  return (
    <section className="space-y-3" aria-label="Choose your character">
      <h2 className="font-serif text-2xl font-semibold">Which one is yours?</h2>
      <p className="text-sm text-muted-foreground">
        Pick your character. It is remembered on this phone only, and you can change it any time.
      </p>
      {items.length > 8 ? (
        <Input
          aria-label="Find a character"
          placeholder="Find a character"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          className="h-14 text-base"
        />
      ) : null}
      {list.isPending ? (
        <Spinner />
      ) : shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {items.length === 0
            ? 'No characters have been shared with you yet. Ask your GM.'
            : 'No character matches.'}
        </p>
      ) : (
        <ul className="space-y-2">
          {shown.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className={cn(rowButton, item.id === mine.id && 'border-primary')}
                onClick={() => {
                  mine.set(item.id);
                  onDone();
                }}
              >
                <UserRound className="size-5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{item.name}</span>
                  {item.summary ? (
                    <span className="line-clamp-1 text-sm text-muted-foreground">
                      {item.summary}
                    </span>
                  ) : null}
                </span>
                {item.id === mine.id ? <Badge>Yours</Badge> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
      {mine.id ? (
        <Button variant="outline" className="h-14 w-full text-base" onClick={onDone}>
          Keep my current character
        </Button>
      ) : null}
    </section>
  );
}

function CharacterSheet({ entityId, onChange }: { entityId: string; onChange: () => void }) {
  const { world, typeById, base } = useWorld();
  const query = useEntity(world.id, entityId);
  if (query.isPending) return <Spinner className="mx-auto mt-10 size-6" />;
  if (queryGone(query) || !query.data) {
    return (
      <EmptyState title="That character is not available">
        It was deleted, or it is no longer shared with you.
        <div className="mt-4">
          <Button className="h-14 w-full text-base" onClick={onChange}>
            Choose again
          </Button>
        </div>
      </EmptyState>
    );
  }
  const entity = query.data;
  const type = typeById.get(entity.typeId);
  const fields = (type?.fieldSchema ?? []).filter((def) => !isEmptyValue(entity.fields[def.key]));
  return (
    <article className="space-y-5" aria-label={entity.name}>
      <header className="flex items-center gap-3">
        <EntityPortrait entityId={entity.id} className="size-16" />
        <div className="min-w-0">
          <h2 className="font-serif text-3xl font-semibold leading-tight">{entity.name}</h2>
          {entity.aliases.length > 0 ? (
            <p className="text-sm text-muted-foreground">{entity.aliases.join(', ')}</p>
          ) : null}
        </div>
      </header>
      {entity.summary ? <p className="text-base leading-relaxed">{entity.summary}</p> : null}
      {fields.length > 0 ? (
        <dl className="space-y-4">
          {fields.map((def) => (
            <div key={def.key} className="space-y-1">
              <dt className="text-sm font-medium text-muted-foreground">{def.label}</dt>
              <dd className="text-base">
                <FieldValue
                  def={def}
                  value={entity.fields[def.key]}
                  entity={{ id: entity.id, name: entity.name }}
                />
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {entity.body ? <RichTextView doc={entity.body} className="text-base" /> : null}
      <div className="flex flex-col gap-2 pt-2">
        <Button asChild variant="outline" className="h-14 text-base">
          <Link to={`${base}/e/${entity.id}`}>
            <ExternalLink /> Open the full entry
          </Link>
        </Button>
        <Button variant="ghost" className="h-14 text-base" onClick={onChange}>
          This is not my character
        </Button>
      </div>
    </article>
  );
}

export function CharacterTab() {
  const { world } = useWorld();
  const mine = useMyCharacter(world.id);
  const [choosing, setChoosing] = useState(false);
  if (!mine.id || choosing) return <CharacterPicker onDone={() => setChoosing(false)} />;
  return <CharacterSheet entityId={mine.id} onChange={() => setChoosing(true)} />;
}

// ---- Handouts ------------------------------------------------------------------------------

export function HandoutsTab({ data }: { data: CompanionHandouts }) {
  const { world, canEdit, audience } = useWorld();
  const [open, setOpen] = useState<Handout | null>(null);
  const { query, opened, markOpened } = data;
  const isGm = canEdit && audience === 'gm';
  // A GM also sees the hidden ones here, to show them from a phone.
  const all = useMemo(() => newestHandoutsFirst(query.data ?? []), [query.data]);
  const list = isGm ? all : data.handouts;

  if (query.isPending) return <Spinner className="mx-auto mt-10 size-6" />;
  if (list.length === 0) {
    return (
      <EmptyState title="No handouts yet">
        {isGm
          ? 'Make a handout on the Handouts page and it shows up here.'
          : 'When your GM shows you something, it appears here.'}
      </EmptyState>
    );
  }
  return (
    <section className="space-y-3" aria-label="Handouts">
      <ul className="space-y-3">
        {list.map((handout) => {
          const fresh = isRevealed(handout.visibility) && isNewHandout(handout, opened);
          return (
            <li key={handout.id} className="overflow-hidden rounded-xl border bg-card">
              <button
                type="button"
                className="flex w-full min-h-14 items-center gap-3 p-3 text-left active:bg-muted"
                onClick={() => {
                  setOpen(handout);
                  if (isRevealed(handout.visibility)) markOpened(handout);
                }}
                aria-label={`Open ${handout.title}${fresh ? ' (new)' : ''}`}
              >
                {handout.hasImage ? (
                  <img
                    src={handoutImageUrl(world.id, handout, true)}
                    alt=""
                    loading="lazy"
                    className="size-16 shrink-0 rounded-lg border object-cover"
                  />
                ) : null}
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-base font-medium">{handout.title}</span>
                    {fresh ? (
                      <Badge className="border-primary bg-primary text-primary-foreground">
                        New
                      </Badge>
                    ) : null}
                    {isGm && !isRevealed(handout.visibility) ? <Badge>Hidden</Badge> : null}
                  </span>
                  {handout.revealedAt ? (
                    <span className="block text-sm text-muted-foreground">
                      Shared {timeAgo(handout.revealedAt)}
                    </span>
                  ) : null}
                  {!handout.hasImage && handout.body ? (
                    <span className="line-clamp-2 text-sm text-muted-foreground">
                      {handout.body}
                    </span>
                  ) : null}
                </span>
              </button>
              {isGm ? (
                <div className="border-t px-3 py-2">
                  <HandoutRevealButton handout={handout} className="h-14 w-full text-base" />
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {open ? <HandoutViewer handout={open} onClose={() => setOpen(null)} /> : null}
    </section>
  );
}

// ---- Dice ----------------------------------------------------------------------------------

const DICE = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20', 'd100'];

export function DiceTab() {
  const { world, audience, canEdit, previewing } = useWorld();
  const online = useOnline();
  const isGm = canEdit && audience === 'gm';
  const isPlayer = audience === 'player' && world.role === 'player' && !previewing;
  const canRoll = isGm || isPlayer;
  const playerRoll = usePlayerRoll(world.id);
  const gmRoll = useRollDice(world.id);
  const rolls = useRolls(world.id, 10);
  const [expression, setExpression] = useState('');
  // A player's rolls go to the table unless they ask to keep one to the GM; a GM's the other way.
  const [secret, setSecret] = useState(false);
  const [mineLast, setMineLast] = useState<string | null>(null);
  const pending = playerRoll.isPending || gmRoll.isPending;

  const throwDice = (text: string) => {
    const parsed = parseDice(text);
    if (!parsed.ok) {
      toast.error(parsed.error);
      return;
    }
    const options = {
      onSuccess: (entry: { id: string; summary: string }) => {
        setMineLast(entry.id);
        if (secret) toast(`Sent to the GM: ${entry.summary}`);
      },
      onError: (error: unknown) => toast.error(errorMessage(error)),
    };
    if (isGm) gmRoll.mutate({ expression: text, visibility: secret ? 'gm' : 'player' }, options);
    else playerRoll.mutate({ expression: text, visibility: secret ? 'gm' : 'player' }, options);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    throwDice(expression);
  };

  if (!canRoll) {
    return (
      <EmptyState title="Dice are for players and the GM">
        {previewing
          ? 'Switch back from the preview to roll.'
          : 'Your role can read the rolls the GM shares, but not roll.'}
      </EmptyState>
    );
  }
  return (
    <section className="space-y-4" aria-label="Dice">
      <div className="grid grid-cols-4 gap-2">
        {DICE.map((die) => (
          <Button
            key={die}
            variant="outline"
            className="h-14 text-lg font-semibold"
            disabled={pending || !online}
            onClick={() => throwDice(die)}
          >
            {die}
          </Button>
        ))}
      </div>
      <form onSubmit={submit} className="flex gap-2">
        <Input
          aria-label="Dice expression"
          placeholder="2d6+3, 4d6kh3…"
          value={expression}
          onChange={(event) => setExpression(event.target.value)}
          maxLength={200}
          spellCheck={false}
          autoCapitalize="none"
          className="h-14 text-base"
        />
        <Button
          type="submit"
          className="h-14 px-6 text-base"
          disabled={pending || !expression.trim() || !online}
        >
          Roll
        </Button>
      </form>
      <label className="flex min-h-14 items-center gap-3 text-base">
        <input
          type="checkbox"
          checked={secret}
          onChange={(event) => setSecret(event.target.checked)}
          className="size-5 accent-primary"
        />
        {isGm ? 'Keep this roll to myself' : 'Only the GM sees this roll'}
      </label>
      {!online ? (
        <p className="text-sm text-muted-foreground">
          You are offline. Rolling needs a connection; the rolls below are the last ones this phone
          saw.
        </p>
      ) : null}
      <div className="space-y-2">
        <h2 className="text-sm font-medium text-muted-foreground">Recent rolls</h2>
        {rolls.isPending ? (
          <Spinner />
        ) : rolls.data?.length ? (
          <ul className="space-y-2">
            {rolls.data.map((entry, index) => (
              <li
                key={entry.id}
                className={cn(
                  'rounded-xl border bg-card p-3',
                  (index === 0 || entry.id === mineLast) && 'border-primary/40',
                )}
              >
                <RollResult entry={entry} big={index === 0} />
                <p className="mt-2 text-xs text-muted-foreground">
                  {entry.rolledBy?.name ?? 'Someone'} · {timeAgo(entry.createdAt)}
                  {entry.visibility === 'gm' ? ' · only the GM' : ''}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">Nothing rolled yet.</p>
        )}
      </div>
    </section>
  );
}

// ---- Fight (initiative) -------------------------------------------------------------------

export function FightTab({ query }: { query: CompanionFight }) {
  const { base, canEdit } = useWorld();
  if (query.isPending) return <Spinner className="mx-auto mt-10 size-6" />;
  const fight = query.data;
  if (!fight) {
    return (
      <EmptyState icon={<Swords className="size-6" />} title="No fight to show">
        {canEdit ? (
          <>
            Share the initiative order from the{' '}
            <Link to={`${base}/screen`} className="text-primary underline">
              GM screen
            </Link>{' '}
            and players see it here.
          </>
        ) : (
          'When your GM starts a fight and shares the order, it appears here.'
        )}
      </EmptyState>
    );
  }
  return (
    <section className="space-y-3" aria-label="Turn order">
      <h2 className="font-serif text-2xl font-semibold">Round {fight.round}</h2>
      <ol className="space-y-2">
        {fight.combatants.map((combatant) => (
          <li
            key={combatant.id}
            aria-current={combatant.active ? 'step' : undefined}
            className={cn(
              'flex min-h-14 items-center gap-3 rounded-xl border bg-card px-4 py-3 text-base',
              combatant.active && 'border-primary bg-primary/10 ring-1 ring-primary',
            )}
          >
            <span className="w-10 shrink-0 text-center text-xl font-semibold tabular-nums">
              {combatant.initiative ?? '–'}
            </span>
            <span className="min-w-0 flex-1 truncate font-medium">{combatant.name}</span>
            {combatant.active ? (
              <Badge className="bg-primary text-primary-foreground">Up</Badge>
            ) : null}
          </li>
        ))}
      </ol>
      {fight.combatants.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nobody is in the order yet.</p>
      ) : null}
    </section>
  );
}

// ---- Notes ---------------------------------------------------------------------------------

/** The notes on the person's own character, once that entry is known to still be theirs to see. */
function CharacterNotes({ entityId }: { entityId: string }) {
  const { world } = useWorld();
  const character = useEntity(world.id, entityId);
  if (!character.data) return null;
  return (
    <div className="space-y-2">
      <h2 className="font-serif text-xl font-semibold">Notes on {character.data.name}</h2>
      <JournalPanel entityId={entityId} />
    </div>
  );
}

export function NotesTab() {
  const { world, previewing } = useWorld();
  const mine = useMyCharacter(world.id);
  const mayWrite = ['owner', 'editor', 'commenter', 'player'].includes(world.role) && !previewing;
  const notes = useMyJournals(world.id, mayWrite);
  const [openId, setOpenId] = useState<string | null>(null);

  if (!mayWrite) {
    return (
      <EmptyState title="Notes are not available">
        {previewing ? 'Switch back from the preview to see your notes.' : 'Your role has no notes.'}
      </EmptyState>
    );
  }
  const list = (notes.data ?? []).filter((note) => note.entityId !== mine.id);
  return (
    <section className="space-y-5" aria-label="My notes">
      {mine.id ? <CharacterNotes entityId={mine.id} /> : null}
      <div className="space-y-2">
        <h2 className="text-sm font-medium text-muted-foreground">Everything else I wrote</h2>
        {notes.isPending ? (
          <Spinner />
        ) : list.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Notes you write on any entry show up here. Open an entry and use “My notes”.
          </p>
        ) : (
          <ul className="space-y-2">
            {list.map((note) => (
              <li key={note.entityId} className="rounded-xl border bg-card">
                <button
                  type="button"
                  aria-expanded={openId === note.entityId}
                  onClick={() => setOpenId(openId === note.entityId ? null : note.entityId)}
                  className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-base font-medium">{note.entityName}</span>
                    <span className="line-clamp-2 whitespace-pre-wrap text-sm text-muted-foreground">
                      {note.body}
                    </span>
                  </span>
                  <ChevronDown
                    className={cn(
                      'size-5 shrink-0 transition-transform',
                      openId === note.entityId && 'rotate-180',
                    )}
                  />
                </button>
                {openId === note.entityId ? (
                  <div className="space-y-3 border-t px-4 py-3">
                    <JournalPanel entityId={note.entityId} />
                    <Link
                      to={`/w/${world.slug}/e/${note.entityId}`}
                      className="inline-flex min-h-14 items-center gap-1.5 text-primary underline"
                    >
                      <ExternalLink className="size-4" /> Open the entry
                    </Link>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
