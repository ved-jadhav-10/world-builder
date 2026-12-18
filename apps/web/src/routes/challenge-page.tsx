import { CalendarDays, Check, ExternalLink, EyeOff, Lock, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import {
  daysLeftLabel,
  hasRole,
  type ChallengeDetail,
  type ChallengeMyAnswer,
  type ChallengePromptView,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import {
  useChallenge,
  useDeleteChallenge,
  useIsAdmin,
  useJoinChallenge,
  useLeaveChallenge,
  useSetChallengeAnswer,
  useUpdateChallenge,
} from '@/api/challenge-queries';
import { useSearch, useWorlds } from '@/api/queries';
import { PublicHeader } from '@/components/challenge-parts';
import { challengeDates, todayUtc } from '@/lib/challenge-dates';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Input, Label, NativeSelect, Textarea } from '@/components/ui/inputs';
import { Badge, EmptyState, PageSpinner } from '@/components/ui/misc';
import { useSession } from '@/lib/auth-client';
import { useDebounced } from '@/lib/use-debounced';

/**
 * One challenge: its prompts, the answers anyone may read (the server only names entries a
 * signed-out reader of a public wiki could open), how many more are private, the people taking
 * part, and for a signed-in person their own progress and the way to join and answer.
 */
export function Component() {
  const { id } = useParams();
  const session = useSession();
  const challenge = useChallenge(id);
  const isAdmin = useIsAdmin(Boolean(session.data));
  const data = challenge.data;

  useEffect(() => {
    document.title = `${data?.title ?? 'Challenge'} · Atlas & Ink`;
    return () => {
      document.title = 'Atlas & Ink';
    };
  }, [data?.title]);

  return (
    <div className="min-h-dvh">
      <PublicHeader here="challenges" />
      <main className="mx-auto max-w-4xl px-4 pb-16 pt-8">
        {challenge.isPending ? (
          <PageSpinner />
        ) : !data ? (
          <EmptyState title="That challenge is not here">
            <p>It may have been removed.</p>
            <Button asChild variant="outline" className="mt-4">
              <Link to="/challenges">All challenges</Link>
            </Button>
          </EmptyState>
        ) : (
          <ChallengeView data={data} signedIn={Boolean(session.data)} isAdmin={isAdmin} />
        )}
      </main>
    </div>
  );
}

function ChallengeView({
  data,
  signedIn,
  isAdmin,
}: {
  data: ChallengeDetail;
  signedIn: boolean;
  isAdmin: boolean;
}) {
  const left = data.status === 'running' ? daysLeftLabel(data.endsOn, todayUtc()) : '';
  const answered = data.mine?.answers.length ?? 0;
  return (
    <>
      <p className="text-sm">
        <Link to="/challenges" className="text-muted-foreground underline underline-offset-4">
          All challenges
        </Link>
      </p>
      <div className="mt-3 flex flex-wrap items-start justify-between gap-3">
        <h1 className="font-serif text-4xl font-medium">{data.title}</h1>
        <Badge>
          {data.status === 'running'
            ? 'Running'
            : data.status === 'upcoming'
              ? 'Starts soon'
              : 'Ended'}
        </Badge>
      </div>
      <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <CalendarDays className="size-4" /> {challengeDates(data)} (UTC)
        </span>
        {left ? <span className="font-medium text-foreground">{left}</span> : null}
        <span>
          {data.participantCount} {data.participantCount === 1 ? 'person has' : 'people have'}{' '}
          joined
        </span>
      </p>
      {data.description ? (
        <p className="mt-4 max-w-2xl whitespace-pre-line">{data.description}</p>
      ) : null}

      <JoinPanel data={data} signedIn={signedIn} />

      {data.mine ? (
        <p className="mt-6 flex flex-wrap items-center gap-2 text-sm" aria-live="polite">
          <span>
            You have answered {answered} of {data.promptCount} with {data.mine.worldName}.
          </span>
          {data.mine.finished ? (
            <Badge className="bg-primary/10">
              <Check className="size-3.5" /> Finished
            </Badge>
          ) : null}
        </p>
      ) : null}

      <ol className="mt-6 space-y-4">
        {data.prompts.map((prompt, at) => (
          <PromptRow key={prompt.id} data={data} prompt={prompt} number={at + 1} />
        ))}
      </ol>

      <section className="mt-10" aria-labelledby="participants">
        <h2 id="participants" className="font-serif text-2xl font-medium">
          Taking part
        </h2>
        {data.participants.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">
            Nobody has linked a public entry yet.
          </p>
        ) : (
          <ul className="mt-3 divide-y rounded-xl border bg-card">
            {data.participants.map((person) => (
              <li key={person.worldSlug} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <Link
                  to={`/wiki/${person.worldSlug}`}
                  className="font-medium underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
                >
                  {person.worldName}
                </Link>
                <span className="text-sm text-muted-foreground">
                  {person.shownAnswers} {person.shownAnswers === 1 ? 'answer' : 'answers'} shown
                </span>
                {person.finished ? (
                  <Badge className="bg-primary/10">
                    <Check className="size-3.5" /> Finished
                  </Badge>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {data.otherParticipants > 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">
            {data.participants.length ? 'And ' : ''}
            {data.otherParticipants} {data.otherParticipants === 1 ? 'other' : 'others'} whose
            answers are private.
          </p>
        ) : null}
      </section>

      {isAdmin ? <AdminPanel data={data} /> : null}
    </>
  );
}

function JoinPanel({ data, signedIn }: { data: ChallengeDetail; signedIn: boolean }) {
  if (data.mine) return <LeaveButton data={data} />;
  if (data.status === 'upcoming') {
    return <p className="mt-6 text-sm text-muted-foreground">You can join on {data.startsOn}.</p>;
  }
  if (data.status === 'ended') return null;
  if (!signedIn) {
    return (
      <p className="mt-6 text-sm">
        <Link
          to={`/sign-in?next=${encodeURIComponent(`/challenges/${data.id}`)}`}
          className="font-medium underline decoration-primary/40 underline-offset-4"
        >
          Sign in
        </Link>{' '}
        to join with one of your worlds.
      </p>
    );
  }
  return <JoinForm data={data} />;
}

function JoinForm({ data }: { data: ChallengeDetail }) {
  const worlds = useWorlds();
  const mine = (worlds.data ?? []).filter((world) => hasRole(world.role, 'editor'));
  const [worldId, setWorldId] = useState('');
  const join = useJoinChallenge(data.id);
  const chosen = mine.find((world) => world.id === worldId) ?? mine[0];

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!chosen) return;
    try {
      await join.mutateAsync(chosen.id);
      toast.success('You joined the challenge');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  if (worlds.isPending) return null;
  if (mine.length === 0) {
    return (
      <p className="mt-6 text-sm text-muted-foreground">
        To join you need a world you own or co-GM.{' '}
        <Link to="/" className="underline underline-offset-4">
          Make one
        </Link>
        .
      </p>
    );
  }
  return (
    <form
      onSubmit={onSubmit}
      className="mt-6 flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4"
    >
      <div className="space-y-1.5">
        <Label htmlFor="join-world">Join with</Label>
        <NativeSelect
          id="join-world"
          className="min-w-52"
          value={chosen?.id ?? ''}
          onChange={(event) => setWorldId(event.target.value)}
        >
          {mine.map((world) => (
            <option key={world.id} value={world.id}>
              {world.name}
            </option>
          ))}
        </NativeSelect>
      </div>
      <Button type="submit" disabled={join.isPending}>
        Join the challenge
      </Button>
      <p className="basis-full text-xs text-muted-foreground">
        You link one entry of this world for each prompt. Only an entry that anyone can read on the
        world's public wiki is shown here; the others are only counted.
      </p>
    </form>
  );
}

function LeaveButton({ data }: { data: ChallengeDetail }) {
  const leave = useLeaveChallenge(data.id);
  return (
    <div className="mt-6">
      <ConfirmDialog
        title="Leave this challenge?"
        description="Your linked answers are removed from it. Your entries are not touched."
        confirmLabel="Leave"
        onConfirm={() =>
          leave.mutateAsync().then(
            () => toast.success('You left the challenge'),
            (error) => toast.error(errorMessage(error)),
          )
        }
        trigger={
          <Button variant="outline" size="sm">
            Leave the challenge
          </Button>
        }
      />
    </div>
  );
}

function PromptRow({
  data,
  prompt,
  number,
}: {
  data: ChallengeDetail;
  prompt: ChallengePromptView;
  number: number;
}) {
  const mine = data.mine?.answers.find((answer) => answer.promptId === prompt.id);
  return (
    <li className="rounded-xl border bg-card p-5">
      <p className="font-serif text-lg leading-snug">
        <span className="mr-2 text-muted-foreground">{number}.</span>
        {prompt.text}
      </p>

      {data.mine && data.status === 'running' ? (
        <MyAnswer data={data} promptId={prompt.id} answer={mine} />
      ) : mine && data.mine ? (
        <MyAnswerLine answer={mine} worldSlug={data.mine.worldSlug} />
      ) : null}

      {prompt.answers.length > 0 ? (
        <ul className="mt-4 space-y-1.5 text-sm" aria-label="Answers anyone can read">
          {prompt.answers.map((answer) => (
            <li key={answer.entryId} className="flex flex-wrap items-center gap-x-2">
              <Link
                to={`/wiki/${answer.worldSlug}/e/${answer.entryId}`}
                className="inline-flex items-center gap-1 font-medium underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
              >
                {answer.entryName} <ExternalLink className="size-3.5" />
              </Link>
              <span className="text-muted-foreground">
                {answer.typeName} in {answer.worldName}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {prompt.privateCount > 0 ? (
        <p className="mt-3 flex items-center gap-1.5 text-sm text-muted-foreground">
          <Lock className="size-3.5" />
          {prompt.privateCount} private {prompt.privateCount === 1 ? 'answer' : 'answers'}
        </p>
      ) : null}
      {prompt.answers.length === 0 && prompt.privateCount === 0 && !mine ? (
        <p className="mt-3 text-sm text-muted-foreground">No answers yet.</p>
      ) : null}
    </li>
  );
}

function ShownNote({ shown }: { shown: boolean }) {
  return shown ? (
    <span className="text-xs text-muted-foreground">Anyone can read this</span>
  ) : (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <EyeOff className="size-3.5" /> Not shown to others (private, held back, closed wiki or in the
      Trash)
    </span>
  );
}

function MyAnswerLine({ answer, worldSlug }: { answer: ChallengeMyAnswer; worldSlug: string }) {
  return (
    <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="text-muted-foreground">Your answer:</span>
      <Link
        to={`/w/${worldSlug}/e/${answer.entryId}`}
        className="font-medium underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
      >
        {answer.entryName}
      </Link>
      <span className="text-muted-foreground">{answer.typeName}</span>
      <ShownNote shown={answer.shown} />
    </p>
  );
}

/** A participant's own answer to a prompt, with a way to pick another entry or clear it. */
function MyAnswer({
  data,
  promptId,
  answer,
}: {
  data: ChallengeDetail;
  promptId: string;
  answer: ChallengeMyAnswer | undefined;
}) {
  const mine = data.mine!;
  const set = useSetChallengeAnswer(data.id);
  const [picking, setPicking] = useState(false);

  async function choose(entityId: string | null) {
    try {
      await set.mutateAsync({ promptId, entityId });
      setPicking(false);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <div className="mt-3 space-y-2">
      {answer ? <MyAnswerLine answer={answer} worldSlug={mine.worldSlug} /> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => setPicking((open) => !open)}>
          {answer ? 'Change the entry' : 'Link an entry'}
        </Button>
        {answer ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={set.isPending}
            onClick={() => void choose(null)}
          >
            <Trash2 /> Remove
          </Button>
        ) : null}
      </div>
      {picking ? (
        <EntrySearch
          worldId={mine.worldId}
          disabled={set.isPending}
          onPick={(id) => void choose(id)}
        />
      ) : null}
    </div>
  );
}

function EntrySearch({
  worldId,
  disabled,
  onPick,
}: {
  worldId: string;
  disabled: boolean;
  onPick: (entityId: string) => void;
}) {
  const [typed, setTyped] = useState('');
  const query = useDebounced(typed.trim(), 200);
  const results = useSearch(worldId, query, { limit: 8 });
  return (
    <div className="rounded-lg border p-3">
      <Label htmlFor={`find-${worldId}`}>Find an entry in your world</Label>
      <Input
        id={`find-${worldId}`}
        className="mt-1.5"
        value={typed}
        autoFocus
        placeholder="Start typing a name…"
        onChange={(event) => setTyped(event.target.value)}
      />
      {query ? (
        <ul className="mt-2 divide-y text-sm">
          {(results.data ?? []).map((result) => (
            <li key={result.id}>
              <button
                type="button"
                disabled={disabled}
                className="flex min-h-10 w-full items-center px-1 text-left hover:bg-muted"
                onClick={() => onPick(result.id)}
              >
                {result.name}
              </button>
            </li>
          ))}
          {results.data?.length === 0 ? (
            <li className="py-2 text-muted-foreground">No entry by that name.</li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}

/** Site administrators only: change the title, text or dates, or delete the challenge. */
function AdminPanel({ data }: { data: ChallengeDetail }) {
  const update = useUpdateChallenge(data.id);
  const remove = useDeleteChallenge(data.id);
  const navigate = useNavigate();

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await update.mutateAsync({
        title: String(form.get('title') ?? ''),
        description: String(form.get('description') ?? ''),
        startsOn: String(form.get('startsOn') ?? ''),
        endsOn: String(form.get('endsOn') ?? ''),
      });
      toast.success('Challenge saved');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <section
      className="mt-12 space-y-4 rounded-xl border border-dashed p-5"
      aria-labelledby="admin"
    >
      <h2 id="admin" className="font-serif text-xl font-medium">
        For site administrators
      </h2>
      <form
        key={data.title + data.startsOn + data.endsOn}
        onSubmit={onSubmit}
        className="space-y-3"
      >
        <div className="space-y-1.5">
          <Label htmlFor="edit-title">Title</Label>
          <Input id="edit-title" name="title" defaultValue={data.title} maxLength={120} required />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="edit-description">What it is about</Label>
          <Textarea
            id="edit-description"
            name="description"
            defaultValue={data.description}
            maxLength={2000}
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="edit-start">First day</Label>
            <Input
              id="edit-start"
              name="startsOn"
              type="date"
              defaultValue={data.startsOn}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-end">Last day</Label>
            <Input id="edit-end" name="endsOn" type="date" defaultValue={data.endsOn} required />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          The prompts cannot be changed once someone has joined.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={update.isPending}>
            Save changes
          </Button>
          <ConfirmDialog
            title="Delete this challenge?"
            description="Everyone's links to it are removed. Their entries are not touched."
            confirmLabel="Delete"
            onConfirm={() =>
              remove.mutateAsync().then(
                () => {
                  toast.success('Challenge deleted');
                  void navigate('/challenges');
                },
                (error) => toast.error(errorMessage(error)),
              )
            }
            trigger={
              <Button type="button" variant="outline">
                <Trash2 /> Delete the challenge
              </Button>
            }
          />
        </div>
      </form>
    </section>
  );
}
