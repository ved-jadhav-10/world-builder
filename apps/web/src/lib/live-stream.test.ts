import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RETRY_MS,
  startLiveStream,
  type ChannelLike,
  type LiveEnv,
  type LockManagerLike,
  type SourceLike,
} from './live-stream';

const TYPES = ['handouts', 'rolls', 'activity'];
const CLOSED = 2;

class FakeSource implements SourceLike {
  onopen: SourceLike['onopen'] = null;
  onmessage: SourceLike['onmessage'] = null;
  onerror: SourceLike['onerror'] = null;
  readyState = 0;
  closed = false;
  constructor(readonly url: string) {}
  close() {
    this.closed = true;
    this.readyState = CLOSED;
  }
  connect() {
    this.readyState = 1;
    this.onopen?.();
  }
  send(type: string) {
    this.onmessage?.({ data: JSON.stringify({ type }) });
  }
  /** The browser dropped it and will reconnect by itself. */
  drop() {
    this.readyState = 0;
    this.onerror?.();
  }
  /** The browser gave up on it for good. */
  refuse() {
    this.readyState = CLOSED;
    this.onerror?.();
  }
}

/** The browser as seen by every tab at once: one set of locks, one set of channels. */
function makeBrowser() {
  const sources: FakeSource[] = [];
  const channels = new Map<string, Set<FakeChannel>>();
  class FakeChannel implements ChannelLike {
    onmessage: ChannelLike['onmessage'] = null;
    closed = false;
    constructor(readonly name: string) {
      let set = channels.get(name);
      if (!set) channels.set(name, (set = new Set()));
      set.add(this);
    }
    postMessage(message: unknown) {
      for (const other of channels.get(this.name) ?? []) {
        if (other === this || other.closed) continue;
        queueMicrotask(() => !other.closed && other.onmessage?.({ data: message }));
      }
    }
    close() {
      this.closed = true;
      channels.get(this.name)?.delete(this);
    }
  }

  // Web Locks, enough of them: exclusive, first come first served, ifAvailable, abort, query.
  const held = new Set<string>();
  const queue: { name: string; grant: () => void; reject: (error: Error) => void }[] = [];
  const grantNext = (name: string) => {
    const index = queue.findIndex((entry) => entry.name === name);
    if (index >= 0 && !held.has(name)) queue.splice(index, 1)[0]!.grant();
  };
  const locks: LockManagerLike = {
    async request(name, options, callback) {
      if (options.signal?.aborted)
        throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      if (options.ifAvailable && held.has(name)) return callback(null);
      const run = async () => {
        held.add(name);
        try {
          return await callback({});
        } finally {
          held.delete(name);
          queueMicrotask(() => grantNext(name));
        }
      };
      if (!held.has(name)) return run();
      return new Promise((resolve, reject) => {
        const entry = { name, grant: () => void run().then(resolve, reject), reject };
        queue.push(entry);
        options.signal?.addEventListener('abort', () => {
          const at = queue.indexOf(entry);
          if (at >= 0) {
            queue.splice(at, 1);
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          }
        });
      });
    },
    async query() {
      return { pending: queue.map((entry) => ({ name: entry.name })) };
    },
  };

  /** One tab: its own visibility and its own record of what it was told. */
  function tab(key: string, options: { hidden?: boolean; shared?: boolean } = {}) {
    let hidden = options.hidden ?? false;
    const watchers = new Set<() => void>();
    const hints: string[] = [];
    const connected: boolean[] = [];
    const env: LiveEnv = {
      openSource: (url) => {
        const source = new FakeSource(url);
        sources.push(source);
        (tabSources as FakeSource[]).push(source);
        return source;
      },
      closedState: CLOSED,
      ...(options.shared === false
        ? {}
        : { openChannel: (name: string) => new FakeChannel(name), locks }),
      isHidden: () => hidden,
      onVisibility: (callback) => {
        watchers.add(callback);
        return () => void watchers.delete(callback);
      },
      setTimeout: (callback, ms) => setTimeout(callback, ms),
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    };
    const tabSources: FakeSource[] = [];
    const stop = startLiveStream({
      key,
      url: `/api/worlds/${key}/events`,
      types: TYPES,
      onHint: (type) => hints.push(type),
      onConnected: (value) => connected.push(value),
      env,
    });
    return {
      hints,
      connected,
      /** Streams this tab has opened, newest last. */
      sources: tabSources,
      /** Whether this tab is showing "connected" now. */
      isConnected: () => connected.at(-1) === true,
      get live() {
        return tabSources.filter((source) => !source.closed);
      },
      stop,
      setHidden(next: boolean) {
        hidden = next;
        watchers.forEach((callback) => callback());
      },
    };
  }
  return { tab, sources, held };
}

