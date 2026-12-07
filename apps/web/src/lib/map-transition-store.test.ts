import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  chosenSpotOf,
  clearDeparture,
  peekDeparture,
  rememberChosenSpot,
  rememberRestView,
  restViewOf,
  setDeparture,
  type Departure,
} from './map-transition-store';

const departure = (over: Partial<Departure> = {}): Departure => ({
  fromId: 'world',
  fromParentId: null,
  toId: 'city',
  scope: '/w/aerth',
  at: Date.now(),
  clone: {} as HTMLElement,
  size: { width: 800, height: 600 },
  spot: null,
  ...over,
});

afterEach(() => {
  setDeparture(null);
  vi.useRealTimers();
});

describe('the hand-over between map screens', () => {
  it('is for the map it was meant for, in the same world, while fresh', () => {
    const d = departure();
    setDeparture(d);
    expect(peekDeparture('city', '/w/aerth', 4000)).toBe(d);
    // Still there for a remount (React runs effects twice in development).
    expect(peekDeparture('city', '/w/aerth', 4000)).toBe(d);
    expect(peekDeparture('port', '/w/aerth', 4000)).toBeNull();
    expect(peekDeparture('city', '/w/other', 4000)).toBeNull();
  });

  it('goes stale, and is let go once used or ignored', () => {
    vi.useFakeTimers();
    const d = departure({ at: Date.now() });
    setDeparture(d);
    vi.advanceTimersByTime(4001);
    expect(peekDeparture('city', '/w/aerth', 4000)).toBeNull();
    vi.advanceTimersByTime(2000);
    setDeparture(d);
    clearDeparture(d);
    expect(peekDeparture('city', '/w/aerth', 4000)).toBeNull();
  });

  it('does not clear a newer hand-over when an older one finishes', () => {
    const old = departure();
    const fresh = departure({ toId: 'port' });
    setDeparture(old);
    setDeparture(fresh);
    clearDeparture(old);
    expect(peekDeparture('port', '/w/aerth', 4000)).toBe(fresh);
  });

  it('remembers where a map was looking and which spot was used', () => {
    expect(restViewOf('world')).toBeNull();
    rememberRestView('world', { lat: -10, lng: 20, zoom: 1 });
    expect(restViewOf('world')).toEqual({ lat: -10, lng: 20, zoom: 1 });
    expect(chosenSpotOf('world', 'city')).toBeNull();
    rememberChosenSpot('world', 'city', 'pin-1');
    expect(chosenSpotOf('world', 'city')).toBe('pin-1');
  });
});
