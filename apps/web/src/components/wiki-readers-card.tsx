import { BarChart3 } from 'lucide-react';
import { useState } from 'react';
import { hasRole, WIKI_STATS_RANGES, type WikiStats, type WikiViewKind } from '@atlas/shared';
import { useWikiSettings } from '@/api/wiki-queries';
import { useWikiStats } from '@/api/wiki-publishing-queries';
import { Spinner } from '@/components/ui/misc';
import { useWorld } from '@/lib/world-context';
import { cn } from '@/lib/utils';

const KIND_LABELS: Record<WikiViewKind, string> = {
  home: 'Front page',
  entry: 'Entries',
  timeline: 'Timeline',
  map: 'Maps',
  graph: 'Connections',
};

const shortDay = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });

/** One bar for each day. Drawn by hand (no chart library for seven to ninety bars). */
function ViewsChart({ stats }: { stats: WikiStats }) {
  const width = 600;
  const height = 120;
  const top = Math.max(1, ...stats.daily.map((day) => day.views));
  const slot = width / stats.daily.length;
  const bar = Math.max(1, slot * 0.7);
  const first = stats.daily[0]!;
  const last = stats.daily[stats.daily.length - 1]!;
  return (
    <figure>
      <svg
        viewBox={`0 0 ${width} ${height + 18}`}
        className="h-auto w-full"
        role="img"
        aria-label={`Page views for each of the last ${stats.days} days, from ${stats.daily
          .map((day) => day.views)
          .slice(-7)
          .join(', ')} over the last week. The busiest day had ${top}.`}
      >
        <line x1="0" x2={width} y1={height} y2={height} className="stroke-border" />
        {stats.daily.map((day, index) => {
          const barHeight = day.views === 0 ? 0 : Math.max(2, (day.views / top) * (height - 4));
          return (
            <rect
              key={day.day}
              x={index * slot + (slot - bar) / 2}
              y={height - barHeight}
              width={bar}
              height={barHeight}
              rx={Math.min(2, bar / 2)}
              className="fill-primary"
            >
              <title>{`${shortDay(day.day)}: ${day.views} ${day.views === 1 ? 'view' : 'views'}, about ${day.visitors} ${day.visitors === 1 ? 'reader' : 'readers'}`}</title>
            </rect>
          );
        })}
        <text x="0" y={height + 14} className="fill-muted-foreground text-[11px]">
          {shortDay(first.day)}
        </text>
        <text
          x={width}
          y={height + 14}
          textAnchor="end"
          className="fill-muted-foreground text-[11px]"
        >
          {shortDay(last.day)}
        </text>
      </svg>
      <figcaption className="sr-only">Busiest day: {top} views.</figcaption>
    </figure>
  );
}

/** World settings › Readers: how many people read the public wiki, with nothing about who. */
export function WikiReadersCard() {
  const { world } = useWorld();
  const isGm = hasRole(world.role, 'editor');
  const settings = useWikiSettings(world.id, isGm);
  const [days, setDays] = useState<number>(30);
  const open = Boolean(settings.data?.available && settings.data.enabled);
  const stats = useWikiStats(world.id, days, isGm && open);

  if (!isGm || !open) return null;
  const data = stats.data;

  return (
    <section className="space-y-4 rounded-xl border bg-card p-5">
      <div>
        <h2 className="flex items-center gap-2 font-semibold">
          <BarChart3 className="size-4" /> Readers
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          How many people open your public wiki. Only you and your co-GMs see this page.
        </p>
      </div>

      <div className="inline-flex rounded-md border p-0.5" role="group" aria-label="Period">
        {WIKI_STATS_RANGES.map((range) => (
          <button
            key={range}
            type="button"
            aria-pressed={days === range}
            onClick={() => setDays(range)}
            className={cn(
              'rounded px-3 py-1 text-sm',
              days === range ? 'bg-primary text-primary-foreground' : 'hover:bg-muted',
            )}
          >
            {range} days
          </button>
        ))}
      </div>

      {!data ? (
        <Spinner />
      ) : (
        <>
          <dl className="grid grid-cols-3 gap-3 text-center">
            <div className="rounded-lg bg-muted/50 p-3">
              <dd className="font-serif text-3xl">{data.totals.views}</dd>
              <dt className="text-xs text-muted-foreground">page views</dt>
            </div>
            <div className="rounded-lg bg-muted/50 p-3">
              <dd className="font-serif text-3xl">{data.totals.visitors}</dd>
              <dt className="text-xs text-muted-foreground">readers, counted each day</dt>
            </div>
            <div className="rounded-lg bg-muted/50 p-3">
              <dd className="font-serif text-3xl">{data.followers}</dd>
              <dt className="text-xs text-muted-foreground">
                {data.followers === 1 ? 'follower' : 'followers'}
              </dt>
            </div>
          </dl>

          <ViewsChart stats={data} />

          <div className="grid gap-6 sm:grid-cols-2">
            <div>
              <h3 className="text-sm font-medium">Most read entries</h3>
              {data.topEntries.length === 0 ? (
                <p className="mt-1 text-sm text-muted-foreground">No entry has been read yet.</p>
              ) : (
                <ol className="mt-1 divide-y text-sm">
                  {data.topEntries.map((entry) => (
                    <li key={entry.id} className="flex justify-between gap-3 py-1.5">
                      <span className="min-w-0 truncate">{entry.name}</span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">
                        {entry.views}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
            <div>
              <h3 className="text-sm font-medium">By page</h3>
              <ul className="mt-1 divide-y text-sm">
                {(Object.keys(KIND_LABELS) as WikiViewKind[]).map((kind) => (
                  <li key={kind} className="flex justify-between gap-3 py-1.5">
                    <span>{KIND_LABELS[kind]}</span>
                    <span className="tabular-nums text-muted-foreground">{data.byKind[kind]}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </>
      )}

      <div className="space-y-1 rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
        <p className="font-medium text-foreground">What is counted, and what is not</p>
        <p>
          Each time a wiki page is shown, one is added to that day&apos;s count for that page.
          Nothing else is kept: no cookies, no addresses, no browser names, no one&apos;s identity,
          and nothing from other companies loads on the wiki. Search engines, other robots, AI
          crawlers, readers whose browser sends &ldquo;Do Not Track&rdquo; and the people in this
          world are not counted.
        </p>
        <p>
          &ldquo;Readers&rdquo; is an estimate of different people each day, made from a short-lived
          scramble of address and browser that is never saved and is thrown away at midnight (UTC).
          Someone who comes back on another day counts again, and a restart of the server on the
          same day can count a returning reader twice, so use it for trends, not exact numbers.
          Daily counts are kept for 400 days. Followers are only counted here: you cannot see who
          they are.
        </p>
      </div>
    </section>
  );
}
