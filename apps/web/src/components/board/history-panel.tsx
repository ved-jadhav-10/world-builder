import { History, Save, Trash2, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import type { RevisionSummary } from '@atlas/shared';
import {
  useBoardRevisions,
  useCreateBoardRevision,
  useDeleteBoardRevision,
} from '@/api/board-history-queries';
import { errorMessage } from '@/api/client';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/inputs';
import { EmptyState, Spinner } from '@/components/ui/misc';
import { cn, timeAgo } from '@/lib/utils';
import { useWorld } from '@/lib/world-context';

const KIND_LABEL: Record<RevisionSummary['kind'], string> = {
  auto: 'Saved version',
  manual: 'Named version',
  restore: 'Restore',
};

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * The saved versions of a board, beside the canvas. Pick one to look at it on the canvas, name the
 * present arrangement to keep it, or delete a version. Bringing one back is in the preview. This is
 * for the GM side only; players are never offered it.
 */
export function BoardHistoryPanel({
  boardId,
  picked,
  onPick,
  onClose,
}: {
  boardId: string;
  picked: string | null;
  onPick: (revisionId: string | null) => void;
  onClose: () => void;
}) {
  const { world } = useWorld();
  const list = useBoardRevisions(world.id, boardId, true);
  const create = useCreateBoardRevision(world.id, boardId);
  const remove = useDeleteBoardRevision(world.id, boardId);
  const [label, setLabel] = useState('');
  const versions = list.data ?? [];

  async function saveNamed(event: FormEvent) {
    event.preventDefault();
    const name = label.trim();
    if (!name) return;
    try {
      const made = await create.mutateAsync(name);
      setLabel('');
      onPick(made.id);
      toast.success('Version kept');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <aside
      aria-label="Version history"
      className={cn(
        'absolute inset-y-0 right-0 z-20 flex w-80 max-w-[92vw] flex-col border-l bg-card shadow-xl',
        // On a phone the old version takes the whole canvas; "Back" there returns to this list.
        picked && 'max-sm:hidden',
      )}
    >
      <div className="flex items-center gap-1 border-b p-2">
        <h2 className="flex-1 px-1 font-serif text-lg font-semibold">Version history</h2>
        <Button variant="ghost" size="icon-sm" onClick={onClose} title="Close the history">
          <X />
          <span className="sr-only">Close the history</span>
        </Button>
      </div>
      <form onSubmit={saveNamed} className="space-y-1 border-b p-2">
        <div className="flex gap-1">
          <Input
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder="Name this version"
            aria-label="Name for a new version"
            maxLength={80}
          />
          <Button
            type="submit"
            variant="outline"
            size="icon"
            disabled={!label.trim() || create.isPending}
            title="Keep the board as it is now"
          >
            <Save />
            <span className="sr-only">Keep this version</span>
          </Button>
        </div>
        <p className="px-0.5 text-xs text-muted-foreground">
          Versions are kept as you work, a new one after a pause. Name one to keep it.
        </p>
      </form>
      <div className="min-h-0 flex-1 overflow-y-auto p-1">
        {list.isPending ? (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        ) : versions.length === 0 ? (
          <EmptyState icon={<History />} title="No earlier versions yet">
            <p>Versions appear here once you change the board.</p>
          </EmptyState>
        ) : (
          <ul aria-label="Versions" className="space-y-1">
            {versions.map((version) => (
              <li key={version.id} className="group flex items-start gap-1">
                <button
                  type="button"
                  onClick={() => onPick(picked === version.id ? null : version.id)}
                  aria-current={version.id === picked}
                  className={cn(
                    'min-w-0 flex-1 rounded-md border px-3 py-2 text-left text-sm',
                    version.id === picked
                      ? 'border-primary bg-accent'
                      : 'border-transparent hover:bg-muted',
                  )}
                >
                  <span className="block truncate font-medium">
                    {version.label || KIND_LABEL[version.kind]}
                  </span>
                  <span
                    className="block text-xs text-muted-foreground"
                    title={when(version.createdAt)}
                  >
                    {timeAgo(version.createdAt)} · {version.author ?? 'earlier arrangement'} ·{' '}
                    {version.words} {version.words === 1 ? 'item' : 'items'}
                  </span>
                </button>
                <ConfirmDialog
                  trigger={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="mt-1 text-destructive"
                      title="Delete this version"
                    >
                      <Trash2 />
                      <span className="sr-only">Delete this version</span>
                    </Button>
                  }
                  title="Delete this version?"
                  description="It is removed from the history. The board as it is now is not affected."
                  onConfirm={async () => {
                    await remove.mutateAsync(version.id);
                    if (picked === version.id) onPick(null);
                  }}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}
