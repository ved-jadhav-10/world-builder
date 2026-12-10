import { HocuspocusProvider } from '@hocuspocus/provider';
import { useCallback, useEffect, useEffectEvent, useReducer, useRef, useState } from 'react';
import type * as Y from 'yjs';
import {
  COLLAB_FIELD,
  generationToken,
  readGeneration,
  readRichText,
  replaceRichText,
  type RichTextDoc,
} from '@atlas/shared';
import { useSession } from '@/lib/auth-client';
import {
  canTypeLive,
  failureOf,
  nextLive,
  peersFrom,
  startLive,
  type LiveEvent,
  type LivePeer,
  type LiveState,
  type LivePhase,
} from '@/lib/live-phase';
import { roomKey } from '@/lib/offline-keys';
import { decideOffline, hasOfflineEdits } from '@/lib/offline-merge';
import {
  dropRoom,
  forgetKeptCopy,
  openRoom,
  readKeptCopy,
  saveBase,
  saveKeptCopy,
  type KeptCopy,
  type OpenedRoom,
} from '@/lib/offline-room';

/*
 * Live editing of a scene or an article with other people (the server side is modules/collab in
 * the API). The page asks for a shared document by name, binds its editor to it (see the
 * Collaboration extension in the editors), and this hook keeps the connection's status, who else
 * is here, and what to do when the connection cannot be had.
 *
 * The browser's session cookie is the credential: the socket is opened on the same address as the
 * page (so the dev proxy and a production reverse proxy carry it), and the server decides who may
 * open what. The token only says which generation of the document this browser's copy is from.
 *
 * Offline: the document is also kept on this device as it is typed (offline-room.ts), so with no
 * network the writer carries on and nothing is lost, even across a reload. When the connection is
 * back it syncs as usual. If the server built the document again meanwhile (or replaced its
 * content) the copy cannot be merged; the server says so ('stale-generation') before taking
 * anything, and the text is then put back if the server's text is unchanged, or set aside as a
 * "kept copy" if it is not (offline-merge.ts).
 */

export interface LiveSession {
  docName: string;
  ydoc: Y.Doc;
  provider: HocuspocusProvider;
}

export interface LiveEditing {
  /** Live editing was asked for (the page can be edited, and it has not been given up). */
  wanted: boolean;
  /** The shared document and its connection; null until it is set up, and when not wanted. */
  session: LiveSession | null;
  phase: LivePhase | 'off';
  /** The editor should be bound to the shared document: wanted, set up, and not given up. */
  active: boolean;
  /** The text may be typed into now (see canTypeLive). */
  typable: boolean;
  /** This device holds the text (it is there to read and write with no connection). */
  hasCopy: boolean;
  /** The other people here, one entry each, by name. */
  peers: LivePeer[];
  /** Asks the server to save what is pending now; resolves when it has (or after a few seconds). */
  saveNow: () => Promise<void>;
  /** The text as this tab has it now, the way it would be saved. */
  body: () => RichTextDoc | null;
  /**
   * The text the server last agreed with this tab on, for telling what changed since; undefined
   * when this tab never got the text.
   */
  base: () => RichTextDoc | null | undefined;
  /** Text written offline that could not be merged, set aside for the writer; null if none. */
  keptCopy: KeptCopy | null;
  /** Puts the kept text in place of the text now in the document, and forgets the copy. */
  restoreKeptCopy: () => void;
  /** Forgets the kept copy. */
  dismissKeptCopy: () => void;
}

/** What the page is left with when live editing is given up. */
export interface LivePausedInfo {
  /** The text this tab has now, which includes anything the server may not have saved. */
  draft: RichTextDoc | null;
  /** undefined when the text never arrived. */
  base: RichTextDoc | null | undefined;
}

const SAVE_WAIT_MS = 5000;
/** How often the network is asked about, while there is no live connection. */
const PROBE_EVERY_MS = 3000;
const PROBE_AFTER_MS = 2000;
const PROBE_TIMEOUT_MS = 3000;

