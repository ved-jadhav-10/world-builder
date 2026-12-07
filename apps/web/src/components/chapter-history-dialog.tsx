import { History, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import type {
  ChapterComparison,
  ChapterHistoryEntry,
  ChapterRestoreResult,
  ManuscriptNode,
  RevisionSummary,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import {
  useChapterComparison,
  useChapterHistory,
  useRestoreChapter,
  useRestoreChapterParts,
} from '@/api/chapter-history-queries';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { PartRows, SegmentsPicker } from '@/components/history-parts';
import { emptyPick, pickSize, togglePart, togglePassage, type Ticks } from '@/lib/history-ticks';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label } from '@/components/ui/inputs';
import { EmptyState, Spinner } from '@/components/ui/misc';
import { partLabel, partValue } from '@/lib/revision-text';
import { cn, timeAgo } from '@/lib/utils';
import { useWorld } from '@/lib/world-context';

const KIND_LABEL: Record<RevisionSummary['kind'], string> = {
  auto: 'Saved version',
  manual: 'Named version',
  restore: 'Restore',
};

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** The value a `datetime-local` box wants for a moment: local time, to the minute. */
const localInput = (date: Date) =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

const sceneNames = (list: { title: string }[]) => list.map((s) => `“${s.title}”`).join(', ');

/** Everything that was ticked, as the request for bringing it back. */
function selectionsOf(comparison: ChapterComparison, picks: Record<string, Ticks>) {
  const out: { nodeId: string; base: string; hunks: number[]; parts: string[] }[] = [];
  const add = (nodeId: string, base: string) => {
    const pick = picks[nodeId];
    if (pick && pickSize(pick) > 0) {
      out.push({ nodeId, base, hunks: [...pick.hunks], parts: [...pick.parts] });
    }
  };
  if (comparison.chapter) add('chapter', comparison.chapter.comparison.base);
  for (const scene of comparison.scenes) add(scene.sceneId, scene.comparison.base);
  return out;
}

function ChapterComparisonView({
  chapter,
  at,
  comparison,
  onDone,
}: {
  chapter: ManuscriptNode;
  at: string;
  comparison: ChapterComparison;
  onDone: () => void;
}) {
  const { world } = useWorld();
  const restoreAll = useRestoreChapter(world.id, chapter.id);
  const restoreParts = useRestoreChapterParts(world.id, chapter.id);
  // Ticks, by scene (and "chapter" for its own title and synopsis).
  const [picks, setPicks] = useState<Record<string, Ticks>>({});
  const pickOf = (key: string) => picks[key] ?? emptyPick();
  const change = (key: string, next: (pick: Ticks) => Ticks) =>
    setPicks((all) => ({ ...all, [key]: next(all[key] ?? emptyPick()) }));

  const differs = comparison.chapter !== null || comparison.scenes.length > 0;
  const ticked = Object.values(picks).reduce((n, pick) => n + pickSize(pick), 0);
  const later = comparison.createdLater;

  function report(result: ChapterRestoreResult) {
    const scenes = result.restoredScenes.length;
    const bits = [`${scenes} ${scenes === 1 ? 'scene' : 'scenes'}`];
    if (result.chapterRestored) bits.push('the title or synopsis');
    toast.success(`Brought back ${bits.join(' and ')}`);
    onDone();
  }

  async function doRestoreAll() {
    try {
      report(await restoreAll.mutateAsync(at));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function doRestoreParts() {
    try {
      const selections = selectionsOf(comparison, picks).map((s) => ({
        ...s,
        nodeId: s.nodeId === 'chapter' ? chapter.id : s.nodeId,
      }));
      report(await restoreParts.mutateAsync({ at, selections }));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        The chapter as it read on {when(at)}, compared with now:{' '}
        <ins className="rounded-sm bg-emerald-100 px-1 text-emerald-900 no-underline dark:bg-emerald-950 dark:text-emerald-200">
          green
        </ins>{' '}
        comes back,{' '}
        <del className="rounded-sm bg-rose-100 px-1 text-rose-900 dark:bg-rose-950 dark:text-rose-200">
          struck through
        </del>{' '}
        goes away. Tick single passages to bring back only those.
      </p>

      {later.length > 0 ? (
        <p className="rounded-md border border-amber-500/40 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          {later.length === 1 ? 'This scene was' : 'These scenes were'} written after that moment
          and will be left as {later.length === 1 ? 'it is' : 'they are'}: {sceneNames(later)}.
        </p>
      ) : null}

      {!differs ? (
        <p className="text-sm text-muted-foreground">
          The chapter reads the same as it did then
          {comparison.unchanged > 0
            ? `, across ${comparison.unchanged} ${comparison.unchanged === 1 ? 'scene' : 'scenes'}`
            : ''}
          .
        </p>
      ) : (
        <div className="space-y-5">
          {comparison.chapter ? (
            <section aria-label="Chapter title and synopsis" className="space-y-2">
              <h4 className="text-sm font-medium">Chapter title and synopsis</h4>
              <PartRows
                parts={comparison.chapter.comparison.parts}
                picked={pickOf('chapter').parts}
                onToggle={(key) => change('chapter', (p) => togglePart(p, key))}
                label={(key) => partLabel(key)}
                value={partValue}
              />
            </section>
          ) : null}
          {comparison.scenes.map((scene) => (
            <section key={scene.sceneId} aria-label={scene.title} className="space-y-2">
              <h4 className="text-sm font-medium">
                {scene.title}{' '}
                <span className="text-xs font-normal text-muted-foreground">
                  as of the version from {when(scene.versionAt)}
                </span>
              </h4>
              <PartRows
                parts={scene.comparison.parts}
                picked={pickOf(scene.sceneId).parts}
                onToggle={(key) => change(scene.sceneId, (p) => togglePart(p, key))}
                label={(key) => partLabel(key)}
                value={partValue}
              />
              <SegmentsPicker
                segments={scene.comparison.segments}
                picked={pickOf(scene.sceneId).hunks}
                onToggle={(index) => change(scene.sceneId, (p) => togglePassage(p, index))}
              />
            </section>
          ))}
          {comparison.unchanged > 0 ? (
            <p className="text-xs text-muted-foreground">
              {comparison.unchanged} {comparison.unchanged === 1 ? 'scene reads' : 'scenes read'}{' '}
              the same as then.
            </p>
          ) : null}
        </div>
      )}

      {differs ? (
        <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-2 border-t bg-card pt-3">
          <span className="text-xs text-muted-foreground">
            {ticked === 0 ? 'Nothing ticked yet' : `${ticked} ticked`}
          </span>
          <div className="flex flex-wrap gap-2">
            <ConfirmDialog
              trigger={
                <Button
                  variant="outline"
                  size="sm"
                  disabled={ticked === 0 || restoreParts.isPending}
                >
                  Bring back what is ticked
                </Button>
              }
              title="Bring back what you ticked?"
              description="Only those parts change; the rest of the chapter stays as it is. Each scene that changes keeps its present text as a version first."
              confirmLabel="Bring back"
              destructive={false}
              onConfirm={doRestoreParts}
            />
            <ConfirmDialog
              trigger={
                <Button size="sm" disabled={restoreAll.isPending}>
                  <RotateCcw /> Restore the whole chapter to this point
                </Button>
              }
              title="Restore the whole chapter to this point?"
              description={
                <>
                  Every scene in this chapter goes back to how it read then, and so do the chapter’s
                  title and synopsis. Each scene keeps its present text as a version first, and it
                  is all done together or not at all.
                  {later.length > 0
                    ? ` Not deleted, and left as ${later.length === 1 ? 'it is' : 'they are'}: ${sceneNames(later)}.`
                    : ''}
                  {' Scenes moved to another chapter since are not touched.'}
                </>
              }
              confirmLabel="Restore"
              destructive={false}
              onConfirm={doRestoreAll}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function entryName(entry: ChapterHistoryEntry) {
  return entry.nodeKind === 'chapter' ? 'Chapter title and synopsis' : `Scene: ${entry.nodeTitle}`;
}

function ChapterHistoryBody({
  chapter,
  onClose,
}: {
  chapter: ManuscriptNode;
  onClose: () => void;
}) {
  const { world } = useWorld();
  const list = useChapterHistory(world.id, chapter.id, true);
  const [at, setAt] = useState<string | null>(null);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [custom, setCustom] = useState('');
  const comparison = useChapterComparison(world.id, chapter.id, at);
  const entries = list.data ?? [];

  if (list.isPending) {
    return (
      <div className="flex justify-center py-10">
        <Spinner />
      </div>
    );
  }
  if (entries.length === 0) {
    return (
      <EmptyState icon={<History />} title="No earlier versions yet">
        <p>
          Versions of this chapter’s scenes, title and synopsis appear here once you start changing
          them.
        </p>
      </EmptyState>
    );
  }

  return (
    <div className="grid gap-4 md:grid-cols-[250px_minmax(0,1fr)]">
      <div className="min-w-0 space-y-3">
        <div className="space-y-1">
          <Label htmlFor="chapter-history-time">Or pick a day and time</Label>
          <Input
            id="chapter-history-time"
            type="datetime-local"
            value={custom}
            max={localInput(new Date())}
            onChange={(event) => {
              setCustom(event.target.value);
              const date = new Date(event.target.value);
              if (!Number.isNaN(date.getTime())) {
                setPickedId(null);
                setAt(date.toISOString());
              }
            }}
          />
        </div>
        <ul
          aria-label="Versions"
          className="max-h-[50dvh] space-y-1 overflow-y-auto pr-1 md:max-h-[50dvh]"
        >
          {entries.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                onClick={() => {
                  setPickedId(entry.id);
                  setCustom('');
                  setAt(entry.createdAt);
                }}
                aria-current={entry.id === pickedId}
                className={cn(
                  'w-full rounded-md border px-3 py-2 text-left text-sm',
                  entry.id === pickedId
                    ? 'border-primary bg-accent'
                    : 'border-transparent hover:bg-muted',
                )}
              >
                <span className="block font-medium">{entry.label || KIND_LABEL[entry.kind]}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {entryName(entry)}
                </span>
                <span className="block text-xs text-muted-foreground" title={when(entry.createdAt)}>
                  {timeAgo(entry.createdAt)} · {entry.author ?? 'earlier text'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>

      <section aria-label="Comparison" className="min-w-0">
        <div className="max-h-[55dvh] overflow-y-auto rounded-lg border bg-card p-4">
          {at === null ? (
            <p className="text-sm text-muted-foreground">
              Ticks a version, or a day and time, to see how the chapter read then.
            </p>
          ) : comparison.isPending ? (
            <div className="flex justify-center py-6">
              <Spinner />
            </div>
          ) : comparison.isError ? (
            <p className="text-sm text-destructive">{errorMessage(comparison.error)}</p>
          ) : (
            <ChapterComparisonView
              // A fresh set of ticks for each moment.
              key={at}
              chapter={chapter}
              at={at}
              comparison={comparison.data}
              onDone={onClose}
            />
          )}
        </div>
      </section>
    </div>
  );
}

/**
 * The history of a chapter: its own title and synopsis and the versions of its scenes on one
 * timeline. Ticks a moment to compare the whole chapter with now, bring all of it back, or tick
 * single passages.
 */
export function ChapterHistoryDialog({
  chapter,
  onClose,
}: {
  chapter: ManuscriptNode | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={chapter !== null} onOpenChange={(open) => !open && onClose()}>
      {chapter ? (
        <DialogContent
          title={`History of “${chapter.title}”`}
          description="See how the chapter read at an earlier moment, and bring all of it back or just parts of it."
          className="max-w-5xl"
        >
          <ChapterHistoryBody chapter={chapter} onClose={onClose} />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
