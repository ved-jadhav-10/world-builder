import { ArrowLeft, CalendarRange, Lock, Map as MapIcon, Network, Search } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Link,
  Outlet,
  useLocation,
  useNavigate,
  useOutletContext,
  useParams,
  useSearchParams,
} from 'react-router';
import { READER_END, READER_START, startingProgress, type WikiProgress } from '@atlas/shared';
import { ApiError, errorMessage } from '@/api/client';
import {
  useWikiEntry,
  useWikiGraph,
  useSaveWikiProgress,
  useSavedWikiProgress,
  useWikiHome,
  useWikiMap,
  useWikiMaps,
  useWikiTimeline,
  prefetchWikiMap,
  useWikiPageUnlock,
  useWikiUnlock,
  wikiImageUrl,
  WikiLockedError,
  type WikiHomeData,
} from '@/api/wiki-queries';
import { reportWikiView } from '@/api/wiki-publishing-queries';
import { BrandMark } from '@/components/brand';
import { EntityIcon } from '@/components/entity-icon';
import { RichTextView } from '@/components/rich-text-view';
import { Button } from '@/components/ui/button';
import { Input, Label, NativeSelect } from '@/components/ui/inputs';
import { PageSpinner } from '@/components/ui/misc';
import { WikiFollowButton } from '@/components/wiki-follow-button';
import { WikiGraphView } from '@/components/wiki-graph-view';
import { MapTransitionStage } from '@/components/atlas/map-transition-stage';
import { WikiMapViewer } from '@/components/wiki-map-view';
import type { MapSpotApi } from '@/lib/map-spot';
import { findSpot, isPlainClick, spotVisible } from '@/lib/map-transition';
import { chosenSpotOf } from '@/lib/map-transition-store';
import { useOpenFromSpot } from '@/lib/use-open-from-spot';
import { hasRichText } from '@/lib/rich-text';
import { wikiPageReady } from '@/lib/wiki-handoff';

/*
 * The reader wiki: the public, read-only companion to a world. The one control that matters is
 * "I have read up to": everything on the page is worked out for that chapter by the server, so a
 * reader can browse freely without meeting anything from later in the book.
 */

interface WikiContext {
  slug: string;
  home: WikiHomeData;
  progress: WikiProgress;
  /** Keeps the reader's chapter in a link to another wiki page. */
  href: (path?: string) => string;
}

const useWiki = () => useOutletContext<WikiContext>();

/**
 * What every wiki page tells the browser once it has its content: the tab title, in the same
 * words the server puts in the page it sends first (modules/wiki/seo.ts), so the title does not
 * change when the app takes over; and that the server's page can now be swapped for this one (see
 * lib/wiki-handoff.ts). `title` is null while the page is still loading.
 */
function useWikiPage(title: string | null, ready = title !== null) {
  useEffect(() => {
    if (title) document.title = title;
  }, [title]);
  useEffect(() => {
    if (ready) wikiPageReady();
  }, [ready]);
}

/**
 * The reader's chapter. A chapter in the address wins (a link someone sent), then the place saved
 * for a signed-in reader (on any device), then what this device remembers. A place is only ever
 * saved when the reader picks one, forward or back; opening a link or a page never saves anything.
 */
function useProgress(slug: string) {
  const [params, setParams] = useSearchParams();
  const key = `atlas-wiki-${slug}`;
  const address = params.get('ch');
  const device = useMemo(() => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }, [key]);
  const saved = useSavedWikiProgress(slug);
  const save = useSaveWikiProgress(slug);
  const progress = startingProgress({ address, saved: saved.data?.chapter, device });
  const signedIn = saved.data?.signedIn === true;
  const set = (next: WikiProgress) => {
    try {
      localStorage.setItem(key, next);
    } catch {
      // Not remembered in a private window; the address still carries it.
    }
    if (signedIn) save.mutate(next);
    setParams(
      (current) => {
        current.set('ch', next);
        return current;
      },
      { replace: true },
    );
  };
  // Held until the saved place is known, so the page never flashes the wrong chapter first.
  const waiting = address === null && saved.isPending;
  return { progress, set, signedIn, waiting };
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto flex min-h-dvh max-w-3xl flex-col px-5 pb-10 pt-8 sm:px-8">
      {children}
      <footer className="mt-auto pt-16 text-sm text-muted-foreground">
        <Link to="/" className="inline-flex items-center gap-1.5 hover:text-foreground">
          <BrandMark className="size-4!" /> Kept in Atlas &amp; Ink
        </Link>
      </footer>
    </div>
  );
}

