import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import {
  busiestScenes,
  rollUpGroups,
  sceneRates,
  HIGHLIGHT_CATEGORIES,
  type BreakdownWord,
  type SceneRate,
} from '@atlas/shared';
import { useSceneBreakdown } from '@/api/word-check-queries';
import { Label, NativeSelect } from '@/components/ui/inputs';
import {
  CATEGORY_LABELS,
  barPercent,
  chaptersUsing,
  sceneHref,
  sparklineSummary,
  type BreakdownOrder,
} from '@/lib/word-breakdown';
import { cn } from '@/lib/utils';
import { useWorld } from '@/lib/world-context';

/** One small bar per scene, in manuscript order, shaded by chapter so the chapters show. */
function Sparkline({
  term,
  rates,
  chapterIds,
}: {
  term: string;
  rates: SceneRate[];
  chapterIds: string[];
}) {
  const max = Math.max(...rates.map((rate) => rate.perThousand), 0);
  return (
    <div
      role="img"
      aria-label={sparklineSummary(term, rates)}
      className="flex h-14 items-end gap-px rounded-md border bg-muted/30 p-1.5"
    >
      {rates.map((rate) => (
        <span
          key={rate.id}
          title={`${rate.title}: ${rate.count} (${rate.perThousand} per 1,000 words)`}
          className="flex h-full min-w-px flex-1 items-end"
        >
          <span
            className={cn(
              'block w-full rounded-[1px]',
              chapterIds.indexOf(rate.groupId) % 2 === 0 ? 'bg-primary' : 'bg-primary/55',
              rate.count === 0 && 'bg-border',
            )}
            style={{ height: rate.count === 0 ? '2px' : `${barPercent(rate.perThousand, max)}%` }}
          />
        </span>
      ))}
    </div>
  );
}

function UseBar({ value, max }: { value: number; max: number }) {
  return (
    <span className="block h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
      <span
        className="block h-full rounded-full bg-primary/70"
        style={{ width: `${barPercent(value, max)}%` }}
      />
    </span>
  );
}

/** A scene that uses the word: a link that opens it with the word marked. */
function SceneLink({
  rate,
  term,
  maxRate,
  base,
}: {
  rate: SceneRate;
  term: string;
  maxRate: number;
  base: string;
}) {
  return (
    <Link
      to={sceneHref(base, rate.id, term)}
      className="block rounded-lg border bg-card p-3 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate font-medium">{rate.title || 'Untitled scene'}</span>
        <span className="shrink-0 text-sm tabular-nums text-muted-foreground">
          {rate.count} <span className="text-xs">({rate.perThousand}/1000)</span>
        </span>
      </span>
      <span className="mt-1.5 block">
        <UseBar value={rate.perThousand} max={maxRate} />
      </span>
    </Link>
  );
}

/**
 * Which scenes lean on each flagged word: a strip of every scene in order, the scenes that use it
 * most, and the chapters with their scenes. A scene opens with the marks on and the word selected.
 */
