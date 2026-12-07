import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';

/*
 * The world's live stream (server-sent events). The server sends only hints, `{ type }`, never
 * content; each one makes the matching lists ask the normal, audience-filtered endpoints again.
 * While the stream is connected the pages that used to poll drop to a slow safety net; when it
 * drops they go back to their usual speed until it is back.
 */

/** How often a polling list asks while the stream is connected, in case a hint was missed. */
export const SAFETY_NET_MS = 60_000;
/** When a stream the browser gave up on (refused, not just dropped) is tried again. */
const RETRY_MS = 30_000;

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

/** What to ask for again, by hint. The keys start with the world's id, as everywhere else. */
const KEYS: Record<string, (worldId: string) => readonly unknown[]> = {
  handouts: (worldId) => ['handouts', worldId],
  rolls: (worldId) => ['rolls', worldId],
  activity: (worldId) => ['activity', worldId],
  // Sent only to the people a comment mentioned or answered, never to the rest of the world.
  notifications: (worldId) => ['notifications', worldId],
};

function refresh(qc: QueryClient, worldId: string, type: string) {
  const key = KEYS[type]?.(worldId);
  if (key) void qc.invalidateQueries({ queryKey: key });
}

/**
 * Opens the world's stream while the layout is mounted. Mount it once per world, not in pages.
 * The hints are the same for every view (a GM previewing as a player is still the GM's own
 * connection), and what each page then fetches carries the preview header as usual.
 *
 * A tab nobody is looking at closes its stream and opens it again, asking everything once, when
 * it comes back. Over HTTP/1.1 a browser allows about six connections per site across all its
 * tabs, so streams from background tabs would otherwise leave later tabs unable to load at all.
 */
export function useWorldEvents(worldId: string | undefined) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!worldId || typeof EventSource === 'undefined') return;
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let wasDown = false;
    let stopped = false;

    const open = () => {
      if (stopped || document.hidden) return;
      source = new EventSource(`/api/worlds/${worldId}/events`, { withCredentials: true });
      source.onopen = () => {
        setConnected(true);
        // Anything announced while it was down was missed: ask again once, on the way back.
        if (wasDown) for (const type of Object.keys(KEYS)) refresh(qc, worldId, type);
        wasDown = false;
      };
      source.onmessage = (message: MessageEvent<string>) => {
        try {
          const { type } = JSON.parse(message.data) as { type?: unknown };
          if (typeof type === 'string') refresh(qc, worldId, type);
        } catch {
          // Not a hint we know; ignore it.
        }
      };
      source.onerror = () => {
        setConnected(false);
        wasDown = true;
        // The browser reconnects by itself after a drop. A refusal (signed out, too many tabs)
        // closes it for good, so try again later, slowly.
        if (source?.readyState === EventSource.CLOSED && !stopped) {
          source.close();
          source = null;
          retry = setTimeout(open, RETRY_MS);
        }
      };
    };
    const close = () => {
      if (retry) clearTimeout(retry);
      retry = null;
      source?.close();
      source = null;
    };
    const onVisibility = () => {
      if (document.hidden) {
        close();
        setConnected(false);
        wasDown = true;
      } else if (!source) {
        open();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    open();

    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', onVisibility);
      close();
      setConnected(false);
    };
  }, [worldId, qc]);
}
