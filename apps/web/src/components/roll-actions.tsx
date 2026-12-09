import { BookmarkPlus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { suggestEntryName, type RollLogEntry, type TableRollResult } from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useSaveRollAsEntry } from '@/api/table-queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Input, Label, NativeSelect } from '@/components/ui/inputs';
import { defaultSaveType } from '@/lib/roll-helpers';
import { useWorld } from '@/lib/world-context';

/**
 * "Save as entry" under a table roll, for the GM and co-GMs only (the API refuses anyone else).
 * Asks for a type and a name (the first generated name, or the first line), then opens the entry.
 */
export function SaveAsEntryButton({ entry }: { entry: RollLogEntry }) {
  const { world, types, base, canEdit, audience } = useWorld();
  const navigate = useNavigate();
  const save = useSaveRollAsEntry(world.id);
  const [open, setOpen] = useState(false);
  const [typeId, setTypeId] = useState('');
  const [name, setName] = useState('');
  if (!canEdit || audience !== 'gm' || entry.kind !== 'table') return null;

  const detail = entry.detail as TableRollResult;
  const openDialog = () => {
    setName(suggestEntryName(detail));
    setTypeId(defaultSaveType(types));
    setOpen(true);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate(
      { rollId: entry.id, typeId, name },
      {
        onSuccess: (created) => {
          setOpen(false);
          toast.success('Saved as a new entry');
          void navigate(`${base}/e/${created.id}`);
        },
        onError: (error) => toast.error(errorMessage(error)),
      },
    );
  };

  return (
    <>
      <Button variant="ghost" size="sm" onClick={openDialog}>
        <BookmarkPlus /> Save as entry
      </Button>
      <Dialog open={open} onOpenChange={setOpen} modal={false}>
        <DialogContent
          ownBackdrop
          title="Save as entry"
          description="The result becomes the entry’s summary. If it has several lines or links to entries, it is written into the text too. The entry starts as GM only."
        >
          <form onSubmit={submit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="save-roll-type">Type</Label>
              <NativeSelect
                id="save-roll-type"
                value={typeId}
                onChange={(event) => setTypeId(event.target.value)}
              >
                {types.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="save-roll-name">Name</Label>
              <Input
                id="save-roll-name"
                autoFocus
                value={name}
                maxLength={200}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <DialogFooter className="mt-0">
              <Button variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending || !name.trim() || !typeId}>
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
