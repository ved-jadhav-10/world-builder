import { createHash, randomBytes } from 'node:crypto';
import { and, asc, desc, eq, gt, isNull, lt, notExists, or, sql } from 'drizzle-orm';
import {
  EMAIL_INVITE_EXPIRY_DAYS,
  INVITE_STATUS_MESSAGES,
  ROLE_LABELS,
  inviteStatus,
  mayAnswerInvitation,
  mayGiveUpOwnership,
  type CreatedInvite,
  type Invitation,
  type Invite,
  type emailInviteCreateSchema,
  type inviteCreateSchema,
  type InvitePreview,
  type InviteRole,
  type JoinResult,
  type Member,
  type MemberEvent,
  type MemberEventKind,
  type Role,
} from '@atlas/shared';
import type { z } from 'zod';
import type { DbOrTx } from '../../db/client';
import { user, worldInvites, worldMemberEvents, worldMembers, worlds } from '../../db/schema';
import { badRequest, gone, HttpError, notFound } from '../../errors';
import { toWorld } from '../worlds/service';

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** The same answer for a link that never existed, was cancelled, or belongs to a deleted world. */
const invalidInvite = () => new HttpError(404, 'This invite link is not valid, or was cancelled.');

type InviteRow = typeof worldInvites.$inferSelect;

function toInvite(row: InviteRow, now = new Date()): Invite {
  return {
    id: row.id,
    role: row.role as InviteRole,
    label: row.label,
    uses: row.uses,
    maxUses: row.maxUses,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    status: inviteStatus(row, now),
    createdAt: row.createdAt.toISOString(),
    email: row.email,
  };
}

// ---- Members ------------------------------------------------------------------------------

const ROLE_ORDER: Record<Role, number> = {
  owner: 0,
  editor: 1,
  commenter: 2,
  player: 3,
  reader: 4,
};

export async function listMembers(db: DbOrTx, worldId: string): Promise<Member[]> {
  const rows = await db
    .select({
      userId: user.id,
      name: user.name,
      email: user.email,
      role: worldMembers.role,
      joinedAt: worldMembers.createdAt,
    })
    .from(worldMembers)
    .innerJoin(user, eq(user.id, worldMembers.userId))
    .where(eq(worldMembers.worldId, worldId))
    .orderBy(asc(worldMembers.createdAt));
  return rows
    .map((r) => ({ ...r, joinedAt: r.joinedAt.toISOString() }))
    .sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role]);
}

async function findMember(db: DbOrTx, worldId: string, userId: string) {
  const [row] = await db
    .select({ role: worldMembers.role })
    .from(worldMembers)
    .where(and(eq(worldMembers.worldId, worldId), eq(worldMembers.userId, userId)));
  if (!row) throw notFound('Member');
  return row;
}

const MAX_EVENTS = 100;

async function nameOf(db: DbOrTx, userId: string): Promise<string> {
  const [row] = await db.select({ name: user.name }).from(user).where(eq(user.id, userId));
  return row?.name ?? 'Someone';
}

/** One line in the trail of who came, went and changed. */
async function recordEvent(
  db: DbOrTx,
  worldId: string,
  event: {
    kind: MemberEventKind;
    userId: string;
    role?: Role | null;
    detail?: string;
    actorId?: string | null;
  },
): Promise<void> {
  await db.insert(worldMemberEvents).values({
    worldId,
    kind: event.kind,
    userId: event.userId,
    userName: await nameOf(db, event.userId),
    role: event.role ?? null,
    detail: event.detail ?? '',
    actorName: event.actorId ? await nameOf(db, event.actorId) : null,
  });
}

export async function listMemberEvents(db: DbOrTx, worldId: string): Promise<MemberEvent[]> {
  const rows = await db
    .select()
    .from(worldMemberEvents)
    .where(eq(worldMemberEvents.worldId, worldId))
    .orderBy(desc(worldMemberEvents.createdAt))
    .limit(MAX_EVENTS);
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind as MemberEventKind,
    userName: row.userName,
    role: row.role as Role | null,
    detail: row.detail,
    actorName: row.actorName,
    createdAt: row.createdAt.toISOString(),
  }));
}

/**
 * Takes a row lock on the world for the rest of the transaction. Everything that can change who
 * the owners are goes through it, so two owners stepping down at once cannot leave none.
 */
