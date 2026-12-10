import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  COLLAB_FIELD,
  generationToken,
  readGeneration,
  readRichText,
  richTextBlocks,
  type Appearance,
  type Entity,
  type ManuscriptNode,
  type RevisionSummary,
  type RichTextDoc,
  type Scene,
} from '@atlas/shared';
import { buildApp } from '../src/app';
import { db } from '../src/db/client';
import { manuscriptNodes } from '../src/db/schema';
import { env } from '../src/env';
import { subscribeWorld } from '../src/lib/world-events';
import { collabSettings } from '../src/modules/collab/collab';
import { joinWorld, signUp, signUpWithWorld, type TestApp } from './helpers';

/*
 * Live co-editing over a real web socket: real clients (the same provider the browser uses) talk
 * to a server that is really listening.
 */

let app: TestApp;
let url = '';
beforeAll(async () => {
  Object.assign(collabSettings, { debounceMs: 150, maxDebounceMs: 400, sweepMs: 500 });
  app = await buildApp();
  await app.listen({ host: '127.0.0.1', port: 0 });
  url = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/collab`;
});
afterAll(() => app.close());

const doc = (...paragraphs: string[]): RichTextDoc => ({
  type: 'doc',
  content: paragraphs.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
});

async function waitFor(check: () => boolean | Promise<boolean>, what = 'something', ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${what}`);
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- A client, as the browser has it ------------------------------------------------

interface Client {
  ydoc: Y.Doc;
  fragment: Y.XmlFragment;
  provider: HocuspocusProvider;
  /** `synced` once the document arrived, `denied` when the server refused it. */
  outcome: Promise<'synced' | 'denied'>;
  denial: () => string | null;
  /** Everything the server sent, as raw frames. */
  frames: Buffer[];
  closedByServer: () => boolean;
  text: () => string;
  /** The text as someone typing at the end of the last paragraph. */
  type: (text: string) => void;
  /** What other clients are shown for this one (awareness). */
  others: () => { id?: string; name?: string; color?: string }[];
  close: () => void;
}

const open: Client[] = [];
afterEach(() => {
  for (const client of open.splice(0)) client.close();
});

function connect(cookie: string, name: string, token = 'x'): Client {
  const frames: Buffer[] = [];
  class CookieSocket extends WebSocket {
    constructor(address: string | URL, protocols?: string | string[]) {
      super(address, protocols, { headers: { cookie, origin: env.WEB_ORIGIN } });
      this.on('message', (data: Buffer) => frames.push(Buffer.from(data)));
    }
  }
  const socket = new HocuspocusProviderWebsocket({ url, WebSocketPolyfill: CookieSocket });
  const ydoc = new Y.Doc();
  const provider = new HocuspocusProvider({
    name,
    document: ydoc,
    websocketProvider: socket,
    token,
  });
  provider.attach();
  let denied: string | null = null;
  let closed = false;
  const outcome = new Promise<'synced' | 'denied'>((resolve) => {
    provider.on('synced', ({ state }: { state: boolean }) => state && resolve('synced'));
    provider.on('authenticationFailed', ({ reason }: { reason: string }) => {
      denied = reason;
      resolve('denied');
    });
    setTimeout(() => resolve('denied'), 5000).unref();
  });
  provider.on('close', () => (closed = true));
  const fragment = ydoc.getXmlFragment(COLLAB_FIELD);
  const client: Client = {
    ydoc,
    fragment,
    provider,
    outcome,
    denial: () => denied,
    frames,
    closedByServer: () => closed,
    text: () => richTextBlocks(readRichText(fragment)).join('\n'),
    type: (text) => {
      ydoc.transact(() => {
        let paragraph = fragment.get(fragment.length - 1) as Y.XmlElement | undefined;
        if (!paragraph) {
          paragraph = new Y.XmlElement('paragraph');
          fragment.insert(fragment.length, [paragraph]);
        }
        let run = paragraph.get(paragraph.length - 1) as Y.XmlText | undefined;
        if (!(run instanceof Y.XmlText)) {
          run = new Y.XmlText();
          paragraph.insert(paragraph.length, [run]);
        }
        run.insert(run.length, text);
      });
    },
    others: () =>
      [...provider.awareness!.getStates()]
        .filter(([id]) => id !== ydoc.clientID)
        .map(([, state]) => state.user ?? {}),
    close: () => {
      provider.destroy();
      socket.destroy();
    },
  };
  open.push(client);
  return client;
}

async function connected(cookie: string, name: string, token = 'x') {
  const client = connect(cookie, name, token);
  expect(await client.outcome).toBe('synced');
  return client;
}

// ---- A world with a scene and an entry -------------------------------------------

async function setup() {
  const ctx = await signUpWithWorld(app);
  const { api, w } = ctx;
  const coGm = await joinWorld(app, ctx.world.id, 'editor');
  const commenter = await joinWorld(app, ctx.world.id, 'commenter');
  const reader = await joinWorld(app, ctx.world.id, 'reader');
  const player = await joinWorld(app, ctx.world.id, 'player');
  const outsider = await signUp(app);
  const book = (
    await api.post(`${w}/manuscript/nodes`, { kind: 'book', title: 'Book' })
  ).json<ManuscriptNode>();
  const chapter = (
    await api.post(`${w}/manuscript/nodes`, { kind: 'chapter', title: 'Ch', parentId: book.id })
  ).json<ManuscriptNode>();
  const sceneNode = (
    await api.post(`${w}/manuscript/nodes`, {
      kind: 'scene',
      title: 'Opening',
      parentId: chapter.id,
    })
  ).json<ManuscriptNode>();
  const writeScene = (body: RichTextDoc | null) =>
    api.put(`${w}/manuscript/scenes/${sceneNode.id}/body`, { body });
  expect((await writeScene(doc('Rain fell on the harbour.'))).statusCode).toBe(200);
  const entry = async (extra: object = {}) =>
    (
      await api.post(`${w}/entities`, {
        typeId: ctx.typeId('character'),
        name: 'Mira',
        body: doc('A fisher.'),
        ...extra,
      })
    ).json<Entity>();
  const getScene = async () =>
    (await api.get(`${w}/manuscript/scenes/${sceneNode.id}`)).json<Scene>();
  const getEntry = async (id: string) => (await api.get(`${w}/entities/${id}`)).json<Entity>();
  const history = async (kind: 'entities' | 'manuscript/scenes', id: string) =>
    (await api.get(`${w}/${kind}/${id}/revisions`)).json<RevisionSummary[]>();
  return {
    ...ctx,
    coGm,
    commenter,
    reader,
    player,
    outsider,
    sceneId: sceneNode.id,
    sceneDoc: `scene:${sceneNode.id}`,
    chapter,
    writeScene,
    entry,
    getScene,
    getEntry,
    history,
  };
}

// ---- Who may connect -------------------------------------------------------------------

describe('who may open a live document', () => {
  it('refuses a connection with no session, and one from another site', async () => {
    const { sceneDoc } = await setup();
    const statusOf = (headers: Record<string, string>) =>
      new Promise<number>((resolve) => {
        const socket = new WebSocket(url, { headers });
        socket.on('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0));
        socket.on('open', () => resolve(101));
        socket.on('error', () => undefined);
      });
    expect(await statusOf({})).toBe(401);
    expect(await statusOf({ cookie: 'better-auth.session_token=nonsense' })).toBe(401);
    const { cookie } = await signUp(app);
    expect(await statusOf({ cookie, origin: 'https://evil.example' })).toBe(403);
    // Neither got as far as loading anything.
    expect(app.collab.hocuspocus.documents.has(sceneDoc)).toBe(false);
  });

  it('lets the owner and a co-GM in, and shows them the saved text', async () => {
    const { cookie, coGm, sceneDoc } = await setup();
    const a = await connected(cookie, sceneDoc);
    expect(a.text()).toBe('Rain fell on the harbour.');
    const b = await connected(coGm.cookie, sceneDoc);
    expect(b.text()).toBe('Rain fell on the harbour.');
  });

  it('lets them in to an entry, the secret parts included', async () => {
    const { cookie, coGm, entry } = await setup();
    const mira = await entry({
      body: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Public note.' }] },
          {
            type: 'secretBlock',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hidden truth.' }] }],
          },
        ],
      },
      visibility: 'hidden',
    });
    for (const who of [cookie, coGm.cookie]) {
      const client = await connected(who, `entity:${mira.id}`);
      expect(client.text()).toContain('Hidden truth.');
    }
  });

  it('refuses everyone else with one reason and sends them nothing', async () => {
    const { commenter, reader, player, outsider, sceneDoc, entry, sceneId } = await setup();
    const secret = 'Hidden truth about the harbour master.';
    const mira = await entry({
      visibility: 'public',
      body: {
        type: 'doc',
        content: [
          {
            type: 'secretBlock',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: secret }] }],
          },
        ],
      },
    });
    const reasons = new Set<string | null>();
    for (const who of [commenter, reader, player, outsider]) {
      for (const name of [sceneDoc, `entity:${mira.id}`]) {
        const client = connect(who.cookie, name);
        expect(await client.outcome).toBe('denied');
        reasons.add(client.denial());
        await pause(50);
        expect(client.text()).toBe('');
        const received = Buffer.concat(client.frames).toString('utf8');
        expect(received).not.toContain(secret);
        expect(received).not.toContain('Rain fell');
        expect(received).not.toContain('Mira');
        client.close();
      }
    }
    // The same words whoever asks and whatever it was for.
    expect([...reasons]).toEqual(['permission-denied']);
    // Nothing was opened for them.
    expect(app.collab.hocuspocus.documents.has(sceneDoc)).toBe(false);
    expect(app.collab.hocuspocus.documents.has(`entity:${mira.id}`)).toBe(false);
    expect(sceneId).toBeTruthy();
  });

  it('refuses documents that do not exist, are in another world, or are not text', async () => {
    const { cookie, chapter } = await setup();
    const other = await setup();
    const gone = '11111111-1111-4111-8111-111111111111';
    for (const name of [
      `scene:${gone}`,
      `entity:${gone}`,
      // A scene of another world, though the person edits their own.
      other.sceneDoc,
      `entity:${(await other.entry()).id}`,
      // A chapter is not a scene.
      `scene:${chapter.id}`,
      'scene:not-an-id',
      'something-else',
      '',
      `scene:${other.sceneId}/../x`,
    ]) {
      const client = connect(cookie, name);
      expect(await client.outcome, name).toBe('denied');
      expect(client.denial()).toBe('permission-denied');
      client.close();
    }
  });

  it('refuses an entry in the trash', async () => {
    const { api, w, cookie, entry } = await setup();
    const mira = await entry();
    expect((await api.delete(`${w}/entities/${mira.id}`)).statusCode).toBe(204);
    const client = connect(cookie, `entity:${mira.id}`);
    expect(await client.outcome).toBe('denied');
  });

  it('does not take messages for a document before the person has proved they may open it', async () => {
    const { player, sceneDoc } = await setup();
    // A raw client that skips authentication and just asks for the document.
    const frames: Buffer[] = [];
    const socket = new WebSocket(url, { headers: { cookie: player.cookie } });
    await new Promise((resolve) => socket.on('open', resolve));
    socket.on('message', (data: Buffer) => frames.push(Buffer.from(data)));
    // "document name, sync step 1 with an empty state vector"
    const name = Buffer.from(sceneDoc);
    socket.send(Buffer.concat([Buffer.from([name.length]), name, Buffer.from([0, 0, 1, 0])]));
    await pause(300);
    expect(app.collab.hocuspocus.documents.has(sceneDoc)).toBe(false);
    expect(Buffer.concat(frames).toString('utf8')).not.toContain('Rain');
    socket.close();
  });

  it('limits the sockets one person can hold open', async () => {
    const { cookie } = await setup();
    const sockets: WebSocket[] = [];
    const statuses: number[] = [];
    for (let i = 0; i < collabSettings.maxSocketsPerUser + 1; i++) {
      const socket = new WebSocket(url, { headers: { cookie } });
      sockets.push(socket);
      statuses.push(
        await new Promise<number>((resolve) => {
          socket.on('open', () => resolve(101));
          socket.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
          socket.on('error', () => undefined);
        }),
      );
    }
    expect(statuses.slice(0, -1).every((status) => status === 101)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    for (const socket of sockets) socket.close();
  });
});

