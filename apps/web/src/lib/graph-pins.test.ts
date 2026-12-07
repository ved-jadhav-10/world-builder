import { describe, expect, it } from 'vitest';
import {
  MAX_PINS,
  clampPoint,
  loadPins,
  nudgeStep,
  parsePins,
  pinsKey,
  savePins,
  withPin,
  withoutPin,
} from './graph-pins';

const fakeStore = () => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
};

describe('graph pins', () => {
  it('keeps a separate set per world and per focus', () => {
    expect(pinsKey('w1', null)).not.toBe(pinsKey('w2', null));
    expect(pinsKey('w1', null)).not.toBe(pinsKey('w1', 'e1'));
    expect(pinsKey('w1', 'e1')).not.toBe(pinsKey('w1', 'e2'));
  });

  it('saves and loads positions, and forgets the key when none are left', () => {
    const store = fakeStore();
    const key = pinsKey('w', null);
    savePins(key, { a: { x: 10, y: 20 } }, store);
    expect(loadPins(key, store)).toEqual({ a: { x: 10, y: 20 } });
    savePins(key, {}, store);
    expect(store.data.has(key)).toBe(false);
    expect(loadPins(key, store)).toEqual({});
  });

  it('ignores bad saved data rather than throwing', () => {
    expect(parsePins(null)).toEqual({});
    expect(parsePins('not json')).toEqual({});
    expect(parsePins('[1,2]')).toEqual({});
    expect(parsePins('7')).toEqual({});
    expect(
      parsePins(
        JSON.stringify({
          good: { x: 1, y: 2 },
          bad1: { x: 'a', y: 2 },
          bad2: null,
          bad3: { x: 1 },
          bad4: 'x',
        }),
      ),
    ).toEqual({ good: { x: 1, y: 2 } });
  });

  it('survives storage that throws', () => {
    const broken = {
      getItem: () => {
        throw new Error('no');
      },
      setItem: () => {
        throw new Error('no');
      },
      removeItem: () => {
        throw new Error('no');
      },
    };
    expect(loadPins('k', broken)).toEqual({});
    expect(() => savePins('k', { a: { x: 1, y: 1 } }, broken)).not.toThrow();
    expect(loadPins('k', null)).toEqual({});
  });

  it('adds, moves and removes pins without changing the original', () => {
    const start = { a: { x: 1, y: 1 } };
    const moved = withPin(start, 'a', { x: 5, y: 6 });
    expect(start.a).toEqual({ x: 1, y: 1 });
    expect(moved).toEqual({ a: { x: 5, y: 6 } });
    expect(withoutPin({ ...moved, b: { x: 0, y: 0 } }, 'a')).toEqual({ b: { x: 0, y: 0 } });
  });

  it('never keeps more than the limit, dropping the oldest', () => {
    let pins = {};
    for (let i = 0; i < MAX_PINS + 5; i++) pins = withPin(pins, `n${i}`, { x: i, y: i });
    expect(Object.keys(pins)).toHaveLength(MAX_PINS);
    expect(pins).not.toHaveProperty('n0');
    expect(pins).toHaveProperty(`n${MAX_PINS + 4}`);
  });

  it('keeps a dragged position finite and in bounds, and nudges further with Shift', () => {
    const far = clampPoint({ x: 1e9, y: -1e9 });
    expect(Number.isFinite(far.x) && Number.isFinite(far.y)).toBe(true);
    expect(far.x).toBeLessThan(1e6);
    expect(far.y).toBeGreaterThan(-1e6);
    expect(clampPoint({ x: 10, y: 20 })).toEqual({ x: 10, y: 20 });
    expect(nudgeStep(true)).toBeGreaterThan(nudgeStep(false));
  });
});
