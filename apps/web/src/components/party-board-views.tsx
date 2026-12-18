import {
  BellOff,
  BellRing,
  ChevronLeft,
  EyeOff,
  Lock,
  MessageSquarePlus,
  MessagesSquare,
  Pin,
  Search,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import {
  BOARD_CATEGORIES,
  BOARD_CATEGORY_LABELS,
  MAX_BOARD_SEARCH_LENGTH,
  MAX_BOARD_TITLE_LENGTH,
  type BoardCategory,
  type BoardPost,
  type BoardThreadDetail,
  type BoardThreadSummary,
} from '@atlas/shared';
import { ApiError, errorMessage } from '@/api/client';
import {
  useBoardPeople,
  useBoardSearch,
  useBoardThread,
  useBoardThreads,
  useCreatePost,
  useCreateThread,
  useDeletePost,
  useDeleteThread,
  useMarkThreadRead,
  useSetFollowing,
  useUpdatePost,
  useUpdateThread,
} from '@/api/party-board-queries';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { BoardBody, BoardComposer, PostAuthor } from '@/components/party-board-parts';
import { Button } from '@/components/ui/button';
import { Input, Label, NativeSelect } from '@/components/ui/inputs';
import { Badge, EmptyState, PageSpinner, Spinner } from '@/components/ui/misc';
import { useSession } from '@/lib/auth-client';
import { useBoardAbilities } from '@/lib/use-board-abilities';
import { cn, timeAgo } from '@/lib/utils';
import { useWorld } from '@/lib/world-context';

function ThreadBadges({ thread }: { thread: BoardThreadSummary }) {
  return (
    <>
      {thread.pinned ? (
        <Badge className="text-muted-foreground">
          <Pin className="size-3" /> Pinned
        </Badge>
      ) : null}
      {thread.locked ? (
        <Badge className="text-muted-foreground">
          <Lock className="size-3" /> Locked
        </Badge>
      ) : null}
      {thread.gmOnly ? (
        <Badge className="border-primary/40 text-primary">
          <EyeOff className="size-3" /> GMs only
        </Badge>
      ) : null}
    </>
  );
}

function NewThreadForm({ big, onDone }: { big: boolean; onDone: (id: string | null) => void }) {
  const { world } = useWorld();
  const { gm } = useBoardAbilities();
  const create = useCreateThread(world.id);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<BoardCategory>('general');
  const [gmOnly, setGmOnly] = useState(false);
  const people = useBoardPeople(world.id, null, gm && gmOnly);
  const field = big ? 'h-12 text-base' : undefined;
  return (
    <section aria-label="New thread" className="space-y-3 rounded-xl border bg-card p-4">
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <div className="space-y-1">
          <Label htmlFor="board-title">Title</Label>
          <Input
            id="board-title"
            className={field}
            value={title}
            maxLength={MAX_BOARD_TITLE_LENGTH}
            placeholder="What is this about?"
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="board-category">Kind</Label>
          <NativeSelect
            id="board-category"
            className={field}
            value={category}
            onChange={(event) => setCategory(event.target.value as BoardCategory)}
          >
            {BOARD_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {BOARD_CATEGORY_LABELS[c]}
              </option>
            ))}
          </NativeSelect>
        </div>
      </div>
      {gm ? (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={gmOnly}
            onChange={(event) => setGmOnly(event.target.checked)}
          />
          GMs only (players and readers will not see this thread)
        </label>
      ) : null}
      <BoardComposer
        people={people.data ?? []}
        placeholder="Write the first post"
        submitLabel="Start thread"
        busy={create.isPending || !title.trim()}
        big={big}
        onCancel={() => onDone(null)}
        onSubmit={(body, asCharacterId) =>
          create.mutate(
            { title, category, gmOnly: gm && gmOnly, body, asCharacterId },
            {
              onSuccess: (made) => onDone(made.thread.id),
              onError: (error) => toast.error(errorMessage(error)),
            },
          )
        }
      />
    </section>
  );
}

/**
 * A search box over the board. It finds threads by title and posts by their words, among what
 * this person may read, and each result opens the thread at that post.
 */
