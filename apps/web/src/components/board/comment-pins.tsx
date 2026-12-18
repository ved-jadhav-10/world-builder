import { MessageSquare, MessageSquarePlus } from 'lucide-react';
import { useEffect, useSyncExternalStore } from 'react';
import { useComments } from '@/api/comment-queries';
import { cn } from '@/lib/utils';
import { NONE_PINNED, pinCounts, type PinStore } from './comment-pin-store';

/**
 * Keeps the store in step with the board's comments. It draws nothing and holds the query itself,
 * so a change in the comments re-renders this and the markers it feeds, not the whole editor.
 */
export function CommentPins({
  worldId,
  boardId,
  store,
}: {
  worldId: string;
  boardId: string;
  store: PinStore;
}) {
  const { data } = useComments(worldId, { kind: 'board', id: boardId });
  useEffect(() => {
    store.set(pinCounts(data ?? []));
  }, [data, store]);
  return null;
}

/**
 * The small marker on an item: the number of threads pinned to it (the open ones in colour), or,
 * where someone may comment and the item has none yet, a button that appears on hover and focus
 * (always, on screens that cannot hover) to start one.
 */
export function PinMarker({
  itemId,
  store,
  canPost,
  onOpen,
}: {
  itemId: string;
  store: PinStore;
  canPost: boolean;
  onOpen: (itemId: string) => void;
}) {
  const count = useSyncExternalStore(
    store.subscribe,
    () => store.get(itemId),
    () => NONE_PINNED,
  );
  if (count.threads === 0 && !canPost) return null;
  const has = count.threads > 0;
  const label = has
    ? `${count.threads} ${count.threads === 1 ? 'thread' : 'threads'} on this item${
        count.open < count.threads ? `, ${count.open} open` : ''
      }. Show comments`
    : 'Comment on this item';
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation();
        onOpen(itemId);
      }}
      // "nodrag nopan" keep a click here from starting a drag of the item or a pan of the board.
      className={cn(
        'nodrag nopan pointer-events-auto absolute -left-2 -top-2 z-10 inline-flex h-6 min-w-6 items-center justify-center gap-0.5 rounded-full border bg-card px-1 text-[11px] font-medium shadow-sm',
        has
          ? count.open > 0
            ? 'border-primary bg-primary text-primary-foreground'
            : 'text-muted-foreground'
          : 'text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover/item:opacity-100 [@media(hover:none)]:opacity-70',
      )}
    >
      {has ? (
        <>
          <MessageSquare className="size-3" />
          {count.threads}
        </>
      ) : (
        <MessageSquarePlus className="size-3.5" />
      )}
    </button>
  );
}
