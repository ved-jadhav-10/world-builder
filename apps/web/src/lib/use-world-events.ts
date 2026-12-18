import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import { manuscriptKeys } from '@/api/manuscript-queries';
import { useSession } from '@/lib/auth-client';
import { startLiveStream } from '@/lib/live-stream';

/*
 * The world's live stream (server-sent events). The server sends only hints, `{ type }`, never
 * content; each one makes the matching lists ask the normal, audience-filtered endpoints again.
 * While the stream is connected the pages that used to poll drop to a slow safety net; when it
 * drops they go back to their usual speed until it is back.
 */

/** How often a polling list asks while the stream is connected, in case a hint was missed. */
export const SAFETY_NET_MS = 60_000;

let connected = false;
const listeners = new Set<() => void>();

function setConnected(next: boolean) {
  if (connected === next) return;
  connected = next;
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Whether the live stream for the open world is working right now. */
export const useLiveConnected = () =>
  useSyncExternalStore(
    subscribe,
    () => connected,
    () => false,
  );

/** The refetch interval for something that used to poll: slow while live, `fastMs` otherwise. */
export function useLiveInterval(fastMs: number): number {
  return useLiveConnected() ? Math.max(fastMs, SAFETY_NET_MS) : fastMs;
}

interface Refetch {
  key: readonly unknown[];
  /** Only this exact key, not the ones below it. */
  exact?: boolean;
  /** Every query of this world, whatever its key (they all name the world second). */
  all?: string;
}

/** What to ask for again, by hint. The keys start with the world's id, as everywhere else. */
const KEYS: Record<string, (worldId: string) => Refetch[]> = {
  handouts: (worldId) => [{ key: ['handouts', worldId] }],
  rolls: (worldId) => [{ key: ['rolls', worldId] }],
  // Any change this person may see. An open entry asks again too, so a page with nothing unsaved
  // takes what was changed in another browser (see entry-remote.ts for the page with edits).
  // The hint is already limited to those who could see the change, and what the entry request
  // answers is still decided by the server for this person: a hidden entry is a 404.
  activity: (worldId) => [{ key: ['activity', worldId] }, { key: ['entities', worldId, 'one'] }],
  // The order of play the GM shares changed (sent to the GM side and players only).
  initiative: (worldId) => [{ key: ['initiative', worldId] }],
  // The party board changed: its lists, open thread and unread badge ask again. The hint goes
  // only to people who may read the thread it was about, and the server still answers per person.
  board: (worldId) => [{ key: ['board', worldId] }],
  // A comment on a board of cards, or its history, changed (M106). Open boards ask for their
  // comments and versions again; the hint goes only to people who may see the comment.
  canvas: (worldId) => [{ key: ['comments', worldId] }, { key: ['revisions', worldId, 'board'] }],
  // Session scheduling changed (M104): polls, answers and the next-session cards ask again. The
  // server still decides what each person gets (readers never get polls).
  schedule: (worldId) => [{ key: ['schedule', worldId] }],
  // A world variable changed: text that depends on it reads differently now. The GM's variable
  // list and every open article, board card and list of entries ask again; what each person gets
  // is still decided by the server for them. The hint carries no name or value.
  variables: (worldId) => [
    { key: ['variables', worldId] },
    { key: ['entities', worldId] },
    { key: ['boards', worldId] },
  ],
  // The GM moved the world's "today" (M100): what waits for an in-world date may have opened or
  // closed for this person, anywhere in the world, so everything in this world is asked for
  // again. The hint carries no day; what each person may see is still decided by the server.
  today: (worldId) => [{ key: [], all: worldId }],
  // Sent only to the people a comment mentioned or answered, never to the rest of the world.
  notifications: (worldId) => [{ key: ['notifications', worldId] }],
  // A restore from history changed scenes (the GM side only hears this). Open scenes ask again,
  // and each editor decides what to do with the new text (see scene-remote.ts). The contents
  // tree is asked for by its exact key: the restore counter lives under the same prefix.
  manuscript: (worldId) => [
    { key: manuscriptKeys.tree(worldId), exact: true },
    { key: ['manuscript', worldId, 'scene'] },
    { key: ['appearances', worldId] },
    { key: ['timeline', worldId] },
  ],
};

export function refresh(qc: QueryClient, worldId: string, type: string) {
  for (const { key, exact, all } of KEYS[type]?.(worldId) ?? []) {
    if (all) {
      void qc.invalidateQueries({ predicate: (query) => query.queryKey[1] === all });
    } else {
      void qc.invalidateQueries({ queryKey: key, exact });
    }
  }
}

/**
 * Opens the world's stream while the layout is mounted. Mount it once per world, not in pages.
 * The hints are the same for every view (a GM previewing as a player is still the GM's own
 * connection), and what each page then fetches carries the preview header as usual.
 *
 * All the tabs a person has open on the world share one stream (see lib/live-stream.ts): one
 * tab holds the connection and tells the others, so no number of tabs can use up the browser's
 * six connections per site. Without the browser features that needs, each visible tab keeps its
 * own stream, and a tab nobody is looking at closes it and asks everything once when it returns.
 */
export function useWorldEvents(worldId: string | undefined) {
  const qc = useQueryClient();
  const { data: session } = useSession();
  const userId = session?.user.id;
  useEffect(() => {
    if (!worldId || !userId) return;
    const stop = startLiveStream({
      // The person is part of the key: someone else signing in on this browser must never hear
      // a stream that was opened for the last person.
      key: `${userId}:${worldId}`,
      url: `/api/worlds/${worldId}/events`,
      types: Object.keys(KEYS),
      onHint: (type) => refresh(qc, worldId, type),
      onConnected: setConnected,
    });
    return () => {
      stop();
      setConnected(false);
    };
  }, [worldId, userId, qc]);
}
