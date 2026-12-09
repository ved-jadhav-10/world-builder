import { randomUUID } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  Comment,
  Entity,
  EntryPostResult,
  ManuscriptNode,
  RichTextDoc,
  VariableList,
  WikiEntry,
  WorldExport,
  WorldVariable,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { outbox, type DiscordPost } from '../src/lib/discord-sender';
import { subscribeWorld, type WorldEvent } from '../src/lib/world-events';
import { flushDiscordPosts } from '../src/modules/webhooks/service';
import { apiClient, joinWorld, signUp, signUpWithWorld, type TestApp } from './helpers';

let app: TestApp;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...content: unknown[]): RichTextDoc => ({ type: 'doc', content }) as RichTextDoc;
const cond = (condition: string, ...content: unknown[]) => ({
  type: 'conditionalBlock',
  attrs: { condition },
  content,
});
const secret = (...content: unknown[]) => ({ type: 'secretBlock', content });

/** The words drawn on a PDF's pages, read back from its (compressed) content streams. */
function pdfText(payload: Buffer): string {
  const raw = payload.toString('latin1');
  const pages: string[] = [];
  for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let stream: string;
    try {
      stream = inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1');
    } catch {
      continue;
    }
    if (!stream.includes(' TJ')) continue;
    const words: string[] = [];
    for (const array of stream.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
      for (const hex of array[1]!.matchAll(/<([0-9a-fA-F]*)>/g)) {
        words.push(Buffer.from(hex[1]!, 'hex').toString('latin1'));
      }
      words.push('\n');
    }
    pages.push(words.join(''));
  }
  return pages.join('\f');
}

async function setup() {
  const ctx = await signUpWithWorld(app, `Vars ${Math.random().toString(36).slice(2, 8)}`);
  const player = await joinWorld(app, ctx.world.id, 'player');
  const reader = await joinWorld(app, ctx.world.id, 'reader');
  const commenter = await joinWorld(app, ctx.world.id, 'commenter');
  const coGm = await joinWorld(app, ctx.world.id, 'editor');
  const stranger = await signUp(app);
  const preview = (audience: string) => apiClient(app, ctx.cookie, { 'x-view-as': audience });
  const variable = async (name: string, kind: string, value: string, note = '') => {
    const res = await ctx.api.post(`${ctx.w}/variables`, { name, kind, value, note });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<WorldVariable>();
  };
  return { ...ctx, player, reader, commenter, coGm, stranger, preview, variable };
}

