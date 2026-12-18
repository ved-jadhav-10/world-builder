import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Check } from 'lucide-react';
import {
  LIBRARY_ITEM_KIND_LABELS,
  MAX_LIBRARY_NOTE,
  SHARED_LIBRARY_NOTE,
  type LibraryItemKind,
  type LibrarySaveResult,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useLibraries, useSaveToLibrary } from '@/api/library-queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { Input, Label, NativeSelect, Textarea } from '@/components/ui/inputs';
import { defaultLibrary, writableLibraries } from '@/lib/library-ui';
import { useWorld } from '@/lib/world-context';

/**
 * Keeps a frozen copy of an entry, table, entry type or template in one of the person's libraries.
 * What the copy holds depends on who is saving: a player gets what they can see; a GM keeps
 * everything in their own library, and only what players could see in a shared one.
 */
export function SaveToLibraryDialog({
  kind,
  sourceId,
  defaultName,
  trigger,
}: {
  kind: LibraryItemKind;
  sourceId: string;
  defaultName: string;
  trigger: ReactNode;
}) {
  const { world, audience } = useWorld();
  const [open, setOpen] = useState(false);
  // Asked only once the dialog is opened: the first ask makes the personal library.
  const libraries = useLibraries(open);
  const save = useSaveToLibrary(world.id);
  const [libraryId, setLibraryId] = useState('');
  const [name, setName] = useState(defaultName);
  const [note, setNote] = useState('');
  const [result, setResult] = useState<LibrarySaveResult | null>(null);
  const [error, setError] = useState<string>();

  const writable = writableLibraries(libraries.data ?? []);
  const chosen =
    writable.find((library) => library.id === libraryId) ?? defaultLibrary(writable) ?? null;
  const isGm = audience === 'gm';
  const label = LIBRARY_ITEM_KIND_LABELS[kind].toLowerCase();

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    // This dialog can open from inside another form (a type's editor); its save is its own.
    event.stopPropagation();
    if (!chosen) return;
    setError(undefined);
    save.mutate(
      { libraryId: chosen.id, kind, sourceId, name: name.trim() || undefined, note },
      { onSuccess: setResult, onError: (e) => setError(errorMessage(e)) },
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setName(defaultName);
          setNote('');
          setResult(null);
          setError(undefined);
        }
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent
        title="Save to library"
        description={`Keeps a frozen copy of this ${label} outside the world. Changing it here later does not change the copy.`}
      >
        {result ? (
          <div className="space-y-4">
            <p className="flex items-center gap-2 text-sm font-medium">
              <Check className="size-4 text-primary" /> Saved to {chosen?.name}
            </p>
            {result.notes.length > 0 ? (
              <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                {result.notes.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            ) : null}
            <DialogFooter className="mt-0">
              <Button variant="outline" asChild className="max-sm:h-12">
                <Link to="/library">Open your library</Link>
              </Button>
              <Button className="max-sm:h-12" onClick={() => setOpen(false)}>
                Done
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="save-library">Library</Label>
              <NativeSelect
                id="save-library"
                value={chosen?.id ?? ''}
                className="max-sm:h-12"
                onChange={(event) => setLibraryId(event.target.value)}
              >
                {writable.map((library) => (
                  <option key={library.id} value={library.id}>
                    {library.name}
                    {library.kind === 'shared' ? ' (shared)' : ''}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="save-name">Name in the library</Label>
              <Input
                id="save-name"
                value={name}
                maxLength={120}
                required
                className="max-sm:h-12"
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="save-note">Note (optional)</Label>
              <Textarea
                id="save-note"
                value={note}
                maxLength={MAX_LIBRARY_NOTE}
                className="min-h-14"
                placeholder="Where you would use it"
                onChange={(event) => setNote(event.target.value)}
              />
            </div>
            <p className="rounded-md bg-muted px-3 py-2 text-[13px] text-muted-foreground">
              {!isGm
                ? 'You save what you can see in this world: nothing the GM keeps hidden comes along.'
                : chosen?.kind === 'shared'
                  ? `${SHARED_LIBRARY_NOTE}. The one exception is a library where everyone is a co-GM of this world.`
                  : 'Your own library keeps everything, secret blocks and GM-only fields too.'}
              {kind === 'entry' ? ' Pictures are not saved.' : ''}
            </p>
            {error ? <p className="text-[13px] text-destructive">{error}</p> : null}
            <DialogFooter className="mt-0">
              <Button
                type="submit"
                className="max-sm:h-14"
                disabled={save.isPending || !chosen || !name.trim()}
              >
                Save
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
