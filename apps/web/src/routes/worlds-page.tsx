import { BellRing, Check, Globe, Mail, Plus, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import {
  daysLeftLabel,
  ROLE_LABELS,
  type Invitation,
  type JoinResult,
  type WorldCopyMode,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useAnswerInvitation, useInvitations } from '@/api/member-queries';
import { useCopyWorld, useCreateWorld, useWorlds } from '@/api/queries';
import { useMyChallenges } from '@/api/challenge-queries';
import { useWikiUnreadCount } from '@/api/wiki-publishing-queries';
import { AmbienceControl } from '@/components/ambience-control';
import { Brand } from '@/components/brand';
import { PromptOfTheDay } from '@/components/challenge-parts';
import { todayUtc } from '@/lib/challenge-dates';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { Input, Label, NativeSelect, Textarea } from '@/components/ui/inputs';
import { Badge, EmptyState, PageSpinner } from '@/components/ui/misc';
import { OfflineIndicator } from '@/components/offline-watcher';
import { UserMenu } from '@/components/user-menu';
import { WorldCover } from '@/components/world-cover';
import { defaultCopySource } from '@/lib/world-copy';
import { cn, timeAgo } from '@/lib/utils';

type Start = 'blank' | 'sample' | 'one_shot' | 'mine';

const STARTS: readonly (readonly [Start, string, string])[] = [
  ['blank', 'A blank world', 'The built-in entry types and nothing else.'],
  [
    'sample',
    'The sample world',
    'Aerth: a chart, a cast, three chapters and a quest, to explore or take apart.',
  ],
  [
    'one_shot',
    'A one-shot starter',
    'The Hollow Lantern: three heroes, an inn, a map and the whole evening laid out as quests.',
  ],
];

const COPY_MODES: readonly (readonly [WorldCopyMode, string, string])[] = [
  [
    'structure',
    'Structure only',
    'Entry types and their fields, link kinds, calendars, tags, templates, style guide entries and the outline of plot boards.',
  ],
  [
    'everything',
    'Everything',
    'Also entries, links, maps and pictures, the manuscript, boards, timelines, handouts, tables and to-dos.',
  ],
];

function NewWorldDialog({ trigger }: { trigger: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const createWorld = useCreateWorld();
  const copyWorld = useCopyWorld();
  const worlds = useWorlds();
  const navigate = useNavigate();
  const mine = (worlds.data ?? []).filter((world) => world.role === 'owner');
  const [start, setStart] = useState<Start>('blank');
  const [sourceId, setSourceId] = useState('');
  const [mode, setMode] = useState<WorldCopyMode>('structure');
  // Offered first: the world changed most recently, which is usually the one being copied.
  const source = mine.find((world) => world.id === sourceId) ?? defaultCopySource(mine);
  const pending = createWorld.isPending || copyWorld.isPending;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get('name'));
    const description = String(form.get('description') ?? '');
    try {
      let created;
      if (start === 'mine') {
        if (!source) return;
        const result = await copyWorld.mutateAsync({
          sourceWorldId: source.id,
          name,
          description,
          mode,
        });
        created = result.world;
        const { maps, images } = result.skipped;
        if (maps || images) {
          toast.message(
            [
              maps ? `${maps} ${maps === 1 ? 'map' : 'maps'} not yet ready` : '',
              images ? `${images} ${images === 1 ? 'picture' : 'pictures'} with no file` : '',
            ]
              .filter(Boolean)
              .join(' and ') + ' stayed behind.',
          );
        }
      } else {
        created = await createWorld.mutateAsync({ name, description, template: start });
      }
      setOpen(false);
      void navigate(`/w/${created.slug}`);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  const options = mine.length ? [...STARTS, ['mine', 'One of my worlds', ''] as const] : STARTS;
  const defaultName =
    start === 'sample'
      ? 'Aerth'
      : start === 'one_shot'
        ? 'The Hollow Lantern'
        : start === 'mine' && source
          ? `Copy of ${source.name}`.slice(0, 120)
          : '';

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent
        title="New world"
        description="You can rename it or change the description later."
      >
        <form onSubmit={onSubmit} className="space-y-4">
          <fieldset className="grid gap-2 sm:grid-cols-2">
            <legend className="mb-1.5 text-[13px] font-medium text-muted-foreground">
              Start from
            </legend>
            {options.map(([value, title, detail]) => (
              <label
                key={value}
                className={cn(
                  'cursor-pointer rounded-lg border p-3 text-sm transition-colors',
                  start === value ? 'border-foreground bg-muted' : 'hover:bg-muted/60',
                )}
              >
                <input
                  type="radio"
                  name="template"
                  value={value}
                  checked={start === value}
                  onChange={() => setStart(value)}
                  className="sr-only"
                />
                <span className="block font-medium">{title}</span>
                <span className="mt-0.5 block text-[13px] text-muted-foreground">
                  {value === 'mine' ? 'A new world made from a copy of one you own.' : detail}
                </span>
              </label>
            ))}
          </fieldset>
          {start === 'mine' ? (
            <div className="space-y-3 rounded-lg border bg-muted/30 p-3">
              <div className="space-y-1.5">
                <Label htmlFor="copy-source">World to copy</Label>
                <NativeSelect
                  id="copy-source"
                  value={source?.id ?? ''}
                  onChange={(event) => setSourceId(event.target.value)}
                >
                  {mine.map((world) => (
                    <option key={world.id} value={world.id}>
                      {world.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <fieldset className="grid gap-2 sm:grid-cols-2">
                <legend className="sr-only">What to copy</legend>
                {COPY_MODES.map(([value, title, detail]) => (
                  <label
                    key={value}
                    className={cn(
                      'cursor-pointer rounded-lg border bg-background p-3 text-sm transition-colors',
                      mode === value ? 'border-foreground' : 'hover:bg-muted/60',
                    )}
                  >
                    <input
                      type="radio"
                      name="copy-mode"
                      value={value}
                      checked={mode === value}
                      onChange={() => setMode(value)}
                      className="sr-only"
                    />
                    <span className="block font-medium">{title}</span>
                    <span className="mt-0.5 block text-[13px] text-muted-foreground">{detail}</span>
                  </label>
                ))}
              </fieldset>
              <p className="text-[13px] text-muted-foreground">
                Never copied: people and invitations, comments, players’ journals, Discord webhooks,
                history, the activity trail, the public wiki settings and password. The copy is
                yours alone, with the wiki off.
              </p>
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="world-name">Name</Label>
            <Input
              id="world-name"
              name="name"
              required
              maxLength={120}
              placeholder="e.g. Aerth"
              autoFocus
              key={`${start}-${source?.id ?? ''}`}
              defaultValue={defaultName}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="world-description">Description</Label>
            <Textarea
              id="world-description"
              name="description"
              maxLength={2000}
              placeholder={
                start === 'mine' ? 'Optional (empty keeps the old description)' : 'Optional'
              }
            />
          </div>
          <DialogFooter>
            <Button type="submit" disabled={pending}>
              {pending
                ? start === 'mine'
                  ? 'Copying…'
                  : start === 'blank'
                    ? 'Creating…'
                    : 'Setting up…'
                : start === 'mine'
                  ? 'Copy world'
                  : 'Create world'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Invitations sent to my confirmed email address. Shown only when there are some. */
function InvitationsSection() {
  const invitations = useInvitations();
  const answer = useAnswerInvitation();
  const navigate = useNavigate();
  if (!invitations.data?.length) return null;

  async function respond(invitation: Invitation, action: 'accept' | 'decline') {
    try {
      const result = await answer.mutateAsync({ id: invitation.id, answer: action });
      if (action === 'accept') {
        toast.success(`You joined ${invitation.worldName}`);
        void navigate(`/w/${(result as JoinResult).world.slug}`);
      } else {
        toast.success('Invitation declined');
      }
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <section className="mt-8 space-y-3" aria-labelledby="invitations-heading">
      <h2 id="invitations-heading" className="font-serif text-xl font-medium">
        Invitations
      </h2>
      <ul className="divide-y rounded-xl border bg-card">
        {invitations.data.map((invitation) => (
          <li key={invitation.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
            <Mail className="size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-40 flex-1">
              <p className="truncate text-sm font-medium">{invitation.worldName}</p>
              <p className="truncate text-xs text-muted-foreground">
                {invitation.invitedBy} invited you as {ROLE_LABELS[invitation.role]}
              </p>
            </div>
            <Button
              size="sm"
              disabled={answer.isPending}
              onClick={() => void respond(invitation, 'accept')}
            >
              <Check /> Accept
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={answer.isPending}
              onClick={() => void respond(invitation, 'decline')}
            >
              <X /> Decline
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A line to the wikis this person follows, with how many entries are new. */
function FollowingLink() {
  const unread = useWikiUnreadCount();
  const count = unread.data?.count ?? 0;
  return (
    <p className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
      <Link
        to="/following"
        className="inline-flex items-center gap-2 font-medium underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
      >
        <BellRing className="size-4" /> Wikis you follow
        {count > 0 ? <Badge>{count} new</Badge> : null}
      </Link>
      <Link
        to="/library"
        className="font-medium underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
      >
        Your library
      </Link>
      <Link
        to="/discover"
        className="font-medium underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
      >
        Discover worlds
      </Link>
      <Link
        to="/prompts"
        className="font-medium underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
      >
        Writing prompts
      </Link>
      <Link
        to="/challenges"
        className="font-medium underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
      >
        Challenges
      </Link>
    </p>
  );
}

/** Challenges the person joined that are still running, with how far along they are and the time left. */
function MyChallengesSection() {
  const mine = useMyChallenges();
  const items = mine.data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <section className="mt-6 space-y-2" aria-labelledby="my-challenges">
      <h2 id="my-challenges" className="font-serif text-xl font-medium">
        Your challenges
      </h2>
      <ul className="divide-y rounded-xl border bg-card">
        {items.map((item) => {
          const left = daysLeftLabel(item.endsOn, todayUtc());
          return (
            <li key={item.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
              <Link
                to={`/challenges/${item.id}`}
                className="min-w-40 flex-1 truncate text-sm font-medium underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
              >
                {item.title}
              </Link>
              <span className="text-xs text-muted-foreground">
                {item.answered} of {item.promptCount} answered with {item.worldName}
              </span>
              {left ? <Badge>{left}</Badge> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function WorldsPage() {
  const { data: worlds, isPending } = useWorlds();

  return (
    <div className="min-h-dvh">
      <header className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-4 px-4">
        <Brand />
        <div className="flex items-center gap-2">
          <OfflineIndicator />
          <AmbienceControl variant="icon" />
          <div className="w-52">
            <UserMenu />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 pb-16 pt-10">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h1 className="font-serif text-5xl font-medium">Your worlds</h1>
            <p className="mt-2 text-muted-foreground">
              Every place, person and story beat, linked.
            </p>
          </div>
          {worlds?.length ? (
            <NewWorldDialog
              trigger={
                <Button>
                  <Plus /> New world
                </Button>
              }
            />
          ) : null}
        </div>

        <InvitationsSection />

        <FollowingLink />

        <PromptOfTheDay className="mt-6" />

        <MyChallengesSection />

        <div className="mt-8">
          {isPending ? (
            <PageSpinner />
          ) : worlds?.length ? (
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {worlds.map((world) => (
                <li key={world.id}>
                  <Link
                    to={`/w/${world.slug}`}
                    className="group flex h-full flex-col overflow-hidden rounded-xl border bg-card transition-colors hover:border-foreground/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    <WorldCover
                      seed={world.id}
                      className="h-28 border-b transition-transform duration-500 group-hover:scale-[1.03]"
                    />
                    <div className="flex flex-1 flex-col p-5">
                      <div className="flex items-start justify-between gap-2">
                        <h2 className="font-serif text-2xl font-medium">{world.name}</h2>
                        {world.role !== 'owner' ? <Badge>{ROLE_LABELS[world.role]}</Badge> : null}
                      </div>
                      <p className="mt-2 line-clamp-3 flex-1 text-sm text-muted-foreground">
                        {world.description || 'No description yet.'}
                      </p>
                      <p className="mt-4 text-xs text-muted-foreground">
                        Updated {timeAgo(world.updatedAt)}
                      </p>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={<Globe />} title="Start your first world">
              <p>A world holds your characters, places, factions and lore, all linked together.</p>
              <NewWorldDialog
                trigger={
                  <Button className="mt-4">
                    <Plus /> New world
                  </Button>
                }
              />
            </EmptyState>
          )}
        </div>
      </main>
    </div>
  );
}
