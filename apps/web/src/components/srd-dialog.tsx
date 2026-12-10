import { useMemo, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { errorMessage } from '@/api/client';
import { useAddSrd, useSrdList } from '@/api/system-pack-queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { Input, Label } from '@/components/ui/inputs';
import { Spinner } from '@/components/ui/misc';
import { useWorld } from '@/lib/world-context';

/**
 * "Add monsters from the SRD": a short list of monsters from the System Reference Document 5.2.1,
 * which Wizards of the Coast released under Creative Commons Attribution 4.0. Each one becomes a
 * Creature entry with a stat block, and carries the attribution the licence asks for.
 */
export function SrdDialog({ trigger }: { trigger: ReactNode }) {
  const { world } = useWorld();
  const [open, setOpen] = useState(false);
  const list = useSrdList(world.id, open);
  const add = useAddSrd(world.id);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [duplicate, setDuplicate] = useState<'skip' | 'copy'>('skip');

  const monsters = useMemo(() => list.data?.monsters ?? [], [list.data]);
  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return needle
      ? monsters.filter((m) => `${m.name} ${m.kind} ${m.cr}`.toLowerCase().includes(needle))
      : monsters;
  }, [monsters, filter]);
  const existingPicked = monsters.filter((m) => picked.has(m.key) && m.existingId).length;

  const toggle = (key: string) =>
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  async function submit() {
    try {
      const result = await add.mutateAsync({ keys: [...picked], duplicate });
      const skipped = result.skipped.length;
      toast.success(
        `Added ${result.added.length} ${result.added.length === 1 ? 'monster' : 'monsters'}` +
          (skipped > 0 ? `; skipped ${skipped} already in the world` : ''),
      );
      setPicked(new Set());
      setOpen(false);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Each opening starts from the safe choice: adding a copy is asked for each time.
        if (next) setDuplicate('skip');
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent
        className="max-w-2xl"
        title="Add monsters from the SRD"
        description="Pick monsters to add as Creature entries with stat blocks. Only the GM sees them until you reveal them."
      >
        {list.isPending ? (
          <Spinner />
        ) : list.isError ? (
          <p className="text-sm text-destructive">{errorMessage(list.error)}</p>
        ) : (
          <div className="space-y-3">
            <p className="rounded-md border bg-muted/40 p-3 text-xs">
              {list.data.licence.replace(/[.\s]*$/, '.')} Each monster you add keeps this note, and
              a book you make from this world gets it on its Legal page automatically.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                aria-label="Filter monsters"
                placeholder="Filter by name, type or CR"
                className="h-8 max-w-64"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  setPicked((current) => new Set([...current, ...shown.map((m) => m.key)]))
                }
              >
                Pick the {shown.length} shown
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setPicked(new Set())}>
                Clear
              </Button>
            </div>
            <ul
              className="max-h-72 divide-y overflow-y-auto rounded-md border"
              aria-label="Monsters"
            >
              {shown.map((m) => (
                <li key={m.key}>
                  <label className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-muted/50">
                    <input
                      type="checkbox"
                      checked={picked.has(m.key)}
                      onChange={() => toggle(m.key)}
                    />
                    <span className="flex-1">{m.name}</span>
                    {m.existingId ? (
                      <span className="text-xs text-muted-foreground">already in this world</span>
                    ) : null}
                    <span className="text-xs text-muted-foreground">
                      {m.size} {m.kind}, CR {m.cr}
                    </span>
                  </label>
                </li>
              ))}
              {shown.length === 0 ? (
                <li className="px-3 py-2 text-sm text-muted-foreground">No monster matches.</li>
              ) : null}
            </ul>
            {existingPicked > 0 ? (
              <fieldset className="space-y-1 text-sm">
                <legend className="text-sm font-medium">
                  {existingPicked} of the monsters you picked {existingPicked === 1 ? 'is' : 'are'}{' '}
                  already here
                </legend>
                <Label className="flex items-center gap-2 font-normal">
                  <input
                    type="radio"
                    name="srd-duplicate"
                    checked={duplicate === 'skip'}
                    onChange={() => setDuplicate('skip')}
                  />
                  Skip them
                </Label>
                <Label className="flex items-center gap-2 font-normal">
                  <input
                    type="radio"
                    name="srd-duplicate"
                    checked={duplicate === 'copy'}
                    onChange={() => setDuplicate('copy')}
                  />
                  Add another copy of each
                </Label>
              </fieldset>
            ) : null}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button disabled={picked.size === 0 || add.isPending} onClick={() => void submit()}>
            Add {picked.size > 0 ? picked.size : ''} {picked.size === 1 ? 'monster' : 'monsters'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
