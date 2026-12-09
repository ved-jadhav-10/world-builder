/*
 * Where a live editing connection stands, and when to give up on it. Pure, so the rules can be
 * tested without a socket (use-live-editing.ts feeds it what the connection reports).
 *
 *  - connecting: the page has asked to join and has not got the text yet. Past
 *    CONNECT_TIMEOUT_MS, give up.
 *  - live: connected and in step with the server.
 *  - reconnecting: it was live and the connection dropped; the browser keeps trying and what is
 *    typed meanwhile is kept and sent when it is back. Past DROP_TIMEOUT_MS, give up.
 *  - paused: given up, or the server refused or ended it (the person may no longer edit this, or
 *    it was deleted). For the rest of the page's life the old way of saving is used, so writing
 *    is never lost and never saved twice. Reloading the page tries live editing again.
 */

export type LivePhase = 'connecting' | 'live' | 'reconnecting' | 'paused';

/** How long to wait for the first connection before the page falls back to saving as before. */
export const CONNECT_TIMEOUT_MS = 6000;
/** How long a dropped connection may stay down before the page falls back. */
export const DROP_TIMEOUT_MS = 20_000;

export interface LiveState {
  phase: LivePhase;
  /** When the phase began, in milliseconds. */
  since: number;
}

export type LiveEvent =
  { type: 'synced' } | { type: 'dropped' } | { type: 'refused' } | { type: 'tick' };

export const startLive = (now: number): LiveState => ({ phase: 'connecting', since: now });

export function nextLive(state: LiveState, event: LiveEvent, now: number): LiveState {
  const to = (phase: LivePhase): LiveState => ({ phase, since: now });
  if (state.phase === 'paused') return state;
  switch (event.type) {
    case 'refused':
      return to('paused');
    case 'synced':
      return state.phase === 'live' ? state : to('live');
    case 'dropped':
      return state.phase === 'live' ? to('reconnecting') : state;
    case 'tick': {
      const limit =
        state.phase === 'connecting'
          ? CONNECT_TIMEOUT_MS
          : state.phase === 'reconnecting'
            ? DROP_TIMEOUT_MS
            : Infinity;
      return now - state.since >= limit ? to('paused') : state;
    }
  }
}

/** What the page says about the connection. */
export function liveLabel(phase: LivePhase): string {
  switch (phase) {
    case 'connecting':
      return 'Connecting…';
    case 'live':
      return 'Live';
    case 'reconnecting':
      return 'Reconnecting…';
    case 'paused':
      return 'Live editing paused, reload to rejoin';
  }
}

/** Typing is allowed once the text has arrived, and kept through a short drop. */
export const canTypeLive = (phase: LivePhase) => phase === 'live' || phase === 'reconnecting';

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