async function lockWorld(tx: DbOrTx, worldId: string): Promise<void> {
  await tx.execute(
    sql`select ${worlds.id} from ${worlds} where ${worlds.id} = ${worldId} for update`,
  );
}

/** The world's owners, longest-standing first. */
async function ownersOf(db: DbOrTx, worldId: string) {
  return db
    .select({ userId: worldMembers.userId })
    .from(worldMembers)
    .where(and(eq(worldMembers.worldId, worldId), eq(worldMembers.role, 'owner')))
    .orderBy(asc(worldMembers.createdAt), asc(worldMembers.userId));
}

/**
 * `worlds.owner_id` is the account that holds the world (deleting that account deletes the
 * world unless another owner takes over). It is kept on someone who is still an owner.
 */
async function keepAccountOwner(tx: DbOrTx, worldId: string): Promise<void> {
  const [world] = await tx
    .select({ ownerId: worlds.ownerId })
    .from(worlds)
    .where(eq(worlds.id, worldId));
  const owners = await ownersOf(tx, worldId);
  const first = owners[0];
  if (!world || !first || owners.some((o) => o.userId === world.ownerId)) return;
  await tx.update(worlds).set({ ownerId: first.userId }).where(eq(worlds.id, worldId));
}

export async function updateMemberRole(
  db: DbOrTx,
  worldId: string,
  userId: string,
  role: InviteRole,
  actorId: string,
): Promise<void> {
  const member = await findMember(db, worldId, userId);
  if (member.role === 'owner') {
    throw badRequest("An owner's role can't be changed by someone else. They can step down.");
  }
  await db
    .update(worldMembers)
    .set({ role })
    .where(and(eq(worldMembers.worldId, worldId), eq(worldMembers.userId, userId)));
  if (member.role !== role) {
    await recordEvent(db, worldId, {
      kind: 'role_changed',
      userId,
      role,
      detail: `${ROLE_LABELS[member.role]} to ${ROLE_LABELS[role]}`,
      actorId,
    });
  }
}

/** Makes a member an owner too. Owners share everything; nobody loses their place. */
export async function makeOwner(
  db: DbOrTx,
  worldId: string,
  userId: string,
  actorId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockWorld(tx, worldId);
    const member = await findMember(tx, worldId, userId);
    if (member.role === 'owner') return;
    await tx
      .update(worldMembers)
      .set({ role: 'owner' })
      .where(and(eq(worldMembers.worldId, worldId), eq(worldMembers.userId, userId)));
    await recordEvent(tx, worldId, {
      kind: 'made_owner',
      userId,
      role: 'owner',
      detail: 'Became an owner',
      actorId,
    });
  });
}

/** An owner becomes a co-GM, as long as another owner remains. */
export async function stepDown(db: DbOrTx, worldId: string, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockWorld(tx, worldId);
    const member = await findMember(tx, worldId, userId);
    if (member.role !== 'owner') throw badRequest('You are not an owner of this world');
    if (!mayGiveUpOwnership((await ownersOf(tx, worldId)).length)) {
      throw badRequest('You are the only owner. Make someone else an owner first.');
    }
    await tx
      .update(worldMembers)
      .set({ role: 'editor' })
      .where(and(eq(worldMembers.worldId, worldId), eq(worldMembers.userId, userId)));
    await keepAccountOwner(tx, worldId);
    await recordEvent(tx, worldId, {
      kind: 'stepped_down',
      userId,
      role: 'editor',
      detail: `Owner to ${ROLE_LABELS.editor}`,
    });
  });
}

/**
 * Hands the world to another member. They become an owner and the world's account owner, and
 * the one handing over becomes a co-GM, in one transaction so the world is never without an
 * owner. Any other owners stay as they are.
 */
export async function transferOwnership(
  db: DbOrTx,
  worldId: string,
  fromUserId: string,
  toUserId: string,
): Promise<void> {
  if (toUserId === fromUserId) throw badRequest('You already own this world');
  await db.transaction(async (tx) => {
    await lockWorld(tx, worldId);
    await findMember(tx, worldId, toUserId);
    await tx.update(worlds).set({ ownerId: toUserId }).where(eq(worlds.id, worldId));
    await tx
      .update(worldMembers)
      .set({ role: 'owner' })
      .where(and(eq(worldMembers.worldId, worldId), eq(worldMembers.userId, toUserId)));
    await tx
      .update(worldMembers)
      .set({ role: 'editor' })
      .where(and(eq(worldMembers.worldId, worldId), eq(worldMembers.userId, fromUserId)));
    await recordEvent(tx, worldId, {
      kind: 'ownership_transferred',
      userId: toUserId,
      role: 'owner',
      detail: 'Became the owner',
      actorId: fromUserId,
    });
  });
}

