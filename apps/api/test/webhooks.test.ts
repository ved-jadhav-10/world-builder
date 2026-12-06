import { randomInt, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type {
  Entity,
  EntryPostResult,
  Handout,
  RollLogEntry,
  RollTable,
  WebhookTestResult,
  WorldWebhook,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { worldWebhooks } from '../src/db/schema';
import { outbox, testOutcome, type DiscordPost } from '../src/lib/discord-sender';
import { openSecret } from '../src/lib/secret-box';
import { flushDiscordPosts, POSTS_PER_MINUTE } from '../src/modules/webhooks/service';
import { apiClient, joinWorld, multipartForm, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());
afterEach(() => {
  testOutcome.mode = 'ok';
  testOutcome.status = 204;
});

/** A fresh, valid-looking address each time, so one test's posts are told apart from another's. */
function discordUrl() {
  const id = `${randomInt(1, 9)}${Array.from({ length: 17 }, () => randomInt(0, 10)).join('')}`;
  const token = randomUUID().replace(/-/g, '') + 'TokenSecret_-xyz';
  return { id, token, url: `https://discord.com/api/webhooks/${id}/${token}` };
}

const postsTo = (url: string): DiscordPost[] => outbox.filter((post) => post.url === url);
const textOf = (post: DiscordPost) => JSON.stringify(post.message);

const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

async function setup() {
  const ctx = await signUpWithWorld(app);
  const player = await joinWorld(app, ctx.world.id, 'player');
  const reader = await joinWorld(app, ctx.world.id, 'reader');
  const commenter = await joinWorld(app, ctx.world.id, 'commenter');
  const coGm = await joinWorld(app, ctx.world.id, 'editor');
  const preview = apiClient(app, ctx.cookie, { 'x-view-as': 'player' });
  const hook = async (extra: object = {}) => {
    const address = discordUrl();
    const res = await ctx.api.post(`${ctx.w}/webhooks`, {
      label: 'Table channel',
      url: address.url,
      ...extra,
    });
    expect(res.statusCode, res.body).toBe(201);
    return { ...address, hook: res.json<WorldWebhook>() };
  };
  return { ...ctx, player, reader, commenter, coGm, preview, hook };
}

describe('discord webhooks: settings', () => {
  it('lets the owner and co-GMs manage channels, and nobody else', async () => {
    const { api, w, coGm, player, reader, commenter, preview, hook } = await setup();
    const { hook: made } = await hook({ events: ['roll_shared'] });
    expect(made).toMatchObject({
      label: 'Table channel',
      events: ['roll_shared'],
      enabled: true,
      lastStatus: null,
      lastError: null,
      lastSentAt: null,
    });
    expect((await api.get(`${w}/webhooks`)).json<WorldWebhook[]>()).toHaveLength(1);

    // A co-GM may look and change; a player, reader or commenter may not even look.
    expect((await coGm.api.get(`${w}/webhooks`)).statusCode).toBe(200);
    expect(
      (
        await coGm.api.patch(`${w}/webhooks/${made.id}`, { label: 'Renamed', enabled: false })
      ).json<WorldWebhook>(),
    ).toMatchObject({ label: 'Renamed', enabled: false });
    for (const who of [player, reader, commenter]) {
      expect((await who.api.get(`${w}/webhooks`)).statusCode).toBe(403);
      expect((await who.api.post(`${w}/webhooks`, { label: 'x', url: 'y' })).statusCode).toBe(403);
      expect(
        (await who.api.patch(`${w}/webhooks/${made.id}`, { label: 'Hacked' })).statusCode,
      ).toBe(403);
      expect((await who.api.delete(`${w}/webhooks/${made.id}`)).statusCode).toBe(403);
      expect((await who.api.post(`${w}/webhooks/${made.id}/test`)).statusCode).toBe(403);
    }

    // Previewing as a player is read-only, and shows the GM's settings to nobody.
    expect((await preview.get(`${w}/webhooks`)).statusCode).toBe(403);
    const { url } = discordUrl();
    expect((await preview.post(`${w}/webhooks`, { label: 'Nope', url })).statusCode).toBe(403);
    expect((await preview.delete(`${w}/webhooks/${made.id}`)).statusCode).toBe(403);

    expect((await api.delete(`${w}/webhooks/${made.id}`)).statusCode).toBe(204);
    expect((await api.get(`${w}/webhooks`)).json<WorldWebhook[]>()).toEqual([]);
    expect((await api.delete(`${w}/webhooks/${made.id}`)).statusCode).toBe(404);
  });

  it('refuses addresses that are not a plain Discord webhook', async () => {
    const { api, w } = await setup();
    const { id, token } = discordUrl();
    for (const url of [
      `http://discord.com/api/webhooks/${id}/${token}`,
      `https://discord.com.evil.test/api/webhooks/${id}/${token}`,
      `https://discord.com@evil.test/api/webhooks/${id}/${token}`,
      `https://discord.com:8443/api/webhooks/${id}/${token}`,
      `https://discord.com/api/webhooks/${id}/${token}/extra`,
      `https://discord.com/api/webhooks/${id}/${token}?wait=true`,
      'https://example.com/hook',
      'not an address',
    ]) {
      const res = await api.post(`${w}/webhooks`, { label: 'Bad', url });
      expect(res.statusCode, url).toBe(400);
    }
    expect((await api.get(`${w}/webhooks`)).json<WorldWebhook[]>()).toEqual([]);
  });

  it('never sends the address back, and keeps it encrypted in the database', async () => {
    const { api, w, hook } = await setup();
    const { hook: made, id, token, url } = await hook();
    expect(made.maskedUrl).toBe(`discord.com/api/webhooks/${id.slice(0, 4)}…/••••`);
    const listed = await api.get(`${w}/webhooks`);
    for (const body of [JSON.stringify(made), listed.body]) {
      expect(body).not.toContain(token);
      expect(body).not.toContain(id);
    }

    const [row] = await db.select().from(worldWebhooks).where(eq(worldWebhooks.id, made.id));
    expect(row!.urlCiphertext).not.toContain(token);
    expect(row!.urlCiphertext).not.toContain(id);
    expect(row!.urlCiphertext).not.toContain('discord.com');
    expect(openSecret(row!.urlCiphertext)).toBe(url);

    // Editing replaces the address; the new one is masked too.
    const next = discordUrl();
    const patched = await api.patch(`${w}/webhooks/${made.id}`, { url: next.url });
    expect(patched.statusCode, patched.body).toBe(200);
    expect(patched.body).not.toContain(next.token);
    const [after] = await db.select().from(worldWebhooks).where(eq(worldWebhooks.id, made.id));
    expect(openSecret(after!.urlCiphertext)).toBe(next.url);
    expect(
      (await api.patch(`${w}/webhooks/${made.id}`, { url: 'https://evil.test/x' })).statusCode,
    ).toBe(400);
    const [kept] = await db.select().from(worldWebhooks).where(eq(worldWebhooks.id, made.id));
    expect(openSecret(kept!.urlCiphertext)).toBe(next.url);
  });

  it('allows at most five channels per world', async () => {
    const { api, w, hook } = await setup();
    for (let i = 0; i < 5; i += 1) await hook({ label: `Channel ${i}` });
    const { url } = discordUrl();
    const sixth = await api.post(`${w}/webhooks`, { label: 'One too many', url });
    expect(sixth.statusCode).toBe(400);
    expect(sixth.json<{ message: string }>().message).toContain('5');
    expect((await api.get(`${w}/webhooks`)).json<WorldWebhook[]>()).toHaveLength(5);
  });

  it('sends a test message and records what Discord answered', async () => {
    const { api, w, world, hook } = await setup();
    const { hook: made, url } = await hook();
    const ok = await api.post(`${w}/webhooks/${made.id}/test`);
    expect(ok.json<WebhookTestResult>()).toEqual({ ok: true, status: 204, error: null });
    const sent = postsTo(url);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.message.content).toBe(`Atlas & Ink is connected to ${world.name}`);
    expect(sent[0]!.message.allowed_mentions).toEqual({ parse: [] });
    const listed = (await api.get(`${w}/webhooks`)).json<WorldWebhook[]>()[0]!;
    expect(listed).toMatchObject({ lastStatus: 204, lastError: null });
    expect(listed.lastSentAt).not.toBeNull();

    testOutcome.mode = 'status';
    testOutcome.status = 404;
    const gone = await api.post(`${w}/webhooks/${made.id}/test`);
    expect(gone.statusCode).toBe(200);
    expect(gone.json<WebhookTestResult>()).toMatchObject({ ok: false, status: 404 });
    expect((await api.get(`${w}/webhooks`)).json<WorldWebhook[]>()[0]).toMatchObject({
      lastStatus: 404,
    });
  });
});

describe('discord webhooks: handouts', () => {
  const png = () =>
    sharp({ create: { width: 40, height: 30, channels: 3, background: '#335577' } })
      .png()
      .toBuffer();

  it('posts a handout once, when it is shown to players, without anything the GM keeps', async () => {
    const { api, w, typeId, hook } = await setup();
    const { url } = await hook();
    const duke = await api.post(`${w}/entities`, {
      typeId: typeId('character'),
      name: 'Duke Hidden Name',
      visibility: 'gm',
    });
    const dukeId = duke.json<Entity>().id;
    const made = await api.post(`${w}/handouts`, {
      title: 'A torn letter',
      body: 'Meet me at the mill.',
      entityId: dukeId,
    });
    expect(made.statusCode, made.body).toBe(201);
    const handout = made.json<Handout>();
    await flushDiscordPosts();
    expect(postsTo(url)).toHaveLength(0);

    const shown = await api.patch(`${w}/handouts/${handout.id}`, { visibility: 'player' });
    expect(shown.statusCode, shown.body).toBe(200);
    await flushDiscordPosts();
    const sent = postsTo(url);
    expect(sent).toHaveLength(1);
    const text = textOf(sent[0]!);
    expect(text).toContain('A torn letter');
    expect(text).toContain('Meet me at the mill.');
    expect(text).not.toContain('Duke Hidden Name');
    expect(sent[0]!.message.allowed_mentions).toEqual({ parse: [] });
    expect(sent[0]!.file).toBeUndefined();

    // Editing it, or showing it to a wider audience, is not a new reveal.
    await api.patch(`${w}/handouts/${handout.id}`, { title: 'A torn, stained letter' });
    await api.patch(`${w}/handouts/${handout.id}`, { visibility: 'public' });
    await flushDiscordPosts();
    expect(postsTo(url)).toHaveLength(1);

    // Hiding it and showing it again is.
    await api.patch(`${w}/handouts/${handout.id}`, { visibility: 'gm' });
    await api.patch(`${w}/handouts/${handout.id}`, { visibility: 'player' });
    await flushDiscordPosts();
    expect(postsTo(url)).toHaveLength(2);
  });

  it('attaches the picture, and skips handouts only readers can see', async () => {
    const { api, w, cookie, hook } = await setup();
    const { url } = await hook();
    const handout = (await api.post(`${w}/handouts`, { title: 'A map scrap' })).json<Handout>();
    const form = multipartForm({}, { name: 'h.png', type: 'image/png', data: await png() });
    const up = await app.inject({
      method: 'POST',
      url: `/api${w}/handouts/${handout.id}/image`,
      headers: { cookie, ...form.headers },
      payload: form.payload,
    });
    expect(up.statusCode, up.body).toBe(200);

    // Shown to readers alone, it is not for the players' channel.
    await api.patch(`${w}/handouts/${handout.id}`, { visibility: 'reader' });
    await flushDiscordPosts();
    expect(postsTo(url)).toHaveLength(0);

    await api.patch(`${w}/handouts/${handout.id}`, { visibility: 'gm' });
    await api.patch(`${w}/handouts/${handout.id}`, { visibility: 'player' });
    await flushDiscordPosts();
    const sent = postsTo(url);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.file).toMatchObject({ name: 'handout.webp', contentType: 'image/webp' });
    expect(sent[0]!.file!.data.length).toBeGreaterThan(0);
    expect(sent[0]!.message.embeds![0]!.image).toEqual({ url: 'attachment://handout.webp' });
  });

  it('posts a handout that is created already shown, and honours the channel’s choices', async () => {
    const { api, w, hook } = await setup();
    const { url: wanted } = await hook({ events: ['handout_shown'] });
    const { url: other } = await hook({ events: ['roll_shared'] });
    const { url: off } = await hook({ enabled: false });
    const res = await api.post(`${w}/handouts`, { title: 'Wanted poster', visibility: 'player' });
    expect(res.statusCode, res.body).toBe(201);
    await flushDiscordPosts();
    expect(postsTo(wanted)).toHaveLength(1);
    expect(postsTo(other)).toHaveLength(0);
    expect(postsTo(off)).toHaveLength(0);
  });
});

