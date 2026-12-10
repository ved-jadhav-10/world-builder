/*
 * Where a live editing connection stands, and when to give up on it. Pure, so the rules can be
 * tested without a socket (use-live-editing.ts feeds it what the connection reports).
 *
 *  - connecting: the page has asked to join and has not got the text yet. Past
 *    CONNECT_TIMEOUT_MS, give up.
 *  - live: connected and in step with the server.
 *  - reconnecting: it was live and the connection dropped, while the network is still there; the
 *    browser keeps trying and what is typed meanwhile is kept and sent when it is back. Past
 *    DROP_TIMEOUT_MS, give up.
 *  - offline: the network itself is gone (the browser says so, or the server cannot be reached
 *    over plain HTTP either). The page does NOT fall back to the old way of saving, which needs
 *    the network too: the text is kept on this device as it is typed, and sent when the network
 *    is back. There is no time limit.
 *  - syncing: the network is back and the page is catching up with the server. Past
 *    SYNC_TIMEOUT_MS, give up (the network works but the live connection does not).
 *  - paused: given up, or the server refused or ended it (the person may no longer edit this, or
 *    it was deleted). For the rest of the page's life the old way of saving is used, so writing
 *    is never lost and never saved twice. Reloading the page tries live editing again.
 *
 * What tells "no network" from "no live connection": the browser's own online/offline events, and
 * a plain request to the server (the hook makes one while a connection is not up). If that
 * request is answered, the network is fine and a live connection that still fails means websockets
 * do not get through (or the server refuses), so the old way of saving takes over, as before.
 */

export type LivePhase = 'connecting' | 'live' | 'reconnecting' | 'offline' | 'syncing' | 'paused';

/** How long to wait for the first connection before the page falls back to saving as before. */
export const CONNECT_TIMEOUT_MS = 6000;
/** How long a dropped connection may stay down before the page falls back. */
export const DROP_TIMEOUT_MS = 20_000;
/** How long the page may take to catch up once the network is back before it falls back. */
export const SYNC_TIMEOUT_MS = 20_000;

export interface LiveState {
  phase: LivePhase;
  /** When the phase began, in milliseconds. */
  since: number;
}

export type LiveEvent =
  | { type: 'synced' }
  | { type: 'dropped' }
  | { type: 'refused' }
  | { type: 'tick' }
  /** What is known of the network: the browser's online/offline events, or a request to the server. */
  | { type: 'network'; reachable: boolean };

/** A new connection; with no network it starts as offline, not as an attempt that must time out. */
export const startLive = (now: number, reachable = true): LiveState => ({
  phase: reachable ? 'connecting' : 'offline',
  since: now,
});

export function nextLive(state: LiveState, event: LiveEvent, now: number): LiveState {
  const to = (phase: LivePhase): LiveState => ({ phase, since: now });
  if (state.phase === 'paused') return state;
  switch (event.type) {
    case 'refused':
      return to('paused');
    case 'synced':
      return state.phase === 'live' ? state : to('live');
    case 'dropped':
      return state.phase === 'live' || state.phase === 'syncing' ? to('reconnecting') : state;
    case 'network':
      if (!event.reachable) return state.phase === 'offline' ? state : to('offline');
      return state.phase === 'offline' ? to('syncing') : state;
    case 'tick': {
      const limit =
        state.phase === 'connecting'
          ? CONNECT_TIMEOUT_MS
          : state.phase === 'reconnecting'
            ? DROP_TIMEOUT_MS
            : state.phase === 'syncing'
              ? SYNC_TIMEOUT_MS
              : Infinity;
      return now - state.since >= limit ? to('paused') : state;
    }
  }
}

/** What the page says about the connection. */
export function liveLabel(phase: LivePhase, hasCopy = true): string {
  switch (phase) {
    case 'connecting':
      return 'Connecting…';
    case 'live':
      return 'Live';
    case 'reconnecting':
      return 'Reconnecting…';
    case 'offline':
      return hasCopy ? 'Offline: saved on this device' : 'Offline: not saved on this device yet';
    case 'syncing':
      return 'Syncing…';
    case 'paused':
      return 'Live editing paused, reload to rejoin';
  }
}

/**
 * Typing is allowed once the text has arrived, and kept through a drop or a lost network. Offline
 * and syncing also need the text to be on this device (`hasCopy`): with no network and nothing
 * saved here there is no text to type into.
 */
export const canTypeLive = (phase: LivePhase, hasCopy = true) =>
  phase === 'live' ||
  phase === 'reconnecting' ||
  ((phase === 'offline' || phase === 'syncing') && hasCopy);

/**
 * What a close or a refusal from the server means: 'stale' (the offline copy is from an older
 * build of the document: start again from the server's, see offline-merge.ts), 'refused' (the
 * person may not edit this any more), or null for a reason that says nothing of the kind.
 */
export function failureOf(reason: string | null | undefined): 'stale' | 'refused' | null {
  if (reason === 'stale-generation') return 'stale';
  if (reason === 'permission-denied') return 'refused';
  return null;
}

/**
 * The one decision at the heart of "offline or fall back": given the state, should the page keep
 * the text on the device and wait (true), or save the old way over the network (false)? Offline
 * and syncing wait; every other phase either is live or is paused already.
 */
export const keepsOnDevice = (phase: LivePhase | 'off') =>
  phase === 'offline' || phase === 'syncing';

export interface LivePeer {
  id: string;
  name: string;
  color: string;
}

/**
 * The other people here, from the connection's shared states (one entry per open tab). Names and
 * colours are given by the server; a person with several tabs open counts once, and so does the
 * viewer's own other tab not at all.
 */
export function peersFrom(
  states: readonly { user?: { id?: unknown; name?: unknown; color?: unknown } }[],
  selfId: string | null,
): LivePeer[] {
  const seen = new Map<string, LivePeer>();
  for (const state of states) {
    const user = state.user;
    if (!user || typeof user.id !== 'string' || typeof user.name !== 'string') continue;
    if (user.id === selfId || seen.has(user.id)) continue;
    seen.set(user.id, {
      id: user.id,
      name: user.name,
      color: typeof user.color === 'string' ? user.color : '#888888',
    });
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** "Just you", "You and Mira", "You, Mira and 2 others". */
export function hereLabel(peers: readonly LivePeer[]): string {
  if (peers.length === 0) return 'Just you';
  if (peers.length === 1) return `You and ${peers[0]!.name}`;
  if (peers.length === 2) return `You, ${peers[0]!.name} and ${peers[1]!.name}`;
  return `You, ${peers[0]!.name} and ${peers.length - 1} others`;
}

/** One or two letters for an avatar. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const letters =
    words.length === 1 ? [...words[0]!].slice(0, 2) : [words[0]![0]!, words.at(-1)![0]!];
  return letters.join('').toUpperCase();
}
