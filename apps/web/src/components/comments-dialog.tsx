import { Check, CornerDownRight, MessageSquare, Pencil, RotateCcw, Trash2, X } from 'lucide-react';
import {
  Fragment,
  useContext,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';
import {
  displayToTokens,
  groupThreads,
  hasRole,
  MAX_COMMENT_LENGTH,
  openThreadCount,
  splitCommentBody,
  tokensToDisplay,
  type Comment,
  type CommentAnchor,
  type CommentThread,
  type MentionPerson,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import {
  useCommentPeople,
  useComments,
  useCreateComment,
  useDeleteComment,
  useUpdateComment,
  type CommentSubject,
} from '@/api/comment-queries';
import { FocusContext, PeopleContext } from '@/components/comment-contexts';
import { MentionTextarea } from '@/components/mention-textarea';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTrigger } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/misc';
import { usePassageFound } from '@/lib/comment-anchors';
import { useCommentRequests } from '@/lib/comment-events';
import { isMentionPickerOpen } from '@/lib/mention-picker-state';
import { useSession } from '@/lib/auth-client';
import { cn, timeAgo } from '@/lib/utils';
import { useWorld } from '@/lib/world-context';

/** A box for writing a comment or a reply. Typing @ offers the people who can be mentioned. */
export function Composer({
  placeholder,
  submitLabel,
  initial = '',
  busy,
  onSubmit,
  onCancel,
  autoFocus,
}: {
  placeholder: string;
  submitLabel: string;
  /** The stored body, mentions and all, when editing. */
  initial?: string;
  busy: boolean;
  onSubmit: (body: string) => void;
  onCancel?: () => void;
  autoFocus?: boolean;
}) {
  const people = useContext(PeopleContext);
  const { data: session } = useSession();
  // You can be named in the words, but the list never offers you to yourself.
  const pickable = people.filter((person) => person.id !== session?.user.id);
  const [text, setText] = useState(() => tokensToDisplay(initial).text);
  const [picked, setPicked] = useState<MentionPerson[]>(() => tokensToDisplay(initial).people);
  function submit(event: FormEvent) {
    event.preventDefault();
    // Names typed out in full count as mentions even if they were not picked from the list.
    if (text.trim()) onSubmit(displayToTokens(text, [...picked, ...people]));
  }
  return (
    <form onSubmit={submit} className="space-y-2">
      <MentionTextarea
        value={text}
        people={pickable}
        rows={3}
        maxLength={MAX_COMMENT_LENGTH}
        placeholder={placeholder}
        aria-label={placeholder}
        autoFocus={autoFocus}
        onChange={setText}
        onPick={(person) =>
          setPicked((list) => [...list.filter((p) => p.id !== person.id), person])
        }
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) submit(event);
        }}
      />
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={busy || !text.trim()}>
          {submitLabel}
        </Button>
        {onCancel ? (
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
        {pickable.length > 0 ? (
          <span className="ml-auto text-xs text-muted-foreground">Type @ to mention someone</span>
        ) : null}
      </div>
    </form>
  );
}

/** A comment's words, with each mention highlighted (and yours stronger). */
function CommentBody({ body }: { body: string }) {
  const { data: session } = useSession();
  return (
    <p className="whitespace-pre-wrap text-sm leading-relaxed">
      {splitCommentBody(body).map((part, index) =>
        part.type === 'text' ? (
          <Fragment key={index}>{part.text}</Fragment>
        ) : (
          <span
            key={index}
            className={cn(
              'rounded bg-primary/10 px-1 font-medium text-primary',
              part.id === session?.user.id && 'bg-primary/25',
            )}
          >
            @{part.name}
          </span>
        ),
      )}
    </p>
  );
}

/** The words a thread is about. When they are gone from the text it says so, and keeps them. */
function AnchorQuote({ threadId, anchor }: { threadId: string; anchor: CommentAnchor }) {
  const found = usePassageFound(threadId);
  const removed = anchor.quote === '' || found === false;
  return (
    <div className="space-y-0.5 border-l-2 border-primary/40 pl-2 text-sm">
      {anchor.quote ? (
        <p className="line-clamp-4 whitespace-pre-wrap italic text-muted-foreground">
          “{anchor.quote}”
        </p>
      ) : null}
      {removed ? <p className="text-xs text-muted-foreground">(passage removed)</p> : null}
    </div>
  );
}

