import { Crosshair, MessageSquare, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { groupThreads, type CommentThread } from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useCommentPeople, useComments, useCreateComment } from '@/api/comment-queries';
import { FocusContext, PeopleContext } from '@/components/comment-contexts';
import { Composer, ThreadView } from '@/components/comments-dialog';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/misc';
import { cn } from '@/lib/utils';
import { useWorld } from '@/lib/world-context';

/**
 * The discussion about a board, beside the canvas. Threads are about the whole board or pinned to
 * one item (a card, note or picture), and the panel lists the ones this person may see: players
 * never get a thread about something kept from them. A preview reads, but cannot write.
 */
export function BoardCommentsPanel({
  boardId,
  canPost,
  pinned,
  onPinChange,
  describe,
  onShow,
  onClose,
  focusId,
}: {
  boardId: string;
  canPost: boolean;
  /** The item a new thread would be pinned to, or null for the whole board. */
  pinned: string | null;
  onPinChange: (itemId: string | null) => void;
  /**
   * What to call an item, whether it is still on the board, and whether players are kept from it
   * (a GM-only item, an entry or picture they cannot see, or one taken off the board).
   */
  describe: (itemId: string) => { label: string; present: boolean; gmOnly: boolean };
  /** Brings an item into view on the canvas. */
  onShow: (itemId: string) => void;
  onClose: () => void;
  /** A comment to scroll to, from a link or notification. */
  focusId: string | null;
}) {
  const { world } = useWorld();
  const subject = useMemo(() => ({ kind: 'board' as const, id: boardId }), [boardId]);
  const { data, isPending } = useComments(world.id, subject);
  const { data: people = [] } = useCommentPeople(world.id, subject, canPost);
  const create = useCreateComment(world.id, subject);
  const [showResolved, setShowResolved] = useState(false);
  const [onlyPinned, setOnlyPinned] = useState(pinned !== null);
  const [composerKey, setComposerKey] = useState(0);

  // Choosing an item (the marker on it) narrows the list to its threads.
  const [seenPin, setSeenPin] = useState(pinned);
  if (pinned !== seenPin) {
    setSeenPin(pinned);
    setOnlyPinned(pinned !== null);
  }

  const threads = groupThreads(data ?? []);
  const inScope = (thread: CommentThread) => !onlyPinned || thread.comment.itemId === pinned;
  const open = threads.filter((t) => t.comment.resolvedAt === null && inScope(t));
  const resolved = threads.filter((t) => t.comment.resolvedAt !== null && inScope(t));
  const focusIsResolved = resolved.some(
    (t) => t.comment.id === focusId || t.replies.some((r) => r.id === focusId),
  );
  const pinLabel = pinned ? describe(pinned).label : null;

  const row = (thread: CommentThread) => {
    const itemId = thread.comment.itemId;
    const info = itemId ? describe(itemId) : null;
    return (
      <li key={thread.comment.id} className="space-y-1">
        <p className="flex items-center gap-1 px-1 text-xs text-muted-foreground">
          {info ? (
            <>
              <span className="min-w-0 flex-1 truncate" title={info.label}>
                On: {info.label}
              </span>
              {info.gmOnly ? (
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-medium text-foreground">
                  GM only
                </span>
              ) : null}
              {info.present ? (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  title="Show it on the board"
                  onClick={() => onShow(itemId!)}
                >
                  <Crosshair />
                  <span className="sr-only">Show {info.label} on the board</span>
                </Button>
              ) : null}
            </>
          ) : (
            <span>On the whole board</span>
          )}
        </p>
        <ul>
          <ThreadView thread={thread} subject={subject} readOnly={!canPost} />
        </ul>
      </li>
    );
  };

  return (
    <aside
      aria-label="Comments on this board"
      className="absolute inset-y-0 right-0 z-20 flex w-96 max-w-[92vw] flex-col border-l bg-card shadow-xl"
    >
      <div className="flex items-center gap-1 border-b p-2">
        <h2 className="flex-1 px-1 font-serif text-lg font-semibold">Comments</h2>
        <Button variant="ghost" size="icon-sm" onClick={onClose} title="Close the comments">
          <X />
          <span className="sr-only">Close the comments</span>
        </Button>
      </div>
      <PeopleContext.Provider value={people}>
        <FocusContext.Provider value={focusId}>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-2">
            {pinned ? (
              <p className="flex items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs">
                <span className="min-w-0 flex-1 truncate">
                  {onlyPinned ? 'Showing comments on' : 'Showing all comments. Pinned:'}{' '}
                  <strong>{pinLabel}</strong>
                </span>
                <Button size="sm" variant="ghost" onClick={() => setOnlyPinned((now) => !now)}>
                  {onlyPinned ? 'Show all' : 'Only this item'}
                </Button>
              </p>
            ) : null}
            {isPending ? (
              <div className="flex justify-center py-6">
                <Spinner />
              </div>
            ) : open.length === 0 && resolved.length === 0 ? (
              <p className="px-1 text-sm text-muted-foreground">
                {onlyPinned
                  ? 'No comments on this item yet.'
                  : 'No comments yet. Start the conversation.'}
              </p>
            ) : (
              <ul className="space-y-3">{open.map(row)}</ul>
            )}
            {resolved.length > 0 ? (
              <div className="space-y-3">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-expanded={showResolved || focusIsResolved}
                  onClick={() => setShowResolved((now) => !now)}
                >
                  {showResolved || focusIsResolved ? 'Hide' : 'Show'} resolved ({resolved.length})
                </Button>
                {showResolved || focusIsResolved ? (
                  <ul className="space-y-3">{resolved.map(row)}</ul>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="space-y-2 border-t p-2">
            {canPost ? (
              <>
                <p className="flex items-center gap-1 text-xs text-muted-foreground">
                  <span className="min-w-0 flex-1 truncate">
                    {pinned ? (
                      <>
                        A new comment is pinned to <strong>{pinLabel}</strong>
                      </>
                    ) : (
                      'A new comment is about the whole board'
                    )}
                  </span>
                  {pinned ? (
                    <Button size="sm" variant="ghost" onClick={() => onPinChange(null)}>
                      Unpin
                    </Button>
                  ) : null}
                </p>
                <Composer
                  key={composerKey}
                  placeholder="Add a comment"
                  submitLabel="Comment"
                  busy={create.isPending}
                  onSubmit={(body) =>
                    create.mutate(
                      { body, itemId: pinned },
                      {
                        onSuccess: () => setComposerKey((k) => k + 1),
                        onError: (error) => toast.error(errorMessage(error)),
                      },
                    )
                  }
                />
              </>
            ) : (
              <p className="text-xs text-muted-foreground">
                You are looking at the board as someone else. Switch back to write comments.
              </p>
            )}
          </div>
        </FocusContext.Provider>
      </PeopleContext.Provider>
    </aside>
  );
}

/** The header button for the comments, with the number of threads still open. */
export function CommentsToggle({
  boardId,
  active,
  onClick,
}: {
  boardId: string;
  active: boolean;
  onClick: () => void;
}) {
  const { world } = useWorld();
  const subject = useMemo(() => ({ kind: 'board' as const, id: boardId }), [boardId]);
  const { data } = useComments(world.id, subject);
  const open = (data ?? []).filter((c) => c.parentId === null && c.resolvedAt === null).length;
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-pressed={active}
      onClick={onClick}
      className={cn('h-8 gap-1.5', active && 'bg-accent text-accent-foreground')}
    >
      <MessageSquare /> Comments{open > 0 ? ` (${open})` : ''}
    </Button>
  );
}
