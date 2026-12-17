import { BellRing, Check } from 'lucide-react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { errorMessage } from '@/api/client';
import {
  useMarkWikiUpdatesRead,
  useSetFollowEmail,
  useUnfollowWiki,
  useWikiUpdates,
} from '@/api/wiki-publishing-queries';
import { followStatusLabel } from '@atlas/shared';
import { Brand } from '@/components/brand';
import { Button } from '@/components/ui/button';
import { EmptyState, PageSpinner } from '@/components/ui/misc';
import { cn, timeAgo } from '@/lib/utils';

/**
 * Wikis you follow: new entries in the public wikis you chose to follow, and the choice of a daily
 * email for each. These are public wikis, so every line here is something anyone could read.
 */
export function Component() {
  const updates = useWikiUpdates();
  const markRead = useMarkWikiUpdatesRead();
  const unfollow = useUnfollowWiki();
  const setEmail = useSetFollowEmail();
  const data = updates.data;

  async function run(action: () => Promise<unknown>, done: string) {
    try {
      await action();
      toast.success(done);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <div className="min-h-dvh">
      <header className="mx-auto flex h-16 max-w-3xl items-center justify-between gap-4 px-4">
        <Brand to="/" />
        <Button asChild variant="ghost" size="sm">
          <Link to="/discover">Discover worlds</Link>
        </Button>
      </header>
      <main className="mx-auto max-w-3xl px-4 pb-16 pt-8">
        <h1 className="font-serif text-4xl font-medium">Wikis you follow</h1>
        <p className="mt-2 text-muted-foreground">
          New entries from the public wikis you follow. Follow a wiki from its page.
        </p>

        {!data ? (
          <div className="mt-8">
            <PageSpinner />
          </div>
        ) : data.worlds.length === 0 ? (
          <div className="mt-8">
            <EmptyState icon={<BellRing />} title="You follow no wikis yet">
              <p>
                Open a public wiki and press Follow, or{' '}
                <Link to="/discover" className="underline underline-offset-4">
                  look around
                </Link>
                .
              </p>
            </EmptyState>
          </div>
        ) : (
          <>
            <section className="mt-8 space-y-3" aria-labelledby="followed-heading">
              <h2 id="followed-heading" className="font-serif text-xl font-medium">
                Your wikis
              </h2>
              <ul className="divide-y rounded-xl border bg-card">
                {data.worlds.map((world) => (
                  <li
                    key={world.slug}
                    className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3"
                  >
                    {world.status === 'open' ? (
                      <Link
                        to={`/wiki/${world.slug}`}
                        className="min-w-40 flex-1 truncate font-medium hover:text-primary"
                      >
                        {world.name}
                      </Link>
                    ) : (
                      // A shut wiki gets no link and no name, only what is left of its address.
                      <span className="min-w-40 flex-1 truncate">
                        <span className="block truncate font-medium text-muted-foreground">
                          {followStatusLabel(world.status)}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {world.slug}
                        </span>
                      </span>
                    )}
                    {/* A shut wiki sends no digest, so there is nothing to turn on or off. */}
                    {world.status === 'open' ? (
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          className="size-4 accent-primary"
                          checked={world.emailDigest}
                          disabled={setEmail.isPending}
                          onChange={(event) =>
                            void run(
                              () =>
                                setEmail.mutateAsync({
                                  slug: world.slug,
                                  emailDigest: event.target.checked,
                                }),
                              event.target.checked ? 'You will get a daily email' : 'No emails',
                            )
                          }
                        />
                        Email me a daily summary
                      </label>
                    ) : null}
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={unfollow.isPending}
                      onClick={() =>
                        void run(
                          () => unfollow.mutateAsync(world.slug),
                          world.name
                            ? `You no longer follow ${world.name}`
                            : 'You no longer follow that wiki',
                        )
                      }
                    >
                      Unfollow
                    </Button>
                  </li>
                ))}
              </ul>
            </section>

            <section className="mt-10 space-y-3" aria-labelledby="new-heading">
              <div className="flex items-center justify-between gap-3">
                <h2 id="new-heading" className="font-serif text-xl font-medium">
                  New entries
                </h2>
                {data.unread > 0 ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={markRead.isPending}
                    onClick={() => markRead.mutate()}
                  >
                    <Check /> Mark all as read
                  </Button>
                ) : null}
              </div>
              {data.items.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Nothing new yet. You will see an entry here when its author makes it public.
                </p>
              ) : (
                <ul className="divide-y rounded-xl border bg-card">
                  {data.items.map((item) => (
                    <li key={item.id}>
                      <Link
                        to={`/wiki/${item.world.slug}/e/${item.entry.id}`}
                        className="flex items-baseline gap-3 px-4 py-3 hover:bg-muted/50"
                      >
                        <span
                          className={cn(
                            'mt-1.5 size-2 shrink-0 self-start rounded-full',
                            item.unread ? 'bg-primary' : 'bg-transparent',
                          )}
                          aria-label={item.unread ? 'New' : undefined}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{item.entry.name}</span>
                          <span className="block truncate text-sm text-muted-foreground">
                            New in {item.world.name}
                          </span>
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {timeAgo(item.at)}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