export function collabUrl(): string {
  const { protocol, host } = window.location;
  return `${protocol === 'https:' ? 'wss' : 'ws'}://${host}/api/collab`;
}

const browserOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false;

/** Asks the server a plain question over HTTP: is the network (and the server) there? */
async function serverReachable(): Promise<boolean> {
  try {
    const response = await fetch('/api/health', {
      cache: 'no-store',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Text written offline on an older generation: waiting for the first sync to be put back. */
interface Carried {
  offline: RichTextDoc | null;
  base: RichTextDoc | null | undefined;
}

/**
 * Connects to the shared document called `docName`, or to nothing when it is null. When the
 * connection is given up (or the server ends it) `onPaused` is called once with the text this tab
 * has, and `active` turns false: the page then saves the way it did before, until it is reloaded.
 */
export function useLiveEditing(
  docName: string | null,
  onPaused?: (info: LivePausedInfo) => void,
  /**
   * When the page's own way of saving does not keep the text on the device (the entry form), the
   * copy kept by the live document stays after the connection is given up, if it holds text the
   * server has not seen; otherwise it is dropped then (the scene page keeps its own draft).
   */
  keepCopyOnPause = false,
): LiveEditing {
  const { data: auth } = useSession();
  const selfId = auth?.user.id ?? null;
  const [session, setSession] = useState<LiveSession | null>(null);
  const [peers, setPeers] = useState<LivePeer[]>([]);
  const [keptCopy, setKeptCopy] = useState<KeptCopy | null>(null);
  // This device holds the text (it was synced here before, or restored from the device).
  const [hasCopy, setHasCopy] = useState(false);
  // Bumped to start the connection again from nothing (an offline copy that could not be merged).
  const [attempt, setAttempt] = useState(0);
  // A new connection starts the clock again; after that the events move it along.
  const [state, dispatch] = useReducer(
    (
      current: LiveState,
      action: { start: number; reachable: boolean } | { event: LiveEvent; now: number },
    ) =>
      'start' in action
        ? startLive(action.start, action.reachable)
        : nextLive(current, action.event, action.now),
    undefined,
    () => startLive(0),
  );
  const selfRef = useRef(selfId);
  useEffect(() => {
    selfRef.current = selfId;
  });
  const baseRef = useRef<RichTextDoc | null | undefined>(undefined);
  const carryRef = useRef<Carried | null>(null);
  const roomRef = useRef<{ room: string; opened: OpenedRoom } | null>(null);
  const phaseRef = useRef<LivePhase>(state.phase);
  const sinceRef = useRef(state.since);
  useEffect(() => {
    phaseRef.current = state.phase;
    sinceRef.current = state.since;
  });

  const bodyOf = useCallback(
    (live: LiveSession | null) =>
      live ? readRichText(live.ydoc.getXmlFragment(COLLAB_FIELD)) : null,
    [],
  );

  // One connection per document name, made when the page shows and ended when it goes.
  useEffect(() => {
    if (!docName || !selfId) return;
    let cancelled = false;
    let teardown: (() => void) | undefined;
    const carried = carryRef.current;
    carryRef.current = null;

    void (async () => {
      const room = roomKey(selfId, docName);
      // With no connection the copy on the device is all there is, so it is used as it is.
      const opened = await openRoom(room, !browserOnline(), () => cancelled);
      const { ydoc, persistence } = opened;
      if (cancelled) {
        await persistence?.destroy().catch(() => undefined);
        ydoc.destroy();
        return;
      }
      roomRef.current = { room, opened };
      const kept = await readKeptCopy(room);
      if (cancelled) {
        await persistence?.destroy().catch(() => undefined);
        ydoc.destroy();
        return;
      }
      setKeptCopy(kept ?? null);
      setHasCopy(opened.restored);
      baseRef.current = opened.restored ? opened.base?.body : undefined;
      let pending: Carried | null = carried;
      // The text the server has not yet confirmed holding, from a copy kept on the device.
      let awaitingConfirm = opened.restored && baseRef.current !== undefined;
      awaitingConfirm &&= hasOfflineEdits(
        readRichText(ydoc.getXmlFragment(COLLAB_FIELD)),
        baseRef.current,
      );

      const provider = new HocuspocusProvider({
        url: collabUrl(),
        name: docName,
        document: ydoc,
        // Said again on every connection: which build of the document this copy is from.
        token: () => generationToken(readGeneration(ydoc)),
      });
      dispatch({ start: Date.now(), reachable: browserOnline() });
      let closed = false;
      const live: LiveSession = { docName, ydoc, provider };
      const tell = (event: LiveEvent) => dispatch({ event, now: Date.now() });
      const fragment = ydoc.getXmlFragment(COLLAB_FIELD);
      const remember = () => {
        const body = bodyOf(live);
        baseRef.current = body;
        void saveBase(room, body);
      };
      const setAside = (text: RichTextDoc | null) => {
        void saveKeptCopy(room, text);
        setKeptCopy({ text, at: Date.now() });
      };

      provider.on('synced', ({ state: synced }: { state: boolean }) => {
        if (!synced) return;
        setHasCopy(true);
        if (pending) {
          // First sync after starting again from the server's text: put the offline text back
          // when the server's is the one it was written on, otherwise keep it apart.
          const verdict = decideOffline({
            offline: pending.offline,
            base: pending.base,
            server: readRichText(fragment),
          });
          if (verdict === 'apply') replaceRichText(fragment, pending.offline);
          else if (verdict === 'keep-separate') setAside(pending.offline);
          pending = null;
        }
        if (awaitingConfirm) {
          // The copy from the device was just merged in; once the server says it saved, the
          // text is the one both agree on.
          provider.sendStateless('save');
        } else if (!provider.hasUnsyncedChanges) remember();
        tell({ type: 'synced' });
      });
      // What the server has acknowledged is what both sides agree on.
      provider.on('unsyncedChanges', ({ number }: { number: number }) => {
        if (number === 0 && provider.synced && !awaitingConfirm) remember();
      });
      provider.on('stateless', ({ payload }: { payload: string }) => {
        if (payload !== 'saved' || !awaitingConfirm) return;
        awaitingConfirm = false;
        if (!provider.hasUnsyncedChanges) remember();
      });
      provider.on('disconnect', () => tell({ type: 'dropped' }));
      provider.on('authenticationFailed', ({ reason }: { reason?: string }) => {
        const failure = failureOf(reason);
        const offline = bodyOf(live);
        const edits = hasOfflineEdits(offline, baseRef.current);
        if (failure === 'stale') {
          // The server's document is not the one this copy is from. Drop the copy, remember the
          // text it held, and start again from the server's text.
          carryRef.current = edits ? { offline, base: baseRef.current } : null;
          void dropRoom(room, persistence).then(() => !closed && setAttempt((n) => n + 1));
          return;
        }
        // Not allowed any more (or told something unexpected): what was written offline is set
        // aside, so it can still be read and copied.
        if (edits) setAside(offline);
        tell({ type: 'refused' });
      });
      // The server ends a document's connection for one person when they may no longer edit it.
      provider.on('close', ({ event }: { event?: { reason?: string } }) => {
        if (failureOf(event?.reason) !== 'refused') return;
        const offline = bodyOf(live);
        if (hasOfflineEdits(offline, baseRef.current)) setAside(offline);
        tell({ type: 'refused' });
      });
      // Creating the editor sets awareness while the page is still rendering, and React does not
      // allow another component's state to change then, so the update waits a moment.
      const sync = () =>
        queueMicrotask(() => {
          if (closed || !provider.awareness) return;
          setPeers(
            peersFrom(
              [...provider.awareness.getStates().values()] as Parameters<typeof peersFrom>[0],
              selfRef.current,
            ),
          );
        });
      provider.on('awarenessChange', sync);

      // The network: the browser's own word, and, while there is no live connection, a plain
      // request to the server (a connection that fails while the server answers is a connection
      // problem, one that fails along with the request is no network).
      const onOffline = () => tell({ type: 'network', reachable: false });
      // A short outage can leave the socket open (and the document in sync) the whole time: no
      // new sync will come then, so the page is told it is live again instead of waiting for one.
      const backOnline = () => {
        if (provider.synced) tell({ type: 'synced' });
        else void provider.connect();
      };
      const onOnline = () => {
        const phase = phaseRef.current;
        tell({ type: 'network', reachable: true });
        if (phase === 'offline' || phase === 'syncing') backOnline();
        else void provider.connect();
      };
      window.addEventListener('offline', onOffline);
      window.addEventListener('online', onOnline);
      let probing = false;
      let lastProbe = 0;
      const clock = window.setInterval(() => {
        const now = Date.now();
        tell({ type: 'tick' });
        const phase = phaseRef.current;
        // Without a connection, ask now and then; one that is only just being made is given a
        // moment first.
        const waiting = phase === 'connecting' || phase === 'reconnecting' || phase === 'syncing';
        const wanted = phase === 'offline' || (waiting && now - sinceRef.current >= PROBE_AFTER_MS);
        if (!wanted || probing || now - lastProbe < PROBE_EVERY_MS) return;
        probing = true;
        lastProbe = now;
        void serverReachable().then((reachable) => {
          probing = false;
          if (!closed) {
            tell({ type: 'network', reachable });
            if (reachable && (phaseRef.current === 'offline' || phaseRef.current === 'syncing')) {
              backOnline();
            }
          }
        });
      }, 1000);

      setSession(live);
      teardown = () => {
        closed = true;
        window.clearInterval(clock);
        window.removeEventListener('offline', onOffline);
        window.removeEventListener('online', onOnline);
        provider.destroy();
        void persistence?.destroy().catch(() => undefined);
        ydoc.destroy();
        setSession(null);
        setPeers([]);
      };
    })();

    return () => {
      cancelled = true;
      teardown?.();
    };
  }, [docName, selfId, attempt, bodyOf]);

  // Said once, when the connection is given up.
  const paused = state.phase === 'paused';
  const announce = useEffectEvent(() => {
    if (!session) return;
    onPaused?.({ draft: bodyOf(session), base: baseRef.current });
    // From here on the page saves by itself and keeps its own draft: the live copy on this
    // device is not needed, and would only be mistaken for unsaved text at the next open.
    session.provider.disconnect();
    const current = roomRef.current;
    const unsaved = hasOfflineEdits(bodyOf(session), baseRef.current);
    if (current && !(keepCopyOnPause && unsaved)) {
      void dropRoom(current.room, current.opened.persistence, true);
    }
  });
  useEffect(() => {
    if (docName && paused && session) announce();
  }, [docName, paused, session]);

  const saveNow = useCallback(async () => {
    const provider = session?.provider;
    if (!provider || state.phase !== 'live') return;
    await new Promise<void>((resolve) => {
      const done = () => {
        window.clearTimeout(timer);
        provider.off('stateless', onReply);
        resolve();
      };
      const onReply = ({ payload }: { payload: string }) => payload === 'saved' && done();
      const timer = window.setTimeout(done, SAVE_WAIT_MS);
      provider.on('stateless', onReply);
      provider.sendStateless('save');
    });
  }, [session, state.phase]);

  const forget = useCallback(() => {
    const current = roomRef.current;
    if (current) void forgetKeptCopy(current.room);
    setKeptCopy(null);
  }, []);
  const restoreKeptCopy = useCallback(() => {
    if (session && keptCopy) {
      replaceRichText(session.ydoc.getXmlFragment(COLLAB_FIELD), keptCopy.text);
    }
    forget();
  }, [session, keptCopy, forget]);

  const wanted = docName !== null;
  const ready = session !== null && session.docName === docName;
  return {
    wanted,
    session: ready ? session : null,
    phase: wanted ? state.phase : 'off',
    active: wanted && ready && state.phase !== 'paused',
    typable: wanted && canTypeLive(state.phase, hasCopy),
    hasCopy,
    peers,
    saveNow,
    body: () => bodyOf(session),
    base: () => baseRef.current,
    keptCopy,
    restoreKeptCopy,
    dismissKeptCopy: forget,
  };
}