describe('discord webhooks: rolls', () => {
  it('posts a shared roll, and nothing for a roll kept to the GM', async () => {
    const { api, w, hook } = await setup();
    const user = 'Test User';
    const { url } = await hook({ events: ['roll_shared'] });
    const table = (
      await api.post(`${w}/tables`, {
        name: 'Wandering monsters',
        rows: [{ weight: 1, text: '2 goblins' }],
      })
    ).json<RollTable>();

    const quiet = await api.post(`${w}/tables/${table.id}/roll`, { visibility: 'gm' });
    expect(quiet.statusCode, quiet.body).toBe(200);
    expect((await api.post(`${w}/dice/roll`, { expression: '1d20' })).statusCode).toBe(200);
    await flushDiscordPosts();
    expect(postsTo(url)).toHaveLength(0);

    const shared = await api.post(`${w}/tables/${table.id}/roll`, { visibility: 'player' });
    expect(shared.json<RollLogEntry>().visibility).toBe('player');
    await flushDiscordPosts();
    expect(postsTo(url)).toHaveLength(1);
    expect(postsTo(url)[0]!.message.content).toBe(
      `${user} rolled on Wandering monsters: 2 goblins`,
    );
    expect(postsTo(url)[0]!.message.allowed_mentions).toEqual({ parse: [] });

    const dice = await api.post(`${w}/dice/roll`, { expression: '1d2', visibility: 'player' });
    expect(dice.statusCode, dice.body).toBe(200);
    await flushDiscordPosts();
    expect(postsTo(url)).toHaveLength(2);
    expect(postsTo(url)[1]!.message.content).toContain(`${user} rolled 1d2`);
  });

  it('stays under twenty posts a minute to one channel', async () => {
    const { api, w, hook } = await setup();
    const { hook: made, url } = await hook({ events: ['roll_shared'] });
    for (let i = 0; i < POSTS_PER_MINUTE + 2; i += 1) {
      const res = await api.post(`${w}/dice/roll`, { expression: '1d4', visibility: 'player' });
      expect(res.statusCode).toBe(200);
    }
    await flushDiscordPosts();
    expect(postsTo(url)).toHaveLength(POSTS_PER_MINUTE);
    const listed = (await api.get(`${w}/webhooks`)).json<WorldWebhook[]>();
    expect(listed.find((h) => h.id === made.id)!.lastError).toContain('Skipped');
  });
});

