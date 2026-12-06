import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  emailInviteCreateSchema,
  idSchema,
  inviteCreateSchema,
  inviteTokenSchema,
  memberUpdateSchema,
  ROLE_LABELS,
  transferOwnershipSchema,
  type Role,
} from '@atlas/shared';
import { db } from '../../db/client';
import { user, worldMembers, worlds } from '../../db/schema';
import { env } from '../../env';
import { inviteEmail, memberJoinedEmail } from '../../lib/email-templates';
import { sendMailSoon } from '../../lib/mailer';
import { limits } from '../../lib/rate-limits';
import { publishActivityDebounced } from '../../lib/world-events';
import { currentUser, currentWorldId, requireRole, requireSession } from '../../plugins/auth-guard';
import {
  acceptInvitation,
  acceptInvite,
  createEmailInvite,
  createInvite,
  declineInvitation,
  deleteInvite,
  listInvitations,
  listInvites,
  listMemberEvents,
  listMembers,
  makeOwner,
  previewInvite,
  removeMember,
  stepDown,
  transferOwnership,
  updateMemberRole,
} from './service';

/** Tells the world's owners that someone came in. A failed send never blocks the join. */
async function tellOwnersOfJoin(
  joiner: { name: string },
  world: { id: string; name: string; slug: string; role: Role },
) {
  // A new member is something the world's feed reports; open pages should ask again.
  publishActivityDebounced(world.id);
  const owners = await db
    .select({ email: user.email })
    .from(worldMembers)
    .innerJoin(user, eq(user.id, worldMembers.userId))
    .where(and(eq(worldMembers.worldId, world.id), eq(worldMembers.role, 'owner')));
  for (const owner of owners) {
    sendMailSoon(
      memberJoinedEmail(owner.email, {
        memberName: joiner.name,
        worldName: world.name,
        roleLabel: ROLE_LABELS[world.role],
        note: '',
        url: `${env.WEB_ORIGIN}/w/${world.slug}/settings/people`,
      }),
    );
  }
}

const memberParams = z.object({ userId: z.string().min(1).max(200) });
const inviteParams = z.object({ id: idSchema });

