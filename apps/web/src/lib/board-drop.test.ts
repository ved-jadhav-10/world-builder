import { describe, expect, it } from 'vitest';
import { dropPositions, readDraggedEntries } from './board-drop';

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
