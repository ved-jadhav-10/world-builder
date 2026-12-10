import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { fromNodeHeaders } from 'better-auth/node';
import type { FastifyBaseLogger } from 'fastify';
import {
  Hocuspocus,
  type Connection,
  type Document,
  type onAuthenticatePayload,
  type onChangePayload,
  type onLoadDocumentPayload,
  type onStatelessPayload,
  type onStoreDocumentPayload,
} from '@hocuspocus/server';
import { WebSocket, WebSocketServer } from 'ws';
import {
  bumpGeneration,
  claimedGeneration,
  COLLAB_FIELD,
  mayJoinGeneration,
  normalizeRichText,
  readGeneration,
  readRichText,
  replaceRichText,
  writeRichText,
  type RichTextDoc,
} from '@atlas/shared';
import { auth } from '../../auth';
import { db } from '../../db/client';
import { env } from '../../env';
import { HttpError } from '../../errors';
import { createChangeNotes, runWithChangeNotes, scopesToAnnounce } from '../../lib/activity-scope';
import { publishActivityDebounced } from '../../lib/world-events';
import { saveEntityBodyAs } from '../entities/body-save';
import { saveSceneBodyAs } from '../manuscript/body-save';
import { editableWorld, mayEditWorld, readTarget } from './data';
import { parseDocName, type DocTarget } from './doc-names';

/*
 * Live co-editing of the text of scenes and of entry articles (one process; see the limits at the
 * end of this note).
 *
 * The saved JSON body stays the source of truth: there is no table for the shared document.
 * When the first editor opens a scene or an entry the server builds the shared document from the
 * saved body; while anyone is connected it lives in memory; edits are saved back (a moment after
 * typing stops, and when the last editor leaves) by turning the document into JSON and saving it
 * through the same code the REST save uses (manuscript/body-save.ts, entities/body-save.ts), so
 * plain text, word counts, mentions, search text, history and the activity feed stay right. The
 * save is skipped when nothing changed, and made in the name of whoever edited last.
 *
 * Who may connect: the same people who may save that text over REST, nobody else. Everything
 * else (players, commenters, readers, people who are not members, signed-out visitors, a scene or
 * entry that does not exist or is in another world) gets the same refusal and learns nothing.
 *
 * Changes from outside a live document: any other write to the world (a restore from history,
 * an import, a move to another type, the old REST save from a tab that fell back to it) is
 * noticed after it commits, and the live document's content is replaced with what was saved. That
 * replacement is marked so it is not saved again. Deleting the scene or entry, or someone losing
 * the right to edit (removed, role changed, signed out), closes their connection.
 *
 * Offline copies: a browser keeps its copy of a document on the device (IndexedDB), so text typed
 * without a connection survives and is sent when the connection is back. A copy can only be merged
 * into the document it came from: each time the server builds a document (loading it, or
 * replacing its content as above) it gives it a new generation, kept in the document's `meta`
 * map (see collab-doc.ts), and a connecting browser says in its token which generation its copy
 * is from. A copy from another generation is refused with 'stale-generation' before anything is
 * exchanged, and the browser decides what to do with its text (web/src/lib/offline-merge.ts).
 *
 * Limits: documents live in the memory of this one process, like the world event bus
 * (lib/world-events.ts); with more than one API instance a document would need to live on one of
 * them (or Hocuspocus's Redis extension). A browser that cannot reach the server keeps working
 * on its own copy; a browser that cannot use websockets at all falls back to the REST save.
 */

export const COLLAB_PATH = '/api/collab';

/** Tunable so tests need not wait seconds. Read when the app is built. */
export const collabSettings = {
  /** Edits are saved this long after typing stops... */
  debounceMs: 1500,
  /** ...and at least this often while someone keeps typing. */
  maxDebounceMs: 5000,
  /** How often every live document is checked against the database (rights, session, text). */
  sweepMs: 30_000,
  /** Open sockets per person, across all their tabs. */
  maxSocketsPerUser: 8,
  /** Biggest single message from a browser. */
  maxMessageBytes: 8 * 1024 * 1024,
  pingMs: 20_000,
};

