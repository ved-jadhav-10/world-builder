import { History, ListChecks, RotateCcw, Save, Trash2 } from 'lucide-react';
import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import {
  diffBlocks,
  hasChanges,
  type EntityRevisionContent,
  type EntityType,
  type RevisionSummary,
  type SceneRevisionContent,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import {
  useCreateRevision,
  useDeleteRevision,
  useRestoreParts,
  useRestoreRevision,
  useRevision,
  useRevisionComparison,
  useRevisions,
  type HistorySubject,
} from '@/api/revision-queries';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { DiffView, PartsPanel } from '@/components/history-parts';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/inputs';
import { EmptyState, Spinner } from '@/components/ui/misc';
import { partLabel, partValue } from '@/lib/revision-text';
import { cn, timeAgo } from '@/lib/utils';
import { useWorld } from '@/lib/world-context';

type Content = EntityRevisionContent | SceneRevisionContent;

const KIND_LABEL: Record<RevisionSummary['kind'], string> = {
  auto: 'Saved version',
  manual: 'Named version',
  restore: 'Restore',
};

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * The "History" button and its dialog: the saved versions of an entry or a scene, a comparison
 * of any one with what is there now, naming a version, and bringing an old one back.
 */
export function HistoryDialog({
  subject,
  id,
  trigger,
  prepare,
  currentBlocks,
  blocksOf,
  onRestored,
  note,
  entityType,
}: {
  subject: HistorySubject;
  id: string;
  trigger: ReactNode;
  /** Runs when the dialog opens, e.g. to save pending text so it is in the list. */
  prepare?: () => Promise<unknown> | void;
  /** The text as it is now, as paragraphs. Called each time the dialog opens. */
  currentBlocks: () => string[];
  /** A version's content as paragraphs. */
  blocksOf: (content: Content) => string[];
  /** Called after a version is restored, with the entry or scene as it now reads. */
  onRestored: (restored: unknown) => void;
  /** A line shown under the title, such as a warning about unsaved edits. */
  note?: ReactNode;
  /** The entry's type, so single values read as "Rank" rather than a key. */
  entityType?: EntityType;
}) {
  const { world } = useWorld();
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const [now, setNow] = useState<string[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  // Choosing single passages and values to bring back, instead of comparing the whole text.
  const [choosing, setChoosing] = useState(false);
  const [label, setLabel] = useState('');
  const list = useRevisions(world.id, subject, id, open && ready);
  const create = useCreateRevision(world.id, subject, id);
  const remove = useDeleteRevision(world.id, subject, id);
  const restore = useRestoreRevision(world.id, subject, id);
  const restoreParts = useRestoreParts(world.id, subject, id);

  const versions = list.data ?? [];
  const selectedId = picked ?? versions[0]?.id ?? null;
  const selected = versions.find((v) => v.id === selectedId);
  const detail = useRevision(world.id, subject, id, selectedId);
  const comparison = useRevisionComparison(world.id, subject, id, selectedId, open && choosing);

  const blocks = useMemo(
    () => (detail.data ? diffBlocks(now, blocksOf(detail.data.content)) : null),
    [detail.data, now, blocksOf],
  );

  async function onOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      setReady(false);
      setPicked(null);
      setChoosing(false);
      return;
    }
    try {
      await prepare?.();
    } catch {
      // The list still opens; the page already says if saving failed.
    }
    setNow(currentBlocks());
    setReady(true);
  }

  async function saveNamed(event: FormEvent) {
    event.preventDefault();
    const name = label.trim();
    if (!name) return;
    try {
      const made = await create.mutateAsync(name);
      setLabel('');
      setPicked(made.id);
      toast.success('Version saved');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function doRestore() {
    if (!selected) return;
    try {
      const restored = await restore.mutateAsync(selected.id);
      toast.success('Version restored');
      onRestored(restored);
      void onOpenChange(false);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function doRestoreParts(pick: { base: string; hunks: number[]; parts: string[] }) {
    if (!selected) return;
    try {
      const restored = await restoreParts.mutateAsync({ revisionId: selected.id, pick });
      toast.success('Brought back what you ticked');
      onRestored(restored);
      void onOpenChange(false);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => void onOpenChange(next)}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent
        title="Version history"
        description="Earlier versions are kept as you write. Pick one to compare it with what you have now."
        className="max-w-4xl"
      >
        {note ? <p className="mb-3 text-sm text-amber-700 dark:text-amber-400">{note}</p> : null}
        <form onSubmit={saveNamed} className="mb-4 flex gap-2">
          <Input
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder="Name this version, e.g. “Before the rewrite”"
            aria-label="Name for a new version"
            maxLength={80}
          />
          <Button type="submit" variant="outline" disabled={!label.trim() || create.isPending}>
            <Save /> Keep this version
          </Button>
        </form>

        {!ready || list.isPending ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : versions.length === 0 ? (
          <EmptyState icon={<History />} title="No earlier versions yet">
            <p>
              Versions appear here once you make a change. You can also keep one yourself above.
            </p>
          </EmptyState>
        ) : (
          <div className="grid gap-4 md:grid-cols-[250px_minmax(0,1fr)]">
            <ul
              aria-label="Versions"
              className="max-h-[50dvh] space-y-1 overflow-y-auto pr-1 md:max-h-[55dvh]"
            >
              {versions.map((version) => (
                <li key={version.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setPicked(version.id);
                      setChoosing(false);
                    }}
                    aria-current={version.id === selectedId}
                    className={cn(
                      'w-full rounded-md border px-3 py-2 text-left text-sm',
                      version.id === selectedId
                        ? 'border-primary bg-accent'
                        : 'border-transparent hover:bg-muted',
                    )}
                  >
                    <span className="block font-medium">
                      {version.label || KIND_LABEL[version.kind]}
                    </span>
                    <span
                      className="block text-xs text-muted-foreground"
                      title={when(version.createdAt)}
                    >
                      {timeAgo(version.createdAt)} · {version.author ?? 'earlier text'} ·{' '}
                      {version.words.toLocaleString()} {version.words === 1 ? 'word' : 'words'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>

            <section aria-label="Comparison" className="min-w-0 space-y-3">
              {selected ? (
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate font-medium">{selected.title}</h3>
                    <p className="text-xs text-muted-foreground">
                      {KIND_LABEL[selected.kind]}, {when(selected.createdAt)}
                      {selected.author ? ` by ${selected.author}` : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant={choosing ? 'default' : 'outline'}
                      size="sm"
                      aria-pressed={choosing}
                      onClick={() => setChoosing((on) => !on)}
                    >
                      <ListChecks />{' '}
                      {choosing ? 'Back to the comparison' : 'Pick parts to bring back'}
                    </Button>
                    <ConfirmDialog
                      trigger={
                        <Button variant="ghost" size="sm" className="text-destructive">
                          <Trash2 /> Delete
                        </Button>
                      }
                      title="Delete this version?"
                      description="It is removed from the history. What you have now is not affected."
                      onConfirm={async () => {
                        await remove.mutateAsync(selected.id);
                        setPicked(null);
                      }}
                    />
                    <ConfirmDialog
                      trigger={
                        <Button size="sm" disabled={restore.isPending}>
                          <RotateCcw /> Restore this version
                        </Button>
                      }
                      title="Restore this version?"
                      description="What you have now is kept as a version first, so you can come back to it."
                      confirmLabel="Restore"
                      destructive={false}
                      onConfirm={doRestore}
                    />
                  </div>
                </div>
              ) : null}

              <div className="max-h-[45dvh] overflow-y-auto rounded-lg border bg-card p-4">
                {choosing ? (
                  <PartsPanel
                    // A fresh pick for each version.
                    key={selectedId}
                    comparison={comparison.data}
                    pending={restoreParts.isPending}
                    label={(key) => partLabel(key, entityType)}
                    value={partValue}
                    onApply={doRestoreParts}
                    extra={
                      comparison.data && !comparison.data.sameType ? (
                        <p className="text-xs text-amber-700 dark:text-amber-400">
                          This version is from another type of entry, so only its text and name can
                          come back, not its fields.
                        </p>
                      ) : null
                    }
                  />
                ) : detail.isPending || !blocks ? (
                  <div className="flex justify-center py-6">
                    <Spinner />
                  </div>
                ) : hasChanges(blocks) ? (
                  <>
                    <p className="mb-3 text-xs text-muted-foreground">
                      Compared with what you have now:{' '}
                      <ins className="rounded-sm bg-emerald-100 px-1 text-emerald-900 no-underline dark:bg-emerald-950 dark:text-emerald-200">
                        green
                      </ins>{' '}
                      comes back,{' '}
                      <del className="rounded-sm bg-rose-100 px-1 text-rose-900 dark:bg-rose-950 dark:text-rose-200">
                        struck through
                      </del>{' '}
                      goes away.
                    </p>
                    <DiffView blocks={blocks} />
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    This version reads the same as what you have now.
                  </p>
                )}
              </div>
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
