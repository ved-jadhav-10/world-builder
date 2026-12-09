import { describe, expect, it } from 'vitest';
import {
  dropPositions,
  nearestFreeSpot,
  placeOnFreeSpace,
  readDraggedEntries,
  type PlacedBox,
} from './board-drop';

describe('dropPositions', () => {
  const card = { w: 280, h: 116 };

  it('centres one card on the drop point', () => {
    expect(dropPositions(1, { x: 500, y: 300 }, card)).toEqual([{ x: 360, y: 242 }]);
  });

  it('lays several out as a block centred on the point, in rows of up to four', () => {
    const four = dropPositions(4, { x: 0, y: 0 }, { ...card, gap: 20 });
    // 2 x 2: 580 wide and 252 tall, centred on the origin.
    expect(four).toEqual([
      { x: -290, y: -126 },
      { x: 10, y: -126 },
      { x: -290, y: 10 },
      { x: 10, y: 10 },
    ]);
    const ten = dropPositions(10, { x: 0, y: 0 }, card);
    expect(new Set(ten.map((p) => p.x)).size).toBe(4);
    expect(new Set(ten.map((p) => p.y)).size).toBe(3);
  });

  it('never overlaps two cards, and returns nothing for none', () => {
    const spots = dropPositions(9, { x: 100, y: 100 }, card);
    for (const [i, a] of spots.entries()) {
      for (const b of spots.slice(i + 1)) {
        const apart = Math.abs(a.x - b.x) >= card.w || Math.abs(a.y - b.y) >= card.h;
        expect(apart).toBe(true);
      }
    }
    expect(dropPositions(0, { x: 0, y: 0 }, card)).toEqual([]);
  });
});

describe('readDraggedEntries', () => {
  it('reads what the list wrote, dropping repeats and anything malformed', () => {
    const raw = JSON.stringify([
      { id: 'a', name: 'Orlo', typeId: 't', summary: 'A captain', visibility: 'player' },
      { id: 'a', name: 'Again', typeId: 't' },
      { id: 'b', name: 'Eel', typeId: 't', visibility: 'secret' },
      { id: 3, name: 'Bad', typeId: 't' },
      null,
      'text',
    ]);
    expect(readDraggedEntries(raw)).toEqual([
      { id: 'a', name: 'Orlo', typeId: 't', summary: 'A captain', visibility: 'player' },
      { id: 'b', name: 'Eel', typeId: 't' },
    ]);
  });

  it('ignores drops that are not entries', () => {
    expect(readDraggedEntries('')).toEqual([]);
    expect(readDraggedEntries('https://example.com')).toEqual([]);
    expect(readDraggedEntries('{"id":"a"}')).toEqual([]);
  });

  it('takes no more than the limit', () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ id: `e${i}`, name: 'n', typeId: 't' }));
    expect(readDraggedEntries(JSON.stringify(many))).toHaveLength(50);
  });
});

const clear = (a: PlacedBox, b: PlacedBox) =>
  a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;

describe('nearestFreeSpot', () => {
  const size = { w: 280, h: 116 };

  it('keeps the wanted place when it is free', () => {
    expect(nearestFreeSpot({ x: 10, y: 20 }, size, [])).toEqual({ x: 10, y: 20 });
    expect(nearestFreeSpot({ x: 0, y: 0 }, size, [{ x: 1000, y: 1000, ...size }])).toEqual({
      x: 0,
      y: 0,
    });
  });

  it('moves off a card that is already there, with a gap', () => {
    const taken = [{ x: 0, y: 0, ...size }];
    const spot = nearestFreeSpot({ x: 0, y: 0 }, size, taken);
    expect(clear({ ...spot, ...size }, taken[0]!)).toBe(true);
    // Not a whole screen away: one card over.
    expect(Math.abs(spot.x) + Math.abs(spot.y)).toBeLessThanOrEqual(400);
  });

  it('goes to the right of everything when the neighbourhood is full', () => {
    const taken: PlacedBox[] = [];
    for (let i = -8; i <= 8; i++)
      for (let j = -8; j <= 8; j++) {
        taken.push({ x: i * 304, y: j * 140, ...size });
      }
    const spot = nearestFreeSpot({ x: 0, y: 0 }, size, taken);
    expect(taken.every((box) => clear({ ...spot, ...size }, box))).toBe(true);
    expect(spot.x).toBeGreaterThan(8 * 304);
  });
});

describe('placeOnFreeSpace', () => {
  const size = { w: 280, h: 116 };

  it('places several new cards clear of the old ones and of each other', () => {
    const taken: PlacedBox[] = [
      { x: -300, y: -100, ...size },
      { x: 0, y: 0, ...size },
      { x: 300, y: 100, ...size },
    ];
    const wanted = dropPositions(6, { x: 100, y: 50 }, size);
    const spots = placeOnFreeSpace(wanted, size, taken);
    expect(spots).toHaveLength(6);
    const boxes = spots.map((spot) => ({ ...spot, ...size }));
    for (const [i, box] of boxes.entries()) {
      for (const old of taken) expect(clear(box, old)).toBe(true);
      for (const other of boxes.slice(i + 1)) expect(clear(box, other)).toBe(true);
    }
  });

  it('leaves cards where they were wanted when the space is empty', () => {
    const wanted = dropPositions(3, { x: 0, y: 0 }, size);
    expect(placeOnFreeSpace(wanted, size, [])).toEqual(wanted);
  });

  it('keeps adding to one spot without stacking', () => {
    const spots = placeOnFreeSpace(
      [
        { x: 0, y: 0 },
        { x: 0, y: 0 },
        { x: 0, y: 0 },
      ],
      size,
      [],
    );
    expect(new Set(spots.map((s) => `${s.x},${s.y}`)).size).toBe(3);
  });
});
