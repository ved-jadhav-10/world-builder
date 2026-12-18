import { Plus, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import {
  MAX_CHALLENGE_PROMPTS,
  MAX_PROMPT_LENGTH,
  PROMPT_TOPICS,
  PROMPT_TOPIC_LABELS,
  WRITING_PROMPTS,
  type ChallengeCreateInput,
  type ChallengeSummary,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useChallenges, useCreateChallenge, useIsAdmin, usePrompts } from '@/api/challenge-queries';
import { ChallengeCard, PublicHeader } from '@/components/challenge-parts';
import { todayUtc } from '@/lib/challenge-dates';
import { Button } from '@/components/ui/button';
import { Input, Label, NativeSelect, Textarea } from '@/components/ui/inputs';
import { EmptyState, PageSpinner } from '@/components/ui/misc';
import { useSession } from '@/lib/auth-client';

/** Writing challenges: what is running, what is coming and what has ended. Open to everyone. */
export function Component() {
  const session = useSession();
  const challenges = useChallenges();
  const isAdmin = useIsAdmin(Boolean(session.data));
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    document.title = 'Writing challenges · Atlas & Ink';
    return () => {
      document.title = 'Atlas & Ink';
    };
  }, []);

  const items = challenges.data?.items ?? [];
  const group = (status: ChallengeSummary['status']) =>
    items.filter((item) => item.status === status);

  return (
    <div className="min-h-dvh">
      <PublicHeader here="challenges" />
      <main className="mx-auto max-w-5xl px-4 pb-16 pt-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-serif text-5xl font-medium">Writing challenges</h1>
            <p className="mt-2 max-w-xl text-muted-foreground">
              Join with one of your worlds and answer each prompt with an entry. Only entries that
              anyone can read on a public wiki are shown here.
            </p>
          </div>
          {isAdmin && !creating ? (
            <Button onClick={() => setCreating(true)}>
              <Plus /> New challenge
            </Button>
          ) : null}
        </div>

        {isAdmin && creating ? <NewChallengeForm onDone={() => setCreating(false)} /> : null}

        <div className="mt-8 space-y-10">
          {challenges.isPending ? (
            <PageSpinner />
          ) : challenges.isError ? (
            <p className="text-muted-foreground">The list could not be loaded. Try again soon.</p>
          ) : items.length === 0 ? (
            <EmptyState title="No challenges yet">
              <p>When the site sets one up, it will be here.</p>
            </EmptyState>
          ) : (
            (
              [
                ['running', 'Running now'],
                ['upcoming', 'Starting soon'],
                ['ended', 'Ended'],
              ] as const
            ).map(([status, title]) =>
              group(status).length ? (
                <section key={status} aria-labelledby={`group-${status}`}>
                  <h2 id={`group-${status}`} className="font-serif text-2xl font-medium">
                    {title}
                  </h2>
                  <ul className="mt-4 grid gap-4 sm:grid-cols-2">
                    {group(status).map((challenge) => (
                      <li key={challenge.id}>
                        <ChallengeCard challenge={challenge} />
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null,
            )
          )}
        </div>
      </main>
    </div>
  );
}

/** Site administrators only: a title, dates and a list of prompts, chosen or written. */
function NewChallengeForm({ onDone }: { onDone: () => void }) {
  const create = useCreateChallenge();
  const saved = usePrompts().data?.custom ?? [];
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [startsOn, setStartsOn] = useState(todayUtc());
  const [endsOn, setEndsOn] = useState(todayUtc());
  const [chosen, setChosen] = useState<
    { key: string; input: ChallengeCreateInput['prompts'][number]; text: string }[]
  >([]);
  const [own, setOwn] = useState('');

  const add = (item: (typeof chosen)[number]) => {
    if (chosen.length >= MAX_CHALLENGE_PROMPTS) {
      toast.error(`A challenge can have up to ${MAX_CHALLENGE_PROMPTS} prompts`);
      return;
    }
    setChosen((current) => [...current, item]);
  };

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    try {
      const made = await create.mutateAsync({
        title,
        description,
        startsOn,
        endsOn,
        prompts: chosen.map((item) => item.input),
      });
      toast.success('Challenge created');
      onDone();
      void navigate(`/challenges/${made.id}`);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <form onSubmit={onSubmit} className="mt-6 space-y-4 rounded-xl border bg-card p-5">
      <h2 className="font-serif text-2xl font-medium">New challenge</h2>
      <p className="text-sm text-muted-foreground">
        Only site administrators see this. Dates are in UTC, and a challenge runs through its end
        date.
      </p>
      <div className="space-y-1.5">
        <Label htmlFor="challenge-title">Title</Label>
        <Input
          id="challenge-title"
          value={title}
          maxLength={120}
          required
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="challenge-description">What it is about</Label>
        <Textarea
          id="challenge-description"
          value={description}
          maxLength={2000}
          onChange={(event) => setDescription(event.target.value)}
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="challenge-start">First day</Label>
          <Input
            id="challenge-start"
            type="date"
            value={startsOn}
            required
            onChange={(event) => setStartsOn(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="challenge-end">Last day</Label>
          <Input
            id="challenge-end"
            type="date"
            value={endsOn}
            min={startsOn}
            required
            onChange={(event) => setEndsOn(event.target.value)}
          />
        </div>
      </div>

      <fieldset className="space-y-3">
        <legend className="text-[13px] font-medium text-muted-foreground">
          Prompts ({chosen.length} of {MAX_CHALLENGE_PROMPTS})
        </legend>
        {chosen.length ? (
          <ol className="list-decimal space-y-1.5 pl-5 text-sm">
            {chosen.map((item, at) => (
              <li key={item.key}>
                <span className="flex items-start gap-2">
                  <span className="flex-1">{item.text}</span>
                  <button
                    type="button"
                    aria-label={`Remove prompt ${at + 1}`}
                    className="rounded p-1 text-muted-foreground hover:bg-muted"
                    onClick={() => setChosen((current) => current.filter((x) => x !== item))}
                  >
                    <X className="size-4" />
                  </button>
                </span>
              </li>
            ))}
          </ol>
        ) : null}
        <div className="space-y-1.5">
          <Label htmlFor="challenge-pick">Pick from the list</Label>
          <NativeSelect
            id="challenge-pick"
            value=""
            onChange={(event) => {
              const id = event.target.value;
              const prompt = [...WRITING_PROMPTS, ...saved].find((item) => item.id === id);
              if (prompt)
                add({
                  key: `${prompt.id}-${chosen.length}`,
                  input: { builtIn: prompt.id },
                  text: prompt.text,
                });
            }}
          >
            <option value="">Choose a prompt to add…</option>
            {PROMPT_TOPICS.map((topic) => (
              <optgroup key={topic} label={PROMPT_TOPIC_LABELS[topic]}>
                {[...WRITING_PROMPTS, ...saved]
                  .filter((prompt) => prompt.topic === topic)
                  .map((prompt) => (
                    <option key={prompt.id} value={prompt.id}>
                      {prompt.text.length > 90 ? `${prompt.text.slice(0, 89)}…` : prompt.text}
                    </option>
                  ))}
              </optgroup>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="challenge-own">Or write one</Label>
          <div className="flex flex-wrap gap-2">
            <Input
              id="challenge-own"
              className="min-w-60 flex-1"
              value={own}
              maxLength={MAX_PROMPT_LENGTH}
              onChange={(event) => setOwn(event.target.value)}
            />
            <Button
              type="button"
              variant="outline"
              disabled={own.trim().length < 8}
              onClick={() => {
                add({
                  key: `own-${chosen.length}-${own}`,
                  input: { text: own.trim() },
                  text: own.trim(),
                });
                setOwn('');
              }}
            >
              Add
            </Button>
          </div>
        </div>
      </fieldset>

      <div className="flex gap-2">
        <Button type="submit" disabled={create.isPending || !title.trim() || chosen.length === 0}>
          Create challenge
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