export function WordBreakdown({
  nodeId,
  watch,
  picked,
  onPick,
}: {
  nodeId: string;
  watch: string;
  picked: string;
  onPick: (term: string) => void;
}) {
  const { world, base } = useWorld();
  const { data, isPending, isError } = useSceneBreakdown(world.id, nodeId, watch);
  const [order, setOrder] = useState<BreakdownOrder>('order');

  const word: BreakdownWord | undefined =
    data?.words.find((w) => w.term === picked) ?? data?.words[0];
  const view = useMemo(() => {
    if (!data || !word) return null;
    const rates = sceneRates(data.scenes, word.term);
    const groups = rollUpGroups(data.groups, rates);
    return {
      rates,
      groups,
      chapterIds: data.groups.map((g) => g.id),
      maxScene: Math.max(...rates.map((r) => r.perThousand), 0),
      maxChapter: Math.max(...groups.map((g) => g.perThousand), 0),
      busiest: busiestScenes(rates, 5),
      chapters: chaptersUsing(groups, rates, order),
      using: rates.filter((r) => r.count > 0).length,
    };
  }, [data, word, order]);

  const byCategory = useMemo(
    () =>
      HIGHLIGHT_CATEGORIES.map((category) => ({
        category,
        words: (data?.words ?? []).filter((w) => w.categories[0] === category),
      })).filter((group) => group.words.length > 0),
    [data],
  );

  return (
    <section
      id="wc-breakdown"
      aria-labelledby="wc-breakdown-title"
      className="scroll-mt-4 space-y-4 rounded-xl border bg-card p-4"
    >
      <div>
        <h2 id="wc-breakdown-title" className="font-serif text-lg font-semibold">
          Scene by scene
        </h2>
        <p className="text-sm text-muted-foreground">
          Pick a flagged word to see which scenes lean on it. Choose a scene to open it with the
          word marked.
        </p>
      </div>

      {isPending ? (
        <p className="text-sm text-muted-foreground">Counting…</p>
      ) : isError ? (
        <p className="text-sm text-destructive">The breakdown could not be loaded.</p>
      ) : !word || !view || !data ? (
        <p className="text-sm text-muted-foreground">No flagged words in these scenes yet.</p>
      ) : (
        <>
          <div className="max-w-sm space-y-1.5">
            <Label htmlFor="wc-breakdown-word">Word</Label>
            <NativeSelect
              id="wc-breakdown-word"
              value={word.term}
              onChange={(e) => onPick(e.target.value)}
            >
              {byCategory.map((group) => (
                <optgroup key={group.category} label={CATEGORY_LABELS[group.category]}>
                  {group.words.map((w) => (
                    <option key={w.term} value={w.term}>
                      {w.term} ({w.count})
                    </option>
                  ))}
                </optgroup>
              ))}
            </NativeSelect>
          </div>

          <div aria-live="polite" className="space-y-0.5">
            <p className="text-base">
              <span className="font-serif text-xl font-semibold">{word.term}</span>{' '}
              <span className="text-sm text-muted-foreground">
                {word.categories.map((c) => CATEGORY_LABELS[c]).join(', ')}
              </span>
            </p>
            <p className="text-sm text-muted-foreground">
              {word.count} {word.count === 1 ? 'use' : 'uses'}, {word.perThousand} per 1,000 words,
              in {view.using} of {data.scenes.length}{' '}
              {data.scenes.length === 1 ? 'scene' : 'scenes'}.
              {word.suggestion ? ` Your Style Guide suggests "${word.suggestion}".` : ''}
            </p>
          </div>

          <div className="space-y-1">
            <Sparkline term={word.term} rates={view.rates} chapterIds={view.chapterIds} />
            <p className="text-xs text-muted-foreground">
              Every scene in order, as uses per 1,000 words. Chapters alternate in shade.
            </p>
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-semibold">Where it shows up most</h3>
            <ul className="grid gap-2 sm:grid-cols-2">
              {view.busiest.map((rate) => (
                <li key={rate.id}>
                  <SceneLink rate={rate} term={word.term} maxRate={view.maxScene} base={base} />
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">By chapter</h3>
              <div role="group" aria-label="Order" className="inline-flex rounded-md border p-0.5">
                {(
                  [
                    ['order', 'Manuscript order'],
                    ['most', 'Most used first'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={order === value}
                    onClick={() => setOrder(value)}
                    className={cn(
                      'rounded px-2.5 py-1 text-xs font-medium',
                      order === value
                        ? 'bg-accent text-accent-foreground'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <ul className="space-y-2">
              {view.chapters.map((chapter) => (
                <li key={`${word.term}:${chapter.id}`}>
                  <details
                    open={view.chapters.length <= 8}
                    className="rounded-lg border bg-background/40 p-3"
                  >
                    <summary className="cursor-pointer list-none rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="min-w-0 truncate font-medium">
                          {chapter.title || 'Untitled chapter'}
                        </span>
                        <span className="shrink-0 text-sm tabular-nums text-muted-foreground">
                          {chapter.count}{' '}
                          <span className="text-xs">({chapter.perThousand}/1000)</span>
                        </span>
                      </span>
                      <span className="mt-1.5 block">
                        <UseBar value={chapter.perThousand} max={view.maxChapter} />
                      </span>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        In {chapter.scenesUsing} of {chapter.scenes}{' '}
                        {chapter.scenes === 1 ? 'scene' : 'scenes'}. Show or hide them.
                      </span>
                    </summary>
                    <ul className="mt-3 grid gap-2 sm:grid-cols-2">
                      {chapter.used.map((rate) => (
                        <li key={rate.id}>
                          <SceneLink
                            rate={rate}
                            term={word.term}
                            maxRate={view.maxScene}
                            base={base}
                          />
                        </li>
                      ))}
                    </ul>
                  </details>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </section>
  );
}