// ---- Editing together ----------------------------------------------------------------

describe('editing together', () => {
  it('shows each person what the other types', async () => {
    const { cookie, coGm, sceneDoc } = await setup();
    const a = await connected(cookie, sceneDoc);
    const b = await connected(coGm.cookie, sceneDoc);
    a.type(' The gulls were silent.');
    await waitFor(() => b.text().includes('gulls'), 'b to see a');
    b.type(' A bell rang.');
    await waitFor(() => a.text().includes('bell'), 'a to see b');
    // Both at once: both survive.
    a.type(' One.');
    b.type(' Two.');
    await waitFor(
      () => a.text() === b.text() && a.text().includes('One.') && a.text().includes('Two.'),
    );
  });

  it('shows who is there, with names and colours the server chose', async () => {
    const { cookie, coGm, sceneDoc } = await setup();
    const a = await connected(cookie, sceneDoc);
    const b = await connected(coGm.cookie, sceneDoc);
    // b claims to be someone else.
    b.provider.awareness!.setLocalStateField('user', { name: 'The Queen', color: '#000000' });
    await waitFor(() => a.others().length > 0, 'a to see b');
    await waitFor(() => a.others()[0]?.name === 'coGm' || a.others()[0]?.name === 'editor member');
    const seen = a.others()[0]!;
    expect(seen.name).toBe('editor member');
    expect(seen.color).not.toBe('#000000');
    expect(seen.id).toBeTruthy();
  });

  it('saves a moment after typing stops, through the normal save', async () => {
    const { cookie, coGm, sceneDoc, sceneId, getScene, history, api, w, typeId } = await setup();
    // A name from the codex, to be found in the new text.
    await api.post(`${w}/entities`, { typeId: typeId('character'), name: 'Aldric' });
    const a = await connected(cookie, sceneDoc);
    const b = await connected(coGm.cookie, sceneDoc);
    b.type(' Aldric waved from the quay.');
    await waitFor(async () => (await getScene()).wordCount === 10, 'the save');
    const saved = await getScene();
    expect(richTextBlocks(saved.body).join('\n')).toBe(
      'Rain fell on the harbour. Aldric waved from the quay.',
    );
    // The word count, the plain text and the mentions are those of the new text.
    expect(saved.wordCount).toBe(10);
    const [row] = await db
      .select({ plainText: manuscriptNodes.plainText })
      .from(manuscriptNodes)
      .where(eq(manuscriptNodes.id, sceneId));
    expect(row!.plainText).toBe('Rain fell on the harbour. Aldric waved from the quay.');
    const aldric = (await api.get(`${w}/entities?q=Aldric`)).json<{ items: { id: string }[] }>()
      .items[0]!;
    const appearances = (await api.get(`${w}/entities/${aldric.id}/appearances`)).json<
      Appearance[]
    >();
    expect(appearances.map((x) => x.sceneId)).toEqual([sceneId]);
    // It is a version in the scene's history, made by the person who typed.
    const versions = await history('manuscript/scenes', sceneId);
    expect(versions[0]!.author).toBe('editor member');
    expect(a.text()).toBe(b.text());
  });

  it('counts the words written towards the day of the person who typed', async () => {
    const { coGm, sceneDoc, w, getScene } = await setup();
    const b = await connected(coGm.cookie, sceneDoc);
    b.type(' One two three four five.');
    await waitFor(async () => (await getScene()).wordCount === 10, 'the save');
    const stats = async (client: typeof coGm.api) =>
      (await client.get(`${w}/writing?weeks=1`)).json<{ todayWords: number }>();
    await waitFor(async () => (await stats(coGm.api)).todayWords === 5, 'the day count');
  });

  it('saves an entry through the entry code: search text, history and the article', async () => {
    const { cookie, entry, getEntry, history, api, w } = await setup();
    const mira = await entry();
    const a = await connected(cookie, `entity:${mira.id}`);
    a.type(' Born in Saltmarsh.');
    await waitFor(async () => JSON.stringify((await getEntry(mira.id)).body).includes('Saltmarsh'));
    expect(richTextBlocks((await getEntry(mira.id)).body).join(' ')).toBe(
      'A fisher. Born in Saltmarsh.',
    );
    // The new text is found by search, as after any save of the entry.
    const found = (await api.get(`${w}/search?q=Saltmarsh`)).json<{ results?: unknown[] }>();
    expect(JSON.stringify(found)).toContain('Mira');
    const versions = await history('entities', mira.id);
    expect(versions.length).toBeGreaterThanOrEqual(2);
    expect(versions[0]!.author).toBeTruthy();
  });

  it('saves when the last person leaves, without waiting for the pause', async () => {
    const { cookie, sceneDoc, getScene } = await setup();
    const { configuration } = app.collab.hocuspocus;
    const [debounce, maxDebounce] = [configuration.debounce, configuration.maxDebounce];
    configuration.debounce = 60_000;
    configuration.maxDebounce = 120_000;
    try {
      const a = await connected(cookie, sceneDoc);
      a.type(' Gone by morning.');
      await pause(300);
      // Nothing yet: the pause is a minute long.
      expect(richTextBlocks((await getScene()).body).join('')).not.toContain('Gone by morning');
      a.close();
      await waitFor(
        async () =>
          richTextBlocks((await getScene()).body)
            .join('')
            .includes('Gone by morning'),
        'the save on leaving',
      );
    } finally {
      configuration.debounce = debounce;
      configuration.maxDebounce = maxDebounce;
    }
  });

  it('saves at once when an editor asks, and says when it is done', async () => {
    const { cookie, sceneDoc, getScene } = await setup();
    const { configuration } = app.collab.hocuspocus;
    const [debounce, maxDebounce] = [configuration.debounce, configuration.maxDebounce];
    configuration.debounce = 60_000;
    configuration.maxDebounce = 120_000;
    try {
      const a = await connected(cookie, sceneDoc);
      a.type(' Asked for.');
      const reply = new Promise<string>((resolve) =>
        a.provider.on('stateless', ({ payload }: { payload: string }) => resolve(payload)),
      );
      a.provider.sendStateless('save');
      expect(await reply).toBe('saved');
      expect(richTextBlocks((await getScene()).body).join('')).toContain('Asked for.');
      // Other messages are ignored.
      a.provider.sendStateless('something else');
      await pause(100);
    } finally {
      configuration.debounce = debounce;
      configuration.maxDebounce = maxDebounce;
    }
  });

  it('saves nothing when nothing changed', async () => {
    const { cookie, sceneDoc, sceneId, getScene, history } = await setup();
    const before = await getScene();
    const versionsBefore = await history('manuscript/scenes', sceneId);
    const a = await connected(cookie, sceneDoc);
    await pause(400);
    a.close();
    await waitFor(() => !app.collab.hocuspocus.documents.has(sceneDoc), 'the document to unload');
    const after = await getScene();
    expect(after.updatedAt).toBe(before.updatedAt);
    expect(after.body).toEqual(before.body);
    expect(await history('manuscript/scenes', sceneId)).toEqual(versionsBefore);
  });

  it('opens an empty scene, and saves it as an empty body when nothing is written', async () => {
    const { cookie, writeScene, sceneDoc, getScene } = await setup();
    await writeScene(null);
    const a = await connected(cookie, sceneDoc);
    expect(a.text()).toBe('');
    a.type('First words.');
    await waitFor(async () => (await getScene()).wordCount === 2, 'the save');
    expect(richTextBlocks((await getScene()).body).join('')).toBe('First words.');
  });
});

