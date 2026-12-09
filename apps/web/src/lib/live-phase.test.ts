import { describe, expect, it } from 'vitest';
import {
  canTypeLive,
  CONNECT_TIMEOUT_MS,
  DROP_TIMEOUT_MS,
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

describe('labels', () => {
  it('says what is going on in plain words', () => {
    expect(liveLabel('connecting')).toBe('Connecting…');
    expect(liveLabel('live')).toBe('Live');
    expect(liveLabel('reconnecting')).toBe('Reconnecting…');
    expect(liveLabel('paused')).toBe('Live editing paused, reload to rejoin');
  });

  it('lets people type once the text is there, and through a short drop', () => {
    expect(canTypeLive('connecting')).toBe(false);
    expect(canTypeLive('live')).toBe(true);
    expect(canTypeLive('reconnecting')).toBe(true);
    expect(canTypeLive('paused')).toBe(false);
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