/** What the server knows about each connection, filled in when it is allowed in. */
interface CollabContext {
  userId: string;
  userName: string;
  color: string;
  /** Kept to check now and then that the session is still good. */
  cookie: string;
}

/** What a live document is, kept while it is loaded. */
interface LiveDoc extends DocTarget {
  worldId: string;
  /** The text as last loaded from or saved to the database, in compare form. */
  stored: RichTextDoc | null;
  /** Who edited last, in case the save is made after they have gone. */
  lastEditor: string | null;
}

/** The mark on changes made by the server itself: they are never saved back. */
const SERVER_CHANGE = { source: 'local', skipStoreHooks: true } as const;

/** What the browser is told when it is refused; the same words for every reason. */
const REFUSED = Object.freeze({ reason: 'permission-denied' });
/** What a browser with an out-of-date offline copy is told, once it has proved it may edit. */
export const STALE_GENERATION = Object.freeze({ reason: 'stale-generation' });
const CLOSED = { code: 4403, reason: 'permission-denied' };

/** Colours for carets and initials; readable on a light and a dark page. */
const COLORS = [
  '#d9480f',
  '#1c7ed6',
  '#2f9e44',
  '#ae3ec9',
  '#e8590c',
  '#0c8599',
  '#c2255c',
  '#5f3dc4',
  '#66a80f',
  '#e67700',
];

export function colorFor(userId: string): string {
  let hash = 0;
  for (const ch of userId) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[hash % COLORS.length]!;
}

const sameBody = (a: RichTextDoc | null, b: RichTextDoc | null) =>
  JSON.stringify(a) === JSON.stringify(b);

const contextOf = (connection: Connection): CollabContext | undefined =>
  connection.context as CollabContext | undefined;

export interface Collab {
  /** For tests and for the sweep: the engine itself. */
  hocuspocus: Hocuspocus;
  /** Call after a successful write in a world: live documents there catch up with the database. */
  afterWorldWrite(worldId: string): Promise<void>;
  /** Checks every live document against the database now (also runs on a timer). */
  sweep(): Promise<void>;
  /** Saves what is pending, lets everyone go, and stops. */
  close(): Promise<void>;
}

declare module 'fastify' {
  interface FastifyInstance {
    collab: Collab;
  }
}