describe('discord webhooks: posting an entry', () => {
  async function entryContext() {
    const ctx = await setup();
    const { api, w, types, typeId } = ctx;
    const type = types.find((t) => t.key === 'character')!;
    const patched = await api.patch(`${w}/entity-types/${type.id}`, {
      fieldSchema: [
        ...type.fieldSchema,
        { key: 'true_name', label: 'True name', type: 'text', gmOnly: true },
      ],
    });
    expect(patched.statusCode, patched.body).toBe(200);
    const entry = async (extra: object = {}) => {
      const res = await api.post(`${w}/entities`, {
        typeId: typeId('character'),
        name: 'Mira',
        summary: 'A scout from the marches',
        visibility: 'player',
        fields: { true_name: 'Zarahel the Crow' },
        body: {
          type: 'doc',
          content: [
            p('Mira guides caravans through the fen.'),
            { type: 'secretBlock', content: [p('She serves the Crow King.')] },
          ],
        },
        ...extra,
      });
      expect(res.statusCode, res.body).toBe(201);
      return res.json<Entity>();
    };
    return { ...ctx, entry };
  }

  it('posts an entry as players read it', async () => {
    const { api, w, entry, hook } = await entryContext();
    const { url } = await hook({ events: ['entry_posted'] });
    const mira = await entry();
    const res = await api.post(`${w}/entities/${mira.id}/post-to-discord`);
    expect(res.statusCode, res.body).toBe(202);
    expect(res.json<EntryPostResult>()).toEqual({ queued: 1 });
    await flushDiscordPosts();
    const sent = postsTo(url);
    expect(sent).toHaveLength(1);
    const text = textOf(sent[0]!);
    expect(text).toContain('Mira');
    expect(text).toContain('A scout from the marches');
    expect(text).toContain('Mira guides caravans through the fen.');
    expect(text).not.toContain('Crow King');
    expect(text).not.toContain('Zarahel');
    expect(text).not.toContain('True name');
    expect(sent[0]!.message.embeds![0]!.footer!.text).toContain('Character');
    expect(sent[0]!.message.allowed_mentions).toEqual({ parse: [] });
  });

  it('refuses entries players cannot see, a missing channel, and anyone but a GM', async () => {
    const { api, w, entry, hook, player, coGm, preview } = await entryContext();
    const secret = await entry({ visibility: 'gm' });
    const open = await entry();

    // No channel wants entries yet.
    const none = await api.post(`${w}/entities/${open.id}/post-to-discord`);
    expect(none.statusCode).toBe(400);

    const { url } = await hook({ events: ['entry_posted'] });
    const refused = await api.post(`${w}/entities/${secret.id}/post-to-discord`);
    expect(refused.statusCode).toBe(400);
    expect((await api.post(`${w}/entities/${randomUUID()}/post-to-discord`)).statusCode).toBe(404);
    expect((await player.api.post(`${w}/entities/${open.id}/post-to-discord`)).statusCode).toBe(
      403,
    );
    expect((await preview.post(`${w}/entities/${open.id}/post-to-discord`)).statusCode).toBe(403);
    await flushDiscordPosts();
    expect(postsTo(url)).toHaveLength(0);

    expect((await coGm.api.post(`${w}/entities/${open.id}/post-to-discord`)).statusCode).toBe(202);
    await flushDiscordPosts();
    expect(postsTo(url)).toHaveLength(1);
  });
});

