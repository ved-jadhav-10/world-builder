import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Check, Search } from 'lucide-react';
import {
  LIBRARY_ITEM_KIND_LABELS,
  type LibraryCopyPlan,
  type LibraryCopyResult,
  type LibraryItemKind,
  type LibraryItemSummary,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import {
  useCopyFromLibrary,
  useCopyPlan,
  useLibraries,
  useLibraryItems,
} from '@/api/library-queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { Input, Label, NativeSelect } from '@/components/ui/inputs';
import { PageSpinner } from '@/components/ui/misc';
import { LibraryItemRow } from '@/components/library-parts';
import { usePageSize } from '@/lib/use-page-size';
import { useWorld } from '@/lib/world-context';

type Choice = 'match' | 'bring' | 'pick';

/**
 * What copying one item into one world asks: for an entry or template, which type it goes into
 * (the world's own with the same key, the item's type made new, or another one); then the copy.
 * Says plainly what was left out or is missing, and where the copy is.
 */
export function CopyPlanForm({
  worldId,
  base,
  libraryId,
  itemId,
  onBack,
}: {
  worldId: string;
  base: string;
  libraryId: string;
  itemId: string;
  onBack?: () => void;
}) {
  const plan = useCopyPlan(worldId, libraryId, itemId);
  const copy = useCopyFromLibrary(worldId);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [pickedTypeId, setPickedTypeId] = useState('');
  const [result, setResult] = useState<LibraryCopyResult | null>(null);
  const [error, setError] = useState<string>();

  if (plan.isPending) return <PageSpinner />;
  if (plan.error || !plan.data) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-destructive">{errorMessage(plan.error)}</p>
        {onBack ? (
          <Button variant="outline" onClick={onBack}>
            Back
          </Button>
        ) : null}
      </div>
    );
  }
  const data: LibraryCopyPlan = plan.data;
  const needsType = data.kind === 'entry' || data.kind === 'template';
  const effective: Choice = choice ?? (data.matchTypeId ? 'match' : 'bring');
  const typeId = effective === 'pick' ? pickedTypeId || data.types[0]?.id || '' : undefined;

  if (result) {
    return (
      <div className="space-y-4">
        <p className="flex items-center gap-2 text-sm font-medium">
          <Check className="size-4 text-primary" /> Copied as “{result.name}”
        </p>
        {result.notes.length > 0 ? (
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            {result.notes.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        ) : null}
        <p className="text-sm text-muted-foreground">
          It is kept to you (GM only) until you choose who sees it.
        </p>
        <DialogFooter className="mt-0">
          <Button asChild className="max-sm:h-12">
            <Link to={`${base}${result.path}`}>Open it</Link>
          </Button>
        </DialogFooter>
      </div>
    );
  }

  function submit() {
    setError(undefined);
    copy.mutate(
      {
        libraryId,
        itemId,
        ...(needsType && effective === 'bring' ? { bringType: true } : {}),
        ...(needsType && effective === 'pick' && typeId ? { typeId } : {}),
      },
      { onSuccess: setResult, onError: (e) => setError(errorMessage(e)) },
    );
  }

  const radio = (value: Choice, label: ReactNode) => (
    <label className="flex min-h-12 cursor-pointer items-center gap-3 rounded-md border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-accent">
      <input
        type="radio"
        name="copy-type"
        className="size-4 accent-primary"
        checked={effective === value}
        onChange={() => setChoice(value)}
      />
      <span>{label}</span>
    </label>
  );

  return (
    <div className="space-y-4">
      <div>
        <p className="font-medium">{data.name}</p>
        <p className="text-xs text-muted-foreground">{LIBRARY_ITEM_KIND_LABELS[data.kind]}</p>
      </div>
      {needsType && data.itemType ? (
        <fieldset className="space-y-2">
          <legend className="mb-1 text-[13px] font-medium text-muted-foreground">
            Which type does it go in?
          </legend>
          {data.matchTypeId
            ? radio(
                'match',
                <>
                  The world’s{' '}
                  <strong>{data.types.find((t) => t.id === data.matchTypeId)?.name}</strong> type.
                  Values go into fields with the same key.
                </>,
              )
            : null}
          {data.canBringType
            ? radio(
                'bring',
                <>
                  Make the <strong>{data.itemType.name}</strong> type from this item, with its
                  fields
                </>,
              )
            : null}
          {radio('pick', 'Another type of this world')}
          {effective === 'pick' ? (
            <NativeSelect
              aria-label="Type"
              value={pickedTypeId || data.types[0]?.id || ''}
              className="max-sm:h-12"
              onChange={(event) => setPickedTypeId(event.target.value)}
            >
              {data.types.map((type) => (
                <option key={type.id} value={type.id}>
                  {type.name}
                </option>
              ))}
            </NativeSelect>
          ) : null}
        </fieldset>
      ) : null}
      {data.nameTaken ? (
        <p className="text-sm text-muted-foreground">
          This world already has one with that name, so the copy gets a number after it.
        </p>
      ) : null}
      {data.notes.length > 0 ? (
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          {data.notes.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
      {data.noPackNote ? (
        <p className="rounded-md bg-muted px-3 py-2 text-[13px]">{data.noPackNote}</p>
      ) : null}
      {error ? <p className="text-[13px] text-destructive">{error}</p> : null}
      <DialogFooter className="mt-0">
        {onBack ? (
          <Button variant="outline" className="max-sm:h-12" onClick={onBack}>
            Back
          </Button>
        ) : null}
        <Button className="max-sm:h-14" disabled={copy.isPending} onClick={submit}>
          Copy into this world
        </Button>
      </DialogFooter>
    </div>
  );
}

/** Finds an item in one of the person's libraries: pick a library, search by name, choose. */
export function LibraryItemPicker({
  kinds,
  onPick,
}: {
  kinds: readonly LibraryItemKind[];
  onPick: (item: LibraryItemSummary, libraryId: string) => void;
}) {
  const libraries = useLibraries();
  const [libraryId, setLibraryId] = useState('');
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<LibraryItemKind | ''>(kinds.length === 1 ? kinds[0]! : '');
  const page = usePageSize();
  const list = libraries.data ?? [];
  const current = list.find((library) => library.id === libraryId) ?? list[0];
  const items = useLibraryItems(current?.id, { q, kind, limit: page.limit });
  // A single kind of thing (the tables page) never shows other kinds.
  const shown = (items.data?.items ?? []).filter((item) => kinds.includes(item.kind));

  useEffect(() => page.reset(), [q, kind, current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (libraries.isPending) return <PageSpinner />;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <div className="min-w-40 flex-1 space-y-1.5">
          <Label htmlFor="pick-library">Library</Label>
          <NativeSelect
            id="pick-library"
            className="max-sm:h-12"
            value={current?.id ?? ''}
            onChange={(event) => setLibraryId(event.target.value)}
          >
            {list.map((library) => (
              <option key={library.id} value={library.id}>
                {library.name}
                {library.kind === 'shared' ? ' (shared)' : ''}
              </option>
            ))}
          </NativeSelect>
        </div>
        {kinds.length > 1 ? (
          <div className="space-y-1.5">
            <Label htmlFor="pick-kind">Kind</Label>
            <NativeSelect
              id="pick-kind"
              className="max-sm:h-12"
              value={kind}
              onChange={(event) => setKind(event.target.value as LibraryItemKind | '')}
            >
              <option value="">All</option>
              {kinds.map((k) => (
                <option key={k} value={k}>
                  {LIBRARY_ITEM_KIND_LABELS[k]}
                </option>
              ))}
            </NativeSelect>
          </div>
        ) : null}
      </div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          aria-label="Search by name"
          placeholder="Search by name"
          className="pl-9 max-sm:h-12"
          value={q}
          onChange={(event) => setQ(event.target.value)}
        />
      </div>
      {items.isPending ? (
        <PageSpinner />
      ) : shown.length === 0 ? (
        <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
          {q || kind ? 'Nothing matches.' : 'Nothing saved here yet.'}
        </p>
      ) : (
        <ul className="max-h-[50dvh] divide-y overflow-y-auto rounded-xl border bg-card">
          {shown.map((item) => (
            <LibraryItemRow
              key={item.id}
              item={item}
              actions={
                <Button
                  size="sm"
                  className="max-sm:h-12"
                  onClick={() => current && onPick(item, current.id)}
                >
                  Choose
                </Button>
              }
            />
          ))}
        </ul>
      )}
      {items.data?.nextCursor ? (
        <Button variant="outline" className="w-full max-sm:h-12" onClick={page.more}>
          Show more
        </Button>
      ) : null}
    </div>
  );
}

/**
 * "From your library": finds an item and copies it into the open world. For the owner and co-GMs
 * of the world; `kinds` limits what is offered (the tables page offers tables).
 */
export function FromLibraryDialog({
  kinds,
  trigger,
}: {
  kinds: readonly LibraryItemKind[];
  trigger: ReactNode;
}) {
  const { world, base } = useWorld();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<{ itemId: string; libraryId: string } | null>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setPicked(null);
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent
        title="From your library"
        description="Copy something you saved into this world. The copy is new and kept to the GM."
        className="max-w-2xl"
      >
        {picked ? (
          <CopyPlanForm
            worldId={world.id}
            base={base}
            libraryId={picked.libraryId}
            itemId={picked.itemId}
            onBack={() => setPicked(null)}
          />
        ) : (
          <LibraryItemPicker
            kinds={kinds}
            onPick={(item, libraryId) => setPicked({ itemId: item.id, libraryId })}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
