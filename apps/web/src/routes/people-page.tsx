import {
  ArrowRightLeft,
  ChevronLeft,
  Copy,
  Crown,
  Link2,
  Mail,
  Plus,
  Trash2,
  UserMinus,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import {
  INVITE_ROLE_INFO,
  INVITE_ROLES,
  ROLE_LABELS,
  type CreatedInvite,
  type Invite,
  type InviteRole,
  type Member,
  type MemberEvent,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import {
  inviteUrl,
  useCreateEmailInvite,
  useCreateInvite,
  useDeleteInvite,
  useInvites,
  useMakeOwner,
  useMemberEvents,
  useMembers,
  useRemoveMember,
  useStepDown,
  useTransferOwnership,
  useUpdateMember,
} from '@/api/member-queries';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { Input, Label, NativeSelect } from '@/components/ui/inputs';
import { Badge, EmptyState, PageSpinner } from '@/components/ui/misc';
import { useSession } from '@/lib/auth-client';
import { useWorld } from '@/lib/world-context';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const EXPIRY_OPTIONS = [
  { value: '1', label: 'In 1 day' },
  { value: '7', label: 'In 7 days' },
  { value: '30', label: 'In 30 days' },
  { value: 'never', label: 'Never' },
];
const USE_OPTIONS = [
  { value: '1', label: 'One person' },
  { value: '5', label: 'Up to 5 people' },
  { value: '10', label: 'Up to 10 people' },
  { value: 'any', label: 'Anyone with the link' },
];

function MemberRow({
  member,
  isYou,
  ownerCount,
}: {
  member: Member;
  isYou: boolean;
  ownerCount: number;
}) {
  const { world } = useWorld();
  const update = useUpdateMember(world.id);
  const remove = useRemoveMember(world.id);
  const transfer = useTransferOwnership(world.id);
  const makeOwner = useMakeOwner(world.id);
  const stepDown = useStepDown(world.id);
  const isOwner = member.role === 'owner';

  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3">
      <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-semibold text-accent-foreground">
        {member.name.slice(0, 1).toUpperCase()}
      </div>
      <div className="min-w-40 flex-1">
        <p className="truncate text-sm font-medium">
          {member.name} {isYou ? <span className="text-muted-foreground">(you)</span> : null}
        </p>
        <p className="truncate text-xs text-muted-foreground">{member.email}</p>
      </div>
      {isOwner ? (
        <>
          <Badge>Owner</Badge>
          {isYou && ownerCount > 1 ? (
            <ConfirmDialog
              title="Step down as an owner?"
              description={`You become a Co-GM of ${world.name}: you still see and edit everything, but you can no longer manage people or delete the world. Another owner can make you an owner again.`}
              confirmLabel="Step down"
              onConfirm={async () => {
                try {
                  await stepDown.mutateAsync();
                  toast.success(`You are now a Co-GM of ${world.name}`);
                } catch (error) {
                  toast.error(errorMessage(error));
                }
              }}
              trigger={
                <Button variant="outline" size="sm">
                  Step down
                </Button>
              }
            />
          ) : null}
        </>
      ) : (
        <>
          <NativeSelect
            aria-label={`Role of ${member.name}`}
            className="h-8 w-32 text-[13px]"
            // Keep showing the choice while it is being saved, rather than flicking back.
            value={update.isPending && update.variables ? update.variables.role : member.role}
            disabled={update.isPending}
            onChange={async (event) => {
              const role = event.target.value as InviteRole;
              try {
                await update.mutateAsync({ userId: member.userId, role });
                toast.success(`${member.name} is now ${ROLE_LABELS[role]}`);
              } catch (error) {
                toast.error(errorMessage(error));
              }
            }}
          >
            {INVITE_ROLES.map((role) => (
              <option key={role} value={role}>
                {ROLE_LABELS[role]}
              </option>
            ))}
            {!(INVITE_ROLES as readonly string[]).includes(member.role) ? (
              <option value={member.role}>{ROLE_LABELS[member.role]}</option>
            ) : null}
          </NativeSelect>
          <ConfirmDialog
            title={`Make ${member.name} an owner?`}
            description={`${member.name} will share ownership of ${world.name} with you: they can manage its people, hand it over and delete it. You stay an owner.`}
            confirmLabel="Make an owner"
            destructive={false}
            onConfirm={async () => {
              try {
                await makeOwner.mutateAsync(member.userId);
                toast.success(`${member.name} is now an owner of ${world.name}`);
              } catch (error) {
                toast.error(errorMessage(error));
              }
            }}
            trigger={
              <Button variant="ghost" size="icon-sm" title={`Make ${member.name} an owner`}>
                <Crown />
                <span className="sr-only">Make {member.name} an owner</span>
              </Button>
            }
          />
          <ConfirmDialog
            title={`Hand ${world.name} over to ${member.name}?`}
            description={`${member.name} becomes an owner and the account that holds ${world.name} (deleting that account deletes the world, unless another owner remains). You become a Co-GM, and can't take it back unless an owner makes you one again.`}
            confirmLabel="Hand over"
            destructive={false}
            onConfirm={async () => {
              try {
                await transfer.mutateAsync(member.userId);
                toast.success(`${member.name} now holds ${world.name}`);
              } catch (error) {
                toast.error(errorMessage(error));
              }
            }}
            trigger={
              <Button
                variant="ghost"
                size="icon-sm"
                title={`Hand the world over to ${member.name}`}
              >
                <ArrowRightLeft />
                <span className="sr-only">Hand the world over to {member.name}</span>
              </Button>
            }
          />
          <ConfirmDialog
            title={`Remove ${member.name}?`}
            description={`${member.name} will lose access to ${world.name}. They can come back with a new invite link.`}
            confirmLabel="Remove"
            onConfirm={async () => {
              try {
                await remove.mutateAsync(member.userId);
                toast.success(`${member.name} was removed`);
              } catch (error) {
                toast.error(errorMessage(error));
              }
            }}
            trigger={
              <Button variant="ghost" size="icon-sm" title={`Remove ${member.name}`}>
                <UserMinus />
                <span className="sr-only">Remove {member.name}</span>
              </Button>
            }
          />
        </>
      )}
    </li>
  );
}

/** Shown once, straight after a link is made: the secret can't be read again. */
function CreatedLink({ invite, onDone }: { invite: CreatedInvite; onDone: () => void }) {
  const url = inviteUrl(invite.token);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Link copied');
    } catch {
      toast.error('Could not copy. Select the link and copy it by hand.');
    }
  }
  return (
    <div className="space-y-4">
      <p className="text-sm">
        Send this link to your {ROLE_LABELS[invite.role].toLowerCase()}s. Anyone who opens it can
        join
        {invite.maxUses === 1 ? ' (it works once)' : ''}.
      </p>
      <div className="flex gap-2">
        <Input
          readOnly
          value={url}
          aria-label="Invite link"
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button onClick={copy}>
          <Copy /> Copy
        </Button>
      </div>
      {invite.emailedTo.length ? (
        <p className="text-sm">
          We are also emailing it to <strong>{invite.emailedTo.join(', ')}</strong>.
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        This is the only time the link is shown. If you lose it, cancel it and make a new one.
      </p>
      <DialogFooter>
        <Button variant="outline" onClick={onDone}>
          Done
        </Button>
      </DialogFooter>
    </div>
  );
}

function NewInviteDialog() {
  const { world } = useWorld();
  const create = useCreateInvite(world.id);
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState<InviteRole>('player');
  const [created, setCreated] = useState<CreatedInvite | null>(null);

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      setCreated(null);
      setRole('player');
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const expires = String(form.get('expires'));
    const uses = String(form.get('uses'));
    const emails = String(form.get('emails') ?? '')
      .split(/[\s,;]+/)
      .filter(Boolean);
    const bad = emails.find((email) => !EMAIL_PATTERN.test(email));
    if (bad) return toast.error(`"${bad}" does not look like an email address`);
    if (emails.length > 10) return toast.error('You can email at most 10 people at once');
    try {
      setCreated(
        await create.mutateAsync({
          role,
          label: String(form.get('label') ?? ''),
          expiresInDays: expires === 'never' ? null : Number(expires),
          maxUses: uses === 'any' ? null : Number(uses),
          emails,
        }),
      );
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button>
          <Plus /> New invite link
        </Button>
      </DialogTrigger>
      <DialogContent
        title={created ? 'Your invite link' : 'New invite link'}
        description={
          created
            ? undefined
            : `Anyone with the link can join ${world.name} with the role you pick.`
        }
      >
        {created ? (
          <CreatedLink invite={created} onDone={() => onOpenChange(false)} />
        ) : (
          <form onSubmit={onSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="invite-role">Role</Label>
              <NativeSelect
                id="invite-role"
                value={role}
                onChange={(event) => setRole(event.target.value as InviteRole)}
              >
                {INVITE_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {INVITE_ROLE_INFO[r].label}
                  </option>
                ))}
              </NativeSelect>
              <p className="text-xs text-muted-foreground">{INVITE_ROLE_INFO[role].description}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="invite-label">Note to yourself (optional)</Label>
              <Input
                id="invite-label"
                name="label"
                maxLength={80}
                placeholder="e.g. Tuesday group"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="invite-expires">Expires</Label>
                <NativeSelect id="invite-expires" name="expires" defaultValue="7">
                  {EXPIRY_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="invite-uses">Can be used by</Label>
                <NativeSelect id="invite-uses" name="uses" defaultValue="any">
                  {USE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="invite-emails">Email it to (optional)</Label>
              <Input
                id="invite-emails"
                name="emails"
                type="text"
                inputMode="email"
                autoComplete="off"
                placeholder="ana@example.com, ben@example.com"
              />
              <p className="text-xs text-muted-foreground">
                Separate addresses with commas. The link is shown here as well.
              </p>
            </div>
            <DialogFooter>
              <Button type="submit" disabled={create.isPending}>
                <Link2 /> Create link
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function EmailInviteDialog() {
  const { world } = useWorld();
  const create = useCreateEmailInvite(world.id);
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState<InviteRole>('player');

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get('email') ?? '').trim();
    if (!EMAIL_PATTERN.test(email))
      return toast.error(`"${email}" does not look like an email address`);
    try {
      await create.mutateAsync({ email, role });
      toast.success(`Invitation sent to ${email.toLowerCase()}`);
      setOpen(false);
      setRole('player');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <Mail /> Invite by email
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Invite someone by email"
        description={`We email them a one-time link to join ${world.name}. If they have an account with that address, the invitation also waits for them on their worlds page.`}
      >
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="email-invite-address">Email address</Label>
            <Input
              id="email-invite-address"
              name="email"
              type="email"
              required
              autoComplete="off"
              placeholder="ana@example.com"
              autoFocus
            />
            <p className="text-xs text-muted-foreground">
              We never say whether an account exists for an address.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="email-invite-role">Role</Label>
            <NativeSelect
              id="email-invite-role"
              value={role}
              onChange={(event) => setRole(event.target.value as InviteRole)}
            >
              {INVITE_ROLES.map((r) => (
                <option key={r} value={r}>
                  {INVITE_ROLE_INFO[r].label}
                </option>
              ))}
            </NativeSelect>
            <p className="text-xs text-muted-foreground">{INVITE_ROLE_INFO[role].description}</p>
          </div>
          <DialogFooter>
            <Button type="submit" disabled={create.isPending}>
              <Mail /> Send invitation
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function describeInvite(invite: Invite): string {
  const uses =
    invite.maxUses === null ? `${invite.uses} joined` : `${invite.uses} of ${invite.maxUses} used`;
  if (invite.email) {
    if (invite.status === 'declined') return 'Declined';
    if (invite.status === 'used_up') return 'Accepted';
    if (invite.status === 'expired') return 'Expired';
    return invite.expiresAt
      ? `Waiting · expires ${new Date(invite.expiresAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`
      : 'Waiting';
  }
  if (invite.status === 'declined') return `${uses} · declined`;
  if (invite.status === 'expired') return `${uses} · expired`;
  if (invite.status === 'used_up') return `${uses} · used up`;
  const expiry = invite.expiresAt
    ? `expires ${new Date(invite.expiresAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`
    : 'never expires';
  return `${uses} · ${expiry}`;
}

function InviteRow({ invite }: { invite: Invite }) {
  const { world } = useWorld();
  const remove = useDeleteInvite(world.id);
  const dead = invite.status !== 'active';
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3">
      {invite.email ? (
        <Mail className="size-4 shrink-0 text-muted-foreground" />
      ) : (
        <Link2 className="size-4 shrink-0 text-muted-foreground" />
      )}
      <div className="min-w-40 flex-1">
        <p className="truncate text-sm font-medium">
          {invite.email
            ? `${invite.email} as ${ROLE_LABELS[invite.role]}`
            : `${ROLE_LABELS[invite.role]} link${invite.label ? `: ${invite.label}` : ''}`}
        </p>
        <p className="truncate text-xs text-muted-foreground">{describeInvite(invite)}</p>
      </div>
      {dead ? (
        <Badge className="text-muted-foreground">
          {invite.status === 'declined'
            ? 'Declined'
            : invite.email && invite.status === 'used_up'
              ? 'Accepted'
              : 'Not working'}
        </Badge>
      ) : null}
      <ConfirmDialog
        title={invite.email ? 'Cancel this invitation?' : 'Cancel this link?'}
        description={
          invite.email
            ? 'The emailed link stops working and the invitation disappears from their list. If they already joined, they stay in the world.'
            : 'It stops working at once. People who already joined with it stay in the world.'
        }
        confirmLabel={invite.email ? 'Cancel invitation' : 'Cancel link'}
        onConfirm={async () => {
          try {
            await remove.mutateAsync(invite.id);
            toast.success(invite.email ? 'Invitation cancelled' : 'Link cancelled');
          } catch (error) {
            toast.error(errorMessage(error));
          }
        }}
        trigger={
          <Button
            variant="ghost"
            size="icon-sm"
            title={invite.email ? 'Cancel invitation' : 'Cancel link'}
          >
            <Trash2 />
            <span className="sr-only">
              {invite.email ? 'Cancel this invitation' : 'Cancel this link'}
            </span>
          </Button>
        }
      />
    </li>
  );
}

function describeEvent(event: MemberEvent): string {
  switch (event.kind) {
    case 'joined':
      return `${event.userName} joined as ${ROLE_LABELS[event.role ?? 'player']}${
        event.detail ? ` with the link "${event.detail}"` : ''
      }`;
    case 'role_changed':
      return `${event.actorName ?? 'The owner'} changed ${event.userName} from ${event.detail}`;
    case 'removed':
      return `${event.actorName ?? 'The owner'} removed ${event.userName}`;
    case 'left':
      return `${event.userName} left`;
    case 'ownership_transferred':
      // Without an actor, the world was passed on because the account holding it was deleted.
      return event.actorName
        ? `${event.actorName} handed the world over to ${event.userName}`
        : `${event.userName}: ${event.detail.toLowerCase()}`;
    case 'made_owner':
      return `${event.actorName ?? 'An owner'} made ${event.userName} an owner`;
    case 'stepped_down':
      return `${event.userName} stepped down to ${ROLE_LABELS.editor}`;
  }
}

function ActivitySection({ worldId }: { worldId: string }) {
  const events = useMemberEvents(worldId);
  if (events.isPending) return <PageSpinner />;
  if (events.isError)
    return <p className="text-sm text-destructive">{errorMessage(events.error)}</p>;
  if (events.data.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Nothing yet. Joins and role changes show up here.
      </p>
    );
  }
  return (
    <ul className="divide-y rounded-xl border bg-card">
      {events.data.map((event) => (
        <li
          key={event.id}
          className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-2.5 text-sm"
        >
          <span>{describeEvent(event)}</span>
          <time dateTime={event.createdAt} className="text-xs text-muted-foreground">
            {new Date(event.createdAt).toLocaleString()}
          </time>
        </li>
      ))}
    </ul>
  );
}

export function PeoplePage() {
  const { world } = useWorld();
  // The people queries live in a child, so a co-GM (or an owner who just handed over) never asks.
  if (world.role !== 'owner') {
    return (
      <EmptyState title="Only owners manage people">
        <p>Ask an owner of {world.name} if you need to change who is in it.</p>
      </EmptyState>
    );
  }
  return <OwnerPeople />;
}

function OwnerPeople() {
  const { world, base } = useWorld();
  const { data: session } = useSession();
  const members = useMembers(world.id);
  const invites = useInvites(world.id);

  return (
    <div className="max-w-3xl space-y-10">
      <div>
        <Link
          to={`${base}/settings`}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ChevronLeft className="size-3" /> World settings
        </Link>
        <h1 className="mt-1 font-serif text-2xl font-semibold">People</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Invite players to see the world you share with them, readers to see the lore you share
          with readers, and co-GMs to help you build it. Use <strong>View as</strong> in the sidebar
          to check what each of them will see.
        </p>
      </div>

      <section className="space-y-3">
        <h2 className="font-serif text-lg font-semibold">Members</h2>
        {members.isPending ? (
          <PageSpinner />
        ) : members.isError ? (
          <p className="text-sm text-destructive">{errorMessage(members.error)}</p>
        ) : (
          <ul className="divide-y rounded-xl border bg-card">
            {members.data.map((member) => (
              <MemberRow
                key={member.userId}
                member={member}
                isYou={member.userId === session?.user.id}
                ownerCount={members.data.filter((m) => m.role === 'owner').length}
              />
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-serif text-lg font-semibold">Invitations</h2>
          <div className="flex gap-2">
            <EmailInviteDialog />
            <NewInviteDialog />
          </div>
        </div>
        {invites.isPending ? (
          <PageSpinner />
        ) : invites.isError ? (
          <p className="text-sm text-destructive">{errorMessage(invites.error)}</p>
        ) : invites.data.length ? (
          <ul className="divide-y rounded-xl border bg-card">
            {invites.data.map((invite) => (
              <InviteRow key={invite.id} invite={invite} />
            ))}
          </ul>
        ) : (
          <EmptyState icon={<Link2 />} title="No invitations yet">
            <p>
              Invite someone by email, or make a link and send it to your group. They sign up or
              sign in, and they are in.
            </p>
          </EmptyState>
        )}
        <p className="text-xs text-muted-foreground">
          A link works for whoever holds it, so share it only with the people you mean. An email
          invitation works once. You can cancel either at any time. Everyone you invite sees nothing
          until you share it with their role: new entries, maps and pictures start out GM-only.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="font-serif text-lg font-semibold">Activity</h2>
        <ActivitySection worldId={world.id} />
      </section>
    </div>
  );
}

export { PeoplePage as Component };