export function createCollab(app: { server: Server; log: FastifyBaseLogger }): Collab {
  const live = new Map<string, LiveDoc>();
  const sockets = new Set<WebSocket>();
  const socketsOf = new Map<string, number>();
  let closing = false;

  const hocuspocus = new Hocuspocus({
    name: 'atlas-ink',
    quiet: true,
    debounce: collabSettings.debounceMs,
    maxDebounce: collabSettings.maxDebounceMs,

    async onAuthenticate({ documentName, requestHeaders, token }: onAuthenticatePayload) {
      const target = parseDocName(documentName);
      if (!target) throw REFUSED;
      const session = await auth.api.getSession({ headers: requestHeaders }).catch(() => null);
      if (!session) throw REFUSED;
      if (!(await editableWorld(session.user.id, target))) throw REFUSED;
      // Only someone who may edit is told their copy is out of date, so this reveals nothing.
      const claimed = claimedGeneration(token);
      if (claimed && !mayJoinGeneration(claimed, await generationOf(documentName))) {
        throw STALE_GENERATION;
      }
      const context: CollabContext = {
        userId: session.user.id,
        userName: session.user.name,
        color: colorFor(session.user.id),
        cookie: requestHeaders.get('cookie') ?? '',
      };
      return context;
    },

    async onLoadDocument({ document, documentName }: onLoadDocumentPayload) {
      const target = parseDocName(documentName);
      const row = target ? await readTarget(target) : null;
      if (!target || !row) throw REFUSED;
      // A document built now has nothing in common with copies built earlier.
      document.transact(() => {
        writeRichText(document.getXmlFragment(COLLAB_FIELD), row.body);
        bumpGeneration(document);
      });
      live.set(documentName, {
        ...target,
        worldId: row.worldId,
        stored: normalizeRichText(row.body),
        lastEditor: null,
      });
    },

    async afterUnloadDocument({ documentName }) {
      live.delete(documentName);
    },

    async onChange({ documentName, context, connection }: onChangePayload) {
      const info = live.get(documentName);
      const userId = (context as Partial<CollabContext> | undefined)?.userId;
      if (info && connection && userId) info.lastEditor = userId;
    },

    async onStoreDocument({ document, documentName, lastContext }: onStoreDocumentPayload) {
      const info = live.get(documentName);
      if (!info) return;
      const body = readRichText(document.getXmlFragment(COLLAB_FIELD));
      const next = normalizeRichText(body);
      if (sameBody(next, info.stored)) return;
      const userId = (lastContext as Partial<CollabContext> | undefined)?.userId ?? info.lastEditor;
      if (!userId) return;
      try {
        await saveBody(info, userId, body);
      } catch (error) {
        if (error instanceof HttpError && error.statusCode === 404) {
          // The scene or entry went away while it was being edited: nothing to save to.
          closeAll(document);
          return;
        }
        throw error;
      }
      info.stored = next;
    },

    // "Save now": an editor about to do something that reads the saved text (open the history, say)
    // asks for the pending save to be made and is told when it is done.
    async onStateless({ connection, document, documentName, payload }: onStatelessPayload) {
      if (payload !== 'save') return;
      await hocuspocus.debouncer.executeNow(`onStoreDocument-${documentName}`);
      await document.saveMutex.waitForUnlock();
      connection.sendStateless('saved');
    },

    // Names and colours come from the server, so nobody can sign their edits as someone else.
    async beforeHandleAwareness({ connection, states }) {
      const context = connection ? contextOf(connection) : undefined;
      if (!context) return;
      for (const state of states.values()) {
        state.user = { id: context.userId, name: context.userName, color: context.color };
      }
    },
  });

  /** Saves through the same code as the REST routes, noting what changed for the activity hint. */
  async function saveBody(info: LiveDoc, userId: string, body: RichTextDoc | null) {
    const notes = createChangeNotes();
    await runWithChangeNotes(notes, () =>
      info.kind === 'scene'
        ? saveSceneBodyAs(db, info.worldId, info.id, userId, body, (error) =>
            app.log.warn({ err: error }, 'Could not record words written'),
          )
        : saveEntityBodyAs(db, info.worldId, info.id, userId, body),
    );
    for (const scope of scopesToAnnounce(notes)) {
      publishActivityDebounced(info.worldId, undefined, scope);
    }
  }

  /** The generation of the document in memory (waiting for it if it is loading); null if none. */
  async function generationOf(name: string): Promise<string | null> {
    const document =
      hocuspocus.documents.get(name) ??
      (await hocuspocus.loadingDocuments.get(name)?.catch(() => undefined));
    return document && !document.isDestroyed ? readGeneration(document) : null;
  }

  function closeAll(document: Document) {
    for (const connection of document.getConnections()) connection.close(CLOSED);
  }

  /**
   * Brings one live document in line with the database: closes the connections of people who may
   * no longer edit it (or all, when it is gone), and, when its saved text is no longer the text
   * this server last loaded or saved, replaces the live content with it. Runs while holding the
   * document's save lock, so it never interleaves with a save.
   */
  async function syncDocument(name: string, checkSessions: boolean) {
    const document = hocuspocus.documents.get(name);
    const info = live.get(name);
    if (!document || !info || document.isLoading || document.isDestroyed) return;
    await document.saveMutex.runExclusive(async () => {
      if (document.isDestroyed) return;
      const row = await readTarget(info);
      if (!row) return closeAll(document);

      const mayEdit = new Map<string, boolean>();
      for (const connection of document.getConnections()) {
        const context = contextOf(connection);
        if (!context) continue;
        let allowed = mayEdit.get(context.userId);
        if (allowed === undefined) {
          allowed = await mayEditWorld(context.userId, row.worldId);
          mayEdit.set(context.userId, allowed);
        }
        if (allowed && checkSessions) {
          const session = await auth.api
            .getSession({ headers: new Headers({ cookie: context.cookie }) })
            .catch(() => null);
          allowed = session?.user.id === context.userId;
        }
        if (!allowed) connection.close(CLOSED);
      }

      const saved = normalizeRichText(row.body);
      if (!sameBody(saved, info.stored)) {
        // Marked as the server's own, so it is shown to the editors but never saved again. The
        // generation changes with it: copies kept offline from before are not this text's history.
        document.transact(() => {
          replaceRichText(document.getXmlFragment(COLLAB_FIELD), row.body);
          bumpGeneration(document);
        }, SERVER_CHANGE);
        info.stored = saved;
      }
    });
    // An attempt to unload the document while it was being checked was put off, and nothing else
    // would try again.
    if (document.getConnectionsCount() === 0) void hocuspocus.unloadDocument(document);
  }

  async function syncAll(predicate: (info: LiveDoc) => boolean, checkSessions: boolean) {
    const names = [...live].filter(([, info]) => predicate(info)).map(([name]) => name);
    await Promise.all(
      names.map((name) =>
        syncDocument(name, checkSessions).catch((error: unknown) =>
          app.log.warn({ err: error, doc: name }, 'Could not check a live document'),
        ),
      ),
    );
  }

  const sweep = () => syncAll(() => true, true);
  const sweepTimer = setInterval(() => void sweep(), collabSettings.sweepMs);
  sweepTimer.unref();

  // ---- The web socket ------------------------------------------------------------

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: collabSettings.maxMessageBytes,
  });

  const allowedOrigins = new Set([env.WEB_ORIGIN, new URL(env.BETTER_AUTH_URL).origin]);

  function refuse(socket: Duplex, status: number, text: string) {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  }

  async function onUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    socket.on('error', () => undefined);
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== COLLAB_PATH) return socket.destroy();
    if (closing) return refuse(socket, 503, 'Service Unavailable');
    // Browsers always send the page's origin; refusing other pages stops a site the person has
    // open from using their cookies to edit for them.
    const origin = request.headers.origin;
    if (origin !== undefined && !allowedOrigins.has(origin))
      return refuse(socket, 403, 'Forbidden');
    const session = await auth.api
      .getSession({ headers: fromNodeHeaders(request.headers) })
      .catch(() => null);
    if (!session) return refuse(socket, 401, 'Unauthorized');
    const userId = session.user.id;
    if ((socketsOf.get(userId) ?? 0) >= collabSettings.maxSocketsPerUser) {
      return refuse(socket, 429, 'Too Many Requests');
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      socketsOf.set(userId, (socketsOf.get(userId) ?? 0) + 1);
      sockets.add(ws);
      const headers = new Headers();
      if (request.headers.cookie) headers.set('cookie', request.headers.cookie);
      const webRequest = new Request(`http://localhost${request.url ?? COLLAB_PATH}`, { headers });
      const client = hocuspocus.handleConnection(ws, webRequest);

      const ping = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.ping();
      }, collabSettings.pingMs);
      ping.unref();
      ws.on('pong', () => client.touch());
      ws.on('message', (data: Buffer) =>
        client.handleMessage(new Uint8Array(data.buffer, data.byteOffset, data.length)),
      );
      ws.on('error', () => undefined);
      ws.on('close', (code, reason) => {
        clearInterval(ping);
        sockets.delete(ws);
        const left = (socketsOf.get(userId) ?? 1) - 1;
        if (left > 0) socketsOf.set(userId, left);
        else socketsOf.delete(userId);
        client.handleClose({ code, reason: reason.toString() });
      });
    });
  }

  app.server.on('upgrade', (request, socket, head) => {
    onUpgrade(request, socket, head).catch(() => socket.destroy());
  });

  return {
    hocuspocus,
    sweep,
    async afterWorldWrite(worldId) {
      if (![...live.values()].some((info) => info.worldId === worldId)) return;
      await syncAll((info) => info.worldId === worldId, false);
    },
    async close() {
      closing = true;
      clearInterval(sweepTimer);
      // Letting go of every connection saves each document at once (the last editor leaving).
      for (const ws of sockets) ws.terminate();
      const deadline = Date.now() + 5000;
      hocuspocus.flushPendingStores();
      while (hocuspocus.documents.size > 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      wss.close();
    },
  };
}
