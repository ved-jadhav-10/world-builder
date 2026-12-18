import { Search, Star } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import type { DiscoverSort, DiscoverWorld, FeaturedDiscoverWorld } from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useChallenges, useIsAdmin, useSetFeatured } from '@/api/challenge-queries';
import { wikiImageUrl } from '@/api/wiki-queries';
import { useDiscover } from '@/api/wiki-publishing-queries';
import { ChallengeCard, PromptOfTheDay, PublicHeader } from '@/components/challenge-parts';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { Input, Label, NativeSelect } from '@/components/ui/inputs';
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
  const isAdmin = useIsAdmin(Boolean(session.data));
  const running = (useChallenges().data?.items ?? []).filter((item) => item.status === 'running');
  const featuredSlugs = new Set((data?.featured ?? []).map((world) => world.slug));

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
      <PublicHeader here="discover" />
      <main className="mx-auto max-w-5xl px-4 pb-16 pt-8">
        <h1 className="font-serif text-5xl font-medium">Discover worlds</h1>
        <p className="mt-2 max-w-xl text-muted-foreground">
          Worlds whose authors chose to list their public wiki. Each wiki is spoiler-safe: you say
          how far you have read.
        </p>

        {data?.available && data.featured.length > 0 ? (
          <section className="mt-8" aria-labelledby="featured-heading">
            <h2
              id="featured-heading"
              className="flex items-center gap-2 font-serif text-2xl font-medium"
            >
              <Star className="size-5 text-primary" /> Featured
            </h2>
            <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {data.featured.map((world) => (
                <li key={world.slug}>
                  <WorldCard world={world} />
                  {isAdmin ? <AdminFeature slug={world.slug} featured note={world.note} /> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <div className="mt-8 grid gap-4 lg:grid-cols-2">
          <PromptOfTheDay />
          {running.length > 0 ? (
            <section aria-labelledby="running-challenges" className="space-y-3">
              <h2 id="running-challenges" className="font-serif text-xl font-medium">
                Challenges running now
              </h2>
              <ul className="space-y-3">
                {running.slice(0, 3).map((challenge) => (
                  <li key={challenge.id}>
                    <ChallengeCard challenge={challenge} />
                  </li>
                ))}
              </ul>
              {running.length > 3 ? (
                <Link to="/challenges" className="text-sm underline underline-offset-4">
                  All challenges
                </Link>
              ) : null}
            </section>
          ) : null}
        </div>

        <h2 className="mt-10 font-serif text-2xl font-medium">All worlds</h2>
        <div className="mt-4 flex flex-wrap items-center gap-3">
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

        <div className="mt-6">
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
                    <WorldCard world={world} />
                    {isAdmin ? (
                      <AdminFeature slug={world.slug} featured={featuredSlugs.has(world.slug)} />
                    ) : null}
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

/** A world on the discover page: its picture, name, a few lines and its numbers. Opens its wiki. */
function WorldCard({ world }: { world: DiscoverWorld | FeaturedDiscoverWorld }) {
  const note = 'note' in world ? world.note : '';
  return (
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
        <h3 className="font-serif text-2xl font-medium">{world.name}</h3>
        {note ? <p className="mt-1 text-sm font-medium text-primary">{note}</p> : null}
        <p className="mt-2 line-clamp-4 flex-1 text-sm text-muted-foreground">
          {world.description || 'No description yet.'}
        </p>
        <p className="mt-4 text-xs text-muted-foreground">
          {world.entryCount} {world.entryCount === 1 ? 'entry' : 'entries'} · {world.followers}{' '}
          {world.followers === 1 ? 'follower' : 'followers'} · updated {timeAgo(world.updatedAt)}
        </p>
      </div>
    </Link>
  );
}

/** Site administrators only: put a world on the Featured row (with a short note), or take it off. */
function AdminFeature({
  slug,
  featured,
  note = '',
}: {
  slug: string;
  featured: boolean;
  note?: string;
}) {
  const set = useSetFeatured();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(note);

  async function save(next: boolean, withNote = '') {
    try {
      await set.mutateAsync({ slug, featured: next, note: withNote });
      toast.success(next ? 'Featured' : 'Taken off the Featured row');
      setOpen(false);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <div className="mt-1.5 flex flex-wrap gap-2">
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button variant="outline" size="sm">
            {featured ? 'Edit the note' : 'Feature'}
          </Button>
        </DialogTrigger>
        <DialogContent
          title={featured ? 'Edit the featured note' : 'Feature this world'}
          description="It shows first on this page, with your note, for as long as the wiki stays open and listed."
        >
          <div className="space-y-1.5">
            <Label htmlFor={`note-${slug}`}>Short note (optional)</Label>
            <Input
              id={`note-${slug}`}
              value={text}
              maxLength={200}
              onChange={(event) => setText(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button onClick={() => void save(true, text)} disabled={set.isPending}>
              {featured ? 'Save' : 'Feature it'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {featured ? (
        <Button variant="ghost" size="sm" disabled={set.isPending} onClick={() => void save(false)}>
          Take off the row
        </Button>
      ) : null}
    </div>
  );
}
