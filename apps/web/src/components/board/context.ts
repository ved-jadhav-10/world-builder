import type { Node } from '@xyflow/react';
import { createContext, useContext } from 'react';
import type { PinStore } from './comment-pin-store';
import type { BoardEntry, BoardImage, BoardItem, EntityType, EntryExcerpt } from '@atlas/shared';

export type BoardNode = Node<{ item: BoardItem }>;

export interface BoardContextValue {
  worldId: string;
  boardId: string;
  base: string;
  editable: boolean;
  /** Whether the board is shown to players, so cards can say which of them players will miss. */
  shared: boolean;
  entries: Record<string, BoardEntry>;
  images: Record<string, BoardImage>;
  /** The article starts that came with the board; a card opened since asks for its own. */
  excerpts: Record<string, EntryExcerpt>;
  typeById: Map<string, EntityType>;
  update: (id: string, patch: Partial<BoardItem>) => void;
  remove: (id: string) => void;
  duplicate: (id: string) => void;
  /** Opens or closes an entry card, keeping the size it goes back to. */
  setExpanded: (id: string, expanded: boolean) => void;
  pullColours: (id: string) => void;
  /** Comments pinned to items (null where this view has none, such as an old version). */
  commenting: {
    store: PinStore;
    /** False in a "view as" preview, which can read comments but not write them. */
    canPost: boolean;
    open: (itemId: string) => void;
  } | null;
}

export const BoardContext = createContext<BoardContextValue | null>(null);

export function useBoardContext(): BoardContextValue {
  const value = useContext(BoardContext);
  if (!value) throw new Error('Board items must be drawn inside a board');
  return value;
}