/** Lets promise chains, microtask messages and zero-delay timers finish. */
async function settle() {
  for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('one stream for every tab', () => {
  it('opens a single stream however many tabs there are, and passes hints to all of them', async () => {
    const browser = makeBrowser();
    const a = browser.tab('me:w1');
    const b = browser.tab('me:w1');
    const c = browser.tab('me:w1');
    await settle();
    expect(browser.sources).toHaveLength(1);
    expect(a.live).toHaveLength(1);
    expect(b.live).toHaveLength(0);

    a.live[0]!.connect();
    a.live[0]!.send('handouts');
    await settle();
    for (const tab of [a, b, c]) expect(tab.hints.filter((h) => h === 'handouts')).toHaveLength(1);
    expect(browser.sources[0]!.url).toBe('/api/worlds/me:w1/events');
  });

  it('shares whether the stream is connected, so listeners know how fast to poll', async () => {
    const browser = makeBrowser();
    const a = browser.tab('me:w1');
    const b = browser.tab('me:w1');
    await settle();
    expect(a.isConnected()).toBe(false);
    expect(b.isConnected()).toBe(false);
    a.live[0]!.connect();
    await settle();
    expect(a.isConnected()).toBe(true);
    expect(b.isConnected()).toBe(true);
    a.live[0]!.drop();
    await settle();
    expect(b.isConnected()).toBe(false);
  });

  it('tells a tab that opens later what the state is', async () => {
    const browser = makeBrowser();
    const a = browser.tab('me:w1');
    await settle();
    a.live[0]!.connect();
    const late = browser.tab('me:w1');
    await settle();
    expect(late.isConnected()).toBe(true);
    expect(browser.sources).toHaveLength(1);
  });

  it('asks nothing again for a first tab that just loaded', async () => {
    const browser = makeBrowser();
    const a = browser.tab('me:w1');
    await settle();
    a.live[0]!.connect();
    await settle();
    expect(a.hints).toEqual([]);
  });

  it('keeps streams of different people and worlds apart', async () => {
    const browser = makeBrowser();
    const mine = browser.tab('me:w1');
    const other = browser.tab('you:w1');
    const elsewhere = browser.tab('me:w2');
    await settle();
    expect(browser.sources).toHaveLength(3);
    mine.live[0]!.connect();
    mine.live[0]!.send('rolls');
    await settle();
    expect(mine.hints).toEqual(['rolls']);
    expect(other.hints).toEqual([]);
    expect(elsewhere.hints).toEqual([]);
  });
});

describe('when the leader goes', () => {
  it('lets the next tab take over, and every tab asks everything again', async () => {
    const browser = makeBrowser();
    const a = browser.tab('me:w1');
    const b = browser.tab('me:w1');
    const c = browser.tab('me:w1');
    await settle();
    a.live[0]!.connect();
    await settle();

    a.stop();
    await settle();
    expect(a.live).toHaveLength(0);
    expect(browser.sources).toHaveLength(2);
    expect(b.live).toHaveLength(1);
    expect(b.isConnected()).toBe(false);
    expect(c.isConnected()).toBe(false);

    b.live[0]!.connect();
    await settle();
    expect(b.isConnected()).toBe(true);
    expect(c.isConnected()).toBe(true);
    // Anything said while nobody listened was missed: both the new leader and the other tab ask.
    expect(b.hints).toEqual(TYPES);
    expect(c.hints).toEqual(TYPES);

    // And hints now come from the new leader.
    b.live[0]!.send('activity');
    await settle();
    expect(c.hints.at(-1)).toBe('activity');
  });

  it('frees the lock when the last tab stops', async () => {
    const browser = makeBrowser();
    const a = browser.tab('me:w1');
    await settle();
    expect(browser.held.size).toBe(1);
    a.stop();
    await settle();
    expect(browser.held.size).toBe(0);
    expect(a.sources[0]!.closed).toBe(true);
  });

  it('asks again after the stream drops and comes back, in every tab', async () => {
    const browser = makeBrowser();
    const a = browser.tab('me:w1');
    const b = browser.tab('me:w1');
    await settle();
    const stream = a.live[0]!;
    stream.connect();
    await settle();
    stream.drop();
    await settle();
    stream.connect();
    await settle();
    expect(a.hints).toEqual(TYPES);
    expect(b.hints).toEqual(TYPES);
  });

  it('tries a refused stream again later, and asks everything when it is up', async () => {
    const browser = makeBrowser();
    const a = browser.tab('me:w1');
    const b = browser.tab('me:w1');
    await settle();
    a.live[0]!.connect();
    a.live[0]!.refuse();
    await settle();
    expect(browser.sources).toHaveLength(1);
    expect(b.isConnected()).toBe(false);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(browser.sources).toHaveLength(2);
    browser.sources[1]!.connect();
    await settle();
    expect(a.hints).toEqual(TYPES);
    expect(b.isConnected()).toBe(true);
  });
});

describe('preferring a visible tab', () => {
  it('lets a hidden leader hand over to a visible tab that is waiting', async () => {
    const browser = makeBrowser();
    const a = browser.tab('me:w1');
    const b = browser.tab('me:w1');
    await settle();
    a.live[0]!.connect();
    await settle();

    a.setHidden(true);
    await settle();
    expect(a.live).toHaveLength(0);
    expect(b.live).toHaveLength(1);
  });

  it('keeps the stream in a hidden leader when no visible tab is waiting', async () => {
    const browser = makeBrowser();
    const a = browser.tab('me:w1');
    const b = browser.tab('me:w1', { hidden: true });
    await settle();
    a.live[0]!.connect();
    a.setHidden(true);
    await settle();
    expect(a.live).toHaveLength(1);
    expect(b.live).toHaveLength(0);
    // The hidden tab still passes hints on.
    a.live[0]!.send('rolls');
    await settle();
    expect(b.hints).toContain('rolls');
  });

  it('hands over when a tab is shown while the leader is hidden', async () => {
    const browser = makeBrowser();
    const a = browser.tab('me:w1');
    const b = browser.tab('me:w1', { hidden: true });
    await settle();
    a.live[0]!.connect();
    a.setHidden(true);
    await settle();
    expect(a.live).toHaveLength(1);

    b.setHidden(false);
    await settle();
    expect(a.live).toHaveLength(0);
    expect(b.live).toHaveLength(1);
  });

  it('does not take the stream from a visible leader', async () => {
    const browser = makeBrowser();
    const a = browser.tab('me:w1');
    const b = browser.tab('me:w1', { hidden: true });
    await settle();
    b.setHidden(false);
    await settle();
    expect(a.live).toHaveLength(1);
    expect(b.live).toHaveLength(0);
  });

  it('does not queue for the job while hidden, and starts when shown', async () => {
    const browser = makeBrowser();
    const a = browser.tab('me:w1', { hidden: true });
    await settle();
    expect(browser.sources).toHaveLength(0);
    a.setHidden(false);
    await settle();
    expect(a.live).toHaveLength(1);
  });

  it('leaves the line when hidden, so a hidden tab never takes over', async () => {
    const browser = makeBrowser();
    const a = browser.tab('me:w1');
    const b = browser.tab('me:w1');
    await settle();
    b.setHidden(true);
    await settle();
    a.stop();
    await settle();
    expect(b.live).toHaveLength(0);
    // Shown again, it takes the job.
    b.setHidden(false);
    await settle();
    expect(b.live).toHaveLength(1);
  });
});

describe('without BroadcastChannel or Web Locks', () => {
  it('gives each visible tab its own stream, closed while hidden and reopened with a refresh', async () => {
    const browser = makeBrowser();
    const a = browser.tab('me:w1', { shared: false });
    const b = browser.tab('me:w1', { shared: false });
    await settle();
    expect(browser.sources).toHaveLength(2);
    a.live[0]!.connect();
    a.live[0]!.send('rolls');
    expect(a.hints).toEqual(['rolls']);
    expect(b.hints).toEqual([]);

    a.setHidden(true);
    expect(a.live).toHaveLength(0);
    expect(a.isConnected()).toBe(false);
    a.setHidden(false);
    expect(a.live).toHaveLength(1);
    a.live[0]!.connect();
    expect(a.hints).toEqual(['rolls', ...TYPES]);
    a.stop();
    b.stop();
  });

  it('opens nothing for a tab that starts hidden, until it is shown', async () => {
    const browser = makeBrowser();
    const a = browser.tab('me:w1', { shared: false, hidden: true });
    expect(browser.sources).toHaveLength(0);
    a.setHidden(false);
    expect(a.live).toHaveLength(1);
  });
});