/**
 * Just before an account is deleted: if the account holds this world and another owner exists,
 * the world is kept and the longest-standing other owner becomes the account owner. Returns
 * whether it was kept; a world with no other owner is left to be deleted with the account.
 */
export async function passWorldOn(
  db: DbOrTx,
  worldId: string,
  goingUserId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await lockWorld(tx, worldId);
    const heir = (await ownersOf(tx, worldId)).find((o) => o.userId !== goingUserId);
    if (!heir) return false;
    await tx.update(worlds).set({ ownerId: heir.userId }).where(eq(worlds.id, worldId));
    await recordEvent(tx, worldId, {
      kind: 'ownership_transferred',
      userId: heir.userId,
      role: 'owner',
      detail: `Became the account owner when ${await nameOf(tx, goingUserId)} deleted their account`,
    });
    return true;
  });
}

/**
 * Removes someone from a world. An owner can remove others who are not owners; anyone can remove
 * themselves, except the last owner. An owner who wants out leaves, or steps down first.
 */
export async function removeMember(
  db: DbOrTx,
  worldId: string,
  userId: string,
  actorId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockWorld(tx, worldId);
    const member = await findMember(tx, worldId, userId);
    if (member.role === 'owner') {
      if (actorId !== userId) {
        throw badRequest("An owner can't be removed by someone else. They can step down or leave.");
      }
      if (!mayGiveUpOwnership((await ownersOf(tx, worldId)).length)) {
        throw badRequest(
          "The only owner can't leave. Make someone else an owner, or delete the world.",
        );
      }
    }
    await tx
      .delete(worldMembers)
      .where(and(eq(worldMembers.worldId, worldId), eq(worldMembers.userId, userId)));
    if (member.role === 'owner') await keepAccountOwner(tx, worldId);
    await recordEvent(tx, worldId, {
      kind: actorId === userId ? 'left' : 'removed',
      userId,
      role: member.role,
      actorId: actorId === userId ? null : actorId,
    });
  });
}

// ---- Invites (managed by the owner) ----------------------------------------------------------

export async function listInvites(db: DbOrTx, worldId: string): Promise<Invite[]> {
  const rows = await db
    .select()
    .from(worldInvites)
    .where(eq(worldInvites.worldId, worldId))
    .orderBy(desc(worldInvites.createdAt));
  const now = new Date();
  return rows.map((row) => toInvite(row, now));
}

export async function createInvite(
  db: DbOrTx,
  worldId: string,
  userId: string,
  input: z.output<typeof inviteCreateSchema>,
): Promise<Omit<CreatedInvite, 'emailedTo'>> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt =
    input.expiresInDays === null ? null : new Date(Date.now() + input.expiresInDays * 86_400_000);
  const [row] = await db
    .insert(worldInvites)
    .values({
      worldId,
      role: input.role,
      label: input.label,
      tokenHash: hashToken(token),
      maxUses: input.maxUses,
      expiresAt,
      createdBy: userId,
    })
    .returning();
  if (!row) throw new Error('Invite insert returned no row');
  return { ...toInvite(row), token };
}

/** Cancels a link. People who already joined with it stay in the world. */
export async function deleteInvite(db: DbOrTx, worldId: string, inviteId: string): Promise<void> {
  const deleted = await db
    .delete(worldInvites)
    .where(and(eq(worldInvites.id, inviteId), eq(worldInvites.worldId, worldId)))
    .returning({ id: worldInvites.id });
  if (!deleted.length) throw notFound('Invite');
}

// ---- Invitations to an email address ---------------------------------------------------------------

/**
 * Invites one email address with a single-use link. This never looks the address up among
 * accounts, so the answer, the stored row and the time taken are the same whether or not someone
 * has signed up with it. Only the invitee's own list of invitations does that lookup, and only
 * for their confirmed address.
 */