function PasswordGate({ slug, worldName }: { slug: string; worldName: string }) {
  const unlock = useWikiUnlock(slug);
  const [error, setError] = useState('');
  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    try {
      await unlock.mutateAsync(String(new FormData(event.currentTarget).get('password')));
    } catch (problem) {
      setError(errorMessage(problem));
    }
  }
  return (
    <Shell>
      <div className="my-auto max-w-sm">
        <Lock className="size-6 text-muted-foreground" />
        <h1 className="mt-4 font-serif text-4xl font-medium">{worldName}</h1>
        <p className="mt-2 text-muted-foreground">
          This wiki is for invited readers. Enter the password you were given.
        </p>
        <form onSubmit={onSubmit} className="mt-6 space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="wiki-password">Password</Label>
            <Input
              id="wiki-password"
              name="password"
              type="password"
              autoComplete="off"
              data-lpignore="true"
              data-1p-ignore
              required
              autoFocus
            />
          </div>
          {error ? <p className="text-[13px] text-destructive">{error}</p> : null}
          <Button type="submit" disabled={unlock.isPending}>
            Open the wiki
          </Button>
        </form>
      </div>
    </Shell>
  );
}

export function WikiLayout() {
  const { slug = '' } = useParams();
  const { progress, set: setProgress, signedIn, waiting } = useProgress(slug);
  const home = useWikiHome(slug, progress, !waiting);
  const { pathname } = useLocation();
  const shown = Boolean(home.data);

  // Tells the server which page was opened, for the owner's reader count: a kind of page and an
  // entry or map id, nothing about the reader. Once per page shown, after the wiki has opened.
  useEffect(() => {
    if (!shown) return;
    const rest = pathname.replace(`/wiki/${slug}`, '').split('/').filter(Boolean);
    const [part, id] = rest;
    if (!part) reportWikiView(slug, { kind: 'home' });
    else if (part === 'e' && id) reportWikiView(slug, { kind: 'entry', target: id });
    else if (part === 'maps') reportWikiView(slug, { kind: 'map', ...(id ? { target: id } : {}) });
    else if (part === 'timeline') reportWikiView(slug, { kind: 'timeline' });
    else if (part === 'connections') reportWikiView(slug, { kind: 'graph' });
  }, [shown, slug, pathname]);

  // Each page sets its own title; leaving the wiki puts the app's back.
  useEffect(
    () => () => {
      document.title = 'Atlas & Ink';
    },
    [],
  );
  // A wiki that cannot be shown (a password, or not found) is the page: nothing else is coming.
  useWikiPage(null, home.isError);

  if (home.error instanceof WikiLockedError) {
    return <PasswordGate slug={slug} worldName={home.error.worldName} />;
  }
  if (home.isError) {
    const missing = home.error instanceof ApiError && home.error.status === 404;
    return (
      <Shell>
        <div className="my-auto">
          <h1 className="font-serif text-4xl font-medium">
            {missing ? 'No wiki here' : 'The wiki could not be opened'}
          </h1>
          <p className="mt-2 text-muted-foreground">
            {missing
              ? 'There is no reader wiki at this address. Its author may have closed it.'
              : 'Try again in a moment.'}
          </p>
        </div>
      </Shell>
    );
  }
  if (waiting || !home.data) return <PageSpinner />;

  const { world, chapters } = home.data;
  // The server falls back to the start for a chapter it does not know; show what it used.
  const used = home.data.progress;
  const href = (path = '') => `/wiki/${slug}${path}?ch=${encodeURIComponent(used)}`;
  const context: WikiContext = { slug, home: home.data, progress: used, href };

  return (
    <Shell>
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4 border-b pb-5">
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground">A reader’s wiki</p>
          <Link to={href()} className="font-serif text-3xl font-medium leading-tight">
            {world.name}
          </Link>
          <div className="mt-2">
            <WikiFollowButton slug={slug} />
          </div>
        </div>
        {chapters.length ? (
          <div className="space-y-1">
            <Label htmlFor="wiki-progress">I have read up to</Label>
            <NativeSelect
              id="wiki-progress"
              className="h-9 w-auto min-w-44"
              value={used}
              onChange={(event) => setProgress(event.target.value)}
            >
              <option value={READER_START}>Nothing yet</option>
              {chapters.map((chapter) => (
                <option key={chapter.id} value={chapter.id}>
                  {chapter.label}
                </option>
              ))}
              <option value={READER_END}>The whole story</option>
            </NativeSelect>
            {signedIn ? (
              <p className="text-xs text-muted-foreground">Remembered on your account</p>
            ) : null}
          </div>
        ) : null}
      </header>
      <main className="pt-8">
        <Outlet context={context} />
      </main>
      {home.data.reportTo ? (
        <p className="pt-10 text-sm text-muted-foreground">
          Something here that should not be public?{' '}
          <a
            className="underline underline-offset-4"
            href={`mailto:${home.data.reportTo}?subject=${encodeURIComponent(`Report: wiki of ${world.name}`)}`}
          >
            Report this wiki
          </a>
          .
        </p>
      ) : null}
    </Shell>
  );
}

