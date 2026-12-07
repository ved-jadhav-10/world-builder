/*
 * What a double-click on a drawn shape does. Kept apart from Leaflet so the rule can be tested.
 *
 * Someone who can edit selects a shape with the first click, so by the second click of a
 * double-click it is already selected. Reshaping and opening both want that double-click:
 * - On a selected path or region, a double-click right on its outline adds a corner there.
 * - Anywhere else on a shape that links a map (inside a region, on a circle, on an unselected
 *   shape, or when it is as long as it can get) it opens that map, as it does for everyone else.
 * - A selected region with no link keeps the old habit: a double-click inside adds a corner on
 *   the nearest edge, as there is nothing else for it to do.
 */

/** How close to a region's edge, in screen pixels, a double-click counts as "on the outline". */
export const EDGE_TOLERANCE_PX = 10;

export type DoubleClickAction = 'insert' | 'open' | 'none';

export function doubleClickAction(input: {
  /** The person may edit this map. */
  editable: boolean;
  /** The shape is the selected one. */
  selected: boolean;
  /** The shape is a closed region (a click inside it, away from the edge, is possible). */
  closed: boolean;
  /** The shape links to another map. */
  hasLink: boolean;
  /** One more corner would stay within the shape's limit. */
  canInsert: boolean;
  /** How far the click is from the nearest edge, in screen pixels. */
  edgeDistancePx: number;
}): DoubleClickAction {
  const { editable, selected, closed, hasLink, canInsert, edgeDistancePx } = input;
  if (editable && selected && canInsert) {
    // Lines are only hit on their outline already; a region also answers inside itself.
    const onOutline = !closed || edgeDistancePx <= EDGE_TOLERANCE_PX;
    if (onOutline || !hasLink) return 'insert';
  }
  return hasLink ? 'open' : 'none';
}