describe('discord webhooks: when Discord fails', () => {
  it('records the error and never fails the request that caused it', async () => {
    const { api, w, hook } = await setup();
    const { hook: made, url } = await hook({ events: ['roll_shared', 'handout_shown'] });

    testOutcome.mode = 'unreachable';
    const roll = await api.post(`${w}/dice/roll`, { expression: '1d6', visibility: 'player' });
    expect(roll.statusCode, roll.body).toBe(200);
    await flushDiscordPosts();
    expect(postsTo(url)).toHaveLength(1);
    const first = (await api.get(`${w}/webhooks`)).json<WorldWebhook[]>()[0]!;
    expect(first.lastError).toBe('Could not reach Discord.');
    expect(first.lastStatus).toBeNull();
    expect(first.lastSentAt).not.toBeNull();

    testOutcome.mode = 'status';
    testOutcome.status = 500;
    const handout = await api.post(`${w}/handouts`, { title: 'Letter', visibility: 'player' });
    expect(handout.statusCode, handout.body).toBe(201);
    await flushDiscordPosts();
    const second = (await api.get(`${w}/webhooks`)).json<WorldWebhook[]>()[0]!;
    expect(second).toMatchObject({ id: made.id, lastStatus: 500 });
    expect(second.lastError).toContain('500');

    // A later success clears the error.
    testOutcome.mode = 'ok';
    await api.post(`${w}/dice/roll`, { expression: '1d6', visibility: 'player' });
    await flushDiscordPosts();
    expect((await api.get(`${w}/webhooks`)).json<WorldWebhook[]>()[0]).toMatchObject({
      lastStatus: 204,
      lastError: null,
    });
  });
});