describe('the variables endpoints', () => {
  it('lets the owner and a co-GM manage them, and nobody else see them', async () => {
    const t = await setup();
    const made = await t.variable('war_started', 'yes_no', 'yes', 'The border fell');
    expect(made).toMatchObject({
      name: 'war_started',
      kind: 'yes_no',
      value: 'true',
      note: 'The border fell',
      entryCount: 0,
    });

    // The co-GM can read and change them.
    expect((await t.coGm.api.get(`${t.w}/variables`)).statusCode).toBe(200);
    const coMade = await t.coGm.api.post(`${t.w}/variables`, {
      name: 'year',
      kind: 'number',
      value: '3',
    });
    expect(coMade.statusCode, coMade.body).toBe(201);
    expect(
      (
        await t.coGm.api.patch(`${t.w}/variables/${coMade.json<WorldVariable>().id}`, {
          value: '4',
        })
      ).statusCode,
    ).toBe(200);

    // Everyone else is refused, by role, preview, membership and sign-in.
    const noBody = { name: 'x', kind: 'text', value: 'y' };
    for (const who of [t.commenter, t.player, t.reader]) {
      expect((await who.api.get(`${t.w}/variables`)).statusCode).toBe(403);
      expect((await who.api.post(`${t.w}/variables`, noBody)).statusCode).toBe(403);
      expect((await who.api.patch(`${t.w}/variables/${made.id}`, { value: 'no' })).statusCode).toBe(
        403,
      );
      expect((await who.api.delete(`${t.w}/variables/${made.id}`)).statusCode).toBe(403);
    }
    for (const audience of ['player', 'reader', 'public']) {
      const view = t.preview(audience);
      expect((await view.get(`${t.w}/variables`)).statusCode).toBe(403);
      expect((await view.post(`${t.w}/variables`, noBody)).statusCode).toBe(403);
    }
    expect((await t.stranger.api.get(`${t.w}/variables`)).statusCode).toBe(404);
    expect((await t.stranger.api.post(`${t.w}/variables`, noBody)).statusCode).toBe(404);
    const signedOut = await app.inject({ method: 'GET', url: `/api/${t.w.slice(1)}/variables` });
    expect(signedOut.statusCode).toBe(401);
    const signedOutWrite = await app.inject({
      method: 'POST',
      url: `/api${t.w}/variables`,
      payload: noBody,
    });
    expect(signedOutWrite.statusCode).toBe(401);

    // Nothing changed behind the refusals.
    const list = (await t.api.get(`${t.w}/variables`)).json<VariableList>();
    expect(list.variables.map((v) => [v.name, v.value])).toEqual([
      ['war_started', 'true'],
      ['year', '4'],
    ]);
  });

  it('checks names, kinds and values, and keeps names unique whatever the case', async () => {
    const t = await setup();
    const post = (body: object) => t.api.post(`${t.w}/variables`, body);
    expect((await post({ name: 'has space', kind: 'text', value: '' })).statusCode).toBe(400);
    expect((await post({ name: '1abc', kind: 'text', value: '' })).statusCode).toBe(400);
    expect((await post({ name: 'and', kind: 'text', value: '' })).statusCode).toBe(400);
    expect((await post({ name: 'year', kind: 'number', value: 'many' })).statusCode).toBe(400);
    expect((await post({ name: 'flag', kind: 'yes_no', value: 'maybe' })).statusCode).toBe(400);
    expect((await post({ name: 'flag', kind: 'bogus', value: 'yes' })).statusCode).toBe(400);

    const flag = await t.variable('Flag', 'yes_no', 'no');
    expect(flag.value).toBe('false');
    const dup = await post({ name: 'FLAG', kind: 'text', value: 'x' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json<{ message: string }>().message).toContain('FLAG');

    // Rename, change value, change kind (with a value that fits), and refuse the rest.
    const patch = (id: string, body: object) => t.api.patch(`${t.w}/variables/${id}`, body);
    expect((await patch(flag.id, { value: 'yes' })).json<WorldVariable>().value).toBe('true');
    expect((await patch(flag.id, { value: 'purple' })).statusCode).toBe(400);
    expect((await patch(flag.id, { kind: 'number' })).statusCode).toBe(400);
    const asNumber = (await patch(flag.id, { kind: 'number', value: '12' })).json<WorldVariable>();
    expect(asNumber).toMatchObject({ kind: 'number', value: '12' });
    const other = await t.variable('other', 'text', 'x');
    expect((await patch(other.id, { name: 'FLAG' })).statusCode).toBe(409);
    expect((await patch(flag.id, { name: 'FLAG' })).json<WorldVariable>().name).toBe('FLAG');
    expect((await patch(randomUUID(), { value: '1' })).statusCode).toBe(404);

    expect((await t.api.delete(`${t.w}/variables/${flag.id}`)).statusCode).toBe(204);
    expect((await t.api.delete(`${t.w}/variables/${flag.id}`)).statusCode).toBe(404);
    // A name can be used again once it is gone.
    await t.variable('flag', 'text', 'again');
  });

  it("keeps one world's variables out of another's", async () => {
    const a = await setup();
    const b = await setup();
    const made = await a.variable('shared_name', 'text', 'a');
    expect((await b.api.get(`${a.w}/variables`)).statusCode).toBe(404);
    expect((await b.api.patch(`${b.w}/variables/${made.id}`, { value: 'b' })).statusCode).toBe(404);
    expect((await b.api.delete(`${b.w}/variables/${made.id}`)).statusCode).toBe(404);
    await b.variable('shared_name', 'text', 'b');
    expect((await a.api.get(`${a.w}/variables`)).json<VariableList>().variables[0]!.value).toBe(
      'a',
    );
  });

  it('counts the entries that read each variable and lists names with no variable', async () => {
    const t = await setup();
    await t.variable('war_started', 'yes_no', 'yes');
    await t.variable('unused', 'text', 'x');
    const entry = async (name: string, body: RichTextDoc) =>
      t.api.post(`${t.w}/entities`, { typeId: t.typeId('character'), name, body });
    await entry('A', doc(cond('war_started and ghost', p('x'))));
    await entry('B', doc(cond('not War_Started', p('y')), cond('ghost = 1', p('z'))));
    await entry('C', doc(p('no blocks')));
    await entry('D', doc(cond('this is not valid (', p('broken'))));
    const list = (await t.api.get(`${t.w}/variables`)).json<VariableList>();
    expect(list.variables.map((v) => [v.name, v.entryCount])).toEqual([
      ['unused', 0],
      ['war_started', 2],
    ]);
    expect(list.missing).toEqual([{ name: 'ghost', entryCount: 2 }]);
  });
});

describe('the variables hint', () => {
  it('goes to every member when a variable changes and carries nothing else', async () => {
    const t = await setup();
    const heard: WorldEvent[] = [];
    const stop = subscribeWorld(t.world.id, (event) => heard.push(event));
    try {
      const made = await t.variable('war_started', 'yes_no', 'no');
      await t.api.patch(`${t.w}/variables/${made.id}`, { value: 'yes' });
      await t.api.delete(`${t.w}/variables/${made.id}`);
      // A refused change announces nothing.
      await t.player.api.post(`${t.w}/variables`, { name: 'x', kind: 'text', value: 'y' });
    } finally {
      stop();
    }
    const hints = heard.filter((event) => event.type === 'variables');
    expect(hints).toHaveLength(3);
    for (const hint of hints) {
      expect(hint.gmOnly).toBe(false);
      expect(hint.scope).toBeUndefined();
      expect(hint.userIds).toBeUndefined();
    }
  });

  it('reaches a player over the stream, as a bare type', async () => {
    const t = await setup();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    const origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    const abort = new AbortController();
    const response = await fetch(`${origin}/api/worlds/${t.world.id}/events`, {
      headers: { cookie: t.player.cookie },
      signal: abort.signal,
    });
    expect(response.status).toBe(200);
    let text = '';
    const reader = response.body!.getReader();
    void (async () => {
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          text += new TextDecoder().decode(chunk.value);
        }
      } catch {
        // Closed by the test.
      }
    })();
    try {
      while (!text.includes(': connected')) await new Promise((r) => setTimeout(r, 15));
      await t.variable('war_started', 'yes_no', 'yes');
      const end = Date.now() + 4000;
      while (!text.includes('"variables"') && Date.now() < end) {
        await new Promise((r) => setTimeout(r, 15));
      }
      const data = [...text.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]!));
      expect(data).toContainEqual({ type: 'variables' });
      expect(text).not.toContain('war_started');
    } finally {
      abort.abort();
    }
  });
});