function BoardSearch({
  hrefFor,
  big,
  text,
  onText,
}: {
  hrefFor: (threadId: string, postId?: string) => string;
  big: boolean;
  text: string;
  onText: (text: string) => void;
}) {
  const { world } = useWorld();
  const query = useBoardSearch(world.id, text);
  const searching = text.trim().length >= 2;
  const results = query.data ?? [];
  return (
    <div className="space-y-2">
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          type="search"
          aria-label="Search the board"
          placeholder="Search threads and posts"
          className={cn('pl-9', big && 'h-12 text-base')}
          maxLength={MAX_BOARD_SEARCH_LENGTH}
          value={text}
          onChange={(event) => onText(event.target.value)}
        />
      </div>
      {searching ? (
        query.isPending ? (
          <Spinner />
        ) : query.error ? (
          <p className="text-sm text-destructive">{errorMessage(query.error)}</p>
        ) : results.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing on the board matches “{text.trim()}”.
          </p>
        ) : (
          <ul aria-label="Search results" className="divide-y overflow-hidden rounded-xl border">
            {results.map((hit) => (
              <li key={`${hit.threadId}-${hit.postId ?? 'title'}`}>
                <Link
                  to={hrefFor(hit.threadId, hit.postId ?? undefined)}
                  className={cn(
                    'block space-y-1 p-4 transition-colors hover:bg-muted/60',
                    big && 'min-h-16',
                  )}
                >
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium">{hit.threadTitle}</span>
                    {hit.gmOnly ? (
                      <Badge className="border-primary/40 text-primary">
                        <EyeOff className="size-3" /> GMs only
                      </Badge>
                    ) : null}
                  </span>
                  {hit.snippet ? (
                    <span className="block break-words text-sm">{hit.snippet}</span>
                  ) : null}
                  <span className="block text-xs text-muted-foreground">
                    {hit.postId ? '' : 'Title matches · '}
                    {BOARD_CATEGORY_LABELS[hit.category]} ·{' '}
                    {hit.asCharacter
                      ? `${hit.asCharacter.name}, played by ${hit.author?.name ?? 'someone'}`
                      : (hit.author?.name ?? 'Someone')}{' '}
                    · {timeAgo(hit.createdAt)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )
      ) : text.trim() ? (
        <p className="text-sm text-muted-foreground">Type at least two letters.</p>
      ) : null}
    </div>
  );
}

/** The thread list: kinds to filter by, pinned threads first, a dot and a count for what is new. */
export function BoardListView({
  hrefFor,
  big = false,
}: {
  /** Where a thread lives, so the companion can keep it inside its own frame. */
  hrefFor: (threadId: string, postId?: string) => string;
  big?: boolean;
}) {
  const { world } = useWorld();
  const { canWrite, reader, previewing } = useBoardAbilities();
  const navigate = useNavigate();
  const [category, setCategory] = useState<BoardCategory | null>(null);
  const [writing, setWriting] = useState(false);
  const [searchText, setSearchText] = useState('');
  const query = useBoardThreads(world.id, category);
  const threads = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const chip = (active: boolean) =>
    cn(
      'rounded-full border px-3 py-1 text-sm transition-colors',
      big && 'min-h-11 px-4 text-base',
      active ? 'border-primary bg-primary/10' : 'hover:bg-muted',
    );

  return (
    <div className="space-y-4">
      <BoardSearch hrefFor={hrefFor} big={big} text={searchText} onText={setSearchText} />
      <div role="group" aria-label="Kind of thread" className="flex flex-wrap gap-1.5">
        <button
          type="button"
          aria-pressed={category === null}
          className={chip(category === null)}
          onClick={() => setCategory(null)}
        >
          All
        </button>
        {BOARD_CATEGORIES.map((c) => (
          <button
            key={c}
            type="button"
            aria-pressed={category === c}
            className={chip(category === c)}
            onClick={() => setCategory(c)}
          >
            {BOARD_CATEGORY_LABELS[c]}
          </button>
        ))}
      </div>

      {canWrite ? (
        writing ? (
          <NewThreadForm
            big={big}
            onDone={(id) => {
              setWriting(false);
              if (id) void navigate(hrefFor(id));
            }}
          />
        ) : (
          <Button
            size={big ? 'lg' : 'default'}
            className={big ? 'h-12' : undefined}
            onClick={() => setWriting(true)}
          >
            <MessageSquarePlus /> New thread
          </Button>
        )
      ) : (
        <p className="text-sm text-muted-foreground">
          {previewing
            ? 'You are previewing the world as someone else. Switch back to write here.'
            : reader
              ? 'Readers can read the board but not write on it.'
              : null}
        </p>
      )}

      {query.isPending ? (
        <PageSpinner />
      ) : threads.length === 0 ? (
        <EmptyState icon={<MessagesSquare />} title="Nothing here yet">
          <p>
            {category
              ? 'No threads of this kind. Start one, or look under All.'
              : 'Start a thread for a letter in character, a plan for the next session, a theory or a recap.'}
          </p>
        </EmptyState>
      ) : (
        <ul aria-label="Threads" className="divide-y overflow-hidden rounded-xl border">
          {threads.map((thread) => (
            <li key={thread.id}>
              <Link
                to={hrefFor(thread.id)}
                className={cn(
                  'flex items-start gap-3 p-4 transition-colors hover:bg-muted/60',
                  big && 'min-h-16',
                )}
              >
                <span
                  className={cn(
                    'mt-1.5 size-2.5 shrink-0 rounded-full',
                    thread.unread > 0 ? 'bg-primary' : 'bg-transparent',
                  )}
                  role={thread.unread > 0 ? 'img' : undefined}
                  aria-label={thread.unread > 0 ? `${thread.unread} new` : undefined}
                />
                <span className="min-w-0 flex-1 space-y-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className={cn('font-medium', thread.unread > 0 && 'font-semibold')}>
                      {thread.title}
                    </span>
                    <ThreadBadges thread={thread} />
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {BOARD_CATEGORY_LABELS[thread.category]} · {thread.author?.name ?? 'Someone'} ·
                    last post {timeAgo(thread.lastPostAt)}
                  </span>
                </span>
                <span className="shrink-0 text-right text-xs text-muted-foreground">
                  {thread.postCount} {thread.postCount === 1 ? 'post' : 'posts'}
                  {thread.unread > 0 ? (
                    <span className="block font-medium text-primary">{thread.unread} new</span>
                  ) : null}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {query.hasNextPage ? (
        <Button
          variant="outline"
          className="w-full"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          Show more
        </Button>
      ) : null}
    </div>
  );
}

function PostView({
  post,
  detail,
  locked,
  big,
}: {
  post: BoardPost;
  detail: BoardThreadDetail;
  locked: boolean;
  big: boolean;
}) {
  const { world } = useWorld();
  const { data: session } = useSession();
  const { gm, canWrite } = useBoardAbilities();
  const people = useBoardPeople(world.id, detail.thread.id);
  const update = useUpdatePost(world.id);
  const remove = useDeletePost(world.id);
  const [editing, setEditing] = useState(false);
  const mine = post.author?.id === session?.user.id;
  // A locked thread is frozen for everyone but the GMs.
  const open = canWrite && (gm || !locked);
  const canEdit = open && mine && !post.removed;
  const canRemove = open && (mine || gm) && !post.removed;
  const names = useMemo(
    () => Object.fromEntries(Object.entries(detail.entries).map(([id, e]) => [id, e.name])),
    [detail.entries],
  );

  return (
    <article
      id={`post-${post.id}`}
      aria-label={post.removed ? 'Removed post' : `Post by ${post.author?.name ?? 'someone'}`}
      className={cn(
        'space-y-2 rounded-xl border bg-card p-4 scroll-mt-20',
        post.removed && 'bg-muted/40',
      )}
    >
      <header className="flex flex-wrap items-baseline gap-x-2 text-sm">
        <PostAuthor author={post.author} asCharacter={post.asCharacter} removed={post.removed} />
        <span
          className="text-xs text-muted-foreground"
          title={new Date(post.createdAt).toLocaleString()}
        >
          {timeAgo(post.createdAt)}
          {post.editedAt ? ' · edited' : ''}
        </span>
      </header>
      {post.removed ? null : editing ? (
        <BoardComposer
          people={people.data ?? []}
          names={names}
          initialBody={post.body}
          initialCharacter={post.asCharacter}
          placeholder="Edit your post"
          submitLabel="Save"
          busy={update.isPending}
          big={big}
          autoFocus
          onCancel={() => setEditing(false)}
          onSubmit={(body, asCharacterId) =>
            update.mutate(
              { id: post.id, body, asCharacterId },
              {
                onSuccess: () => setEditing(false),
                onError: (error) => toast.error(errorMessage(error)),
              },
            )
          }
        />
      ) : (
        <BoardBody body={post.body} entries={detail.entries} />
      )}
      {!editing && (canEdit || canRemove) ? (
        <div className={cn('flex gap-1 text-xs', big && 'gap-2')}>
          {canEdit ? (
            <Button
              size={big ? 'lg' : 'sm'}
              className={big ? 'h-12' : undefined}
              variant="ghost"
              onClick={() => setEditing(true)}
            >
              Edit
            </Button>
          ) : null}
          {canRemove ? (
            <ConfirmDialog
              trigger={
                <Button
                  size={big ? 'lg' : 'sm'}
                  className={big ? 'h-12' : undefined}
                  variant="ghost"
                >
                  Remove
                </Button>
              }
              title="Remove this post?"
              description="It will show as “Post removed” in the thread."
              confirmLabel="Remove"
              onConfirm={() =>
                remove.mutateAsync(post.id).catch((error: unknown) => {
                  toast.error(errorMessage(error));
                })
              }
            />
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function ThreadHeader({
  detail,
  backHref,
  big,
}: {
  detail: BoardThreadDetail;
  backHref: string;
  big: boolean;
}) {
  const { world } = useWorld();
  const { data: session } = useSession();
  const { gm, canWrite, previewing } = useBoardAbilities();
  const navigate = useNavigate();
  const { thread } = detail;
  const update = useUpdateThread(world.id, thread.id);
  const remove = useDeleteThread(world.id, thread.id);
  const follow = useSetFollowing(world.id, thread.id);
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(thread.title);
  const [category, setCategory] = useState<BoardCategory>(thread.category);
  const mine = thread.author?.id === session?.user.id;
  const alone = detail.posts.every((p) => p.removed || p.author?.id === session?.user.id);
  const canRename = canWrite && (gm || (mine && !thread.locked));
  const canDelete = canWrite && (gm || (mine && alone && !thread.locked));
  const change = (input: Parameters<typeof update.mutate>[0], then?: () => void) =>
    update.mutate(input, {
      onSuccess: then,
      onError: (error) => toast.error(errorMessage(error)),
    });
  const size = big ? 'lg' : 'sm';
  // In the companion every thread button is a full touch target (48 px), like a post's Edit and Remove.
  const tall = big ? 'min-h-12' : undefined;

  return (
    <header className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <h1 className="font-serif text-2xl font-semibold">{thread.title}</h1>
        <ThreadBadges thread={thread} />
      </div>
      <p className="text-sm text-muted-foreground">
        {BOARD_CATEGORY_LABELS[thread.category]} · started by {thread.author?.name ?? 'someone'}{' '}
        {timeAgo(thread.createdAt)}
      </p>
      {thread.gmOnly ? (
        <p className="text-sm text-primary">
          Only the GMs can see this thread. Players and readers cannot.
        </p>
      ) : null}
      {!previewing ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size={size}
            className={tall}
            variant="outline"
            aria-pressed={thread.following}
            disabled={follow.isPending}
            onClick={() =>
              follow.mutate(!thread.following, {
                onError: (error) => toast.error(errorMessage(error)),
              })
            }
          >
            {thread.following ? <BellRing /> : <BellOff />}{' '}
            {thread.following ? 'Following' : 'Not following'}
          </Button>
          <span className="text-xs text-muted-foreground">
            {thread.following
              ? 'You are told when someone replies. Tap to mute.'
              : 'Tap to be told when someone replies.'}
          </span>
        </div>
      ) : null}
      {canRename || canDelete || gm ? (
        <div className="flex flex-wrap gap-1.5">
          {gm ? (
            <>
              <Button
                size={size}
                className={tall}
                variant="outline"
                aria-pressed={thread.pinned}
                disabled={update.isPending}
                onClick={() => change({ pinned: !thread.pinned })}
              >
                <Pin /> {thread.pinned ? 'Unpin' : 'Pin'}
              </Button>
              <Button
                size={size}
                className={tall}
                variant="outline"
                aria-pressed={thread.locked}
                disabled={update.isPending}
                onClick={() => change({ locked: !thread.locked })}
              >
                <Lock /> {thread.locked ? 'Unlock' : 'Lock'}
              </Button>
              {thread.gmOnly ? (
                <ConfirmDialog
                  trigger={
                    <Button
                      size={size}
                      className={tall}
                      variant="outline"
                      aria-pressed
                      disabled={update.isPending}
                    >
                      <EyeOff /> Show to everyone
                    </Button>
                  }
                  title="Show this thread to everyone?"
                  description="Everyone in the world will be able to read every post in it, including what was written while it was for GMs only."
                  confirmLabel="Show to everyone"
                  destructive={false}
                  onConfirm={() => change({ gmOnly: false })}
                />
              ) : (
                <Button
                  size={size}
                  className={tall}
                  variant="outline"
                  aria-pressed={false}
                  disabled={update.isPending}
                  onClick={() => change({ gmOnly: true })}
                >
                  <EyeOff /> GMs only
                </Button>
              )}
            </>
          ) : null}
          {canRename ? (
            <Button
              size={size}
              className={tall}
              variant="outline"
              onClick={() => setRenaming((v) => !v)}
            >
              Rename
            </Button>
          ) : null}
          {canDelete ? (
            <ConfirmDialog
              trigger={
                <Button size={size} className={tall} variant="outline">
                  Delete thread
                </Button>
              }
              title="Delete this thread?"
              description="The whole thread disappears from the board for everyone."
              onConfirm={() =>
                remove.mutateAsync().then(
                  () => void navigate(backHref),
                  (error: unknown) => {
                    toast.error(errorMessage(error));
                  },
                )
              }
            />
          ) : null}
        </div>
      ) : null}
      {renaming ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (title.trim()) change({ title, category }, () => setRenaming(false));
          }}
        >
          <div className="min-w-48 flex-1 space-y-1">
            <Label htmlFor="rename-title">Title</Label>
            <Input
              id="rename-title"
              value={title}
              maxLength={MAX_BOARD_TITLE_LENGTH}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>
          <NativeSelect
            aria-label="Kind"
            className="w-40"
            value={category}
            onChange={(event) => setCategory(event.target.value as BoardCategory)}
          >
            {BOARD_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {BOARD_CATEGORY_LABELS[c]}
              </option>
            ))}
          </NativeSelect>
          <Button type="submit" size="sm" disabled={update.isPending || !title.trim()}>
            Save
          </Button>
        </form>
      ) : null}
    </header>
  );
}

/** One thread: its posts in order, and a box to reply. Opening it marks it read. */
export function ThreadView({
  threadId,
  backHref,
  big = false,
}: {
  threadId: string;
  backHref: string;
  big?: boolean;
}) {
  const { world } = useWorld();
  const { gm, canWrite, previewing, reader } = useBoardAbilities();
  const query = useBoardThread(world.id, threadId);
  const people = useBoardPeople(world.id, threadId);
  const create = useCreatePost(world.id, threadId);
  const markRead = useMarkThreadRead(world.id);
  // A new reply box after each reply sent, so the old words are cleared (and not when others post).
  const [replies, setReplies] = useState(0);
  const [params] = useSearchParams();
  const wanted = params.get('post');
  const detail = query.data;
  const unread = detail?.thread.unread ?? 0;
  const lastPostAt = detail?.thread.lastPostAt;

  // Opening a thread, and new posts arriving while it is open, mark it read. A preview changes nothing.
  useEffect(() => {
    if (detail && !previewing && unread > 0) markRead.mutate(threadId);
    // `markRead` is a new object each render; only a change in what is unread matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, unread, lastPostAt, previewing]);

  // A link from a notification or a search result opens at that post. It runs once the post is
  // there: a thread already in the cache may only get the new reply when it refreshes. Later
  // refreshes must not pull the page back.
  const hasWanted = !!wanted && !!detail?.posts.some((post) => post.id === wanted);
  useEffect(() => {
    if (!wanted || !hasWanted) return;
    document.getElementById(`post-${wanted}`)?.scrollIntoView({ block: 'center' });
  }, [wanted, hasWanted]);

  if (query.isPending) return <PageSpinner />;
  if (query.error || !detail) {
    const gone = query.error instanceof ApiError && query.error.status === 404;
    return (
      <EmptyState
        icon={<MessagesSquare />}
        title={gone ? 'This thread is not here' : 'Could not load it'}
      >
        <p>
          {gone
            ? 'It may have been removed, or it is not shared with you.'
            : errorMessage(query.error)}
        </p>
        <Link to={backHref} className="mt-3 block text-primary underline">
          Back to the board
        </Link>
      </EmptyState>
    );
  }

  const { thread } = detail;
  const canReply = canWrite && (gm || !thread.locked);
  return (
    <div className="space-y-4">
      <Link
        to={backHref}
        className={cn(
          'inline-flex items-center gap-0.5 text-sm text-muted-foreground hover:text-foreground',
          big && 'min-h-11',
        )}
      >
        <ChevronLeft className="size-4" /> All threads
      </Link>
      <ThreadHeader detail={detail} backHref={backHref} big={big} />
      <div className="space-y-3">
        {detail.posts.map((post) => (
          <PostView key={post.id} post={post} detail={detail} locked={thread.locked} big={big} />
        ))}
      </div>
      {canReply ? (
        <BoardComposer
          key={replies}
          people={people.data ?? []}
          placeholder="Write a reply"
          submitLabel="Reply"
          busy={create.isPending}
          big={big}
          onSubmit={(body, asCharacterId) =>
            create.mutate(
              { body, asCharacterId },
              {
                onSuccess: () => setReplies((n) => n + 1),
                onError: (error) => toast.error(errorMessage(error)),
              },
            )
          }
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          {previewing
            ? 'You are previewing the world as someone else. Switch back to write here.'
            : reader
              ? 'Readers can read the board but not write on it.'
              : thread.locked
                ? 'This thread is locked. A GM can open it again.'
                : null}
        </p>
      )}
      {create.isPending ? <Spinner /> : null}
    </div>
  );
}
