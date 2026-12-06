import { Check, Globe, Mail, Plus, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { ROLE_LABELS, type Invitation, type JoinResult } from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useAnswerInvitation, useInvitations } from '@/api/member-queries';
import { useCreateWorld, useWorlds } from '@/api/queries';
import { AmbienceControl } from '@/components/ambience-control';
import { Brand } from '@/components/brand';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { Input, Label, Textarea } from '@/components/ui/inputs';
import { Badge, EmptyState, PageSpinner } from '@/components/ui/misc';
import { UserMenu } from '@/components/user-menu';
import { WorldCover } from '@/components/world-cover';
import { cn, timeAgo } from '@/lib/utils';

function NewWorldDialog({ trigger }: { trigger: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const createWorld = useCreateWorld();
  const navigate = useNavigate();
  const [template, setTemplate] = useState<'blank' | 'sample'>('blank');

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const world = await createWorld.mutateAsync({
        name: String(form.get('name')),
        description: String(form.get('description') ?? ''),
        template,
      });
      setOpen(false);
      void navigate(`/w/${world.slug}`);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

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
            {(
              [
                ['blank', 'A blank world', 'The built-in entry types and nothing else.'],
                [
                  'sample',
                  'The sample world',
                  'Aerth: a chart, a cast, three chapters and a quest, to explore or take apart.',
                ],
              ] as const
            ).map(([value, title, detail]) => (
              <label
                key={value}
                className={cn(
                  'cursor-pointer rounded-lg border p-3 text-sm transition-colors',
                  template === value ? 'border-foreground bg-muted' : 'hover:bg-muted/60',
                )}
              >
                <input
                  type="radio"
                  name="template"
                  value={value}
                  checked={template === value}
                  onChange={() => setTemplate(value)}
                  className="sr-only"
                />
                <span className="block font-medium">{title}</span>
                <span className="mt-0.5 block text-[13px] text-muted-foreground">{detail}</span>
              </label>
            ))}
          </fieldset>
          <div className="space-y-1.5">
            <Label htmlFor="world-name">Name</Label>
            <Input
              id="world-name"
              name="name"
              required
              maxLength={120}
              placeholder="e.g. Aerth"
              autoFocus
              key={template}
              defaultValue={template === 'sample' ? 'Aerth' : ''}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="world-description">Description</Label>
            <Textarea
              id="world-description"
              name="description"
              maxLength={2000}
              placeholder="Optional"
            />
          </div>
          <DialogFooter>
            <Button type="submit" disabled={createWorld.isPending}>
              {createWorld.isPending && template === 'sample'
                ? 'Drawing the chart…'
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

export function WorldsPage() {
  const { data: worlds, isPending } = useWorlds();

  return (
    <div className="min-h-dvh">
      <header className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-4 px-4">
        <Brand />
        <div className="flex items-center gap-2">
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
