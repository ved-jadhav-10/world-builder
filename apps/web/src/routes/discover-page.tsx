import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { DiscoverSort } from '@atlas/shared';
import { wikiImageUrl } from '@/api/wiki-queries';
import { useDiscover } from '@/api/wiki-publishing-queries';
import { Brand } from '@/components/brand';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/inputs';
import { EmptyState, PageSpinner } from '@/components/ui/misc';
import { WorldCover } from '@/components/world-cover';
import { useSession } from '@/lib/auth-client';
import { timeAgo } from '@/lib/utils';

const PAGE = 24;

/**
 * The discover page: worlds whose owners chose to list their public wiki. Open to everyone, no
 * account needed. Each card opens the world's wiki.
 */
export function Component() {
  const session = useSession();
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<DiscoverSort>('recent');
  const [offset, setOffset] = useState(0);
  const found = useDiscover({ sort, q: search, offset });
  const data = found.data;

  // Searching waits for a pause in typing, and starts again from the first page.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(typed.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [typed]);

  useEffect(() => {
    document.title = 'Discover worlds · Atlas & Ink';
    return () => {
      document.title = 'Atlas & Ink';
    };
  }, []);

  return (
    <div className="min-h-dvh">
      <header className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-4 px-4">
        <Brand />
        {session.data ? (
          <Button asChild variant="ghost" size="sm">
            <Link to="/following">Wikis you follow</Link>
          </Button>
        ) : (
          <Button asChild variant="outline" size="sm">
            <Link to="/sign-in?next=%2Fdiscover">Sign in</Link>
          </Button>
        )}
      </header>
      <main className="mx-auto max-w-5xl px-4 pb-16 pt-8">
        <h1 className="font-serif text-5xl font-medium">Discover worlds</h1>
        <p className="mt-2 max-w-xl text-muted-foreground">
          Worlds whose authors chose to list their public wiki. Each wiki is spoiler-safe: you say
          how far you have read.
        </p>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <label className="relative block min-w-56 flex-1 sm:max-w-xs">
            <span className="sr-only">Search by name</span>
            <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" />
            <Input
              className="pl-9"
              placeholder="Search by name…"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">Sort by</span>
            <NativeSelect
              className="h-9 w-auto"
              value={sort}
              onChange={(event) => {
                setSort(event.target.value as DiscoverSort);
                setOffset(0);
              }}
            >
              <option value="recent">Recently updated</option>
              <option value="followed">Most followed</option>
            </NativeSelect>
          </label>
        </div>

        <div className="mt-8">
          {!data ? (
            found.isError ? (
              <p className="text-muted-foreground">The list could not be loaded. Try again soon.</p>
            ) : (
              <PageSpinner />
            )
          ) : !data.available ? (
            <EmptyState title="Public wikis are switched off">
              <p>This server is not showing public wikis right now.</p>
            </EmptyState>
          ) : data.items.length === 0 ? (
            <EmptyState title={search ? 'No world by that name' : 'Nothing listed yet'}>
              <p>
                {search
                  ? 'Try a shorter name.'
                  : 'Authors can list their world from World settings › Reader wiki.'}
              </p>
            </EmptyState>
          ) : (
            <>
              <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {data.items.map((world) => (
                  <li key={world.slug}>
                    <Link
                      to={`/wiki/${world.slug}`}
                      className="group flex h-full flex-col overflow-hidden rounded-xl border bg-card transition-colors hover:border-foreground/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      {world.coverImageId ? (
                        <img
                          src={wikiImageUrl(world.slug, world.coverImageId, 'thumbnail')}
                          alt=""
                          loading="lazy"
                          className="h-28 w-full border-b object-cover"
                        />
                      ) : (
                        <WorldCover seed={world.slug} className="h-28 border-b" />
                      )}
                      <div className="flex flex-1 flex-col p-5">
                        <h2 className="font-serif text-2xl font-medium">{world.name}</h2>
                        <p className="mt-2 line-clamp-4 flex-1 text-sm text-muted-foreground">
                          {world.description || 'No description yet.'}
                        </p>
                        <p className="mt-4 text-xs text-muted-foreground">
                          {world.entryCount} {world.entryCount === 1 ? 'entry' : 'entries'} ·{' '}
                          {world.followers} {world.followers === 1 ? 'follower' : 'followers'} ·
                          updated {timeAgo(world.updatedAt)}
                        </p>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
              {data.total > PAGE ? (
                <nav className="mt-8 flex items-center justify-between" aria-label="Pages">
                  <Button
                    variant="outline"
                    disabled={offset === 0}
                    onClick={() => setOffset(Math.max(0, offset - PAGE))}
                  >
                    Previous
                  </Button>
                  <p className="text-sm text-muted-foreground">
                    {offset + 1} to {Math.min(offset + PAGE, data.total)} of {data.total}
                  </p>
                  <Button
                    variant="outline"
                    disabled={offset + PAGE >= data.total}
                    onClick={() => setOffset(offset + PAGE)}
                  >
                    Next
                  </Button>
                </nav>
              ) : null}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
