import { AtSign, Bell, CornerDownRight } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import type { NotificationItem } from '@atlas/shared';
import {
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotifications,
  useUnreadNotifications,
} from '@/api/notification-queries';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/misc';
import { cn, timeAgo } from '@/lib/utils';
import { useWorld } from '@/lib/world-context';

/**
 * "Pippa mentioned you on Aldric", "Pippa replied in a thread you are in on Aldric" or "Pippa
 * mentioned you in Plans for Saturday on the party board".
 */
function sentence(item: NotificationItem): string {
  const who = item.actor?.name ?? 'Someone';
  if (item.subject.kind === 'board') {
    return item.kind === 'mention'
      ? `${who} mentioned you in ${item.subject.title} on the party board`
      : `${who} replied in ${item.subject.title} on the party board`;
  }
  const where =
    item.subject.kind === 'scene'
      ? `the scene ${item.subject.title}`
      : item.subject.kind === 'canvas'
        ? `the board ${item.subject.title}`
        : item.subject.title;
  return item.kind === 'mention'
    ? `${who} mentioned you on ${where}`
    : `${who} replied in a thread you are in on ${where}`;
}

/** Where the notification points: the entry or scene, opening the comment, or the board post. */
function linkFor(base: string, item: NotificationItem): string {
  if (item.subject.kind === 'board') return `${base}/board/${item.subject.id}?post=${item.postId}`;
  const path =
    item.subject.kind === 'entity'
      ? `${base}/e/${item.subject.id}`
      : item.subject.kind === 'canvas'
        ? `${base}/boards/${item.subject.id}`
        : `${base}/manuscript/s/${item.subject.id}`;
  return `${path}?comment=${item.commentId}`;
}

/**
 * A bell with the number of unread notifications. It opens a list of what people said to you:
 * mentions on the party board (everyone in the world), and, for people who can comment, mentions
 * and answers in comments. It is left out of a preview, which shows another person's view.
 */
export function NotificationsBell({ className }: { className?: string }) {
  const { world, base, previewing } = useWorld();
  const shown = !previewing;
  const [open, setOpen] = useState(false);
  const unread = useUnreadNotifications(world.id, shown);
  const list = useNotifications(world.id, shown && open);
  const markRead = useMarkNotificationRead(world.id);
  const markAll = useMarkAllNotificationsRead(world.id);
  if (!shown) return null;

  const count = unread.data ?? 0;
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  const label =
    count === 0 ? 'Notifications' : `Notifications, ${count > 99 ? 'more than 99' : count} unread`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          title="Notifications"
          className={cn('relative', className)}
        >
          <Bell />
          {count > 0 ? (
            <span
              aria-hidden
              className="absolute -right-0.5 -top-0.5 flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-4 text-primary-foreground"
            >
              {count > 99 ? '99+' : count}
            </span>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[22rem] max-w-[calc(100vw-1.5rem)]">
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <h2 className="text-sm font-semibold">Notifications</h2>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            disabled={count === 0 || markAll.isPending}
            onClick={() => markAll.mutate()}
          >
            Mark all read
          </Button>
        </div>
        {list.isPending ? (
          <div className="flex justify-center p-6">
            <Spinner />
          </div>
        ) : items.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">
            Nothing yet. You will see it here when someone mentions you on the party board or in a
            comment.
          </p>
        ) : (
          <ul aria-label="Notifications" className="max-h-96 divide-y overflow-y-auto">
            {items.map((item) => (
              <li key={item.id}>
                <Link
                  to={linkFor(base, item)}
                  onClick={() => {
                    if (!item.readAt) markRead.mutate(item.id);
                    setOpen(false);
                  }}
                  className={cn(
                    'flex gap-2.5 px-3 py-2.5 text-sm outline-none hover:bg-muted focus-visible:bg-muted',
                    !item.readAt && 'bg-primary/5',
                  )}
                >
                  <span className="mt-0.5 text-muted-foreground">
                    {item.kind === 'mention' ? (
                      <AtSign className="size-4" />
                    ) : (
                      <CornerDownRight className="size-4" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={cn('block', !item.readAt && 'font-medium')}>
                      {sentence(item)}
                    </span>
                    {item.excerpt ? (
                      <span className="line-clamp-2 block text-muted-foreground">
                        {item.excerpt}
                      </span>
                    ) : null}
                    <span className="block text-xs text-muted-foreground">
                      {timeAgo(item.createdAt)}
                      {!item.readAt ? <span className="sr-only"> (unread)</span> : null}
                    </span>
                  </span>
                  {!item.readAt ? (
                    <span aria-hidden className="mt-1.5 size-2 shrink-0 rounded-full bg-primary" />
                  ) : null}
                </Link>
              </li>
            ))}
          </ul>
        )}
        {list.hasNextPage ? (
          <div className="border-t p-2">
            <Button
              variant="ghost"
              size="sm"
              className="w-full"
              disabled={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            >
              Show more
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
