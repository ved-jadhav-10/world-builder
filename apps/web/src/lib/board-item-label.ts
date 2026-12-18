import type { BoardItem } from '@atlas/shared';

const short = (text: string, length = 36) => {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > length ? `${clean.slice(0, length - 1)}…` : clean;
};

/**
 * What to call a board item in a list of comments: "Card: Captain Orlo", "Note: Seen at the
 * docks". A missing item (taken off the board) is said to be gone, so a thread is never left
 * pointing at nothing without a word.
 */
export function itemLabel(
  item: BoardItem | undefined,
  entryName: (entityId: string) => string | undefined,
): string {
  if (!item) return 'An item that is no longer on the board';
  switch (item.type) {
    case 'entry':
      return `Card: ${entryName(item.entityId) ?? 'an entry'}`;
    case 'note':
      return item.text.trim() ? `Note: ${short(item.text)}` : 'A blank note';
    case 'image':
      return item.caption.trim() ? `Picture: ${short(item.caption)}` : 'A picture';
    case 'frame':
      return item.title.trim() ? `Frame: ${short(item.title)}` : 'A frame';
    case 'swatch':
      return item.label.trim() ? `Colour: ${short(item.label)}` : `Colour ${item.color}`;
    case 'embed':
      return item.title.trim() ? `Link: ${short(item.title)}` : 'A link';
    case 'drawing':
      return 'A drawing';
  }
}
