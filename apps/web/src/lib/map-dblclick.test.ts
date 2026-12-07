import { describe, expect, it } from 'vitest';
import { doubleClickAction, EDGE_TOLERANCE_PX } from './map-dblclick';

const base = {
  editable: true,
  selected: true,
  closed: true,
  hasLink: true,
  canInsert: true,
  edgeDistancePx: 80,
};

describe('doubleClickAction', () => {
  it('opens the linked map when an editor double-clicks inside a region', () => {
    expect(doubleClickAction(base)).toBe('open');
  });

  it('adds a corner when an editor double-clicks on the outline of the selected region', () => {
    expect(doubleClickAction({ ...base, edgeDistancePx: 2 })).toBe('insert');
    expect(doubleClickAction({ ...base, edgeDistancePx: EDGE_TOLERANCE_PX })).toBe('insert');
    expect(doubleClickAction({ ...base, edgeDistancePx: EDGE_TOLERANCE_PX + 1 })).toBe('open');
  });

  it('keeps adding a corner inside a selected region that links nowhere', () => {
    expect(doubleClickAction({ ...base, hasLink: false })).toBe('insert');
  });

  it('adds a corner on a selected line, which is only hit on its outline', () => {
    expect(doubleClickAction({ ...base, closed: false, edgeDistancePx: 9 })).toBe('insert');
  });

  it('opens the map when no more corners fit, or the shape is not selected', () => {
    expect(doubleClickAction({ ...base, edgeDistancePx: 1, canInsert: false })).toBe('open');
    expect(doubleClickAction({ ...base, edgeDistancePx: 1, selected: false })).toBe('open');
  });

  it('opens the map for players and readers, who cannot reshape anything', () => {
    expect(doubleClickAction({ ...base, editable: false, edgeDistancePx: 1 })).toBe('open');
  });

  it('does nothing for a shape that links nowhere and cannot be reshaped', () => {
    expect(doubleClickAction({ ...base, hasLink: false, editable: false })).toBe('none');
    expect(doubleClickAction({ ...base, hasLink: false, canInsert: false })).toBe('none');
  });
});
