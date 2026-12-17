import {
  Crown,
  FilePlus,
  FileImage,
  History,
  LogOut,
  Map as MapIcon,
  MessageSquare,
  MessagesSquare,
  Pencil,
  PenLine,
  StickyNote,
  Trash2,
  UserCog,
  UserMinus,
  UserPlus,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { groupActivityByDay, type ActivityItem, type ActivityKind } from '@atlas/shared';
import { useActivity } from '@/api/activity-queries';
import { EntityIcon } from '@/components/entity-icon';
import { Button } from '@/components/ui/button';
import { EmptyState, PageSpinner, Spinner } from '@/components/ui/misc';
import { useSession } from '@/lib/auth-client';
import { getActivitySeen, isNewerThan, markActivitySeen } from '@/lib/activity-seen';
import { useWorld } from '@/lib/world-context';

const KIND_ICONS: Record<ActivityKind, LucideIcon> = {
  entry_created: FilePlus,
  entry_edited: Pencil,
  entry_updated: Pencil,
  entry_trashed: Trash2,
  scene_created: PenLine,
  scene_edited: PenLine,
  comment_added: MessageSquare,
  handout_shown: FileImage,
  map_created: MapIcon,
  board_created: StickyNote,
  board_thread_started: MessagesSquare,
  member_joined: UserPlus,
  member_role_changed: UserCog,
  member_removed: UserMinus,
  member_left: LogOut,
  member_ownership_transferred: Crown,
};

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** What changed in the world, newest first, in the words each audience is allowed to read. */
export function ActivityPage() {
  const { world, base, audience, typeByKey, canEdit } = useWorld();
  const { data: session } = useSession();
  const me = session?.user.id ?? null;
  const feed = useActivity(world.id, audience);
  // What had been seen before this visit, so what is new since can be marked.
  const [seenBefore] = useState(() => getActivitySeen(world.id));

  const items = useMemo(() => feed.data?.pages.flatMap((page) => page.items) ?? [], [feed.data]);
  const days = useMemo(() => groupActivityByDay(items, new Date()), [items]);
  const newest = items[0]?.at;
  useEffect(() => {
    if (newest) markActivitySeen(world.id, newest);
  }, [newest, world.id]);

  // Your own actions are not news to you. Older handouts have no actor on record, so they count.
  const isNew = (item: ActivityItem) =>
    isNewerThan(item.at, seenBefore) && (!me || item.actor?.id !== me);
  const newCount = items.filter(isNew).length;

  const linkFor = (item: ActivityItem): string | null => {
    const { subject, kind } = item;
    if (kind === 'entry_trashed') return `${base}/trash`;
    switch (subject.kind) {
      case 'entity':
        return `${base}/e/${subject.id}`;
      case 'scene':
        return `${base}/manuscript/s/${subject.id}`;
      case 'map':
        return `${base}/atlas/${subject.id}`;
      case 'board':
        return `${base}/boards/${subject.id}`;
      case 'handout':
        return `${base}/handouts?open=${subject.id}`;
      case 'thread':
        return `${base}/board/${subject.id}`;
      case 'member':
        return canEdit ? `${base}/settings/people` : null;
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <p className="text-sm font-medium text-muted-foreground">Keeping up</p>
        <h1 className="font-serif text-3xl font-semibold">Activity</h1>
        <p className="mt-1 text-muted-foreground">
          What has changed in this world lately.
          {audience === 'gm'
            ? ' Edits come from each entry’s version history, so a long stretch of writing shows as one item, dated when it began.'
            : ' You are told what was updated, not who changed it or how.'}
        </p>
        {newCount > 0 ? (
          <p className="mt-2 text-sm font-medium text-primary">
            {newCount === 1 ? '1 thing' : `${newCount} things`} new since your last visit
          </p>
        ) : null}
      </div>

      {feed.isPending ? (
        <PageSpinner />
      ) : items.length === 0 ? (
        <EmptyState icon={<History />} title="Nothing yet">
          <p>Changes to entries, comments and handouts will show up here as they happen.</p>
        </EmptyState>
      ) : (
        <div className="space-y-6">
          {days.map((day) => (
            <section key={day.key} aria-label={day.label}>
              <h2 className="mb-2 text-sm font-medium text-muted-foreground">{day.label}</h2>
              <ul className="divide-y rounded-xl border">
                {day.items.map((item) => {
                  const Icon = KIND_ICONS[item.kind];
                  const type = item.subject.typeKey
                    ? typeByKey.get(item.subject.typeKey)
                    : undefined;
                  const to = linkFor(item);
                  const row = (
                    <>
                      <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground [&_svg]:size-4">
                        <Icon />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm">{item.summary}</span>
                        {type ? (
                          <span className="mt-0.5 inline-flex items-center gap-1 text-xs text-muted-foreground">
                            <EntityIcon icon={type.icon} color={type.color} className="size-3" />
                            {type.name}
                          </span>
                        ) : null}
                      </span>
                      {isNew(item) ? (
                        <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                          New
                        </span>
                      ) : null}
                      <time
                        dateTime={item.at}
                        className="shrink-0 text-xs tabular-nums text-muted-foreground"
                      >
                        {time(item.at)}
                      </time>
                    </>
                  );
                  return (
                    <li key={item.id}>
                      {to ? (
                        <Link
                          to={to}
                          className="flex items-start gap-3 p-3 transition-colors hover:bg-muted/60"
                        >
                          {row}
                        </Link>
                      ) : (
                        <div className="flex items-start gap-3 p-3">{row}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}

          {feed.hasNextPage ? (
            <div className="flex justify-center">
              <Button
                variant="outline"
                onClick={() => void feed.fetchNextPage()}
                disabled={feed.isFetchingNextPage}
              >
                {feed.isFetchingNextPage ? <Spinner /> : null} Show more
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

export { ActivityPage as Component };
