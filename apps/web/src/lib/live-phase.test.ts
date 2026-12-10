import { describe, expect, it } from 'vitest';
import {
  canTypeLive,
  CONNECT_TIMEOUT_MS,
  DROP_TIMEOUT_MS,
  failureOf,
  keepsOnDevice,
  SYNC_TIMEOUT_MS,
  hereLabel,
  initialsOf,
  liveLabel,
  nextLive,
  peersFrom,
  startLive,
  type LiveEvent,
  type LiveState,
} from './live-phase';

const run = (events: [LiveEvent, number][], from: LiveState = startLive(0)) =>
  events.reduce((state, [event, at]) => nextLive(state, event, at), from);

describe('nextLive', () => {
  it('goes live when the text arrives', () => {
    expect(run([[{ type: 'synced' }, 300]])).toEqual({ phase: 'live', since: 300 });
  });

  it('gives up when the first connection takes too long', () => {
    expect(run([[{ type: 'tick' }, CONNECT_TIMEOUT_MS - 1]]).phase).toBe('connecting');
    expect(run([[{ type: 'tick' }, CONNECT_TIMEOUT_MS]]).phase).toBe('paused');
  });

  it('stays connecting through drops before the first sync, until the same deadline', () => {
    const state = run([
      [{ type: 'dropped' }, 1000],
      [{ type: 'tick' }, 2000],
    ]);
    expect(state).toEqual({ phase: 'connecting', since: 0 });
  });

  it('shows reconnecting after a drop, and is live again when it is back', () => {
    const dropped = run([
      [{ type: 'synced' }, 100],
      [{ type: 'dropped' }, 5000],
    ]);
    expect(dropped).toEqual({ phase: 'reconnecting', since: 5000 });
    expect(nextLive(dropped, { type: 'tick' }, 5000 + DROP_TIMEOUT_MS - 1).phase).toBe(
      'reconnecting',
    );
    expect(nextLive(dropped, { type: 'synced' }, 9000)).toEqual({ phase: 'live', since: 9000 });
  });

  it('gives up when a drop lasts too long', () => {
    const state = run([
      [{ type: 'synced' }, 100],
      [{ type: 'dropped' }, 5000],
      [{ type: 'tick' }, 5000 + DROP_TIMEOUT_MS],
    ]);
    expect(state.phase).toBe('paused');
  });

  it('does not count time while live', () => {
    const state = run([
      [{ type: 'synced' }, 100],
      [{ type: 'tick' }, 10 * 60_000],
    ]);
    expect(state.phase).toBe('live');
  });

  it('pauses at once when the server refuses or ends it, in any phase', () => {
    for (const before of [
      startLive(0),
      { phase: 'live', since: 1 } as LiveState,
      { phase: 'reconnecting', since: 1 } as LiveState,
    ]) {
      expect(nextLive(before, { type: 'refused' }, 50).phase).toBe('paused');
    }
  });

  it('stays paused for good', () => {
    const paused = run([[{ type: 'refused' }, 10]]);
    for (const event of ['synced', 'dropped', 'tick', 'refused'] as const) {
      expect(nextLive(paused, { type: event }, 99_999)).toBe(paused);
    }
  });
});