// ---- Changes from outside --------------------------------------------------------------

describe('changes made some other way while a document is open', () => {
  it('shows a restore from history to the people editing, and does not save it again', async () => {
    const { cookie, coGm, sceneDoc, sceneId, writeScene, api, w, history } = await setup();
    await writeScene(doc('The first draft.'));
    const first = (await history('manuscript/scenes', sceneId))[0]!;
    // Make it a different version, then restore the first.
    expect((await writeScene(doc('The second draft.'))).statusCode).toBe(200);
    const a = await connected(cookie, sceneDoc);
    const b = await connected(coGm.cookie, sceneDoc);
    expect(a.text()).toBe('The second draft.');
    const versions = await history('manuscript/scenes', sceneId);
    const target = versions.find((v) => v.id !== versions[0]!.id) ?? first;
    const restored = await api.post(
      `${w}/manuscript/scenes/${sceneId}/revisions/${target.id}/restore`,
    );
    expect(restored.statusCode, restored.body).toBeLessThan(300);
    await waitFor(() => !a.text().includes('second') && a.text() === b.text(), 'the restore');
    const count = (await history('manuscript/scenes', sceneId)).length;
    // Longer than the pause before a save: a loop would add versions by now.
    await pause(700);
    expect((await history('manuscript/scenes', sceneId)).length).toBe(count);
  });

  it('shows a save made over REST (a tab that fell back) and an entry edited the usual way', async () => {
    const { cookie, sceneDoc, writeScene, entry, api, w } = await setup();
    const a = await connected(cookie, sceneDoc);
    await writeScene(doc('Written elsewhere.', 'In two paragraphs.'));
    await waitFor(() => a.text() === 'Written elsewhere.\nIn two paragraphs.', 'the REST save');

    const mira = await entry();
    const e = await connected(cookie, `entity:${mira.id}`);
    expect(
      (await api.patch(`${w}/entities/${mira.id}`, { body: doc('Rewritten.') })).statusCode,
    ).toBe(200);
    await waitFor(() => e.text() === 'Rewritten.', 'the entry edit');
    // An edit that is not about the text leaves the open text alone.
    e.type(' Typing.');
    expect((await api.patch(`${w}/entities/${mira.id}`, { summary: 'Short.' })).statusCode).toBe(
      200,
    );
    await pause(300);
    expect(e.text()).toBe('Rewritten. Typing.');
  });

  it('shows an entry whose text was changed by moving it to another type', async () => {
    const { cookie, entry, api, w, typeId } = await setup();
    const mira = await entry({ fields: { fears: 'Fire' } });
    const e = await connected(cookie, `entity:${mira.id}`);
    const res = await api.post(`${w}/entities/move`, {
      ids: [mira.id],
      targetTypeId: typeId('faction'),
      mapping: {},
      keepLeftOut: true,
    });
    expect(res.statusCode, res.body).toBe(200);
    await waitFor(() => e.text() !== 'A fisher.', 'the move to change the text');
    expect(e.text()).toContain('A fisher.');
    expect(e.text()).toContain('Fears: Fire');
  });

  it('closes connections when the scene is deleted, and saves nothing afterwards', async () => {
    const { cookie, coGm, sceneDoc, sceneId, api, w } = await setup();
    const a = await connected(cookie, sceneDoc);
    const b = await connected(coGm.cookie, sceneDoc);
    a.type(' Unsaved.');
    expect((await api.delete(`${w}/manuscript/nodes/${sceneId}`)).statusCode).toBe(204);
    await waitFor(() => a.closedByServer() && b.closedByServer(), 'the connections to close');
    await waitFor(() => !app.collab.hocuspocus.documents.has(sceneDoc), 'the document to unload');
  });

  it('closes connections when an entry goes to the trash', async () => {
    const { cookie, entry, api, w } = await setup();
    const mira = await entry();
    const a = await connected(cookie, `entity:${mira.id}`);
    expect((await api.delete(`${w}/entities/${mira.id}`)).statusCode).toBe(204);
    await waitFor(() => a.closedByServer(), 'the connection to close');
  });

  it('closes only the connection of a member who is removed', async () => {
    const { cookie, coGm, sceneDoc, api, w } = await setup();
    const a = await connected(cookie, sceneDoc);
    const b = await connected(coGm.cookie, sceneDoc);
    const members = (await api.get(`${w}/members`)).json<{ userId: string; role: string }[]>();
    const target = members.find((m) => m.role === 'editor')!;
    expect((await api.delete(`${w}/members/${target.userId}`)).statusCode).toBe(204);
    await waitFor(() => b.closedByServer(), 'the removed member to be let go');
    expect(a.closedByServer()).toBe(false);
    // And they cannot come back in.
    const again = connect(coGm.cookie, sceneDoc);
    expect(await again.outcome).toBe('denied');
  });

  it('closes the connection of a member who is made a player, but not an owner or co-GM', async () => {
    const { cookie, coGm, sceneDoc, api, w } = await setup();
    const a = await connected(cookie, sceneDoc);
    const b = await connected(coGm.cookie, sceneDoc);
    const members = (await api.get(`${w}/members`)).json<{ userId: string; role: string }[]>();
    const target = members.find((m) => m.role === 'editor')!;
    expect((await api.patch(`${w}/members/${target.userId}`, { role: 'player' })).statusCode).toBe(
      204,
    );
    await waitFor(() => b.closedByServer(), 'the demoted member to be let go');
    expect(a.closedByServer()).toBe(false);
  });

  it('closes connections when the world is deleted', async () => {
    const { cookie, sceneDoc, api, w } = await setup();
    const a = await connected(cookie, sceneDoc);
    const res = await api.delete(w);
    expect(res.statusCode, res.body).toBeLessThan(300);
    await waitFor(() => a.closedByServer(), 'the connection to close');
  });

  it('closes the connection of someone who signs out, within the sweep', async () => {
    const { coGm, sceneDoc } = await setup();
    const a = await connected(coGm.cookie, sceneDoc);
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-out',
      headers: { cookie: coGm.cookie, origin: env.WEB_ORIGIN },
      payload: {},
    });
    expect(res.statusCode, res.body).toBe(200);
    await waitFor(() => a.closedByServer(), 'the connection to close', 8000);
  });
});