describe('discord webhooks: isolation', () => {
  it('keeps one world’s channels and posts apart from another’s', async () => {
    const a = await setup();
    const b = await setup();
    const { hook: hookA, url: urlA } = await a.hook();
    const { url: urlB } = await b.hook();

    // B's GM cannot see, change, test or delete A's channel, even by its id.
    expect((await b.api.get(`${b.w}/webhooks`)).json<WorldWebhook[]>()).toHaveLength(1);
    expect(
      (await b.api.patch(`${b.w}/webhooks/${hookA.id}`, { label: 'Mine now' })).statusCode,
    ).toBe(404);
    expect((await b.api.post(`${b.w}/webhooks/${hookA.id}/test`)).statusCode).toBe(404);
    expect((await b.api.delete(`${b.w}/webhooks/${hookA.id}`)).statusCode).toBe(404);
    // Nor reach into A's world with their own session.
    expect((await b.api.get(`${a.w}/webhooks`)).statusCode).toBe(404);

    await b.api.post(`${b.w}/dice/roll`, { expression: '1d6', visibility: 'player' });
    await flushDiscordPosts();
    expect(postsTo(urlA)).toHaveLength(0);
    expect(postsTo(urlB)).toHaveLength(1);

    const [row] = await db.select().from(worldWebhooks).where(eq(worldWebhooks.id, hookA.id));
    expect(row!.label).toBe('Table channel');
  });
});