describe('no network is not the same as no live connection', () => {
  const live = { phase: 'live', since: 1 } as LiveState;
  const net = (reachable: boolean) => ({ type: 'network', reachable }) as const;

  it('goes offline, not to the old way of saving, when the network is gone', () => {
    expect(nextLive(live, net(false), 500)).toEqual({ phase: 'offline', since: 500 });
    expect(nextLive(startLive(0), net(false), 500).phase).toBe('offline');
    expect(nextLive({ phase: 'reconnecting', since: 1 }, net(false), 500).phase).toBe('offline');
  });

  it('starts as offline when the page opens with no network', () => {
    expect(startLive(7, false)).toEqual({ phase: 'offline', since: 7 });
    expect(startLive(7, true)).toEqual({ phase: 'connecting', since: 7 });
  });

  it('waits offline for as long as it takes', () => {
    const offline = nextLive(live, net(false), 500);
    expect(nextLive(offline, { type: 'tick' }, 500 + 24 * 3_600_000)).toBe(offline);
    expect(nextLive(offline, { type: 'dropped' }, 600)).toBe(offline);
    expect(nextLive(offline, net(false), 700)).toBe(offline);
  });

  it('catches up when the network is back, and is live when the text has synced', () => {
    const offline = nextLive(live, net(false), 500);
    const syncing = nextLive(offline, net(true), 9000);
    expect(syncing).toEqual({ phase: 'syncing', since: 9000 });
    expect(nextLive(syncing, { type: 'synced' }, 9100)).toEqual({ phase: 'live', since: 9100 });
  });

  it('gives up on a live connection that fails while the network works', () => {
    // The request to the server is answered (reachable), yet the socket never opens.
    const connecting = nextLive(startLive(0), net(true), 100);
    expect(connecting.phase).toBe('connecting');
    expect(nextLive(connecting, { type: 'tick' }, CONNECT_TIMEOUT_MS).phase).toBe('paused');
    const reconnecting = nextLive(live, { type: 'dropped' }, 5000);
    expect(nextLive(reconnecting, net(true), 6000).phase).toBe('reconnecting');
    expect(nextLive(reconnecting, { type: 'tick' }, 5000 + DROP_TIMEOUT_MS).phase).toBe('paused');
  });

  it('gives up when it cannot catch up although the network is back', () => {
    const syncing = nextLive({ phase: 'offline', since: 1 }, net(true), 1000);
    expect(nextLive(syncing, { type: 'tick' }, 1000 + SYNC_TIMEOUT_MS - 1).phase).toBe('syncing');
    expect(nextLive(syncing, { type: 'tick' }, 1000 + SYNC_TIMEOUT_MS).phase).toBe('paused');
  });

  it('goes offline again when the network drops while catching up', () => {
    const syncing = { phase: 'syncing', since: 1 } as LiveState;
    expect(nextLive(syncing, net(false), 50).phase).toBe('offline');
    expect(nextLive(syncing, { type: 'dropped' }, 50).phase).toBe('reconnecting');
  });

  it('still pauses at once when refused, offline or not', () => {
    expect(nextLive({ phase: 'offline', since: 1 }, { type: 'refused' }, 5).phase).toBe('paused');
    expect(nextLive({ phase: 'syncing', since: 1 }, { type: 'refused' }, 5).phase).toBe('paused');
  });

  it('keeps the text on the device in exactly the offline phases', () => {
    expect(keepsOnDevice('offline')).toBe(true);
    expect(keepsOnDevice('syncing')).toBe(true);
    for (const phase of ['connecting', 'live', 'reconnecting', 'paused', 'off'] as const) {
      expect(keepsOnDevice(phase)).toBe(false);
    }
  });

  it('tells what a refusal means', () => {
    expect(failureOf('stale-generation')).toBe('stale');
    expect(failureOf('permission-denied')).toBe('refused');
    expect(failureOf('something else')).toBeNull();
    expect(failureOf(undefined)).toBeNull();
  });
});

describe('labels', () => {
  it('says what is going on in plain words', () => {
    expect(liveLabel('connecting')).toBe('Connecting…');
    expect(liveLabel('live')).toBe('Live');
    expect(liveLabel('reconnecting')).toBe('Reconnecting…');
    expect(liveLabel('paused')).toBe('Live editing paused, reload to rejoin');
    expect(liveLabel('offline')).toBe('Offline: saved on this device');
    expect(liveLabel('offline', false)).toBe('Offline: not saved on this device yet');
    expect(liveLabel('syncing')).toBe('Syncing…');
  });

  it('lets people type once the text is there, and through a short drop', () => {
    expect(canTypeLive('connecting')).toBe(false);
    expect(canTypeLive('live')).toBe(true);
    expect(canTypeLive('reconnecting')).toBe(true);
    expect(canTypeLive('paused')).toBe(false);
    // Offline, only text that is on the device can be typed into.
    expect(canTypeLive('offline')).toBe(true);
    expect(canTypeLive('syncing')).toBe(true);
    expect(canTypeLive('offline', false)).toBe(false);
    expect(canTypeLive('syncing', false)).toBe(false);
  });
});

describe('peersFrom', () => {
  const state = (id: string, name: string, color = '#111111') => ({ user: { id, name, color } });

  it('lists the others once each, by name, and leaves out the viewer', () => {
    const peers = peersFrom(
      [state('a', 'Zed'), state('me', 'Me'), state('b', 'Amy'), state('a', 'Zed'), {}],
      'me',
    );
    expect(peers.map((p) => p.name)).toEqual(['Amy', 'Zed']);
  });

  it('ignores states that are not a person', () => {
    expect(
      peersFrom([{ user: { id: 5, name: 'x' } }, { user: { id: 'a' } }, { user: undefined }], null),
    ).toEqual([]);
  });

  it('gives a colour even when none was sent', () => {
    expect(peersFrom([{ user: { id: 'a', name: 'A' } }], null)[0]!.color).toMatch(/^#/);
  });
});

describe('hereLabel and initialsOf', () => {
  const person = (name: string) => ({ id: name, name, color: '#000' });
  it('says who is here', () => {
    expect(hereLabel([])).toBe('Just you');
    expect(hereLabel([person('Mira')])).toBe('You and Mira');
    expect(hereLabel([person('Mira'), person('Jo')])).toBe('You, Mira and Jo');
    expect(hereLabel([person('Mira'), person('Jo'), person('Al')])).toBe('You, Mira and 2 others');
  });

  it('makes initials', () => {
    expect(initialsOf('Mira Vey')).toBe('MV');
    expect(initialsOf('mira')).toBe('MI');
    expect(initialsOf('  ')).toBe('?');
    expect(initialsOf('Ana Maria de la Cruz')).toBe('AC');
  });
});