describe('keeping the saved text right', () => {
  it('saves what is pending when the server shuts down', async () => {
    const { cookie, sceneDoc, sceneId } = await setup();
    // A second server over the same database, with a long wait before saving.
    const other = await buildApp();
    await other.listen({ host: '127.0.0.1', port: 0 });
    const otherUrl = `ws://127.0.0.1:${(other.server.address() as AddressInfo).port}/api/collab`;
    other.collab.hocuspocus.configuration.debounce = 60_000;
    other.collab.hocuspocus.configuration.maxDebounce = 120_000;
    class Polyfill extends WebSocket {
      constructor(address: string | URL, protocols?: string | string[]) {
        super(address, protocols, { headers: { cookie, origin: env.WEB_ORIGIN } });
      }
    }
    const websocketProvider = new HocuspocusProviderWebsocket({
      url: otherUrl,
      WebSocketPolyfill: Polyfill,
    });
    const ydoc = new Y.Doc();
    const provider = new HocuspocusProvider({
      name: sceneDoc,
      document: ydoc,
      websocketProvider,
      token: 'x',
    });
    provider.attach();
    await waitFor(() => provider.isSynced, 'the second server to sync');
    const fragment = ydoc.getXmlFragment(COLLAB_FIELD);
    ydoc.transact(() => {
      const run = (fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;
      run.insert(run.length, ' Saved on the way out.');
    });
    await waitFor(
      () => other.collab.hocuspocus.documents.get(sceneDoc)?.getConnectionsCount() === 1,
      'the document to be live',
    );
    await pause(300);
    const row = async () =>
      (
        await db
          .select({ text: manuscriptNodes.plainText })
          .from(manuscriptNodes)
          .where(eq(manuscriptNodes.id, sceneId))
      )[0]!.text;
    expect(await row()).toBe('Rain fell on the harbour.');
    await other.close();
    expect(await row()).toBe('Rain fell on the harbour. Saved on the way out.');
    provider.destroy();
    websocketProvider.destroy();
  });

  it('notices a change made straight in the database, at the next check', async () => {
    const { cookie, sceneDoc, sceneId } = await setup();
    const a = await connected(cookie, sceneDoc);
    await db
      .update(manuscriptNodes)
      .set({ body: doc('Changed behind the server’s back.') })
      .where(eq(manuscriptNodes.id, sceneId));
    await waitFor(() => a.text() === 'Changed behind the server’s back.', 'the check', 4000);
  });

  it('keeps editors connected when an entry is hidden or shown, as they can see all of them', async () => {
    const { cookie, entry, api, w } = await setup();
    const mira = await entry({ visibility: 'public' });
    const a = await connected(cookie, `entity:${mira.id}`);
    for (const visibility of ['hidden', 'gm', 'player', 'public']) {
      expect((await api.patch(`${w}/entities/${mira.id}`, { visibility })).statusCode).toBe(200);
    }
    await pause(700);
    expect(a.closedByServer()).toBe(false);
    a.type(' Still here.');
    await waitFor(async () => {
      const saved = (await api.get(`${w}/entities/${mira.id}`)).json<Entity>();
      return JSON.stringify(saved.body).includes('Still here.');
    }, 'the save');
  });

  it('tells the right audience that something changed, by the entry it saved', async () => {
    const { cookie, entry, world, sceneDoc } = await setup();
    const secret = await entry({ visibility: 'gm' });
    const shown = await entry({ visibility: 'public', name: 'Shown' });
    // Let the hints for making them go by.
    await pause(2300);
    const heard: string[] = [];
    const stop = subscribeWorld(world.id, (event) => {
      if (event.type === 'activity') heard.push(event.scope ?? 'none');
    });
    try {
      const a = await connected(cookie, `entity:${secret.id}`);
      a.type(' x');
      await waitFor(() => heard.length > 0, 'the hint for a GM-only entry');
      expect(new Set(heard)).toEqual(new Set(['gm']));
      heard.length = 0;
      await pause(2200);
      const b = await connected(cookie, `entity:${shown.id}`);
      b.type(' y');
      await waitFor(() => heard.includes('public'), 'the hint for a public entry');
      heard.length = 0;
      await pause(2200);
      // A scene belongs to the GMs.
      const c = await connected(cookie, sceneDoc);
      c.type(' z');
      await waitFor(() => heard.length > 0, 'the hint for a scene');
      expect(new Set(heard)).toEqual(new Set(['gm']));
    } finally {
      stop();
    }
  });
});

// ---- Offline copies --------------------------------------------------------------------

describe('copies kept offline', () => {
  const generationOf = (client: Client) => readGeneration(client.ydoc);

  it('gives a document a generation, the same for everyone who opens it', async () => {
    const { cookie, coGm, sceneDoc } = await setup();
    const a = await connected(cookie, sceneDoc);
    const b = await connected(coGm.cookie, sceneDoc);
    expect(generationOf(a)).toBeTruthy();
    expect(generationOf(b)).toBe(generationOf(a));
  });

  it('starts a new generation when the content is replaced, and tells the editors', async () => {
    const { cookie, coGm, sceneDoc, writeScene } = await setup();
    const a = await connected(cookie, sceneDoc);
    const b = await connected(coGm.cookie, sceneDoc);
    const before = generationOf(a);
    expect((await writeScene(doc('Restored text.'))).statusCode).toBe(200);
    await waitFor(
      () => a.text() === 'Restored text.' && b.text() === 'Restored text.',
      'the change',
    );
    expect(generationOf(a)).not.toBe(before);
    expect(generationOf(b)).toBe(generationOf(a));
  });

  it('keeps the generation when people only type', async () => {
    const { cookie, coGm, sceneDoc } = await setup();
    const a = await connected(cookie, sceneDoc);
    const b = await connected(coGm.cookie, sceneDoc);
    const before = generationOf(a);
    a.type(' More.');
    await waitFor(() => b.text().endsWith('More.'), 'the typing');
    // Saved by the server meanwhile: still the same document, so still the same generation.
    await pause(500);
    expect(generationOf(a)).toBe(before);
  });

  it('lets in a copy from the generation the server has, and one with no copy', async () => {
    const { cookie, sceneDoc } = await setup();
    const holder = await connected(cookie, sceneDoc);
    const generation = generationOf(holder);
    const same = await connected(cookie, sceneDoc, generationToken(generation));
    expect(same.text()).toBe(holder.text());
    const none = await connected(cookie, sceneDoc, generationToken(null));
    expect(none.text()).toBe(holder.text());
  });

  it('refuses a copy from before the content was replaced, before it can merge anything', async () => {
    const { cookie, sceneDoc, writeScene, getScene } = await setup();
    const holder = await connected(cookie, sceneDoc);
    const old = generationOf(holder);
    expect((await writeScene(doc('The restored version.'))).statusCode).toBe(200);
    await waitFor(() => holder.text() === 'The restored version.', 'the replacement');

    const stale = connect(cookie, sceneDoc, generationToken(old));
    // The text this browser typed while it was offline, made on the old generation.
    stale.type(' Typed on the train.');
    expect(await stale.outcome).toBe('denied');
    expect(stale.denial()).toBe('stale-generation');
    await pause(300);
    expect(holder.text()).toBe('The restored version.');
    expect(richTextBlocks((await getScene()).body).join('')).not.toContain('train');
  });

  it('refuses a copy when the server has dropped the document and built it again', async () => {
    const { cookie, sceneDoc } = await setup();
    const first = await connected(cookie, sceneDoc);
    const old = generationOf(first);
    first.close();
    await waitFor(() => app.collab.hocuspocus.documents.size === 0, 'the document to unload');
    const late = connect(cookie, sceneDoc, generationToken(old));
    expect(await late.outcome).toBe('denied');
    expect(late.denial()).toBe('stale-generation');
    // The same browser starting again with no copy gets the text and a generation of its own.
    const again = await connected(cookie, sceneDoc);
    expect(generationOf(again)).toBeTruthy();
    expect(generationOf(again)).not.toBe(old);
  });

  it('works the same for an entry', async () => {
    const { cookie, entry, api, w } = await setup();
    const mira = await entry();
    const name = `entity:${mira.id}`;
    const holder = await connected(cookie, name);
    const old = generationOf(holder);
    expect(
      (await api.patch(`${w}/entities/${mira.id}`, { body: doc('Rewritten.') })).statusCode,
    ).toBe(200);
    await waitFor(() => holder.text() === 'Rewritten.', 'the rewrite');
    const stale = connect(cookie, name, generationToken(old));
    expect(await stale.outcome).toBe('denied');
    expect(stale.denial()).toBe('stale-generation');
  });

  it('tells people who may not edit nothing about generations', async () => {
    const { cookie, player, reader, commenter, outsider, sceneDoc } = await setup();
    const holder = await connected(cookie, sceneDoc);
    const token = generationToken(generationOf(holder));
    const stale = generationToken('not-the-generation');
    for (const who of [player, reader, commenter, outsider]) {
      for (const t of [token, stale]) {
        const denied = connect(who.cookie, sceneDoc, t);
        expect(await denied.outcome).toBe('denied');
        expect(denied.denial()).toBe('permission-denied');
      }
    }
  });
});
