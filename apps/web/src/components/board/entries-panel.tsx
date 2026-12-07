import { GripVertical, Plus, X } from 'lucide-react';
import { useMemo, useState, type DragEvent } from 'react';
import { useEntityList, useSearch } from '@/api/queries';
import { EntityIcon } from '@/components/entity-icon';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/inputs';
import { ENTRY_DRAG_TYPE, MAX_DRAGGED_ENTRIES, type DraggedEntry } from '@/lib/board-drop';
import { useDebounced } from '@/lib/use-debounced';
import { useWorld } from '@/lib/world-context';

/**
 * A list of the world's entries beside the board. Drag one (or the ticked ones) onto the board to
 * make cards at the drop point; the Add buttons do the same without dragging, for the keyboard
 * and for touch screens, where dragging between the list and the board is not possible.
 */
export function EntriesPanel({
  onAdd,
  onClose,
  onBoard,
}: {
  onAdd: (entries: DraggedEntry[]) => void;
  onClose: () => void;
  /** Entries that already have a card on the board. */
  onBoard: ReadonlySet<string>;
}) {
  const { world, typeById } = useWorld();
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Map<string, DraggedEntry>>(new Map());
  const debounced = useDebounced(query.trim(), 150);
  const search = useSearch(world.id, debounced, { limit: 30 });
  const list = useEntityList(world.id, { sort: 'name', limit: 50 });

  const rows: DraggedEntry[] = useMemo(
    () =>
      debounced
        ? (search.data ?? []).map(({ id, name, typeId, summary }) => ({
            id,
            name,
            typeId,
            summary,
          }))
        : (list.data?.pages.flatMap((page) => page.items) ?? []).map(
            ({ id, name, typeId, summary, visibility }) => ({
              id,
              name,
              typeId,
              summary,
              visibility,
            }),
          ),
    [debounced, search.data, list.data],
  );

  const toggle = (entry: DraggedEntry) =>
    setPicked((current) => {
      const next = new Map(current);
      if (next.has(entry.id)) next.delete(entry.id);
      else if (next.size < MAX_DRAGGED_ENTRIES) next.set(entry.id, entry);
      return next;
    });

  const onDragStart = (event: DragEvent, entry: DraggedEntry) => {
    // Dragging a ticked row carries all the ticked ones; any other row carries just itself.
    const carried = picked.has(entry.id) ? [...picked.values()] : [entry];
    event.dataTransfer.setData(ENTRY_DRAG_TYPE, JSON.stringify(carried));
    event.dataTransfer.effectAllowed = 'copy';
  };

  const loading = debounced ? search.isLoading : list.isLoading;

  return (
    <aside
      aria-label="Add entries"
      // Dropping on the list itself is not a drop on the board.
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onDragOver={(event) => event.stopPropagation()}
      className="absolute inset-y-0 right-0 z-20 flex w-72 max-w-[85vw] flex-col border-l bg-card shadow-xl"
    >
      <div className="flex items-center gap-1 border-b p-2">
        <h2 className="flex-1 px-1 font-serif text-lg font-semibold">Add entries</h2>
        <Button variant="ghost" size="icon-sm" onClick={onClose} title="Close the list">
          <X />
          <span className="sr-only">Close the list</span>
        </Button>
      </div>
      <div className="space-y-1 border-b p-2">
        <Input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Find an entry…"
          aria-label="Find an entry"
        />
        <p className="px-0.5 text-xs text-muted-foreground">
          Drag onto the board, or use Add. Tick several to add them together.
        </p>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto p-1">
        {rows.map((entry) => {
          const type = typeById.get(entry.typeId);
          const ticked = picked.has(entry.id);
          return (
            <li
              key={entry.id}
              draggable
              onDragStart={(event) => onDragStart(event, entry)}
              className="group flex items-center gap-1.5 rounded-md px-1 py-1 hover:bg-muted"
            >
              <GripVertical className="size-4 shrink-0 cursor-grab text-muted-foreground/60" />
              <input
                type="checkbox"
                checked={ticked}
                onChange={() => toggle(entry)}
                aria-label={`Select ${entry.name}`}
                className="size-4 shrink-0 accent-primary"
              />
              <EntityIcon
                icon={type?.icon ?? 'file-text'}
                color={type?.color}
                className="size-4 shrink-0"
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{entry.name}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {type?.name}
                  {onBoard.has(entry.id) ? ' · on the board' : ''}
                </span>
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                title={`Add ${entry.name} to the board`}
                onClick={() => onAdd([entry])}
              >
                <Plus />
                <span className="sr-only">Add {entry.name} to the board</span>
              </Button>
            </li>
          );
        })}
        {!loading && rows.length === 0 ? (
          <li className="px-2 py-3 text-sm text-muted-foreground">No entries found.</li>
        ) : null}
        {!debounced && list.hasNextPage ? (
          <li className="p-1">
            <Button
              variant="ghost"
              size="sm"
              className="w-full"
              disabled={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            >
              Show more
            </Button>
          </li>
        ) : null}
      </ul>
      {picked.size > 0 ? (
        <div className="flex items-center gap-2 border-t p-2">
          <Button
            size="sm"
            className="flex-1"
            onClick={() => {
              onAdd([...picked.values()]);
              setPicked(new Map());
            }}
          >
            <Plus /> Add {picked.size} {picked.size === 1 ? 'entry' : 'entries'}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setPicked(new Map())}>
            Clear
          </Button>
        </div>
      ) : null}
    </aside>
  );
}
