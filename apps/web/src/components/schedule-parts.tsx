import { CalendarClock, CalendarPlus, Copy, Plus, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import {
  formatCountdown,
  MAX_ANSWER_COMMENT_LENGTH,
  MAX_POLL_LABEL_LENGTH,
  MAX_POLL_NOTE_LENGTH,
  MAX_POLL_OPTIONS,
  POLL_ANSWER_LABELS,
  POLL_ANSWERS,
  DEFAULT_SESSION_MINUTES,
  type PollAnswerValue,
  type PollOption,
  type ScheduledSession,
  type SessionPoll,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useSessions } from '@/api/gm-queries';
import {
  icsHref,
  useAnswerPoll,
  useCreatePoll,
  useFeedState,
  useMakeFeed,
  usePollAction,
  useRevokeFeed,
  useSchedule,
  useSetReminder,
} from '@/api/schedule-queries';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Input, Label, NativeSelect, Textarea } from '@/components/ui/inputs';
import { Badge, Spinner } from '@/components/ui/misc';
import {
  DURATION_CHOICES,
  durationLabel,
  formatWhen,
  isoToLocal,
  localToIso,
  suggestedStart,
  zoneName,
} from '@/lib/schedule-time';
import { cn } from '@/lib/utils';
import { useWorld } from '@/lib/world-context';

/*
 * Session scheduling (M104). Times arrive as moments in UTC and are shown in this browser's own
 * time zone, with the zone's name. What a card shows is a session's name and time and nothing
 * more; polls and answers are only for the GMs and players (the server sends nobody else any).
 */

