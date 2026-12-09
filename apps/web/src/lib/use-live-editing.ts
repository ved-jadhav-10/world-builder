import { HocuspocusProvider } from '@hocuspocus/provider';
import { useCallback, useEffect, useEffectEvent, useReducer, useRef, useState } from 'react';
import * as Y from 'yjs';
import { COLLAB_FIELD, readRichText, type RichTextDoc } from '@atlas/shared';
import { useSession } from '@/lib/auth-client';
import {
  nextLive,
  peersFrom,
  startLive,
  type LiveEvent,
  type LivePeer,
  type LiveState,
  type LivePhase,
} from '@/lib/live-phase';

/*
 * Live editing of a scene or an article with other people (the server side is modules/collab in
 * the API). The page asks for a shared document by name, binds its editor to it (see the
 * Collaboration extension in the editors), and this hook keeps the connection's status, who else
 * is here, and what to do when the connection cannot be had.
 *
 * The browser's session cookie is the credential: the socket is opened on the same address as the
 * page (so the dev proxy and a production reverse proxy carry it), and the server decides who may
 * open what. The `token` is only a placeholder the protocol wants.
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
}

/** What the page is left with when live editing is given up. */
export interface LivePausedInfo {
  /** The text this tab has now, which includes anything the server may not have saved. */
  draft: RichTextDoc | null;
  /** undefined when the text never arrived. */
  base: RichTextDoc | null | undefined;
}

const SAVE_WAIT_MS = 5000;

export function collabUrl(): string {
  const { protocol, host } = window.location;
  return `${protocol === 'https:' ? 'wss' : 'ws'}://${host}/api/collab`;
}

/**
 * Connects to the shared document called `docName`, or to nothing when it is null. When the
 * connection is given up (or the server ends it) `onPaused` is called once with the text this tab
 * has, and `active` turns false: the page then saves the way it did before, until it is reloaded.
 */
export function useLiveEditing(
  docName: string | null,
  onPaused?: (info: LivePausedInfo) => void,
): LiveEditing {
  const { data: auth } = useSession();
  const selfId = auth?.user.id ?? null;
  const [session, setSession] = useState<LiveSession | null>(null);
  const [peers, setPeers] = useState<LivePeer[]>([]);
  // A new connection starts the clock again; after that the events move it along.
  const [state, dispatch] = useReducer(
    (current: LiveState, action: { start: number } | { event: LiveEvent; now: number }) =>
      'start' in action ? startLive(action.start) : nextLive(current, action.event, action.now),
    undefined,
    () => startLive(0),
  );
  const selfRef = useRef(selfId);
  useEffect(() => {
    selfRef.current = selfId;
  });
  const baseRef = useRef<RichTextDoc | null | undefined>(undefined);

  const bodyOf = useCallback(
    (live: LiveSession | null) =>
      live ? readRichText(live.ydoc.getXmlFragment(COLLAB_FIELD)) : null,
    [],
  );

  // One connection per document name, made when the page shows and ended when it goes.
  useEffect(() => {
    if (!docName) return;
    const ydoc = new Y.Doc();
    const provider = new HocuspocusProvider({
      url: collabUrl(),
      name: docName,
      document: ydoc,
      token: 'session',
    });
    dispatch({ start: Date.now() });
    baseRef.current = undefined;
    const live: LiveSession = { docName, ydoc, provider };
    const tell = (event: LiveEvent) => dispatch({ event, now: Date.now() });
    const remember = () => {
      baseRef.current = bodyOf(live);
    };
    provider.on('synced', ({ state: synced }: { state: boolean }) => {
      if (!synced) return;
      remember();
      tell({ type: 'synced' });
    });
    // What the server has acknowledged is what both sides agree on.
    provider.on('unsyncedChanges', ({ number }: { number: number }) => {
      if (number === 0 && provider.synced) remember();
    });
    provider.on('disconnect', () => tell({ type: 'dropped' }));
    provider.on('authenticationFailed', () => tell({ type: 'refused' }));
    // The server ends a document's connection for one person when they may no longer edit it.
    provider.on('close', ({ event }: { event?: { reason?: string } }) => {
      if (event?.reason === 'permission-denied') tell({ type: 'refused' });
    });
    // Creating the editor sets awareness while the page is still rendering, and React does not
    // allow another component's state to change then, so the update waits a moment.
    let closed = false;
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
    const clock = window.setInterval(() => tell({ type: 'tick' }), 1000);
    setSession(live);
    return () => {
      closed = true;
      window.clearInterval(clock);
      provider.destroy();
      ydoc.destroy();
      setSession(null);
      setPeers([]);
    };
  }, [docName, bodyOf]);

  // Said once, when the connection is given up.
  const paused = state.phase === 'paused';
  const announce = useEffectEvent(() => {
    if (session) onPaused?.({ draft: bodyOf(session), base: baseRef.current });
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

  const wanted = docName !== null;
  const ready = session !== null && session.docName === docName;
  return {
    wanted,
    session: ready ? session : null,
    phase: wanted ? state.phase : 'off',
    active: wanted && ready && state.phase !== 'paused',
    peers,
    saveNow,
    body: () => bodyOf(session),
    base: () => baseRef.current,
  };
}