/** An article with every kind of block, in a world with variables set. */
const BODY = doc(
  p('OPEN words.'),
  cond('war_started', p('WARBRANCH words.')),
  cond('not war_started', p('PEACEBRANCH words.')),
  cond('year >= 5', p('LATEBRANCH words.')),
  cond('ghost_var', p('GHOSTBRANCH words.')),
  cond('war_started', p('NESTEDOUTER words.'), cond('year > 9', p('NESTEDHIDDEN words.'))),
  cond('war_started', secret(p('SECRETINCOND words.'))),
  secret(p('SECRET words.'), cond('war_started', p('CONDINSECRET words.'))),
  cond('((broken', p('BROKENBRANCH words.')),
);
const SHOWN = ['OPEN words', 'WARBRANCH words', 'NESTEDOUTER words'];
const HIDDEN = [
  'PEACEBRANCH',
  'LATEBRANCH',
  'GHOSTBRANCH',
  'NESTEDHIDDEN',
  'SECRETINCOND',
  'SECRET words',
  'CONDINSECRET',
  'BROKENBRANCH',
];
/** Names that appear only in conditions: never in anything a player is sent. */
const TRACES = ['conditionalBlock', 'war_started', 'ghost_var', 'year >', 'secretBlock'];

function expectPlayerView(text: string) {
  for (const shown of SHOWN) expect(text, shown).toContain(shown);
  for (const hidden of HIDDEN) expect(text, hidden).not.toContain(hidden);
  for (const trace of TRACES) expect(text, trace).not.toContain(trace);
}

async function worldWithArticle(visibility = 'public') {
  const t = await setup();
  await t.variable('war_started', 'yes_no', 'yes');
  await t.variable('year', 'number', '3');
  const made = await t.api.post(`${t.w}/entities`, {
    typeId: t.typeId('character'),
    name: 'Mira Vey',
    summary: 'A pilot.',
    visibility,
    body: BODY,
  });
  expect(made.statusCode, made.body).toBe(201);
  return { ...t, entry: made.json<Entity>() };
}