export async function createEmailInvite(
  db: DbOrTx,
  worldId: string,
  userId: string,
  input: z.output<typeof emailInviteCreateSchema>,
): Promise<{ invite: Invite; token: string }> {
  // People already in this world are not invited again. The owner can see this list anyway.
  const [alreadyIn] = await db
    .select({ userId: worldMembers.userId })
    .from(worldMembers)
    .innerJoin(user, eq(user.id, worldMembers.userId))
    .where(and(eq(worldMembers.worldId, worldId), sql`lower(${user.email}) = ${input.email}`));
  if (alreadyIn) throw badRequest('That person is already in this world');

  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + EMAIL_INVITE_EXPIRY_DAYS * 86_400_000);
  return db.transaction(async (tx) => {
    // A new invitation replaces an earlier one that nobody has used, so the list stays short.
    await tx
      .delete(worldInvites)
      .where(
        and(
          eq(worldInvites.worldId, worldId),
          eq(worldInvites.email, input.email),
          eq(worldInvites.uses, 0),
        ),
      );
    const [row] = await tx
      .insert(worldInvites)
      .values({
        worldId,
        role: input.role,
        label: '',
        tokenHash: hashToken(token),
        maxUses: 1,
        expiresAt,
        createdBy: userId,
        email: input.email,
      })
      .returning();
    if (!row) throw new Error('Invite insert returned no row');
    return { invite: toInvite(row), token };
  });
}

type EmailInviteRow = { invite: InviteRow; world: typeof worlds.$inferSelect };

/**
 * Finds an emailed invitation that the person may answer: sent to their confirmed address, for a
 * world that still exists. Anything else is the same "not found", so nobody can probe ids.
 */
async function findInvitationFor(
  db: DbOrTx,
  invitationId: string,
  userId: string,
): Promise<EmailInviteRow> {
  const [row] = await db
    .select({ invite: worldInvites, world: worlds })
    .from(worldInvites)
    .innerJoin(worlds, eq(worlds.id, worldInvites.worldId))
    .where(and(eq(worldInvites.id, invitationId), isNull(worlds.deletedAt)));
  const [account] = await db
    .select({ email: user.email, emailVerified: user.emailVerified })
    .from(user)
    .where(eq(user.id, userId));
  if (!row || !account || !mayAnswerInvitation(row.invite.email, account))
    throw notFound('Invitation');
  return row;
}

/** The invitations waiting for this person: sent to their confirmed address and still open. */
export async function listInvitations(db: DbOrTx, userId: string): Promise<Invitation[]> {
  const [account] = await db
    .select({ email: user.email, emailVerified: user.emailVerified })
    .from(user)
    .where(eq(user.id, userId));
  if (!account?.emailVerified) return [];
  const rows = await db
    .select({ invite: worldInvites, worldName: worlds.name, inviter: user.name })
    .from(worldInvites)
    .innerJoin(worlds, eq(worlds.id, worldInvites.worldId))
    .leftJoin(user, eq(user.id, worldInvites.createdBy))
    .where(
      and(
        sql`lower(${worldInvites.email}) = ${account.email.trim().toLowerCase()}`,
        isNull(worldInvites.declinedAt),
        isNull(worlds.deletedAt),
        lt(worldInvites.uses, sql`coalesce(${worldInvites.maxUses}, 2147483647)`),
        or(isNull(worldInvites.expiresAt), gt(worldInvites.expiresAt, new Date())),
        notExists(
          db
            .select({ one: sql`1` })
            .from(worldMembers)
            .where(
              and(eq(worldMembers.worldId, worldInvites.worldId), eq(worldMembers.userId, userId)),
            ),
        ),
      ),
    )
    .orderBy(desc(worldInvites.createdAt));
  return rows.map((row) => ({
    id: row.invite.id,
    worldName: row.worldName,
    invitedBy: row.inviter ?? 'The owner',
    role: row.invite.role as InviteRole,
    expiresAt: row.invite.expiresAt?.toISOString() ?? null,
    createdAt: row.invite.createdAt.toISOString(),
  }));
}

