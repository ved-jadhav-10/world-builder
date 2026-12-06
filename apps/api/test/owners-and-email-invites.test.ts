import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Invitation, Invite, JoinResult, Member, MemberEvent, World } from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { user, worldInvites, worldMembers, worlds } from '../src/db/schema';
import { outbox } from '../src/lib/mailer';
import { PASSWORD, apiClient, joinWorld, signUp, signUpWithWorld, type TestApp } from './helpers';
import { env } from '../src/env';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());
beforeEach(() => {
  outbox.length = 0;
});

type Gm = Awaited<ReturnType<typeof signUpWithWorld>>;

const membersOf = async (gm: Gm, as = gm.api) => (await as.get(`${gm.w}/members`)).json<Member[]>();
const idOfEmail = async (email: string) => {
  const [row] = await db.select({ id: user.id }).from(user).where(eq(user.email, email));
  return row!.id;
};
const roleOf = async (gm: Gm, email: string) =>
  (await membersOf(gm)).find((m) => m.email === email)?.role;
const eventsOf = async (gm: Gm, as = gm.api) =>
  (await as.get(`${gm.w}/member-events`)).json<MemberEvent[]>();
const accountOwnerOf = async (worldId: string) =>
  (await db.select({ ownerId: worlds.ownerId }).from(worlds).where(eq(worlds.id, worldId)))[0]!
    .ownerId;
const verify = (email: string) =>
  db.update(user).set({ emailVerified: true }).where(eq(user.email, email));
const deleteAccount = (cookie: string) =>
  app.inject({
    method: 'POST',
    url: '/api/auth/delete-user',
    headers: { origin: env.WEB_ORIGIN, cookie },
    payload: { password: PASSWORD },
  });

/** A world with the GM and a second owner (made by the GM). */
async function twoOwners() {
  const gm = await signUpWithWorld(app);
  const second = await joinWorld(app, gm.world.id, 'player');
  const secondId = await idOfEmail(second.email);
  expect((await gm.api.post(`${gm.w}/members/${secondId}/make-owner`)).statusCode).toBe(204);
  return { gm, second, secondId, gmId: await idOfEmail(gm.email) };
}