describe('conditional blocks on every path that leaves the GM', () => {
  it('keeps them for the GM and a co-GM, who edit the article', async () => {
    const t = await worldWithArticle();
    for (const who of [t.api, t.coGm.api]) {
      const text = JSON.stringify(
        (await who.get(`${t.w}/entities/${t.entry.id}`)).json<Entity>().body,
      );
      expect(text).toContain('PEACEBRANCH');
      expect(text).toContain('conditionalBlock');
    }
  });

  it('send players, readers, commenters and previews only the branches that hold', async () => {
    const t = await worldWithArticle();
    const url = `${t.w}/entities/${t.entry.id}`;
    const viewers = [
      t.player.api,
      t.reader.api,
      t.commenter.api,
      t.preview('player'),
      t.preview('reader'),
      t.preview('public'),
    ];
    for (const viewer of viewers) {
      const res = await viewer.get(url);
      expect(res.statusCode).toBe(200);
      expectPlayerView(res.body);
    }
  });

  it('follows the variables: change one and the same article reads differently', async () => {
    const t = await worldWithArticle();
    const url = `${t.w}/entities/${t.entry.id}`;
    const list = (await t.api.get(`${t.w}/variables`)).json<VariableList>().variables;
    const war = list.find((v) => v.name === 'war_started')!;
    const year = list.find((v) => v.name === 'year')!;
    await t.api.patch(`${t.w}/variables/${war.id}`, { value: 'no' });
    await t.api.patch(`${t.w}/variables/${year.id}`, { value: '7' });
    const text = (await t.player.api.get(url)).body;
    expect(text).toContain('PEACEBRANCH');
    expect(text).toContain('LATEBRANCH');
    expect(text).not.toContain('WARBRANCH');
    expect(text).not.toContain('NESTEDOUTER');
    // Deleting a variable makes it unknown, which counts as false.
    await t.api.delete(`${t.w}/variables/${war.id}`);
    const gone = (await t.player.api.get(url)).body;
    expect(gone).toContain('PEACEBRANCH');
    expect(gone).not.toContain('WARBRANCH');
  });

  it('leaves them out of search, for everyone', async () => {
    const t = await worldWithArticle();
    const find = async (q: string) =>
      (await t.api.get(`${t.w}/search?q=${q}`)).json<{ name: string }[]>().map((r) => r.name);
    expect(await find('OPEN')).toContain('Mira Vey');
    expect(await find('WARBRANCH')).toEqual([]);
    expect(await find('PEACEBRANCH')).toEqual([]);
    expect(await find('WARBRANCH')).toEqual([]);
  });

  it('are resolved on the public wiki, and nothing else of them is sent', async () => {
    const t = await worldWithArticle('public');
    const on = await t.api.patch(`${t.w}/wiki-settings`, { enabled: true });
    expect(on.statusCode, on.body).toBe(200);
    const res = await app.inject({
      method: 'GET',
      url: `/api/wiki/${t.world.slug}/entries/${t.entry.id}?chapter=end`,
    });
    expect(res.statusCode, res.body).toBe(200);
    expectPlayerView(res.body);
    expect(res.json<WikiEntry>().name).toBe('Mira Vey');
  });

  it('are resolved in the JSON export for each audience, and kept in the GM copy', async () => {
    const t = await worldWithArticle();
    const full = (await t.api.get(`${t.w}/export`)).body;
    expect(full).toContain('PEACEBRANCH');
    expect(full).toContain('conditionalBlock');
    for (const audience of ['player', 'reader', 'public']) {
      const res = await t.api.get(`${t.w}/export?audience=${audience}`);
      expect(res.statusCode).toBe(200);
      const data = res.json<WorldExport>();
      expect(data.entities).toHaveLength(1);
      expectPlayerView(JSON.stringify(data.entities[0]!.body));
      // The variables themselves are not part of any export.
      expect(res.body).not.toContain('war_started');
    }
    expect(full).not.toContain('"variables"');
  });

  it('are resolved in the Markdown export, and labelled in the GM copy', async () => {
    const t = await worldWithArticle();
    const read = (payload: Buffer) => {
      const files = unzipSync(new Uint8Array(payload));
      return Object.entries(files)
        .filter(([name]) => name.endsWith('.md'))
        .map(([, bytes]) => strFromU8(bytes))
        .join('\n');
    };
    const gm = read((await t.api.get(`${t.w}/export/markdown`)).rawPayload);
    expect(gm).toContain('Shown only when');
    expect(gm).toContain('`war_started`');
    expect(gm).toContain('PEACEBRANCH');
    for (const audience of ['player', 'reader', 'public']) {
      const res = await t.api.get(`${t.w}/export/markdown?audience=${audience}`);
      expect(res.statusCode).toBe(200);
      const text = read(res.rawPayload);
      for (const shown of SHOWN) expect(text).toContain(shown);
      for (const hidden of HIDDEN) expect(text).not.toContain(hidden);
      expect(text).not.toContain('Shown only when');
      expect(text).not.toContain('war_started');
      // world.json in the zip is redacted too.
      const json = strFromU8(
        unzipSync(new Uint8Array(res.rawPayload))[`${t.world.slug}/world.json`]!,
      );
      expect(json).not.toContain('PEACEBRANCH');
      expect(json).not.toContain('conditionalBlock');
    }
  });

  it('are resolved in the story bible, and labelled in the GM copy', async () => {
    const t = await worldWithArticle();
    const gm = pdfText((await t.api.get(`${t.w}/export/story-bible.pdf`)).rawPayload);
    expect(gm).toContain('PEACEBRANCH');
    expect(gm).toContain('Shown only when war_started');
    for (const audience of ['player', 'reader', 'public']) {
      const res = await t.api.get(`${t.w}/export/story-bible.pdf?audience=${audience}`);
      expect(res.statusCode).toBe(200);
      const text = pdfText(res.rawPayload);
      for (const shown of SHOWN) expect(text).toContain(shown);
      for (const hidden of HIDDEN) expect(text).not.toContain(hidden);
      expect(text).not.toContain('Shown only when');
    }
  });

  it('are settled in the manuscript exports of a copy for beta readers', async () => {
    const t = await worldWithArticle();
    const book = (
      await t.api.post(`${t.w}/manuscript/nodes`, { kind: 'book', title: 'The Salt Road' })
    ).json<ManuscriptNode>();
    const chapter = (
      await t.api.post(`${t.w}/manuscript/nodes`, {
        kind: 'chapter',
        title: 'One',
        parentId: book.id,
      })
    ).json<ManuscriptNode>();
    const scene = (
      await t.api.post(`${t.w}/manuscript/nodes`, {
        kind: 'scene',
        title: 'Docks',
        parentId: chapter.id,
      })
    ).json<ManuscriptNode>();
    const saved = await t.api.put(`${t.w}/manuscript/scenes/${scene.id}/body`, { body: BODY });
    expect(saved.statusCode, saved.body).toBe(200);

    const docx = (payload: Buffer) =>
      strFromU8(unzipSync(new Uint8Array(payload))['word/document.xml']!);
    const epub = (payload: Buffer) =>
      Object.entries(unzipSync(new Uint8Array(payload)))
        .filter(([name]) => /\.x?html$/.test(name))
        .map(([, bytes]) => strFromU8(bytes))
        .join('\n');
    const formats: [string, (payload: Buffer) => string][] = [
      ['manuscript.docx', docx],
      ['manuscript.epub', epub],
      ['manuscript.pdf', pdfText],
      ['manuscript-script?kind=screenplay', (payload) => payload.toString('utf8')],
    ];
    for (const [path, read] of formats) {
      const joiner = path.includes('?') ? '&' : '?';
      const gm = read((await t.api.get(`${t.w}/export/${path}`)).rawPayload);
      expect(gm, path).toContain('WARBRANCH');
      expect(gm, `${path} keeps the GM's branches`).toContain('PEACEBRANCH');
      const beta = await t.api.get(`${t.w}/export/${path}${joiner}leaveOutSecrets=true`);
      expect(beta.statusCode, path).toBe(200);
      const text = read(beta.rawPayload);
      expect(text, path).toContain('WARBRANCH');
      for (const hidden of HIDDEN) expect(text, `${path} ${hidden}`).not.toContain(hidden);
      expect(text, path).not.toContain('Shown only when');
    }
  });

  it('are settled in a comment anchor sent to a commenter', async () => {
    const t = await worldWithArticle('reader');
    const bodyText = 'OPEN words. WARBRANCH words. PEACEBRANCH words.';
    const anchorOn = (quote: string) => ({
      quote,
      prefix: '',
      suffix: '',
      start: bodyText.indexOf(quote),
      end: bodyText.indexOf(quote) + quote.length,
    });
    const say = async (quote: string) => {
      const res = await t.api.post(`${t.w}/entities/${t.entry.id}/comments`, {
        body: `About ${quote.slice(0, 4)}`,
        anchor: anchorOn(quote),
      });
      expect(res.statusCode, res.body).toBe(201);
    };
    await say('WARBRANCH words.');
    await say('PEACEBRANCH words.');
    const seen = (await t.commenter.api.get(`${t.w}/entities/${t.entry.id}/comments`)).body;
    expect(seen).toContain('WARBRANCH');
    expect(seen).not.toContain('PEACEBRANCH');
  });

  it('are settled on board cards, for the GM too, and never leak to players', async () => {
    const t = await worldWithArticle('player');
    await t.api.post(`${t.w}/boards`, { name: 'Harbour' }).then(async (res) => {
      const board = res.json<{ id: string; version: number }>();
      const item = {
        id: 'card',
        type: 'entry',
        entityId: t.entry.id,
        x: 0,
        y: 0,
        w: 340,
        h: 380,
        expanded: true,
      };
      const saved = await t.api.patch(`${t.w}/boards/${board.id}`, {
        doc: { items: [item], links: [] },
        baseVersion: board.version,
      });
      expect(saved.statusCode, saved.body).toBe(200);
      const shared = await t.api.patch(`${t.w}/boards/${board.id}`, { shared: true });
      expect(shared.statusCode, shared.body).toBe(200);
      const asPlayer = await t.player.api.get(`${t.w}/boards/${board.id}`);
      expect(asPlayer.statusCode, asPlayer.body).toBe(200);
      expectPlayerView(JSON.stringify(asPlayer.json<{ excerpts: object }>().excerpts));
      const asGm = JSON.stringify(
        (await t.api.get(`${t.w}/boards/${board.id}`)).json<{ excerpts: object }>().excerpts,
      );
      expect(asGm).toContain('WARBRANCH');
      expect(asGm).not.toContain('PEACEBRANCH');
      expect(asGm).not.toContain('SECRET');
    });
  });

  it('are settled in an entry posted to Discord', async () => {
    const t = await worldWithArticle('player');
    const address = `https://discord.com/api/webhooks/1${'2'.repeat(17)}/${randomUUID().replace(/-/g, '')}Tok_-xyz`;
    const hook = await t.api.post(`${t.w}/webhooks`, {
      label: 'Table',
      url: address,
      events: ['entry_posted'],
    });
    expect(hook.statusCode, hook.body).toBe(201);
    const sent = await t.api.post(`${t.w}/entities/${t.entry.id}/post-to-discord`);
    expect(sent.json<EntryPostResult>()).toEqual({ queued: 1 });
    await flushDiscordPosts();
    const posts = outbox.filter((post: DiscordPost) => post.url === address);
    expect(posts).toHaveLength(1);
    const text = JSON.stringify(posts[0]!.message);
    for (const shown of ['WARBRANCH', 'NESTEDOUTER']) expect(text).toContain(shown);
    for (const hidden of HIDDEN) expect(text).not.toContain(hidden);
  });

  it('treat every variable as unknown in a world that has none', async () => {
    const t = await setup();
    // No variables at all: every block that needs one is false, "not" blocks are true.
    const made = await t.api.post(`${t.w}/entities`, {
      typeId: t.typeId('character'),
      name: 'Plain',
      visibility: 'public',
      body: doc(cond('flag', p('NEEDSFLAG')), cond('not flag', p('NOFLAG'))),
    });
    const text = (await t.player.api.get(`${t.w}/entities/${made.json<Entity>().id}`)).body;
    expect(text).toContain('NOFLAG');
    expect(text).not.toContain('NEEDSFLAG');
    const comments = await t.commenter.api.get(
      `${t.w}/entities/${made.json<Entity>().id}/comments`,
    );
    expect(comments.json<Comment[]>()).toEqual([]);
  });
});