/** The current time, refreshed every half minute, for countdowns. */
function useNow(everyMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

function AddToCalendar({ session, big }: { session: ScheduledSession; big?: boolean }) {
  const { world } = useWorld();
  return (
    <Button
      asChild
      variant="outline"
      className={cn(big && 'min-h-14 px-5 text-base')}
      size={big ? 'default' : 'sm'}
    >
      <a href={icsHref(world.id, session.id)} download>
        <CalendarPlus /> Add to calendar
      </a>
    </Button>
  );
}

/**
 * "Next session": the name, the time in this browser's zone, a countdown and a calendar file.
 * Shown on the world home and in the companion; nothing is drawn when nothing is scheduled.
 * `big` is for the phone, where every touch target is tall.
 */
export function NextSessionCard({
  big = false,
  pollHint = true,
}: {
  big?: boolean;
  /** Say when a poll is waiting for this person's answer; the Sessions page shows the poll itself. */
  pollHint?: boolean;
}) {
  const { world, base } = useWorld();
  const { data } = useSchedule(world.id);
  const now = useNow();
  const next = data?.next;
  const openPolls = data?.polls.filter((poll) => poll.status === 'open') ?? [];
  const mustAnswer =
    pollHint &&
    data?.canAnswer &&
    openPolls.some(
      (poll) => !poll.options.some((o) => o.answers.some((a) => a.userId === data.me.userId)),
    );
  if (!next && !mustAnswer) return null;
  return (
    <section
      aria-label="Next session"
      className={cn('space-y-3 rounded-xl border bg-card', big ? 'p-4' : 'p-5')}
    >
      {next ? (
        <>
          <div className="flex items-start gap-3">
            <CalendarClock className="mt-1 size-5 shrink-0 text-primary" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-muted-foreground">Next session</p>
              <p
                className={cn(
                  'font-serif font-semibold leading-snug [overflow-wrap:anywhere]',
                  big ? 'text-xl' : 'text-2xl',
                )}
              >
                {next.label}
              </p>
              <p className="mt-0.5 text-sm">{formatWhen(next.startsAt)}</p>
              <p className="text-sm font-medium text-primary">
                {formatCountdown(next.startsAt, next.endsAt, now)}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <AddToCalendar session={next} big={big} />
            <Button
              asChild
              variant="ghost"
              className={cn(big && 'min-h-14 px-5 text-base')}
              size={big ? 'default' : 'sm'}
            >
              <Link to={`${base}/sessions`}>All sessions</Link>
            </Button>
          </div>
        </>
      ) : null}
      {mustAnswer ? (
        <p className={cn('text-sm', next && 'border-t pt-3')}>
          A poll is waiting for your answer.{' '}
          <Link
            to={`${base}/sessions`}
            className={cn(
              'font-medium text-primary underline',
              big && 'inline-flex min-h-14 items-center',
            )}
          >
            Say when you can play
          </Link>
        </p>
      ) : null}
    </section>
  );
}

// ---- Proposing -----------------------------------------------------------------------------------

interface Row {
  key: number;
  when: string;
  minutes: number;
}

function ProposeForm({ onDone }: { onDone: () => void }) {
  const { world, typeByKey } = useWorld();
  const create = useCreatePoll(world.id);
  const sessions = useSessions(world.id);
  const [label, setLabel] = useState('');
  const [note, setNote] = useState('');
  const [entry, setEntry] = useState('');
  const [rows, setRows] = useState<Row[]>([
    { key: 1, when: suggestedStart(), minutes: DEFAULT_SESSION_MINUTES },
  ]);
  const planned = (sessions.data ?? []).filter((session) => session.status !== 'Played');
  const hasType = Boolean(typeByKey.get('session'));

  const update = (key: number, change: Partial<Row>) =>
    setRows((list) => list.map((row) => (row.key === key ? { ...row, ...change } : row)));

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const options = rows.map((row) => ({ startsAt: localToIso(row.when), minutes: row.minutes }));
    if (options.some((option) => option.startsAt === null)) {
      toast.error('Pick a date and time for every row');
      return;
    }
    try {
      await create.mutateAsync({
        label,
        note,
        ...(entry === 'new' ? { newEntry: true } : entry ? { entityId: entry } : {}),
        options: options.map((option) => ({
          startsAt: option.startsAt!,
          durationMinutes: option.minutes,
        })),
      });
      toast.success('Poll started. Players can answer now.');
      onDone();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4 rounded-xl border bg-card p-4">
      <h3 className="font-semibold">Propose times</h3>
      <div className="space-y-1.5">
        <Label htmlFor="poll-label">Name players will see</Label>
        <Input
          id="poll-label"
          required
          maxLength={MAX_POLL_LABEL_LENGTH}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="Session 5"
        />
        <p className="text-xs text-muted-foreground">
          This is the only name that goes on cards, calendars and Discord. The session entry itself
          is never shown, so a secret title stays secret.
        </p>
      </div>
      {hasType ? (
        <div className="space-y-1.5">
          <Label htmlFor="poll-entry">Session entry (optional)</Label>
          <NativeSelect
            id="poll-entry"
            value={entry}
            onChange={(e) => {
              setEntry(e.target.value);
              const chosen = planned.find((session) => session.id === e.target.value);
              if (chosen && !label && chosen.number !== null) setLabel(`Session ${chosen.number}`);
            }}
          >
            <option value="">None</option>
            <option value="new">Start a new session entry</option>
            {planned.map((session) => (
              <option key={session.id} value={session.id}>
                {session.number !== null ? `${session.number}. ` : ''}
                {session.name}
              </option>
            ))}
          </NativeSelect>
        </div>
      ) : null}
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">
          Times <span className="font-normal text-muted-foreground">(in {zoneName()})</span>
        </legend>
        {rows.map((row, index) => (
          <div key={row.key} className="flex flex-wrap items-center gap-2">
            <Input
              type="datetime-local"
              aria-label={`Time ${index + 1}`}
              required
              className="h-11 w-auto min-w-0 flex-1 sm:h-9"
              value={row.when}
              onChange={(e) => update(row.key, { when: e.target.value })}
            />
            <NativeSelect
              aria-label={`Length of time ${index + 1}`}
              className="h-11 w-auto sm:h-9"
              value={row.minutes}
              onChange={(e) => update(row.key, { minutes: Number(e.target.value) })}
            >
              {DURATION_CHOICES.map((minutes) => (
                <option key={minutes} value={minutes}>
                  {durationLabel(minutes)}
                </option>
              ))}
            </NativeSelect>
            {rows.length > 1 ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Remove time ${index + 1}`}
                onClick={() => setRows((list) => list.filter((r) => r.key !== row.key))}
              >
                <X />
              </Button>
            ) : null}
          </div>
        ))}
        {rows.length < MAX_POLL_OPTIONS ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              setRows((list) => {
                const last = list.at(-1)!;
                const nextDay = new Date(last.when);
                nextDay.setDate(nextDay.getDate() + 1);
                return [
                  ...list,
                  {
                    key: Math.max(...list.map((r) => r.key)) + 1,
                    when: Number.isNaN(nextDay.getTime())
                      ? last.when
                      : isoToLocal(nextDay.toISOString()),
                    minutes: last.minutes,
                  },
                ];
              })
            }
          >
            <Plus /> Add a time
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">Up to {MAX_POLL_OPTIONS} times.</p>
        )}
      </fieldset>
      <div className="space-y-1.5">
        <Label htmlFor="poll-note">A note for your players (optional)</Label>
        <Textarea
          id="poll-note"
          maxLength={MAX_POLL_NOTE_LENGTH}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Bring your character sheets."
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={create.isPending}>
          {create.isPending ? <Spinner /> : null} Start the poll
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// ---- Answering ------------------------------------------------------------------------------------

const ANSWER_STYLE: Record<PollAnswerValue, string> = {
  yes: 'border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-600/90',
  maybe: 'border-amber-500 bg-amber-500 text-white hover:bg-amber-500/90',
  no: 'border-rose-600 bg-rose-600 text-white hover:bg-rose-600/90',
};

const ANSWER_TEXT: Record<PollAnswerValue, string> = {
  yes: 'text-emerald-700',
  maybe: 'text-amber-700',
  no: 'text-rose-700',
};

interface Draft {
  answer: PollAnswerValue | null;
  comment: string;
}

function OptionRow({
  poll,
  option,
  mine,
  draft,
  onDraft,
  canAnswer,
  canManage,
  chosen,
  onPick,
  picking,
}: {
  poll: SessionPoll;
  option: PollOption;
  mine: Draft;
  draft: Draft | undefined;
  onDraft: (draft: Draft) => void;
  canAnswer: boolean;
  canManage: boolean;
  chosen: boolean;
  onPick: () => void;
  picking: boolean;
}) {
  const current = draft ?? mine;
  const open = poll.status === 'open';
  return (
    <li className={cn('space-y-2 rounded-lg border p-3', chosen && 'border-primary bg-primary/5')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-medium">{formatWhen(option.startsAt)}</p>
          <p className="text-xs text-muted-foreground">
            for {durationLabel(option.durationMinutes)}
          </p>
        </div>
        <p className="text-sm tabular-nums" aria-label="Answers so far">
          <span className={ANSWER_TEXT.yes}>{option.counts.yes} yes</span>
          {' · '}
          <span className={ANSWER_TEXT.maybe}>{option.counts.maybe} maybe</span>
          {' · '}
          <span className={ANSWER_TEXT.no}>{option.counts.no} no</span>
        </p>
      </div>
      {open && canAnswer ? (
        <div className="space-y-2">
          <div role="group" aria-label="Your answer" className="grid grid-cols-3 gap-2">
            {POLL_ANSWERS.map((value) => (
              <Button
                key={value}
                variant="outline"
                aria-pressed={current.answer === value}
                className={cn(
                  'h-12 text-base sm:h-9 sm:text-sm',
                  current.answer === value && ANSWER_STYLE[value],
                )}
                onClick={() =>
                  onDraft({ ...current, answer: current.answer === value ? null : value })
                }
              >
                {POLL_ANSWER_LABELS[value]}
              </Button>
            ))}
          </div>
          {current.answer ? (
            <Input
              aria-label="A short comment"
              maxLength={MAX_ANSWER_COMMENT_LENGTH}
              placeholder="A short comment (optional)"
              className="h-11 sm:h-9"
              value={current.comment}
              onChange={(e) => onDraft({ ...current, comment: e.target.value })}
            />
          ) : null}
        </div>
      ) : null}
      {option.answers.length > 0 ? (
        <ul className="space-y-0.5 text-sm [overflow-wrap:anywhere]">
          {option.answers.map((answer) => (
            <li key={answer.userId}>
              <span className={cn('font-medium', ANSWER_TEXT[answer.answer])}>
                {POLL_ANSWER_LABELS[answer.answer]}
              </span>{' '}
              {answer.name}
              {answer.comment ? (
                <span className="text-muted-foreground">: {answer.comment}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {canManage && poll.status !== 'cancelled' && !chosen ? (
        <Button size="sm" variant="outline" disabled={picking} onClick={onPick}>
          {poll.status === 'scheduled' ? 'Move the session here' : 'Pick this time'}
        </Button>
      ) : null}
      {chosen ? <Badge className="text-primary">The session is at this time</Badge> : null}
    </li>
  );
}

const STATUS_TEXT: Record<SessionPoll['status'], string> = {
  open: 'Open for answers',
  closed: 'Closed',
  scheduled: 'Scheduled',
  cancelled: 'Cancelled',
};

function PollCard({ poll }: { poll: SessionPoll }) {
  const { world, base } = useWorld();
  const { data } = useSchedule(world.id);
  const answer = useAnswerPoll(world.id);
  const action = usePollAction(world.id);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const canAnswer = data?.canAnswer ?? false;
  const canManage = data?.canManage ?? false;
  const me = data?.me.userId;

  const mineFor = (option: PollOption): Draft => {
    const found = option.answers.find((a) => a.userId === me);
    return { answer: found?.answer ?? null, comment: found?.comment ?? '' };
  };
  const changed = poll.options.filter((option) => {
    const draft = drafts[option.id];
    if (!draft) return false;
    const mine = mineFor(option);
    return (
      draft.answer !== mine.answer || (draft.answer !== null && draft.comment !== mine.comment)
    );
  });

  async function save() {
    try {
      await answer.mutateAsync({
        id: poll.id,
        answers: changed.map((option) => ({
          optionId: option.id,
          answer: drafts[option.id]!.answer,
          comment: drafts[option.id]!.comment,
        })),
      });
      setDrafts({});
      toast.success('Your answers are saved');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function run(what: 'close' | 'reopen' | 'cancel' | 'confirm', optionId?: string) {
    try {
      await action.mutateAsync({ id: poll.id, action: what, optionId });
      if (what === 'confirm') toast.success('The session is scheduled');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  const scheduled: ScheduledSession | null =
    poll.status === 'scheduled' && poll.startsAt && poll.endsAt
      ? { id: poll.id, label: poll.label, startsAt: poll.startsAt, endsAt: poll.endsAt }
      : null;

  return (
    <li className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1 font-serif text-lg font-semibold leading-snug [overflow-wrap:anywhere]">
          {poll.label}
        </h3>
        <Badge
          className={cn(poll.status === 'scheduled' ? 'text-primary' : 'text-muted-foreground')}
        >
          {STATUS_TEXT[poll.status]}
        </Badge>
      </div>
      {poll.note ? <p className="text-sm [overflow-wrap:anywhere]">{poll.note}</p> : null}
      {poll.entityId && canManage ? (
        <p className="text-xs text-muted-foreground">
          <Link to={`${base}/e/${poll.entityId}`} className="underline">
            Open the session entry
          </Link>{' '}
          (only GMs see this link)
        </p>
      ) : null}
      <ul className="space-y-2">
        {poll.options.map((option) => (
          <OptionRow
            key={option.id}
            poll={poll}
            option={option}
            mine={mineFor(option)}
            draft={drafts[option.id]}
            onDraft={(next) => setDrafts((all) => ({ ...all, [option.id]: next }))}
            canAnswer={canAnswer}
            canManage={canManage}
            chosen={poll.chosenOptionId === option.id && poll.status === 'scheduled'}
            onPick={() => void run('confirm', option.id)}
            picking={action.isPending}
          />
        ))}
      </ul>
      {poll.status === 'open' && poll.waitingFor.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          Still to answer: {poll.waitingFor.join(', ')}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {poll.status === 'open' && canAnswer ? (
          <Button
            className="h-12 px-6 text-base sm:h-9 sm:text-sm"
            disabled={changed.length === 0 || answer.isPending}
            onClick={() => void save()}
          >
            {answer.isPending ? <Spinner /> : null} Save my answers
          </Button>
        ) : null}
        {scheduled ? <AddToCalendar session={scheduled} /> : null}
        {canManage && poll.status === 'open' ? (
          <Button variant="outline" size="sm" onClick={() => void run('close')}>
            Close the poll
          </Button>
        ) : null}
        {canManage && poll.status === 'closed' ? (
          <Button variant="outline" size="sm" onClick={() => void run('reopen')}>
            Open it again
          </Button>
        ) : null}
        {canManage && poll.status !== 'cancelled' ? (
          <ConfirmDialog
            title={poll.status === 'scheduled' ? 'Cancel this session?' : 'Cancel this poll?'}
            description="Players will see it is cancelled and it leaves their calendar feeds. This cannot be undone."
            confirmLabel="Cancel it"
            onConfirm={() => run('cancel')}
            trigger={
              <Button variant="ghost" size="sm" className="text-destructive">
                {poll.status === 'scheduled' ? 'Cancel the session' : 'Cancel the poll'}
              </Button>
            }
          />
        ) : null}
      </div>
    </li>
  );
}

// ---- Reminders and the calendar feed ---------------------------------------------------------------

function CalendarCard() {
  const { world, previewing } = useWorld();
  const { data } = useSchedule(world.id);
  const reminder = useSetReminder(world.id);
  const feed = useFeedState();
  const make = useMakeFeed();
  const revoke = useRevokeFeed();
  const [fresh, setFresh] = useState<string | null>(null);

  async function makeLink() {
    try {
      const made = await make.mutateAsync();
      setFresh(made.url);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <section className="space-y-4 rounded-xl border bg-card p-4">
      <h2 className="font-semibold">Calendar and reminders</h2>
      <label className="flex min-h-11 items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-0.5 size-5 accent-primary"
          checked={data?.me.emailReminder ?? false}
          disabled={previewing || !data}
          onChange={(e) =>
            reminder.mutate(
              { email: e.target.checked, timeZone: zoneName() },
              { onError: (error) => toast.error(errorMessage(error)) },
            )
          }
        />
        <span>
          Email me about 24 hours before a scheduled session in this world.
          <span className="block text-xs text-muted-foreground">
            The email names the session and its time in {zoneName()}, nothing else.
          </span>
        </span>
      </label>
      <div className="space-y-2 border-t pt-4">
        <p className="text-sm font-medium">Your calendar link</p>
        <p className="text-xs text-muted-foreground">
          One private link for the scheduled sessions of every world you are in. Paste it into
          Google Calendar, Apple Calendar or Outlook as a calendar to follow. Anyone with the link
          can see those session names and times, so keep it to yourself.
        </p>
        {fresh ? (
          <div className="space-y-2 rounded-lg border border-dashed p-3">
            <p className="text-xs text-muted-foreground">
              Copy it now. It is shown only once; if you lose it, make a new one.
            </p>
            <div className="flex gap-2">
              <Input
                readOnly
                value={fresh}
                aria-label="Your calendar link"
                onFocus={(e) => e.target.select()}
              />
              <Button
                variant="outline"
                size="icon"
                aria-label="Copy the link"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(fresh)
                    .then(() => toast.success('Copied'))
                    .catch(() => toast.error('Could not copy. Select the link and copy it.'))
                }
              >
                <Copy />
              </Button>
            </div>
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {feed.data?.active ? (
            <>
              <ConfirmDialog
                title="Make a new calendar link?"
                description="The old link stops working. Calendars that use it must be given the new one."
                confirmLabel="Make a new link"
                destructive={false}
                onConfirm={makeLink}
                trigger={<Button variant="outline">Make a new link</Button>}
              />
              <ConfirmDialog
                title="Turn the calendar link off?"
                description="The link stops working for every calendar that uses it."
                confirmLabel="Turn it off"
                onConfirm={async () => {
                  try {
                    await revoke.mutateAsync();
                    setFresh(null);
                  } catch (error) {
                    toast.error(errorMessage(error));
                  }
                }}
                trigger={<Button variant="ghost">Turn it off</Button>}
              />
            </>
          ) : (
            <Button
              variant="outline"
              disabled={make.isPending || feed.isPending}
              onClick={() => void makeLink()}
            >
              Make my calendar link
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}

// ---- The panel on the Sessions page --------------------------------------------------------------

/** Scheduling on the Sessions page: the next session, polls to answer or run, and the calendar link. */
export function SchedulePanel() {
  const { world } = useWorld();
  const { data, isPending } = useSchedule(world.id);
  const [proposing, setProposing] = useState(false);
  if (isPending || !data) return <Spinner />;
  const canSeePolls = data.canAnswer || data.canManage || data.polls.length > 0;
  const others = data.upcoming.slice(1);
  return (
    <section className="max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-serif text-2xl font-semibold">Schedule</h2>
        {data.canManage && !proposing ? (
          <Button onClick={() => setProposing(true)}>
            <Plus /> Propose times
          </Button>
        ) : null}
      </div>
      {proposing ? <ProposeForm onDone={() => setProposing(false)} /> : null}
      <NextSessionCard pollHint={false} />
      {canSeePolls ? (
        data.polls.length > 0 ? (
          <ul className="space-y-3">
            {data.polls.map((poll) => (
              <PollCard key={poll.id} poll={poll} />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">
            {data.canManage
              ? 'No polls yet. Propose a few times and let your players say what suits them.'
              : 'Nothing is being scheduled right now.'}
          </p>
        )
      ) : others.length > 0 ? (
        <ul className="space-y-1 text-sm">
          {others.map((session) => (
            <li key={session.id} className="[overflow-wrap:anywhere]">
              {session.label}: {formatWhen(session.startsAt)}
            </li>
          ))}
        </ul>
      ) : null}
      <CalendarCard />
    </section>
  );
}
