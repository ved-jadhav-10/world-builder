/*
 * One live stream for a world, shared by every tab of the browser that has it open.
 *
 * Over HTTP/1.1 a browser allows about six connections per site across all its tabs, and a
 * server-sent event stream holds one for as long as it is open. So the tabs elect one leader per
 * person and world, with a Web Lock: the tab that holds the lock opens the stream and passes each
 * hint on over a BroadcastChannel, and the others only listen. When the leader goes (the tab
 * closes, or it is hidden and a visible tab wants the job) the next tab in the lock's queue takes
 * over, and asks everything once, because hints sent in between were missed.
 *
 * - A hint is only `{ type }`, the same for every view, so passing it on shows nobody anything.
 *   The lock and channel names include the person, so a second person signing in on the same
 *   browser never hears the first one's stream.
 * - "Connected" is shared too, so a tab that is only listening knows whether to poll slowly.
 * - A visible tab is preferred as leader: a hidden tab does not queue for the lock, and a hidden
 *   leader gives it up as soon as a visible tab is waiting. If every tab is hidden the leader
 *   keeps the stream, which is still only one connection.
 * - Without BroadcastChannel or Web Locks each tab keeps its own stream, open only while it is
 *   visible, as before.
 *
 * Everything the browser provides comes in through `LiveEnv`, so the rules can be tested.
 */

/** How long before a stream the browser gave up on (refused, not just dropped) is tried again. */
export const RETRY_MS = 30_000;

