import { describe, expect, it } from 'vitest';
import type { BoardItem } from '@atlas/shared';
import { itemLabel } from './board-item-label';

const box = { x: 0, y: 0, w: 100, h: 60, gmOnly: false };
const names = (id: string) => (id === 'e1' ? 'Captain Orlo' : undefined);

describe('itemLabel', () => {
  it('names a card by its entry, and falls back when the entry is not known', () => {
    const card = { ...box, id: 'a', type: 'entry', entityId: 'e1', expanded: false } as BoardItem;
    expect(itemLabel(card, names)).toBe('Card: Captain Orlo');
    expect(itemLabel({ ...card, entityId: 'e2' } as BoardItem, names)).toBe('Card: an entry');
  });

  it('quotes the start of a note and says when it is blank', () => {
    const note = (text: string) =>
      ({ ...box, id: 'n', type: 'note', text, color: 'vellum', size: 'sm' }) as BoardItem;
    expect(itemLabel(note('Seen at the docks'), names)).toBe('Note: Seen at the docks');
    expect(itemLabel(note('x'.repeat(80)), names)).toBe(`Note: ${'x'.repeat(35)}…`);
    expect(itemLabel(note('  '), names)).toBe('A blank note');
  });

  it('describes the other kinds, and an item that is gone', () => {
    const swatch = { ...box, id: 's', type: 'swatch', color: '#336699', label: '' } as BoardItem;
    expect(itemLabel(swatch, names)).toBe('Colour #336699');
    const frame = { ...box, id: 'f', type: 'frame', title: 'Docks' } as BoardItem;
    expect(itemLabel(frame, names)).toBe('Frame: Docks');
    expect(itemLabel(undefined, names)).toBe('An item that is no longer on the board');
  });
});
