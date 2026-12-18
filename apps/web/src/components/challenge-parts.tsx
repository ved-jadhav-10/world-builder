import { CalendarDays, Lightbulb, PenLine } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import {
  daysLeftLabel,
  hasRole,
  promptReferenceLine,
  PROMPT_TOPIC_LABELS,
  type ChallengeSummary,
  type WritingPrompt,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useCreateEntity, useEntityTypes, useWorlds } from '@/api/queries';
import { usePrompts } from '@/api/challenge-queries';
import { Brand } from '@/components/brand';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { Input, Label, NativeSelect } from '@/components/ui/inputs';
import { Badge } from '@/components/ui/misc';
import { useSession } from '@/lib/auth-client';
import { challengeDates, todayUtc } from '@/lib/challenge-dates';

/** The top of the public pages (discover, prompts, challenges): the brand and the way around. */
export function PublicHeader({ here }: { here: 'discover' | 'prompts' | 'challenges' }) {
  const session = useSession();
  const link = (to: string, label: string, name: typeof here) => (
    <Link
      to={to}
      aria-current={here === name ? 'page' : undefined}
      className={
        here === name
          ? 'font-medium underline decoration-primary underline-offset-4'
          : 'text-muted-foreground hover:text-foreground'
      }
    >
      {label}
    </Link>
  );
  return (
    <header className="mx-auto flex min-h-16 max-w-5xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-2">
      <Brand />
      <nav className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm" aria-label="Sections">
        {link('/discover', 'Discover', 'discover')}
        {link('/prompts', 'Prompts', 'prompts')}
        {link('/challenges', 'Challenges', 'challenges')}
        {session.data ? (
          <Button asChild variant="ghost" size="sm">
            <Link to="/">Your worlds</Link>
          </Button>
        ) : (
          <Button asChild variant="outline" size="sm">
            <Link to={`/sign-in?next=${encodeURIComponent(location.pathname)}`}>Sign in</Link>
          </Button>
        )}
      </nav>
    </header>
  );
}

/**
 * Starts an entry in one of the person's worlds, with the prompt kept in its summary. A visitor
 * is asked to sign in first, and comes back to the prompts.
 */
export function AnswerInWorldDialog({
  prompt,
  trigger,
}: {
  prompt: WritingPrompt;
  trigger: ReactNode;
}) {
  const session = useSession();
  if (!session.data) {
    return (
      <Button asChild variant="outline" size="sm">
        <Link to="/sign-in?next=%2Fprompts">Sign in to answer</Link>
      </Button>
    );
  }
  return <SignedInAnswerDialog prompt={prompt} trigger={trigger} />;
}

function SignedInAnswerDialog({ prompt, trigger }: { prompt: WritingPrompt; trigger: ReactNode }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const worlds = useWorlds();
  const mine = (worlds.data ?? []).filter((world) => hasRole(world.role, 'editor'));
  const [worldId, setWorldId] = useState('');
  const [typeId, setTypeId] = useState('');
  const world = mine.find((item) => item.id === worldId) ?? mine[0];
  const types = useEntityTypes(world?.id);
  const typeList = types.data ?? [];
  const type = typeList.find((item) => item.id === typeId) ?? typeList[0];
  const create = useCreateEntity(world?.id ?? '');

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!world || !type) return;
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
    if (!name) return;
    try {
      const entry = await create.mutateAsync({
        typeId: type.id,
        name,
        summary: promptReferenceLine(prompt.text).slice(0, 2000),
      });
      setOpen(false);
      void navigate(`/w/${world.slug}/e/${entry.id}`);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent
        title="Answer in a world"
        description="A new private entry is started in the world you pick. The prompt is kept in its summary, so you can find your way back to it."
      >
        <blockquote className="border-l-2 pl-3 font-serif text-base">{prompt.text}</blockquote>
        {mine.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            You need a world you own or co-GM to answer in. Make one from your worlds page.
          </p>
        ) : (
          <form onSubmit={onSubmit} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="answer-world">World</Label>
                <NativeSelect
                  id="answer-world"
                  value={world?.id ?? ''}
                  onChange={(event) => {
                    setWorldId(event.target.value);
                    setTypeId('');
                  }}
                >
                  {mine.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="answer-type">Kind of entry</Label>
                <NativeSelect
                  id="answer-type"
                  value={type?.id ?? ''}
                  onChange={(event) => setTypeId(event.target.value)}
                >
                  {typeList.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="answer-name">Name</Label>
              <Input id="answer-name" name="name" required maxLength={200} autoFocus />
            </div>
            <DialogFooter>
              <Button type="submit" disabled={!type || create.isPending}>
                <PenLine /> Start writing
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Today's prompt, the same for everyone, with a way to answer it and a link to the rest. */
export function PromptOfTheDay({ className }: { className?: string }) {
  const prompts = usePrompts();
  const today = prompts.data?.today;
  if (!today) return null;
  return (
    <section
      aria-labelledby="prompt-of-the-day"
      className={`rounded-xl border bg-card p-5 ${className ?? ''}`}
    >
      <h2
        id="prompt-of-the-day"
        className="flex items-center gap-2 text-sm font-medium text-muted-foreground"
      >
        <Lightbulb className="size-4" /> Prompt of the day
        <Badge>{PROMPT_TOPIC_LABELS[today.topic]}</Badge>
      </h2>
      <p className="mt-2 font-serif text-xl leading-snug">{today.text}</p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <AnswerInWorldDialog
          prompt={today}
          trigger={
            <Button size="sm">
              <PenLine /> Answer in a world
            </Button>
          }
        />
        <Link
          to="/prompts"
          className="text-sm underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
        >
          More prompts
        </Link>
      </div>
    </section>
  );
}

const STATUS_WORDS = { running: 'Running', upcoming: 'Starts soon', ended: 'Ended' } as const;

/** A challenge in a list: title, dates, how many prompts and people, and whether you joined. */
export function ChallengeCard({ challenge }: { challenge: ChallengeSummary }) {
  const left = challenge.status === 'running' ? daysLeftLabel(challenge.endsOn, todayUtc()) : '';
  return (
    <Link
      to={`/challenges/${challenge.id}`}
      className="group flex h-full flex-col rounded-xl border bg-card p-5 transition-colors hover:border-foreground/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-serif text-xl font-medium">{challenge.title}</h3>
        <Badge>{STATUS_WORDS[challenge.status]}</Badge>
      </div>
      <p className="mt-2 line-clamp-3 flex-1 text-sm text-muted-foreground">
        {challenge.description || 'No description.'}
      </p>
      <p className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <CalendarDays className="size-3.5" /> {challengeDates(challenge)}
        </span>
        <span>
          {challenge.promptCount} {challenge.promptCount === 1 ? 'prompt' : 'prompts'}
        </span>
        <span>
          {challenge.participantCount} {challenge.participantCount === 1 ? 'person' : 'people'}
        </span>
        {left ? <span className="font-medium text-foreground">{left}</span> : null}
        {challenge.joined ? <Badge className="bg-primary/10">You joined</Badge> : null}
      </p>
    </Link>
  );
}