export interface SourceLike {
  onopen: ((event?: unknown) => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onerror: ((event?: unknown) => void) | null;
  /** 2 once the browser has given up on it (EventSource.CLOSED). */
  readyState: number;
  close(): void;
}

export interface ChannelLike {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  close(): void;
}

export interface LockManagerLike {
  request(
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
    callback: (lock: object | null) => Promise<unknown> | unknown,
  ): Promise<unknown>;
  query?(): Promise<{ pending?: { name?: string }[] }>;
}

export interface LiveEnv {
  openSource(url: string): SourceLike;
  /** The browser's EventSource.CLOSED. */
  closedState: number;
  openChannel?(name: string): ChannelLike;
  locks?: LockManagerLike;
  isHidden(): boolean;
  /** Calls back when the tab is hidden or shown again; returns the way to stop listening. */
  onVisibility(callback: () => void): () => void;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface LiveStreamOptions {
  /** Who and which world, so streams of different people or worlds are never mixed. */
  key: string;
  url: string;
  /** Every kind of hint, asked for again after a gap. */
  types: readonly string[];
  onHint(type: string): void;
  onConnected(connected: boolean): void;
  env?: LiveEnv;
}

type Message =
  | { kind: 'hint'; type: string }
  | { kind: 'state'; connected: boolean }
  /** The leader's stream is back after a gap: everything should be asked for again. */
  | { kind: 'resync' }
  /** A new tab asking the leader for the current state. */
  | { kind: 'hello' }
  /** A visible tab asking a hidden leader to hand over. */
  | { kind: 'want' };

/** The browser's own pieces, or nothing for each one it lacks. */
export function browserEnv(): LiveEnv | null {
  if (typeof EventSource === 'undefined') return null;
  return {
    openSource: (url) => new EventSource(url, { withCredentials: true }) as unknown as SourceLike,
    closedState: EventSource.CLOSED,
    openChannel:
      typeof BroadcastChannel === 'undefined'
        ? undefined
        : (name) => new BroadcastChannel(name) as unknown as ChannelLike,
    locks:
      typeof navigator !== 'undefined' && navigator.locks
        ? (navigator.locks as unknown as LockManagerLike)
        : undefined,
    isHidden: () => document.hidden,
    onVisibility: (callback) => {
      document.addEventListener('visibilitychange', callback);
      return () => document.removeEventListener('visibilitychange', callback);
    },
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
}

const isMessage = (value: unknown): value is Message =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { kind?: unknown }).kind === 'string';

/** Starts the stream for this tab. Returns the function that stops it. */
export function startLiveStream(options: LiveStreamOptions): () => void {
  const env = options.env ?? browserEnv();
  if (!env) return () => {};
  const { onHint, onConnected, types } = options;
  const shared = Boolean(env.openChannel && env.locks);
  const channel = shared ? env.openChannel!(`atlas-live:${options.key}`) : null;
  const send = (message: Message) => channel?.postMessage(message);

  let stopped = false;
  /** What this tab shows as "connected": its own stream when leading, the leader's otherwise. */
  let connected = false;
  const setConnected = (next: boolean) => {
    if (connected === next) return;
    connected = next;
    onConnected(next);
  };
  const resyncHere = () => types.forEach((type) => onHint(type));

  // ---- The connection itself (used by the leader, or by every tab when not shared) ------------

  let source: SourceLike | null = null;
  let retry: unknown = null;
  /** The stream was down or is new since hints last arrived: ask again once it is up. */
  let resyncOnOpen = false;

  const openSource = () => {
    if (stopped || source) return;
    const current = env.openSource(options.url);
    source = current;
    current.onopen = () => {
      setConnected(true);
      if (shared) send({ kind: 'state', connected: true });
      if (resyncOnOpen) {
        resyncOnOpen = false;
        if (shared) send({ kind: 'resync' });
        resyncHere();
      }
    };
    current.onmessage = (message) => {
      try {
        const { type } = JSON.parse(message.data) as { type?: unknown };
        if (typeof type !== 'string') return;
        onHint(type);
        if (shared) send({ kind: 'hint', type });
      } catch {
        // Not a hint we know; ignore it.
      }
    };
    current.onerror = () => {
      setConnected(false);
      if (shared) send({ kind: 'state', connected: false });
      resyncOnOpen = true;
      // The browser reconnects by itself after a drop. A refusal (signed out, too many tabs)
      // closes it for good, so try again later, slowly.
      if (current.readyState === env.closedState && !stopped) {
        current.close();
        if (source === current) source = null;
        retry = env.setTimeout(openSource, RETRY_MS);
      }
    };
  };

  const closeSource = () => {
    if (retry !== null) env.clearTimeout(retry);
    retry = null;
    source?.close();
    source = null;
  };

  // ---- Not shared: each tab has its own stream while it is visible ------------------------------

  if (!shared) {
    const onVisibility = () => {
      if (env.isHidden()) {
        closeSource();
        setConnected(false);
        resyncOnOpen = true;
      } else if (!source) {
        openSource();
      }
    };
    const stopWatching = env.onVisibility(onVisibility);
    if (!env.isHidden()) openSource();
    return () => {
      stopped = true;
      stopWatching();
      closeSource();
      setConnected(false);
    };
  }

  // ---- Shared: one leader per person and world ------------------------------------------------

  const lockName = `atlas-live:${options.key}`;
  const locks = env.locks!;
  let state: 'idle' | 'waiting' | 'leading' = 'idle';
  let abort: AbortController | null = null;
  let releaseLock: (() => void) | null = null;

  const stopLeading = () => {
    if (state !== 'leading') return;
    closeSource();
    setConnected(false);
    send({ kind: 'state', connected: false });
    releaseLock?.();
    releaseLock = null;
  };

  const lead = (release: () => void, firstInLine: boolean) => {
    state = 'leading';
    releaseLock = release;
    // A tab that waited for the job missed what came before it, and so did the others; a first
    // tab that took the lock the moment it loaded has just fetched everything anyway.
    resyncOnOpen = !firstInLine;
    // Whatever the old leader said about the stream no longer holds.
    setConnected(false);
    send({ kind: 'state', connected: false });
    openSource();
  };

  const requestLock = () => {
    if (stopped || state !== 'idle') return;
    state = 'waiting';
    const controller = new AbortController();
    abort = controller;
    const hold = (firstInLine: boolean) =>
      new Promise<void>((release) => {
        if (stopped || controller.signal.aborted) return release();
        lead(release, firstInLine);
      });
    const finished = () => {
      state = 'idle';
      abort = null;
      releaseLock = null;
      if (!stopped && !env.isHidden()) requestLock();
    };
    // First try the lock without waiting, to know whether anyone else is leading already.
    locks
      .request(lockName, { ifAvailable: true }, async (lock) => {
        if (lock) await hold(true);
        return Boolean(lock);
      })
      .then(async (had) => {
        if (had || stopped || controller.signal.aborted) return;
        // Someone else leads. Ask the leader to hand over if it is hidden, and wait in line.
        send({ kind: 'want' });
        await locks.request(lockName, { signal: controller.signal }, () => hold(false));
      })
      .catch(() => {
        // Aborted because the tab was hidden or stopped; nothing to do.
      })
      .finally(finished);
  };

  const onVisibility = async () => {
    if (stopped) return;
    if (!env.isHidden()) {
      if (state === 'idle') requestLock();
      return;
    }
    if (state === 'waiting') {
      // A hidden tab does not queue for the job; it asks again when it is shown.
      abort?.abort();
    } else if (state === 'leading') {
      // Keep the stream unless a visible tab is waiting for it.
      const waiting = await locks.query?.().then(
        (snapshot) => (snapshot.pending ?? []).some((held) => held.name === lockName),
        () => false,
      );
      if (waiting && env.isHidden()) stopLeading();
    }
  };
  const stopWatching = env.onVisibility(() => void onVisibility());

  channel!.onmessage = ({ data }) => {
    if (!isMessage(data) || stopped) return;
    switch (data.kind) {
      case 'hint':
        if (state !== 'leading') onHint(data.type);
        break;
      case 'state':
        if (state !== 'leading') setConnected(data.connected);
        break;
      case 'resync':
        if (state !== 'leading') resyncHere();
        break;
      case 'hello':
        if (state === 'leading') send({ kind: 'state', connected });
        break;
      case 'want':
        if (state === 'leading' && env.isHidden()) stopLeading();
        break;
    }
  };

  send({ kind: 'hello' });
  // Hidden tabs do not queue for the job; they start when shown. A world open in no visible
  // tab at all simply has no stream, and the pages poll at their usual speed.
  if (!env.isHidden()) requestLock();

  return () => {
    stopped = true;
    stopWatching();
    abort?.abort();
    stopLeading();
    channel!.onmessage = null;
    channel!.close();
    closeSource();
    setConnected(false);
  };
}