function CommentView({ comment, readOnly = false }: { comment: Comment; readOnly?: boolean }) {
  const { world } = useWorld();
  const { data: session } = useSession();
  const update = useUpdateComment(world.id);
  const remove = useDeleteComment(world.id);
  const [editing, setEditing] = useState(false);
  const focused = useContext(FocusContext) === comment.id;
  const ref = useRef<HTMLDivElement>(null);
  const mine = comment.author?.id === session?.user.id;
  const canRemove = !readOnly && (mine || hasRole(world.role, 'editor'));

  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: 'center' });
  }, [focused]);

  if (editing) {
    return (
      <Composer
        placeholder="Edit your comment"
        submitLabel="Save"
        initial={comment.body}
        busy={update.isPending}
        autoFocus
        onCancel={() => setEditing(false)}
        onSubmit={(body) =>
          update.mutate(
            { id: comment.id, body },
            {
              onSuccess: () => setEditing(false),
              onError: (error) => toast.error(errorMessage(error)),
            },
          )
        }
      />
    );
  }
  return (
    <div
      ref={ref}
      id={`comment-${comment.id}`}
      className={cn('space-y-1', focused && '-mx-2 rounded-md bg-primary/10 px-2 py-1')}
    >
      <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{comment.author?.name ?? 'Someone'}</span>
        <span>{timeAgo(comment.createdAt)}</span>
        {comment.editedAt ? <span>(edited)</span> : null}
        <span className="ml-auto flex items-center">
          {mine && !readOnly ? (
            <Button size="icon-sm" variant="ghost" onClick={() => setEditing(true)}>
              <Pencil />
              <span className="sr-only">Edit comment</span>
            </Button>
          ) : null}
          {canRemove ? (
            <Button
              size="icon-sm"
              variant="ghost"
              className="text-destructive"
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(comment.id, {
                  onError: (error) => toast.error(errorMessage(error)),
                })
              }
            >
              <Trash2 />
              <span className="sr-only">Delete comment</span>
            </Button>
          ) : null}
        </span>
      </div>
      <CommentBody body={comment.body} />
    </div>
  );
}

export function ThreadView({
  thread,
  subject,
  readOnly = false,
}: {
  thread: CommentThread;
  subject: CommentSubject;
  /** Reading only (a "view as" preview): no Reply, Resolve, Edit or Delete. */
  readOnly?: boolean;
}) {
  const { world } = useWorld();
  const { data: session } = useSession();
  const create = useCreateComment(world.id, subject);
  const update = useUpdateComment(world.id);
  const [replying, setReplying] = useState(false);
  const { comment, replies } = thread;
  const resolved = comment.resolvedAt !== null;
  const canResolve =
    !readOnly && (comment.author?.id === session?.user.id || hasRole(world.role, 'editor'));

  return (
    <li
      className={cn('space-y-3 rounded-lg border p-3', resolved && 'bg-muted/40')}
      aria-label={`Thread by ${comment.author?.name ?? 'someone'}`}
    >
      {comment.anchor ? <AnchorQuote threadId={comment.id} anchor={comment.anchor} /> : null}
      <CommentView comment={comment} readOnly={readOnly} />
      {replies.length > 0 ? (
        <ul className="space-y-3 border-l-2 pl-3">
          {replies.map((reply) => (
            <li key={reply.id}>
              <CommentView comment={reply} readOnly={readOnly} />
            </li>
          ))}
        </ul>
      ) : null}
      {replying ? (
        <Composer
          placeholder="Write a reply"
          submitLabel="Reply"
          busy={create.isPending}
          autoFocus
          onCancel={() => setReplying(false)}
          onSubmit={(body) =>
            create.mutate(
              { body, parentId: comment.id },
              {
                onSuccess: () => setReplying(false),
                onError: (error) => toast.error(errorMessage(error)),
              },
            )
          }
        />
      ) : (
        <div className="flex items-center gap-1">
          {!resolved && !readOnly ? (
            <Button size="sm" variant="ghost" onClick={() => setReplying(true)}>
              <CornerDownRight /> Reply
            </Button>
          ) : resolved ? (
            <span className="px-2 text-xs text-muted-foreground">
              Resolved {timeAgo(comment.resolvedAt!)}
            </span>
          ) : null}
          {canResolve ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={update.isPending}
              onClick={() =>
                update.mutate(
                  { id: comment.id, resolved: !resolved },
                  { onError: (error) => toast.error(errorMessage(error)) },
                )
              }
            >
              {resolved ? <RotateCcw /> : <Check />} {resolved ? 'Reopen' : 'Resolve'}
            </Button>
          ) : null}
        </div>
      )}
    </li>
  );
}

/**
 * A button showing how many threads are open, and the discussion about one entry or scene.
 * It also opens when the editor asks (a click on a highlighted passage, or "Comment" on selected
 * words) and when the page is reached from a notification (`?comment=<id>`).
 */