describe('several owners', () => {
  it('lets an owner make a member an owner, who then manages people too', async () => {
    const { gm, second, secondId } = await twoOwners();
    expect(await roleOf(gm, second.email)).toBe('owner');
    expect(await roleOf(gm, gm.email)).toBe('owner');
    expect((await second.api.get(`${gm.w}/members`)).statusCode).toBe(200);
    expect((await second.api.get('/worlds')).json<World[]>()[0]!.role).toBe('owner');

    expect((await eventsOf(gm))[0]).toMatchObject({
      kind: 'made_owner',
      userName: 'player member',
      role: 'owner',
      actorName: 'Test User',
    });
    // Making an owner again changes nothing and adds no trail line.
    const before = (await eventsOf(gm)).length;
    expect((await gm.api.post(`${gm.w}/members/${secondId}/make-owner`)).statusCode).toBe(204);
    expect((await eventsOf(gm)).length).toBe(before);

    // The new owner can make a third, and delete the world like any owner.
    const third = await joinWorld(app, gm.world.id, 'reader');
    const thirdId = await idOfEmail(third.email);
    expect((await second.api.post(`${gm.w}/members/${thirdId}/make-owner`)).statusCode).toBe(204);
    expect((await third.api.delete(gm.w)).statusCode).toBe(204);
  });

  it('is for owners only, never in a preview, and refuses strangers and non-members', async () => {
    const gm = await signUpWithWorld(app);
    const coGm = await joinWorld(app, gm.world.id, 'editor');
    const player = await joinWorld(app, gm.world.id, 'player');
    const playerId = await idOfEmail(player.email);
    const stranger = await signUp(app);

    expect((await coGm.api.post(`${gm.w}/members/${playerId}/make-owner`)).statusCode).toBe(403);
    expect((await player.api.post(`${gm.w}/members/${playerId}/make-owner`)).statusCode).toBe(403);
    expect((await stranger.api.post(`${gm.w}/members/${playerId}/make-owner`)).statusCode).toBe(
      404,
    );
    const previewing = apiClient(app, gm.cookie, { 'x-view-as': 'player' });
    expect((await previewing.post(`${gm.w}/members/${playerId}/make-owner`)).statusCode).toBe(403);
    expect((await previewing.post(`${gm.w}/step-down`)).statusCode).toBe(403);
    expect((await gm.api.post(`${gm.w}/members/nobody/make-owner`)).statusCode).toBe(404);
    expect(await roleOf(gm, player.email)).toBe('player');
  });

  it('lets an owner step down to co-GM while another owner remains', async () => {
    const { gm, second } = await twoOwners();
    expect((await second.api.post(`${gm.w}/step-down`)).statusCode).toBe(204);
    expect(await roleOf(gm, second.email)).toBe('editor');
    expect((await second.api.get(`${gm.w}/members`)).statusCode).toBe(403);
    expect((await eventsOf(gm))[0]).toMatchObject({
      kind: 'stepped_down',
      role: 'editor',
      detail: 'Owner to Co-GM',
    });
    // Now the GM is the only owner and cannot step down.
    const res = await gm.api.post(`${gm.w}/step-down`);
    expect(res.statusCode).toBe(400);
    expect(await roleOf(gm, gm.email)).toBe('owner');
    // A co-GM is not an owner, so stepping down is refused outright.
    expect((await second.api.post(`${gm.w}/step-down`)).statusCode).toBe(403);
  });

  it('never leaves a world without an owner, even when two step down at once', async () => {
    const { gm, second } = await twoOwners();
    const results = await Promise.all([
      gm.api.post(`${gm.w}/step-down`),
      second.api.post(`${gm.w}/step-down`),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([204, 400]);
    const owners = (await db
      .select({ userId: worldMembers.userId })
      .from(worldMembers)
      .where(and(eq(worldMembers.worldId, gm.world.id), eq(worldMembers.role, 'owner')))) as {
      userId: string;
    }[];
    expect(owners).toHaveLength(1);
    expect(await accountOwnerOf(gm.world.id)).toBe(owners[0]!.userId);
  });

  it('protects the last owner from demotion, removal and leaving', async () => {
    const gm = await signUpWithWorld(app);
    const gmId = await idOfEmail(gm.email);
    expect((await gm.api.patch(`${gm.w}/members/${gmId}`, { role: 'player' })).statusCode).toBe(
      400,
    );
    expect((await gm.api.delete(`${gm.w}/members/${gmId}`)).statusCode).toBe(400);
    expect((await gm.api.delete(`${gm.w}/members/me`)).statusCode).toBe(400);
    expect((await gm.api.post(`${gm.w}/step-down`)).statusCode).toBe(400);
    expect(await roleOf(gm, gm.email)).toBe('owner');
  });

  it('does not let one owner demote or remove another, but they can leave', async () => {
    const { gm, second, secondId, gmId } = await twoOwners();
    expect((await gm.api.patch(`${gm.w}/members/${secondId}`, { role: 'reader' })).statusCode).toBe(
      400,
    );
    expect((await gm.api.delete(`${gm.w}/members/${secondId}`)).statusCode).toBe(400);
    expect(await roleOf(gm, second.email)).toBe('owner');

    // The account owner leaves: the other owner takes the account over, and the world stays.
    expect(await accountOwnerOf(gm.world.id)).toBe(gmId);
    expect((await gm.api.delete(`${gm.w}/members/me`)).statusCode).toBe(204);
    expect(await accountOwnerOf(gm.world.id)).toBe(secondId);
    expect((await eventsOf(gm, second.api))[0]).toMatchObject({ kind: 'left' });
    // And now the one who is left is the last owner.
    expect((await second.api.delete(`${gm.w}/members/me`)).statusCode).toBe(400);
  });

  it('moves the account owner along when the account owner steps down', async () => {
    const { gm, second, secondId, gmId } = await twoOwners();
    expect(await accountOwnerOf(gm.world.id)).toBe(gmId);
    expect((await gm.api.post(`${gm.w}/step-down`)).statusCode).toBe(204);
    expect(await accountOwnerOf(gm.world.id)).toBe(secondId);
    expect(await roleOf({ ...gm, api: second.api }, gm.email)).toBe('editor');
  });

  it('hands the world over with several owners: the target holds the account, the giver steps down', async () => {
    const { gm, second, secondId } = await twoOwners();
    const heir = await joinWorld(app, gm.world.id, 'player');
    const heirId = await idOfEmail(heir.email);
    expect((await gm.api.post(`${gm.w}/transfer-ownership`, { userId: heirId })).statusCode).toBe(
      204,
    );
    expect(await accountOwnerOf(gm.world.id)).toBe(heirId);
    const members = await membersOf(gm, heir.api);
    expect(members.find((m) => m.userId === heirId)!.role).toBe('owner');
    expect(members.find((m) => m.userId === secondId)!.role).toBe('owner');
    expect(members.find((m) => m.email === gm.email)!.role).toBe('editor');
    expect((await gm.api.get(`${gm.w}/members`)).statusCode).toBe(403);
    expect((await second.api.get(`${gm.w}/members`)).statusCode).toBe(200);

    // Another owner can also hand it on (to someone already an owner), and steps down.
    expect(
      (await second.api.post(`${gm.w}/transfer-ownership`, { userId: heirId })).statusCode,
    ).toBe(204);
    expect(await roleOf({ ...gm, api: heir.api }, second.email)).toBe('editor');
    // Refusals still hold.
    expect((await heir.api.post(`${gm.w}/transfer-ownership`, { userId: heirId })).statusCode).toBe(
      400,
    );
  });

  it('keeps invite links from ever making an owner', async () => {
    const gm = await signUpWithWorld(app);
    expect((await gm.api.post(`${gm.w}/invites`, { role: 'owner' })).statusCode).toBe(400);
    expect(
      (await gm.api.post(`${gm.w}/invites/email`, { email: 'x@example.com', role: 'owner' }))
        .statusCode,
    ).toBe(400);
    await expect(
      db.insert(worldInvites).values({
        worldId: gm.world.id,
        role: 'owner',
        tokenHash: randomUUID(),
        email: 'x@example.com',
      }),
    ).rejects.toThrow();
  });
});

describe('deleting an account that co-owns worlds', () => {
  it('keeps a co-owned world and hands it to the longest-standing other owner', async () => {
    const gm = await signUpWithWorld(app, 'Shared');
    const first = await joinWorld(app, gm.world.id, 'player');
    const firstId = await idOfEmail(first.email);
    const later = await joinWorld(app, gm.world.id, 'editor');
    const laterId = await idOfEmail(later.email);
    // The one who joined later becomes an owner first; the earlier member second.
    await gm.api.post(`${gm.w}/members/${laterId}/make-owner`);
    await gm.api.post(`${gm.w}/members/${firstId}/make-owner`);
    const sole = (await gm.api.post('/worlds', { name: 'Mine alone' })).json<World>();

    const preview = await gm.api.get('/account/deletion-preview');
    expect(preview.json()).toEqual({ deleted: ['Mine alone'], kept: ['Shared'] });

    const done = await deleteAccount(gm.cookie);
    expect(done.statusCode, done.body).toBe(200);

    // `first` joined before `later`, so they take the account over even though made owner second.
    expect(await accountOwnerOf(gm.world.id)).toBe(firstId);
    expect(await db.select().from(worlds).where(eq(worlds.id, sole.id))).toHaveLength(0);
    const worldsOfFirst = (await first.api.get('/worlds')).json<World[]>();
    expect(worldsOfFirst.map((w) => w.name)).toEqual(['Shared']);
    expect(worldsOfFirst[0]!.role).toBe('owner');

    const events = await eventsOf(gm, first.api);
    expect(events.find((e) => e.kind === 'ownership_transferred')).toMatchObject({
      userName: 'player member',
      role: 'owner',
      detail: 'Became the account owner when Test User deleted their account',
    });
    // The new account owner can keep running the world.
    expect((await first.api.get(`${gm.w}/members`)).statusCode).toBe(200);
  });

  it('still deletes a world whose only owner goes, and lists only those', async () => {
    const gm = await signUpWithWorld(app, 'Doomed');
    await joinWorld(app, gm.world.id, 'editor');
    expect((await gm.api.get('/account/deletion-preview')).json()).toEqual({
      deleted: ['Doomed'],
      kept: [],
    });
    expect((await deleteAccount(gm.cookie)).statusCode).toBe(200);
    expect(await db.select().from(worlds).where(eq(worlds.id, gm.world.id))).toHaveLength(0);
  });

  it('keeps a world the person co-owns but does not hold', async () => {
    const { gm, second } = await twoOwners();
    expect((await second.api.get('/account/deletion-preview')).json()).toEqual({
      deleted: [],
      kept: [],
    });
    expect((await deleteAccount(second.cookie)).statusCode).toBe(200);
    expect(await roleOf(gm, gm.email)).toBe('owner');
    expect(await accountOwnerOf(gm.world.id)).toBe(await idOfEmail(gm.email));
  });
});

describe('inviting by email', () => {
  /** The token in the join link of the last email sent. */
  const tokenInOutbox = () => /\/join\/([A-Za-z0-9_-]+)/.exec(outbox.at(-1)!.text)![1]!;
  const invite = (gm: Gm, email: string, role = 'player', as = gm.api) =>
    as.post(`${gm.w}/invites/email`, { email, role });

  it('stores a single-use invite for the tidied address and emails the join link', async () => {
    const gm = await signUpWithWorld(app, 'Aerth');
    const res = await invite(gm, '  New.Person@Example.COM ', 'reader');
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json<Invite>();
    expect(body).toMatchObject({
      email: 'new.person@example.com',
      role: 'reader',
      maxUses: 1,
      uses: 0,
      status: 'active',
    });
    expect(res.body).not.toContain('token');
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ to: 'new.person@example.com' });
    expect(outbox[0]!.subject).toContain('invited you to Aerth');
    expect(outbox[0]!.text).toContain(`${env.WEB_ORIGIN}/join/`);

    const list = (await gm.api.get(`${gm.w}/invites`)).json<Invite[]>();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: body.id, email: 'new.person@example.com' });
    // The link in the email works like any invite link.
    const joiner = await signUp(app);
    const joined = await joiner.api.post(`/invites/${tokenInOutbox()}/accept`);
    expect(joined.json<JoinResult>()).toMatchObject({ joined: true, world: { role: 'reader' } });
  });

  it('is the owner only, refuses bad input and people already in the world', async () => {
    const gm = await signUpWithWorld(app);
    const coGm = await joinWorld(app, gm.world.id, 'editor');
    expect((await invite(gm, 'a@example.com', 'player', coGm.api)).statusCode).toBe(403);
    expect((await invite(gm, 'not-an-email')).statusCode).toBe(400);
    expect((await invite(gm, 'a@example.com', 'owner')).statusCode).toBe(400);
    expect((await invite(gm, coGm.email.toUpperCase())).statusCode).toBe(400);
    expect(outbox).toHaveLength(0);
    const previewing = apiClient(app, gm.cookie, { 'x-view-as': 'player' });
    expect(
      (await previewing.post(`${gm.w}/invites/email`, { email: 'a@example.com', role: 'player' }))
        .statusCode,
    ).toBe(403);
  });

  it('shows the invitation in the app only to the verified matching account', async () => {
    const gm = await signUpWithWorld(app, 'Aerth');
    const guest = await signUp(app, 'Guest');
    const other = await signUp(app, 'Other');
    await verify(other.email);
    await invite(gm, guest.email, 'player');

    // The address exists but is not confirmed: nothing to see, nothing to answer.
    expect((await guest.api.get('/invitations')).json()).toEqual([]);
    const id = (await gm.api.get(`${gm.w}/invites`)).json<Invite[]>()[0]!.id;
    expect((await guest.api.post(`/invitations/${id}/accept`)).statusCode).toBe(404);
    expect((await guest.api.post(`/invitations/${id}/decline`)).statusCode).toBe(404);

    await verify(guest.email);
    const mine = (await guest.api.get('/invitations')).json<Invitation[]>();
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      id,
      worldName: 'Aerth',
      invitedBy: 'Test User',
      role: 'player',
    });
    expect(JSON.stringify(mine)).not.toContain('token');

    // A different verified account sees none of it and cannot answer.
    expect((await other.api.get('/invitations')).json()).toEqual([]);
    expect((await other.api.post(`/invitations/${id}/accept`)).statusCode).toBe(404);
    expect((await other.api.post(`/invitations/${id}/decline`)).statusCode).toBe(404);
    expect((await apiClient(app, 'x=y').get('/invitations')).statusCode).toBe(401);
    expect((await other.api.get(`/worlds`)).json<World[]>()).toHaveLength(0);
  });

  it('accepts into the world with the invited role, with the same trail and notice as a link', async () => {
    const gm = await signUpWithWorld(app, 'Aerth');
    const guest = await signUp(app, 'Pippa Guest');
    await verify(guest.email);
    await invite(gm, guest.email.toUpperCase(), 'editor');
    outbox.length = 0;

    const id = (await guest.api.get('/invitations')).json<Invitation[]>()[0]!.id;
    const res = await guest.api.post(`/invitations/${id}/accept`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<JoinResult>()).toMatchObject({
      joined: true,
      world: { id: gm.world.id, role: 'editor' },
    });
    expect(await roleOf(gm, guest.email)).toBe('editor');
    expect((await eventsOf(gm))[0]).toMatchObject({
      kind: 'joined',
      userName: 'Pippa Guest',
      role: 'editor',
    });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ to: gm.email });
    expect(outbox[0]!.subject).toContain('Pippa Guest joined');
    expect((await guest.api.get('/invitations')).json()).toEqual([]);
    expect((await gm.api.get(`${gm.w}/invites`)).json<Invite[]>()[0]).toMatchObject({
      uses: 1,
      status: 'used_up',
    });
  });

  it('cannot be used twice, by the person or through the link', async () => {
    const gm = await signUpWithWorld(app);
    const guest = await signUp(app);
    await verify(guest.email);
    await invite(gm, guest.email);
    const link = tokenInOutbox();
    const id = (await guest.api.get('/invitations')).json<Invitation[]>()[0]!.id;

    expect((await guest.api.post(`/invitations/${id}/accept`)).statusCode).toBe(200);
    expect((await guest.api.post(`/invitations/${id}/accept`)).statusCode).toBe(410);
    // Someone else holding the link finds it used up.
    const late = await signUp(app);
    expect((await late.api.post(`/invites/${link}/accept`)).statusCode).toBe(410);
    expect((await late.api.get(`/worlds`)).json<World[]>()).toHaveLength(0);
    // And a used invitation cannot be declined afterwards.
    expect((await guest.api.post(`/invitations/${id}/decline`)).statusCode).toBe(410);
    expect(await roleOf(gm, guest.email)).toBe('player');
  });

  it('can be declined, which the inviter sees and which kills the link', async () => {
    const gm = await signUpWithWorld(app);
    const guest = await signUp(app);
    await verify(guest.email);
    await invite(gm, guest.email);
    const link = tokenInOutbox();
    const id = (await guest.api.get('/invitations')).json<Invitation[]>()[0]!.id;

    expect((await guest.api.post(`/invitations/${id}/decline`)).statusCode).toBe(204);
    expect((await guest.api.get('/invitations')).json()).toEqual([]);
    expect((await gm.api.get(`${gm.w}/invites`)).json<Invite[]>()[0]).toMatchObject({
      email: guest.email,
      status: 'declined',
    });
    expect((await guest.api.post(`/invitations/${id}/accept`)).statusCode).toBe(410);
    expect((await guest.api.post(`/invites/${link}/accept`)).statusCode).toBe(410);
    expect((await app.inject({ method: 'GET', url: `/api/invites/${link}` })).statusCode).toBe(410);
    expect(await roleOf(gm, guest.email)).toBeUndefined();

    // A fresh invitation after a decline works again.
    await invite(gm, guest.email);
    expect((await guest.api.get('/invitations')).json<Invitation[]>()).toHaveLength(1);
  });

  it('can be cancelled by the inviter, and expired ones drop out of the list', async () => {
    const gm = await signUpWithWorld(app);
    const guest = await signUp(app);
    await verify(guest.email);
    await invite(gm, guest.email);
    const id = (await guest.api.get('/invitations')).json<Invitation[]>()[0]!.id;
    expect((await gm.api.delete(`${gm.w}/invites/${id}`)).statusCode).toBe(204);
    expect((await guest.api.get('/invitations')).json()).toEqual([]);
    expect((await guest.api.post(`/invitations/${id}/accept`)).statusCode).toBe(404);

    await invite(gm, guest.email);
    await db
      .update(worldInvites)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(worldInvites.email, guest.email));
    expect((await guest.api.get('/invitations')).json()).toEqual([]);
    const expiredId = (await gm.api.get(`${gm.w}/invites`)).json<Invite[]>()[0]!.id;
    expect((await guest.api.post(`/invitations/${expiredId}/accept`)).statusCode).toBe(410);
  });

  it('replaces an earlier unused invitation to the same address', async () => {
    const gm = await signUpWithWorld(app);
    await invite(gm, 'again@example.com', 'player');
    await invite(gm, 'AGAIN@example.com', 'reader');
    const list = (await gm.api.get(`${gm.w}/invites`)).json<Invite[]>();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ role: 'reader' });
  });

  it('does not reveal whether an account exists with that address', async () => {
    const gm = await signUpWithWorld(app, 'Aerth');
    const real = await signUp(app, 'Real Person');
    await verify(real.email);
    const unknown = `${randomUUID()}@nowhere.test`;

    // Everything in the answer except the values that are different for every invitation.
    const shape = (res: { statusCode: number; json: () => Invite }) => {
      const { id, createdAt, expiresAt, email, ...rest } = res.json();
      return {
        status: res.statusCode,
        rest,
        filled: Boolean(id && createdAt && expiresAt && email),
      };
    };
    const known = await invite(gm, real.email);
    const knownMail = outbox.splice(0);
    const missing = await invite(gm, unknown);
    const missingMail = outbox.splice(0);

    expect(known.statusCode).toBe(missing.statusCode);
    expect(Object.keys(known.json()).sort()).toEqual(Object.keys(missing.json()).sort());
    expect(shape(known)).toEqual(shape(missing));
    // The same single email goes out either way, with the same subject and wording.
    expect(knownMail).toHaveLength(1);
    expect(missingMail).toHaveLength(1);
    expect(knownMail[0]!.subject).toBe(missingMail[0]!.subject);
    expect(knownMail[0]!.text.replace(/\/join\/\S+/, '')).toBe(
      missingMail[0]!.text.replace(/\/join\/\S+/, ''),
    );
    // The pending list shows both in the same way.
    const list = (await gm.api.get(`${gm.w}/invites`)).json<Invite[]>();
    expect(list).toHaveLength(2);
    expect(new Set(list.map((i) => `${i.status}|${i.role}|${i.maxUses}|${i.uses}`)).size).toBe(1);
    // Neither invitee is told anything until they sign in with a confirmed address.
    const stranger = await signUp(app);
    await verify(stranger.email);
    expect((await stranger.api.get('/invitations')).json()).toEqual([]);
  });

  it('is rate limited per owner', async () => {
    const limited = await buildApp({ rateLimits: true });
    try {
      const gm = await signUpWithWorld(limited);
      let last;
      for (let i = 0; i < 21; i++) {
        last = await gm.api.post(`${gm.w}/invites/email`, {
          email: `p${i}-${randomUUID()}@example.com`,
          role: 'player',
        });
        if (i < 20) expect(last.statusCode).toBe(201);
      }
      expect(last!.statusCode).toBe(429);
    } finally {
      await limited.close();
    }
  });
});