/** /api/worlds/:worldId — who is in the world and the links that let people in. */
export const memberRoutes: FastifyPluginAsyncZod = async (app) => {
  const ownerOnly = requireRole('owner');

  app.get('/members', { onRequest: ownerOnly }, async (request) =>
    listMembers(db, currentWorldId(request)),
  );

  app.patch(
    '/members/:userId',
    { onRequest: ownerOnly, schema: { params: memberParams, body: memberUpdateSchema } },
    async (request, reply) => {
      await updateMemberRole(
        db,
        currentWorldId(request),
        request.params.userId,
        request.body.role,
        currentUser(request).id,
      );
      return reply.status(204).send();
    },
  );

  // Any member can leave; the last owner cannot, since the world would be left without one.
  // The static `/members/me` is matched ahead of `/members/:userId`.
  app.delete('/members/me', { onRequest: requireRole('player') }, async (request, reply) => {
    const me = currentUser(request).id;
    await removeMember(db, currentWorldId(request), me, me);
    return reply.status(204).send();
  });

  app.delete(
    '/members/:userId',
    { onRequest: ownerOnly, schema: { params: memberParams } },
    async (request, reply) => {
      await removeMember(
        db,
        currentWorldId(request),
        request.params.userId,
        currentUser(request).id,
      );
      return reply.status(204).send();
    },
  );

  // Owners share the world: any owner can make another member an owner, and step down themselves.
  app.post(
    '/members/:userId/make-owner',
    { onRequest: ownerOnly, schema: { params: memberParams } },
    async (request, reply) => {
      await makeOwner(db, currentWorldId(request), request.params.userId, currentUser(request).id);
      return reply.status(204).send();
    },
  );

  app.post('/step-down', { onRequest: ownerOnly }, async (request, reply) => {
    await stepDown(db, currentWorldId(request), currentUser(request).id);
    return reply.status(204).send();
  });

  app.get('/member-events', { onRequest: ownerOnly }, async (request) =>
    listMemberEvents(db, currentWorldId(request)),
  );

  app.post(
    '/transfer-ownership',
    { onRequest: ownerOnly, schema: { body: transferOwnershipSchema } },
    async (request, reply) => {
      await transferOwnership(
        db,
        currentWorldId(request),
        currentUser(request).id,
        request.body.userId,
      );
      return reply.status(204).send();
    },
  );

  app.get('/invites', { onRequest: ownerOnly }, async (request) =>
    listInvites(db, currentWorldId(request)),
  );

  app.post(
    '/invites',
    {
      onRequest: ownerOnly,
      config: limits.inviteCreate,
      schema: { body: inviteCreateSchema },
    },
    async (request, reply) => {
      const worldId = currentWorldId(request);
      const owner = currentUser(request);
      const invite = await createInvite(db, worldId, owner.id, request.body);

      // The secret exists only now, so this is the one chance to put it in an email. A failed
      // send is logged; the link is still shown to the owner, who can pass it on by hand.
      const emailedTo = [...new Set(request.body.emails)];
      if (emailedTo.length) {
        const [world] = await db
          .select({ name: worlds.name })
          .from(worlds)
          .where(eq(worlds.id, worldId));
        for (const to of emailedTo) {
          sendMailSoon(
            inviteEmail(to, {
              inviterName: owner.name,
              worldName: world?.name ?? 'a world',
              roleLabel: ROLE_LABELS[invite.role],
              url: `${env.WEB_ORIGIN}/join/${invite.token}`,
            }),
          );
        }
      }
      return reply
        .status(201)
        .header('cache-control', 'no-store')
        .send({ ...invite, emailedTo });
    },
  );

  // An invitation to one email address. The answer never says whether an account exists.
  app.post(
    '/invites/email',
    {
      onRequest: ownerOnly,
      config: limits.inviteEmail,
      schema: { body: emailInviteCreateSchema },
    },
    async (request, reply) => {
      const worldId = currentWorldId(request);
      const inviter = currentUser(request);
      const { invite, token } = await createEmailInvite(db, worldId, inviter.id, request.body);
      const [world] = await db
        .select({ name: worlds.name })
        .from(worlds)
        .where(eq(worlds.id, worldId));
      sendMailSoon(
        inviteEmail(request.body.email, {
          inviterName: inviter.name,
          worldName: world?.name ?? 'a world',
          roleLabel: ROLE_LABELS[invite.role],
          url: `${env.WEB_ORIGIN}/join/${token}`,
        }),
      );
      return reply.status(201).header('cache-control', 'no-store').send(invite);
    },
  );

  app.delete(
    '/invites/:id',
    { onRequest: ownerOnly, schema: { params: inviteParams } },
    async (request, reply) => {
      await deleteInvite(db, currentWorldId(request), request.params.id);
      return reply.status(204).send();
    },
  );
};

/** /api/invites — using a link. Whoever holds the secret may look at it; joining needs a session. */
export const inviteRoutes: FastifyPluginAsyncZod = async (app) => {
  const params = z.object({ token: inviteTokenSchema });

  app.get('/:token', { config: limits.inviteUse, schema: { params } }, async (request, reply) => {
    const preview = await previewInvite(db, request.params.token);
    return reply.header('cache-control', 'no-store').send(preview);
  });

  app.post(
    '/:token/accept',
    { onRequest: requireSession, config: limits.inviteUse, schema: { params } },
    async (request, reply) => {
      const joiner = currentUser(request);
      const result = await acceptInvite(db, request.params.token, joiner.id);
      if (result.joined) await tellOwnersOfJoin(joiner, result.world);
      return reply.header('cache-control', 'no-store').send(result);
    },
  );
};

/** /api/invitations — invitations sent to the signed-in person's confirmed email address. */
export const invitationRoutes: FastifyPluginAsyncZod = async (app) => {
  const params = z.object({ id: idSchema });

  app.get('/', { onRequest: requireSession }, async (request, reply) =>
    reply
      .header('cache-control', 'no-store')
      .send(await listInvitations(db, currentUser(request).id)),
  );

  app.post(
    '/:id/accept',
    { onRequest: requireSession, config: limits.inviteUse, schema: { params } },
    async (request, reply) => {
      const joiner = currentUser(request);
      const result = await acceptInvitation(db, request.params.id, joiner.id);
      if (result.joined) await tellOwnersOfJoin(joiner, result.world);
      return reply.header('cache-control', 'no-store').send(result);
    },
  );

  app.post(
    '/:id/decline',
    { onRequest: requireSession, config: limits.inviteUse, schema: { params } },
    async (request, reply) => {
      await declineInvitation(db, request.params.id, currentUser(request).id);
      return reply.status(204).send();
    },
  );
};