export function CommentsDialog({
  subject,
  trigger,
}: {
  subject: CommentSubject;
  /** Receives the number of open threads, for a badge. */
  trigger: (openCount: number) => ReactNode;
}) {
  const { world } = useWorld();
  const { data, isPending } = useComments(world.id, subject);
  const { data: people = [] } = useCommentPeople(world.id, subject);
  const create = useCreateComment(world.id, subject);
  const [open, setOpen] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  const [composerKey, setComposerKey] = useState(0);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<CommentAnchor | null>(null);
  const [params, setParams] = useSearchParams();
  const threads = groupThreads(data ?? []);
  const openThreads = threads.filter((t) => t.comment.resolvedAt === null);
  const resolved = threads.filter((t) => t.comment.resolvedAt !== null);
  // A linked comment inside a resolved thread has to be showing to be found.
  const focusIsResolved = resolved.some(
    (t) => t.comment.id === focusId || t.replies.some((r) => r.id === focusId),
  );

  useCommentRequests((request) => {
    setOpen(true);
    if (request.type === 'open') {
      setFocusId(request.threadId);
    } else {
      setAnchor(request.anchor);
      setComposerKey((k) => k + 1);
    }
  });

  // From a notification: open on the comment, then drop it from the address.
  const linked = params.get('comment');
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  if (linked && linked !== openedFor) {
    setOpenedFor(linked);
    setOpen(true);
    setFocusId(linked);
  }
  useEffect(() => {
    if (!linked) return;
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete('comment');
        return next;
      },
      { replace: true },
    );
  }, [linked, setParams]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setFocusId(null);
      }}
    >
      <DialogTrigger asChild>{trigger(openThreadCount(threads))}</DialogTrigger>
      <DialogContent
        title="Comments"
        description="A conversation about this page for you, your co-GMs and commenters. Players and readers never see it."
        className="max-w-2xl"
        // The list of people to mention closes first.
        onEscapeKeyDown={(event) => {
          if (isMentionPickerOpen()) event.preventDefault();
        }}
      >
        <PeopleContext.Provider value={people}>
          <FocusContext.Provider value={focusId}>
            <div className="space-y-4">
              {isPending ? (
                <Spinner />
              ) : threads.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No comments yet. Start the conversation.
                </p>
              ) : (
                <ul className="space-y-3">
                  {openThreads.map((thread) => (
                    <ThreadView key={thread.comment.id} thread={thread} subject={subject} />
                  ))}
                </ul>
              )}
              {!isPending && openThreads.length === 0 && threads.length > 0 ? (
                <p className="text-sm text-muted-foreground">Every thread here is resolved.</p>
              ) : null}
              {resolved.length > 0 ? (
                <div className="space-y-3">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-expanded={showResolved || focusIsResolved}
                    onClick={() => setShowResolved((v) => !v)}
                  >
                    {showResolved || focusIsResolved ? 'Hide' : 'Show'} resolved ({resolved.length})
                  </Button>
                  {showResolved || focusIsResolved ? (
                    <ul className="space-y-3">
                      {resolved.map((thread) => (
                        <ThreadView key={thread.comment.id} thread={thread} subject={subject} />
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}
              {anchor ? (
                <div className="flex items-start gap-2 rounded-md border bg-muted/40 p-2 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs text-muted-foreground">Commenting on this passage</p>
                    <p className="line-clamp-3 whitespace-pre-wrap italic">“{anchor.quote}”</p>
                  </div>
                  <Button size="icon-sm" variant="ghost" onClick={() => setAnchor(null)}>
                    <X />
                    <span className="sr-only">Comment on the whole page instead</span>
                  </Button>
                </div>
              ) : null}
              <Composer
                key={composerKey}
                placeholder="Add a comment"
                submitLabel="Comment"
                busy={create.isPending}
                autoFocus={anchor !== null}
                onSubmit={(body) =>
                  create.mutate(
                    { body, anchor },
                    {
                      onSuccess: () => {
                        setAnchor(null);
                        setComposerKey((k) => k + 1);
                      },
                      onError: (error) => toast.error(errorMessage(error)),
                    },
                  )
                }
              />
            </div>
          </FocusContext.Provider>
        </PeopleContext.Provider>
      </DialogContent>
    </Dialog>
  );
}

/** The usual trigger: a small text button with an open-thread count. */
export function CommentsButton({ subject }: { subject: CommentSubject }) {
  return (
    <CommentsDialog
      subject={subject}
      trigger={(count) => (
        <button type="button" className="inline-flex items-center gap-1 hover:text-foreground">
          <MessageSquare className="size-3.5" /> Comments{count > 0 ? ` (${count})` : ''}
        </button>
      )}
    />
  );
}