export function WikiHomePage() {
  const { home, href, progress } = useWiki();
  useWikiPage(`${home.world.name}: a reader's wiki`);
  const [filter, setFilter] = useState('');
  const wanted = filter.trim().toLowerCase();
  const entries = wanted
    ? home.entries.filter(
        (entry) =>
          entry.name.toLowerCase().includes(wanted) ||
          entry.aliases.some((alias) => alias.toLowerCase().includes(wanted)),
      )
    : home.entries;

  return (
    <div className="space-y-10">
      {home.world.intro || home.world.description ? (
        <p className="max-w-2xl font-serif text-[1.35rem] leading-snug">
          {home.world.intro || home.world.description}
        </p>
      ) : null}

      <p className="flex flex-wrap gap-x-6 gap-y-2">
        <Link
          to={href('/timeline')}
          className="inline-flex items-center gap-2 text-sm font-medium underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
        >
          <CalendarRange className="size-4" /> The timeline
        </Link>
        <Link
          to={href('/maps')}
          className="inline-flex items-center gap-2 text-sm font-medium underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
        >
          <MapIcon className="size-4" /> The maps
        </Link>
        <Link
          to={href('/connections')}
          className="inline-flex items-center gap-2 text-sm font-medium underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
        >
          <Network className="size-4" /> The connections
        </Link>
      </p>

      {home.entries.length === 0 ? (
        <p className="text-muted-foreground">
          {progress === READER_END
            ? 'Nothing has been published here yet.'
            : 'Nothing to show for this point in the story yet. Tell the wiki how far you have read, above.'}
        </p>
      ) : (
        <>
          <label className="relative block max-w-xs">
            <span className="sr-only">Find an entry by name</span>
            <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" />
            <Input
              className="pl-9"
              placeholder="Find a name…"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          </label>

          {home.types.map((type) => {
            const ofType = entries.filter((entry) => entry.typeKey === type.key);
            if (!ofType.length) return null;
            return (
              <section key={type.key} aria-labelledby={`wiki-${type.key}`}>
                <h2
                  id={`wiki-${type.key}`}
                  className="flex items-center gap-2 font-serif text-2xl font-medium"
                >
                  <EntityIcon icon={type.icon} color={type.color} /> {type.name}
                </h2>
                <ul className="mt-2 divide-y">
                  {ofType.map((entry) => (
                    <li key={entry.id}>
                      <Link
                        to={href(`/e/${entry.id}`)}
                        className="group block py-3 hover:text-primary"
                      >
                        <span className="font-serif text-xl">{entry.name}</span>
                        {entry.locked ? (
                          <Lock
                            className="ml-2 inline size-3.5 text-muted-foreground"
                            aria-label="Needs a password"
                          />
                        ) : null}
                        {entry.aliases.length ? (
                          <span className="ml-2 text-sm text-muted-foreground">
                            {entry.aliases.join(' · ')}
                          </span>
                        ) : null}
                        {entry.summary ? (
                          <span className="mt-0.5 block text-[15px] text-muted-foreground">
                            {entry.summary}
                          </span>
                        ) : null}
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
          {wanted && entries.length === 0 ? (
            <p className="text-muted-foreground">
              No entry by that name at this point in the story.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

/** A page with its own password the reader has not given: its name and type, and a way to enter it. */
function LockedEntry({
  slug,
  entryId,
  name,
  typeName,
  typeIcon,
  typeColor,
  back,
}: {
  slug: string;
  entryId: string;
  name: string;
  typeName: string;
  typeIcon: string;
  typeColor: string;
  back: React.ReactNode;
}) {
  const unlock = useWikiPageUnlock(slug, entryId);
  const [error, setError] = useState('');
  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    try {
      await unlock.mutateAsync(String(new FormData(event.currentTarget).get('password')));
    } catch (problem) {
      setError(errorMessage(problem));
    }
  }
  return (
    <article>
      {back}
      <header className="mt-6">
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <EntityIcon icon={typeIcon} color={typeColor} /> {typeName}
        </p>
        <h1 className="mt-1 font-serif text-5xl font-medium leading-none">{name}</h1>
      </header>
      <div className="mt-8 max-w-sm">
        <Lock className="size-6 text-muted-foreground" />
        <p className="mt-3 text-muted-foreground">
          This page is for invited readers. Enter the password you were given to read it.
        </p>
        <form onSubmit={onSubmit} className="mt-4 space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="wiki-page-password">Password</Label>
            <Input
              id="wiki-page-password"
              name="password"
              type="password"
              autoComplete="off"
              data-lpignore="true"
              data-1p-ignore
              required
            />
          </div>
          {error ? <p className="text-[13px] text-destructive">{error}</p> : null}
          <Button type="submit" disabled={unlock.isPending}>
            Open this page
          </Button>
        </form>
      </div>
    </article>
  );
}

export function WikiEntryPage() {
  const { entryId = '' } = useParams();
  const { slug, href, progress, home } = useWiki();
  const entry = useWikiEntry(slug, entryId, progress);
  useWikiPage(entry.data ? `${entry.data.name} | ${home.world.name}` : null, !entry.isPending);
  const chapter = home.chapters.find((c) => c.id === progress);

  if (entry.isError) {
    const missing = entry.error instanceof ApiError && entry.error.status === 404;
    return (
      <div>
        <Link to={href()} className="inline-flex items-center gap-1 text-sm text-muted-foreground">
          <ArrowLeft className="size-4" /> All entries
        </Link>
        <h1 className="mt-6 font-serif text-4xl font-medium">
          {missing ? 'Not at this point in the story' : 'This entry could not be opened'}
        </h1>
        <p className="mt-2 max-w-xl text-muted-foreground">
          {missing
            ? 'There is no entry here for a reader who has read this far. It may appear later in the book, or it may not be public.'
            : 'Try again in a moment.'}
        </p>
      </div>
    );
  }
  if (!entry.data) return <PageSpinner />;
  const data = entry.data;
  if (data.locked) {
    return (
      <LockedEntry
        slug={slug}
        entryId={entryId}
        name={data.name}
        typeName={data.type.name}
        typeIcon={data.type.icon}
        typeColor={data.type.color}
        back={
          <Link
            to={href()}
            className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-4" /> All entries
          </Link>
        }
      />
    );
  }
  const portrait = data.images.find((image) => image.isPortrait) ?? data.images[0];
  const others = data.images.filter((image) => image !== portrait);

  return (
    <article>
      <Link
        to={href()}
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> All entries
      </Link>

      <header className="mt-6">
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <EntityIcon icon={data.type.icon} color={data.type.color} /> {data.type.name}
          <span aria-hidden="true">·</span>
          <span>
            {progress === READER_END
              ? 'As at the end of the story'
              : chapter
                ? `As of ${chapter.label}`
                : 'As at the start of the story'}
          </span>
        </p>
        <h1 className="mt-1 font-serif text-5xl font-medium leading-none">{data.name}</h1>
        {data.aliases.length ? (
          <p className="mt-2 text-muted-foreground">Also known as {data.aliases.join(', ')}</p>
        ) : null}
      </header>

      <div className="mt-6 gap-8 sm:flex">
        <div className="min-w-0 flex-1">
          {data.summary ? (
            <p className="font-serif text-[1.35rem] leading-snug">{data.summary}</p>
          ) : null}
          {hasRichText(data.body) ? (
            <RichTextView doc={data.body} className="prose-ink prose-manuscript mt-6" />
          ) : null}
        </div>

        <aside className="mt-8 shrink-0 space-y-6 sm:mt-0 sm:w-60">
          {portrait ? (
            <figure>
              <img
                src={wikiImageUrl(slug, portrait.id, 'file')}
                alt={portrait.caption || data.name}
                width={portrait.width}
                height={portrait.height}
                className="w-full rounded-lg border"
              />
              {portrait.caption ? (
                <figcaption className="mt-1 text-[13px] text-muted-foreground">
                  {portrait.caption}
                </figcaption>
              ) : null}
            </figure>
          ) : null}
          {data.fields.length ? (
            <dl className="space-y-3 text-sm">
              {data.fields.map((field) => (
                <div key={field.key}>
                  <dt className="text-[13px] text-muted-foreground">{field.label}</dt>
                  <dd className="whitespace-pre-line">{field.text}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {data.links.length ? (
            <div className="text-sm">
              <h2 className="text-[13px] text-muted-foreground">Connections</h2>
              <ul className="mt-1 space-y-1.5">
                {data.links.map((link, index) => (
                  <li key={index}>
                    <span className="text-muted-foreground">{link.label}</span>{' '}
                    <Link
                      to={href(`/e/${link.other.id}`)}
                      className="font-medium underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
                    >
                      {link.other.name}
                    </Link>
                    {link.notes ? (
                      <span className="block text-[13px] text-muted-foreground">{link.notes}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </aside>
      </div>

      {others.length ? (
        <section className="mt-10" aria-label="Pictures">
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {others.map((image) => (
              <li key={image.id}>
                <a href={wikiImageUrl(slug, image.id, 'file')} target="_blank" rel="noreferrer">
                  <img
                    src={wikiImageUrl(slug, image.id, 'thumbnail')}
                    alt={image.caption || data.name}
                    loading="lazy"
                    className="aspect-square w-full rounded-lg border object-cover"
                  />
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </article>
  );
}

export function WikiTimelinePage() {
  const { slug, href, progress, home } = useWiki();
  const timeline = useWikiTimeline(slug, progress);
  useWikiPage(`The timeline | ${home.world.name}`, !timeline.isPending);
  const chapter = home.chapters.find((c) => c.id === progress);

  const back = (
    <Link
      to={href()}
      className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="size-4" /> All entries
    </Link>
  );
  if (timeline.isError) {
    return (
      <div>
        {back}
        <h1 className="mt-6 font-serif text-4xl font-medium">The timeline could not be opened</h1>
        <p className="mt-2 text-muted-foreground">Try again in a moment.</p>
      </div>
    );
  }
  if (!timeline.data) return <PageSpinner />;
  const { years, types } = timeline.data;
  const typeByKey = new Map(types.map((type) => [type.key, type]));

  return (
    <section aria-labelledby="wiki-timeline">
      {back}
      <header className="mt-6">
        <p className="text-sm text-muted-foreground">
          {progress === READER_END
            ? 'As at the end of the story'
            : chapter
              ? `As of ${chapter.label}`
              : 'As at the start of the story'}
        </p>
        <h1 id="wiki-timeline" className="mt-1 font-serif text-5xl font-medium leading-none">
          The timeline
        </h1>
      </header>

      {years.length === 0 ? (
        <p className="mt-6 max-w-xl text-muted-foreground">
          {progress === READER_END
            ? 'Nothing dated has been published here yet.'
            : 'Nothing dated to show for this point in the story yet. Events appear here as you read on; tell the wiki how far you have read, above.'}
        </p>
      ) : (
        <div className="mt-8 space-y-8">
          {years.map((year) => (
            <div key={year.label}>
              <h2 className="border-b pb-1 font-serif text-2xl font-medium">{year.label}</h2>
              <ul className="divide-y">
                {year.events.map((event) => {
                  const type = typeByKey.get(event.typeKey);
                  return (
                    <li key={event.id}>
                      <Link
                        to={href(`/e/${event.id}`)}
                        className="group block py-3 hover:text-primary"
                      >
                        <span className="flex items-center gap-2">
                          {type ? <EntityIcon icon={type.icon} color={type.color} /> : null}
                          <span className="font-serif text-xl">{event.name}</span>
                        </span>
                        <span className="mt-0.5 block text-sm text-muted-foreground">
                          {event.when}
                        </span>
                        {event.summary ? (
                          <span className="mt-0.5 block text-[15px] text-muted-foreground">
                            {event.summary}
                          </span>
                        ) : null}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** "As of Chapter 7", the line under a page's heading that says what the page is worked out for. */
function useAsOf() {
  const { progress, home } = useWiki();
  const chapter = home.chapters.find((c) => c.id === progress);
  return progress === READER_END
    ? 'As at the end of the story'
    : chapter
      ? `As of ${chapter.label}`
      : 'As at the start of the story';
}

export function WikiConnectionsPage() {
  const { slug, href, progress, home } = useWiki();
  const graph = useWikiGraph(slug, progress);
  useWikiPage(`The connections | ${home.world.name}`, !graph.isPending);
  const navigate = useNavigate();
  const asOf = useAsOf();

  const back = (
    <Link
      to={href()}
      className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="size-4" /> All entries
    </Link>
  );
  if (graph.isError) {
    return (
      <div>
        {back}
        <h1 className="mt-6 font-serif text-4xl font-medium">
          The connections could not be opened
        </h1>
        <p className="mt-2 text-muted-foreground">Try again in a moment.</p>
      </div>
    );
  }
  if (!graph.data) return <PageSpinner />;
  const entryHref = (id: string) => href(`/e/${id}`);

  return (
    <section aria-labelledby="wiki-connections">
      {back}
      <header className="mt-6">
        <p className="text-sm text-muted-foreground">{asOf}</p>
        <h1 id="wiki-connections" className="mt-1 font-serif text-5xl font-medium leading-none">
          The connections
        </h1>
        <p className="mt-3 max-w-xl text-muted-foreground">
          Who and what is linked to whom, among the entries you can read about so far.
        </p>
      </header>
      <div className="mt-6">
        {graph.data.nodes.length === 0 ? (
          <p className="max-w-xl text-muted-foreground">
            {progress === READER_END
              ? 'No connections have been published here yet.'
              : 'No connections to show for this point in the story yet. They appear here as you read on; tell the wiki how far you have read, above.'}
          </p>
        ) : (
          <WikiGraphView
            data={graph.data}
            href={entryHref}
            onOpen={(id) => navigate(entryHref(id))}
          />
        )}
      </div>
    </section>
  );
}

export function WikiMapsPage() {
  const { slug, href, progress, home } = useWiki();
  const maps = useWikiMaps(slug, progress);
  useWikiPage(`The maps | ${home.world.name}`, !maps.isPending);
  const asOf = useAsOf();

  const back = (
    <Link
      to={href()}
      className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="size-4" /> All entries
    </Link>
  );
  if (maps.isError) {
    return (
      <div>
        {back}
        <h1 className="mt-6 font-serif text-4xl font-medium">The maps could not be opened</h1>
        <p className="mt-2 text-muted-foreground">Try again in a moment.</p>
      </div>
    );
  }
  if (!maps.data) return <PageSpinner />;

  return (
    <section aria-labelledby="wiki-maps">
      {back}
      <header className="mt-6">
        <p className="text-sm text-muted-foreground">{asOf}</p>
        <h1 id="wiki-maps" className="mt-1 font-serif text-5xl font-medium leading-none">
          The maps
        </h1>
      </header>
      {maps.data.maps.length === 0 ? (
        <p className="mt-6 max-w-xl text-muted-foreground">No maps have been published here yet.</p>
      ) : (
        <ul className="mt-8 grid gap-5 sm:grid-cols-2">
          {maps.data.maps.map((map) => (
            <li key={map.id}>
              <Link to={href(`/maps/${map.id}`)} className="group block">
                <img
                  src={map.thumbnailUrl}
                  alt=""
                  loading="lazy"
                  width={640}
                  height={400}
                  className="aspect-[8/5] w-full rounded-lg border bg-muted object-cover"
                />
                <span className="mt-2 block font-serif text-xl group-hover:text-primary">
                  {map.name}
                </span>
                {map.description ? (
                  <span className="mt-0.5 line-clamp-2 block text-[15px] text-muted-foreground">
                    {map.description}
                  </span>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function WikiMapPage() {
  const { mapId = '' } = useParams();
  const { slug, href, progress, home } = useWiki();
  const view = useWikiMap(slug, mapId, progress);
  useWikiPage(view.data ? `${view.data.map.name} | ${home.world.name}` : null, !view.isPending);
  const navigate = useNavigate();
  const asOf = useAsOf();
  // A choice belongs to one map at one chapter: moving to another leaves nothing selected.
  const scope = `${mapId}:${progress}`;
  const [selection, setSelection] = useState<{ scope: string; id: string } | null>(null);
  const selectedId = selection?.scope === scope ? selection.id : null;
  const setSelectedId = (id: string | null) => setSelection(id ? { scope, id } : null);
  // Layers the reader has switched on or off themselves; the rest follow the map's own setting.
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});

  const data = view.data;
  const hiddenLayers = useMemo(
    () =>
      new Set(
        (data?.layers ?? [])
          .filter((layer) => !(overrides[layer.id] ?? layer.visibleByDefault))
          .map((layer) => layer.id),
      ),
    [data?.layers, overrides],
  );

  // Opening a map from its spot zooms toward the spot first; see MapTransitionStage. Readers get
  // only what the server sent, so under fog only a pin (sent only when revealed) is zoomed toward.
  const queryClient = useQueryClient();
  const spotApi = useRef<MapSpotApi | null>(null);
  const handleSpotApi = useCallback((api: MapSpotApi | null) => {
    spotApi.current = api;
  }, []);
  const fog = useMemo(
    () => ({ applies: data?.map.fogged ?? true, reveals: null }),
    [data?.map.fogged],
  );
  const shownItems = useMemo(
    () => (data?.items ?? []).filter((item) => !item.layerId || !hiddenLayers.has(item.layerId)),
    [data?.items, hiddenLayers],
  );
  const spotFor = (childId: string) => {
    const item = findSpot(shownItems, childId, chosenSpotOf(mapId, childId));
    return item && spotVisible(item.points, fog)
      ? { featureId: item.id, points: item.points }
      : null;
  };
  const openFromSpot = useOpenFromSpot({
    api: spotApi,
    mapId,
    pointsOf: (id) => shownItems.find((item) => item.id === id)?.points ?? null,
    fog,
    go: (to) => void navigate(to),
    prefetch: (childId) => prefetchWikiMap(queryClient, slug, childId, progress),
  });
  const openMap = (childId: string, featureId: string) =>
    openFromSpot(featureId, childId, href(`/maps/${childId}`));

  const back = (
    <Link
      to={href('/maps')}
      className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="size-4" /> All maps
    </Link>
  );
  if (view.isError) {
    const missing = view.error instanceof ApiError && view.error.status === 404;
    return (
      <div>
        {back}
        <h1 className="mt-6 font-serif text-4xl font-medium">
          {missing ? 'No map here' : 'This map could not be opened'}
        </h1>
        <p className="mt-2 max-w-xl text-muted-foreground">
          {missing
            ? 'There is no public map at this address. It may have been taken down.'
            : 'Try again in a moment.'}
        </p>
      </div>
    );
  }
  if (!data) return <PageSpinner />;

  const selected = data.items.find((item) => item.id === selectedId) ?? null;
  const selectedName = selected ? selected.label || selected.entry?.name || '' : '';
  const toggle = (layerId: string) =>
    setOverrides((current) => ({ ...current, [layerId]: hiddenLayers.has(layerId) }));

  return (
    <section aria-labelledby="wiki-map-name">
      {back}
      <header className="mt-6">
        <p className="text-sm text-muted-foreground">
          {asOf}
          {data.map.parent ? (
            <>
              <span aria-hidden="true"> · </span>
              Inside{' '}
              <Link
                to={href(`/maps/${data.map.parent.id}`)}
                className="underline underline-offset-4 hover:text-foreground"
              >
                {data.map.parent.name}
              </Link>
            </>
          ) : null}
        </p>
        <h1
          id="wiki-map-name"
          className="mt-1 font-serif text-4xl font-medium leading-none sm:text-5xl"
        >
          {data.map.name}
        </h1>
        {data.map.description ? (
          <p className="mt-3 max-w-2xl text-muted-foreground">{data.map.description}</p>
        ) : null}
        {data.map.entry ? (
          <p className="mt-2 text-sm">
            <Link
              to={href(`/e/${data.map.entry.id}`)}
              className="font-medium underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
            >
              About {data.map.entry.name}
            </Link>
          </p>
        ) : null}
      </header>

      <div className="mt-6">
        <MapTransitionStage
          key={data.map.id}
          mapId={data.map.id}
          parentId={data.map.parent?.id ?? null}
          api={spotApi}
          spotFor={spotFor}
          ready
          className="relative overflow-hidden rounded-lg"
        >
          <WikiMapViewer
            data={data}
            hiddenLayers={hiddenLayers}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onOpenMap={openMap}
            onSpotApi={handleSpotApi}
          />
        </MapTransitionStage>
      </div>

      {data.layers.length ? (
        <fieldset className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-sm">
          <legend className="sr-only">Layers</legend>
          {data.layers.map((layer) => (
            <label key={layer.id} className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={!hiddenLayers.has(layer.id)}
                onChange={() => toggle(layer.id)}
              />
              {layer.name}
            </label>
          ))}
        </fieldset>
      ) : null}

      <div className="mt-4 min-h-16" aria-live="polite">
        {selected ? (
          <div className="rounded-lg border bg-card p-4">
            <p className="font-serif text-2xl leading-tight">{selectedName || 'Unnamed place'}</p>
            {selected.notes ? (
              <p className="mt-2 whitespace-pre-line text-[15px]">{selected.notes}</p>
            ) : null}
            <p className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm">
              {selected.entry ? (
                <Link
                  to={href(`/e/${selected.entry.id}`)}
                  className="font-medium underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
                >
                  Read about {selected.entry.name}
                </Link>
              ) : null}
              {selected.linkMapId ? (
                <Link
                  to={href(`/maps/${selected.linkMapId}`)}
                  onClick={(event) => {
                    if (!selected.linkMapId || !isPlainClick(event)) return;
                    event.preventDefault();
                    openMap(selected.linkMapId, selected.id);
                  }}
                  className="font-medium underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
                >
                  Open this place’s map
                </Link>
              ) : null}
            </p>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {data.items.length
              ? 'Click a place on the map to read about it. Drag to move, scroll or pinch to zoom.'
              : 'Nothing is marked on this map for this point in the story.'}
          </p>
        )}
      </div>
    </section>
  );
}