/** Turns an invitation down. The inviter sees it as declined, and its link stops working. */
export async function declineInvitation(
  db: DbOrTx,
  invitationId: string,
  userId: string,
): Promise<void> {
  const { invite } = await findInvitationFor(db, invitationId, userId);
  if (invite.uses > 0) throw gone(INVITE_STATUS_MESSAGES.used_up);
  await db
    .update(worldInvites)
    .set({ declinedAt: invite.declinedAt ?? new Date() })
    .where(eq(worldInvites.id, invite.id));
}

/** Accepts an invitation from the list: the same join, trail entry and use-claiming as the link. */
export async function acceptInvitation(
  db: DbOrTx,
  invitationId: string,
  userId: string,
): Promise<JoinResult> {
  return db.transaction(async (tx) => {
    const { invite, world } = await findInvitationFor(tx, invitationId, userId);
    const status = inviteStatus(invite);
    if (status !== 'active') throw gone(INVITE_STATUS_MESSAGES[status]);
    return joinWithInvite(tx, invite, world, userId);
  });
}

// ---- Using a link -----------------------------------------------------------------------------

/** What the link is for, so someone can decide before signing in. Reveals nothing else. */
export async function previewInvite(db: DbOrTx, token: string): Promise<InvitePreview> {
  const [row] = await db
    .select({ invite: worldInvites, worldName: worlds.name, inviter: user.name })
    .from(worldInvites)
    .innerJoin(worlds, eq(worlds.id, worldInvites.worldId))
    .leftJoin(user, eq(user.id, worldInvites.createdBy))
    .where(and(eq(worldInvites.tokenHash, hashToken(token)), isNull(worlds.deletedAt)));
  if (!row) throw invalidInvite();

  const status = inviteStatus(row.invite);
  if (status !== 'active') throw gone(INVITE_STATUS_MESSAGES[status]);
  return {
    worldName: row.worldName,
    role: row.invite.role as InviteRole,
    invitedBy: row.inviter ?? 'The owner',
  };
}

/**
 * Adds the person to the world with the link's role. Someone who is already a member keeps the
 * role they have and uses up nothing. The use is claimed with one conditional UPDATE, so two
 * people racing for the last use cannot both win.
 */
export async function acceptInvite(db: DbOrTx, token: string, userId: string): Promise<JoinResult> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ invite: worldInvites, world: worlds })
      .from(worldInvites)
      .innerJoin(worlds, eq(worlds.id, worldInvites.worldId))
      .where(and(eq(worldInvites.tokenHash, hashToken(token)), isNull(worlds.deletedAt)));
    if (!row) throw invalidInvite();
    if (row.invite.declinedAt) throw gone(INVITE_STATUS_MESSAGES.declined);
    return joinWithInvite(tx, row.invite, row.world, userId);
  });
}

/** The join itself, shared by links and by invitations answered in the app. */
async function joinWithInvite(
  tx: DbOrTx,
  invite: InviteRow,
  world: typeof worlds.$inferSelect,
  userId: string,
): Promise<JoinResult> {
  const inserted = await tx
    .insert(worldMembers)
    .values({ worldId: world.id, userId, role: invite.role })
    .onConflictDoNothing()
    .returning({ userId: worldMembers.userId });

  if (!inserted.length) {
    const [existing] = await tx
      .select({ role: worldMembers.role })
      .from(worldMembers)
      .where(and(eq(worldMembers.worldId, world.id), eq(worldMembers.userId, userId)));
    return { world: toWorld(world, existing?.role ?? invite.role), joined: false };
  }

  const now = new Date();
  const claimed = await tx
    .update(worldInvites)
    .set({ uses: sql`${worldInvites.uses} + 1` })
    .where(
      and(
        eq(worldInvites.id, invite.id),
        isNull(worldInvites.declinedAt),
        or(isNull(worldInvites.maxUses), lt(worldInvites.uses, worldInvites.maxUses)),
        or(isNull(worldInvites.expiresAt), gt(worldInvites.expiresAt, now)),
      ),
    )
    .returning({ id: worldInvites.id });
  if (!claimed.length) {
    // Throwing rolls back the membership inserted above.
    const status = inviteStatus(invite, now);
    throw gone(INVITE_STATUS_MESSAGES[status === 'active' ? 'used_up' : status]);
  }
  await recordEvent(tx, world.id, {
    kind: 'joined',
    userId,
    role: invite.role,
    detail: invite.label,
  });
  return { world: toWorld(world, invite.role), joined: true };
}
