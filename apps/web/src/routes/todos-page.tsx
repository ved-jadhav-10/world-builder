import {
  ArrowDown,
  CalendarDays,
  ChevronDown,
  ChevronUp,
  Flag,
  GripVertical,
  Link2,
  ListChecks,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import {
  MAX_TODOS,
  TODO_DUE_MAX,
  TODO_DUE_MIN,
  isOverdue,
  sortTodos,
  todoDueState,
  type Todo,
  type TodoMove,
  type TodoSort,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import {
  useClearDoneTodos,
  useCreateTodo,
  useDeleteTodo,
  useMoveTodo,
  useTodos,
  useUpdateTodo,
} from '@/api/todo-queries';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { EntityIcon } from '@/components/entity-icon';
import { EntityPicker, type PickedEntity } from '@/components/entity-picker';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Input, Label, NativeSelect, Textarea } from '@/components/ui/inputs';
import { EmptyState, PageSpinner } from '@/components/ui/misc';
import { TODO_FILTERS, useToday, useTodoPrefs, type TodoFilter } from '@/lib/todo-prefs';
import { cn, timeAgo } from '@/lib/utils';
import { useWorld } from '@/lib/world-context';

/** A small chip showing the entry a task is about; it links to the entry. */
function EntryChip({ todo }: { todo: Todo }) {
  const { typeById, base } = useWorld();
  if (!todo.entity) return null;
  const type = typeById.get(todo.entity.typeId);
  return (
    <Link
      to={`${base}/e/${todo.entity.id}`}
      className="inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted"
    >
      <EntityIcon icon={type?.icon ?? 'file-text'} color={type?.color} className="size-3.5" />
      <span className="truncate">{todo.entity.name}</span>
    </Link>
  );
}

/** Pick the entry a task is about, or clear it. */
function EntryField({
  value,
  onChange,
}: {
  value: PickedEntity | null;
  onChange: (entity: PickedEntity | null) => void;
}) {
  const { typeById } = useWorld();
  const type = value ? typeById.get(value.typeId) : undefined;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <EntityPicker
        onSelect={onChange}
        trigger={
          <Button type="button" variant="outline" size="sm">
            <Link2 /> {value ? 'Change entry' : 'About an entry'}
          </Button>
        }
      />
      {value ? (
        <span className="inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-xs">
          <EntityIcon icon={type?.icon ?? 'file-text'} color={type?.color} className="size-3.5" />
          <span className="truncate">{value.name}</span>
          <button
            type="button"
            onClick={() => onChange(null)}
            className="rounded-full p-0.5 hover:bg-muted"
          >
            <X className="size-3" />
            <span className="sr-only">Unlink {value.name}</span>
          </button>
        </span>
      ) : null}
    </div>
  );
}

const PRIORITY_LABEL: Record<Todo['priority'], string> = {
  low: 'Low',
  normal: 'Normal',
  high: 'High',
};

const SORT_LABEL: Record<TodoSort, string> = {
  order: 'My order',
  due: 'Due date',
  priority: 'Priority',
};

const FILTER_LABEL: Record<TodoFilter, string> = {
  all: 'All',
  open: 'Open',
  done: 'Done',
  overdue: 'Overdue',
};

/** A small marker for a task that is not of normal priority. */
function PriorityMark({ todo }: { todo: Todo }) {
  if (todo.priority === 'normal') return null;
  const high = todo.priority === 'high';
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 text-xs font-medium',
        high ? 'text-destructive' : 'text-muted-foreground',
      )}
    >
      {high ? <Flag className="size-3.5" /> : <ArrowDown className="size-3.5" />}
      {PRIORITY_LABEL[todo.priority]} priority
    </span>
  );
}

/** When a task is due, in words: overdue ones are red, today's are marked. */
function DueLabel({ todo, today }: { todo: Todo; today: string }) {
  const due = todoDueState(todo.dueOn, today, todo.done);
  if (due.kind === 'none') return null;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 text-xs',
        due.kind === 'overdue' && 'font-semibold text-destructive',
        due.kind === 'today' && 'font-semibold text-primary',
        due.kind === 'tomorrow' && 'font-medium text-primary',
        (due.kind === 'soon' || due.kind === 'later' || due.kind === 'done') &&
          'text-muted-foreground',
      )}
    >
      <CalendarDays className="size-3.5" />
      {due.label}
    </span>
  );
}

/** The date and priority fields shared by the add row and the edit dialog. */
function DueAndPriority({
  dueOn,
  priority,
  onDueOn,
  onPriority,
  idPrefix,
}: {
  dueOn: string;
  priority: Todo['priority'];
  onDueOn: (value: string) => void;
  onPriority: (value: Todo['priority']) => void;
  idPrefix: string;
}) {
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="space-y-1">
        <Label htmlFor={`${idPrefix}-due`}>Due date</Label>
        <div className="flex items-center gap-1">
          <Input
            id={`${idPrefix}-due`}
            type="date"
            value={dueOn}
            min={TODO_DUE_MIN}
            max={TODO_DUE_MAX}
            onChange={(event) => onDueOn(event.target.value)}
            className="w-40"
          />
          {dueOn ? (
            <Button type="button" size="icon-sm" variant="ghost" onClick={() => onDueOn('')}>
              <X />
              <span className="sr-only">Remove the due date</span>
            </Button>
          ) : null}
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${idPrefix}-priority`}>Priority</Label>
        <NativeSelect
          id={`${idPrefix}-priority`}
          value={priority}
          onChange={(event) => onPriority(event.target.value as Todo['priority'])}
          className="w-32"
        >
          {(['high', 'normal', 'low'] as const).map((level) => (
            <option key={level} value={level}>
              {PRIORITY_LABEL[level]}
            </option>
          ))}
        </NativeSelect>
      </div>
    </div>
  );
}

function AddTodo() {
  const { world } = useWorld();
  const create = useCreateTodo(world.id);
  const [title, setTitle] = useState('');
  const [entry, setEntry] = useState<PickedEntity | null>(null);
  const [dueOn, setDueOn] = useState('');
  const [priority, setPriority] = useState<Todo['priority']>('normal');

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) return;
    create.mutate(
      { title, entityId: entry?.id ?? null, dueOn: dueOn || null, priority },
      {
        onSuccess: () => {
          setTitle('');
          setEntry(null);
          setDueOn('');
          setPriority('normal');
        },
        onError: (error) => toast.error(errorMessage(error)),
      },
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-2 rounded-xl border bg-card p-3">
      <div className="flex gap-2">
        <Input
          value={title}
          maxLength={200}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="Something to do: describe the harbour, redraw the north coast…"
          aria-label="New to-do"
        />
        <Button type="submit" disabled={create.isPending || !title.trim()}>
          <Plus /> Add
        </Button>
      </div>
      <EntryField value={entry} onChange={setEntry} />
      <DueAndPriority
        idPrefix="new-todo"
        dueOn={dueOn}
        priority={priority}
        onDueOn={setDueOn}
        onPriority={setPriority}
      />
    </form>
  );
}

function EditTodo({ todo, onClose }: { todo: Todo; onClose: () => void }) {
  const { world } = useWorld();
  const update = useUpdateTodo(world.id);
  const [title, setTitle] = useState(todo.title);
  const [notes, setNotes] = useState(todo.notes);
  const [entry, setEntry] = useState<PickedEntity | null>(todo.entity);
  const [dueOn, setDueOn] = useState(todo.dueOn ?? '');
  const [priority, setPriority] = useState(todo.priority);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    update.mutate(
      { id: todo.id, title, notes, entityId: entry?.id ?? null, dueOn: dueOn || null, priority },
      {
        onSuccess: onClose,
        onError: (error) => toast.error(errorMessage(error)),
      },
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="todo-title">To-do</Label>
        <Input
          id="todo-title"
          value={title}
          maxLength={200}
          required
          autoFocus
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="todo-notes">Notes</Label>
        <Textarea
          id="todo-notes"
          value={notes}
          maxLength={2000}
          rows={4}
          onChange={(event) => setNotes(event.target.value)}
        />
      </div>
      <EntryField value={entry} onChange={setEntry} />
      <DueAndPriority
        idPrefix="edit-todo"
        dueOn={dueOn}
        priority={priority}
        onDueOn={setDueOn}
        onPriority={setPriority}
      />
      <DialogFooter className="mt-0">
        <Button type="submit" disabled={update.isPending || !title.trim()}>
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}

/** What a drag is over: a row, and whether a drop would land above or below it. */
interface DropSpot {
  id: string;
  position: 'before' | 'after';
}

interface RowOrder {
  /** Drag, keyboard and button moves are on only in "My order" for the open tasks. */
  enabled: boolean;
  isFirst: boolean;
  isLast: boolean;
  dragId: string | null;
  drop: DropSpot | null;
  onMove: (move: TodoMove, via?: 'up' | 'down') => void;
  setDragId: (id: string | null) => void;
  setDrop: (spot: DropSpot | null) => void;
  /** Previous and next open task as the list shows them. */
  prevId: string | null;
  nextId: string | null;
}

function TodoRow({
  todo,
  today,
  canEdit,
  onEdit,
  order,
}: {
  todo: Todo;
  today: string;
  canEdit: boolean;
  onEdit: () => void;
  order: RowOrder;
}) {
  const { world } = useWorld();
  const update = useUpdateTodo(world.id);
  const remove = useDeleteTodo(world.id);
  const reorder = canEdit && order.enabled && !todo.done;
  const moveUp = () => order.prevId && order.onMove({ beforeId: order.prevId }, 'up');
  const moveDown = () => order.nextId && order.onMove({ afterId: order.nextId }, 'down');

  function onKeyDown(event: KeyboardEvent<HTMLLIElement>) {
    if (!reorder || !event.altKey) return;
    if (event.key === 'ArrowUp') moveUp();
    else if (event.key === 'ArrowDown') moveDown();
    else return;
    event.preventDefault();
  }

  function positionOf(event: DragEvent<HTMLElement>): DropSpot['position'] {
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientY < box.top + box.height / 2 ? 'before' : 'after';
  }

  return (
    <li
      data-todo-id={todo.id}
      className={cn(
        'relative flex items-start gap-2 rounded-lg px-2 py-2.5 hover:bg-muted/60',
        order.dragId === todo.id && 'opacity-40',
        order.drop?.id === todo.id &&
          order.dragId !== todo.id &&
          (order.drop.position === 'before'
            ? 'before:absolute before:inset-x-2 before:-top-px before:h-0.5 before:rounded before:bg-primary'
            : 'after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded after:bg-primary'),
      )}
      draggable={reorder}
      onKeyDown={onKeyDown}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', todo.id);
        order.setDragId(todo.id);
      }}
      onDragEnd={() => {
        order.setDragId(null);
        order.setDrop(null);
      }}
      onDragOver={(event) => {
        if (!order.dragId || !reorder || order.dragId === todo.id) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        const position = positionOf(event);
        if (order.drop?.id !== todo.id || order.drop.position !== position) {
          order.setDrop({ id: todo.id, position });
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) order.setDrop(null);
      }}
      onDrop={(event) => {
        if (!order.dragId || !reorder || order.dragId === todo.id) return;
        event.preventDefault();
        const position = positionOf(event);
        order.onMove(position === 'before' ? { beforeId: todo.id } : { afterId: todo.id });
        order.setDragId(null);
        order.setDrop(null);
      }}
    >
      {canEdit && order.enabled ? (
        <span
          className={cn(
            'mt-0.5 flex size-6 shrink-0 items-center justify-center text-muted-foreground',
            reorder ? 'cursor-grab active:cursor-grabbing' : 'invisible',
          )}
          aria-hidden="true"
        >
          <GripVertical className="size-4" />
        </span>
      ) : null}
      <input
        type="checkbox"
        checked={todo.done}
        disabled={!canEdit || update.isPending}
        onChange={() =>
          update.mutate(
            { id: todo.id, done: !todo.done },
            { onError: (error) => toast.error(errorMessage(error)) },
          )
        }
        aria-label={`${todo.done ? 'Reopen' : 'Finish'} ${todo.title}`}
        className="mt-1.5 size-4 shrink-0 accent-primary"
      />
      <div className="min-w-0 flex-1 space-y-1">
        <p className={todo.done ? 'text-muted-foreground line-through' : 'font-medium'}>
          {todo.title}
        </p>
        {todo.notes ? (
          <p className="whitespace-pre-wrap text-sm text-muted-foreground">{todo.notes}</p>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <DueLabel todo={todo} today={today} />
          {todo.done ? null : <PriorityMark todo={todo} />}
          <EntryChip todo={todo} />
          {todo.doneAt ? (
            <span className="text-xs text-muted-foreground">Done {timeAgo(todo.doneAt)}</span>
          ) : null}
          {canEdit && !todo.done ? (
            <NativeSelect
              aria-label={`Priority of ${todo.title}`}
              value={todo.priority}
              disabled={update.isPending}
              onChange={(event) =>
                update.mutate(
                  { id: todo.id, priority: event.target.value as Todo['priority'] },
                  { onError: (error) => toast.error(errorMessage(error)) },
                )
              }
              className="h-6 w-auto rounded px-1.5 py-0 pr-6 text-xs text-muted-foreground"
            >
              {(['high', 'normal', 'low'] as const).map((level) => (
                <option key={level} value={level}>
                  {PRIORITY_LABEL[level]} priority
                </option>
              ))}
            </NativeSelect>
          ) : null}
        </div>
      </div>
      {canEdit ? (
        <div className="flex shrink-0 items-center">
          {reorder ? (
            <>
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={order.isFirst}
                onClick={moveUp}
                data-move-up
              >
                <ChevronUp />
                <span className="sr-only">Move {todo.title} up (Alt and Up arrow)</span>
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={order.isLast}
                onClick={moveDown}
                data-move-down
              >
                <ChevronDown />
                <span className="sr-only">Move {todo.title} down (Alt and Down arrow)</span>
              </Button>
            </>
          ) : null}
          <Button size="icon-sm" variant="ghost" onClick={onEdit}>
            <Pencil />
            <span className="sr-only">Edit {todo.title}</span>
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            className="text-destructive"
            onClick={() =>
              remove.mutate(todo.id, { onError: (error) => toast.error(errorMessage(error)) })
            }
          >
            <Trash2 />
            <span className="sr-only">Delete {todo.title}</span>
          </Button>
        </div>
      ) : null}
    </li>
  );
}

/** Sort and filter controls; both are remembered in this browser. */
function Toolbar({
  sort,
  filter,
  onSort,
  onFilter,
  counts,
}: {
  sort: TodoSort;
  filter: TodoFilter;
  onSort: (sort: TodoSort) => void;
  onFilter: (filter: TodoFilter) => void;
  counts: Record<TodoFilter, number>;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div role="group" aria-label="Show" className="flex flex-wrap gap-1.5">
        {TODO_FILTERS.map((f) => (
          <Button
            key={f}
            size="sm"
            variant={filter === f ? 'default' : 'outline'}
            aria-pressed={filter === f}
            onClick={() => onFilter(f)}
          >
            {FILTER_LABEL[f]} ({counts[f]})
          </Button>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <Label htmlFor="todo-sort">Sort by</Label>
        <NativeSelect
          id="todo-sort"
          value={sort}
          onChange={(event) => onSort(event.target.value as TodoSort)}
          className="h-8 w-36"
        >
          {(Object.keys(SORT_LABEL) as TodoSort[]).map((value) => (
            <option key={value} value={value}>
              {SORT_LABEL[value]}
            </option>
          ))}
        </NativeSelect>
      </div>
    </div>
  );
}

export function TodosPage() {
  const { world, canEdit } = useWorld();
  const { data, isPending } = useTodos(world.id);
  const clear = useClearDoneTodos(world.id);
  const move = useMoveTodo(world.id);
  const today = useToday();
  const [prefs, setPrefs] = useTodoPrefs(world.id);
  const [editing, setEditing] = useState<Todo | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<DropSpot | null>(null);
  // After a keyboard move the row jumps; focus follows the button that was used.
  const refocus = useRef<{ id: string; via: 'up' | 'down' } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const sorted = sortTodos(data ?? [], prefs.sort);
  const arrangement = sorted.map((t) => t.id).join(',');
  useEffect(() => {
    const target = refocus.current;
    if (!target) return;
    refocus.current = null;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-todo-id="${target.id}"]`);
    const button = row?.querySelector<HTMLElement>(`[data-move-${target.via}]:not(:disabled)`);
    (button ?? row?.querySelector<HTMLElement>('input'))?.focus();
  }, [arrangement]);
  if (isPending) return <PageSpinner />;
  const todos = data ?? [];
  const counts: Record<TodoFilter, number> = {
    all: todos.length,
    open: todos.filter((t) => !t.done).length,
    done: todos.filter((t) => t.done).length,
    overdue: todos.filter((t) => isOverdue(t, today)).length,
  };
  const open =
    prefs.filter === 'done'
      ? []
      : sorted.filter((t) => !t.done && (prefs.filter !== 'overdue' || isOverdue(t, today)));
  const done =
    prefs.filter === 'all' || prefs.filter === 'done' ? sorted.filter((t) => t.done) : [];

  const reorderable = canEdit && prefs.sort === 'order';
  function moveTask(id: string, placement: TodoMove, via?: 'up' | 'down') {
    refocus.current = via ? { id, via } : null;
    move.mutate({ id, ...placement }, { onError: (error) => toast.error(errorMessage(error)) });
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <p className="text-sm font-medium text-muted-foreground">Writing and building</p>
        <h1 className="font-serif text-3xl font-semibold">To-do</h1>
        <p className="mt-1 text-muted-foreground">
          Things left to write, draw or decide. A task can point at an entry, so it is one click
          from the thing it is about, and can have a due date and a priority. Only you and your
          editors see this list.
        </p>
      </div>

      {canEdit ? <AddTodo /> : null}

      {todos.length === 0 ? (
        <EmptyState icon={<ListChecks />} title="Nothing to do">
          <p>Add a task above to keep track of what the world still needs.</p>
        </EmptyState>
      ) : (
        <div ref={listRef} className="space-y-6">
          <Toolbar
            sort={prefs.sort}
            filter={prefs.filter}
            onSort={(sort) => setPrefs({ sort })}
            onFilter={(filter) => setPrefs({ filter })}
            counts={counts}
          />
          {prefs.sort !== 'order' && canEdit ? (
            <p className="text-sm text-muted-foreground">
              Switch to "My order" to drag tasks into place.
            </p>
          ) : null}

          {prefs.filter !== 'done' ? (
            <section aria-label="Open to-dos" className="space-y-1">
              <h2 className="px-3 text-sm font-medium text-muted-foreground">
                {prefs.filter === 'overdue' ? 'Overdue' : 'Open'} ({open.length})
              </h2>
              {open.length === 0 ? (
                <p className="px-3 py-2 text-sm text-muted-foreground">
                  {prefs.filter === 'overdue' ? 'Nothing is overdue.' : 'All done. Nice.'}
                </p>
              ) : (
                <ul>
                  {open.map((todo, i) => (
                    <TodoRow
                      key={todo.id}
                      todo={todo}
                      today={today}
                      canEdit={canEdit}
                      onEdit={() => setEditing(todo)}
                      order={{
                        enabled: reorderable,
                        isFirst: i === 0,
                        isLast: i === open.length - 1,
                        prevId: open[i - 1]?.id ?? null,
                        nextId: open[i + 1]?.id ?? null,
                        dragId,
                        drop,
                        setDragId,
                        setDrop,
                        // A drop (no button used) is reported by the row it landed on, but moves the dragged one.
                        onMove: (placement, via) =>
                          moveTask(via || !dragId ? todo.id : dragId, placement, via),
                      }}
                    />
                  ))}
                </ul>
              )}
            </section>
          ) : null}

          {done.length > 0 ? (
            <section aria-label="Finished to-dos" className="space-y-1">
              <div className="flex items-center justify-between gap-2 px-3">
                <h2 className="text-sm font-medium text-muted-foreground">
                  Finished ({done.length})
                </h2>
                {canEdit ? (
                  <ConfirmDialog
                    trigger={
                      <Button size="sm" variant="ghost">
                        Clear finished
                      </Button>
                    }
                    title="Clear finished to-dos?"
                    confirmLabel="Clear"
                    description={`${counts.done} finished ${counts.done === 1 ? 'task is' : 'tasks are'} removed for good.`}
                    onConfirm={() => clear.mutateAsync()}
                  />
                ) : null}
              </div>
              <ul>
                {done.map((todo) => (
                  <TodoRow
                    key={todo.id}
                    todo={todo}
                    today={today}
                    canEdit={canEdit}
                    onEdit={() => setEditing(todo)}
                    order={{
                      enabled: false,
                      isFirst: true,
                      isLast: true,
                      prevId: null,
                      nextId: null,
                      dragId: null,
                      drop: null,
                      setDragId,
                      setDrop,
                      onMove: () => {},
                    }}
                  />
                ))}
              </ul>
            </section>
          ) : null}
          {prefs.filter === 'done' && done.length === 0 ? (
            <p className="px-3 text-sm text-muted-foreground">Nothing is finished yet.</p>
          ) : null}
          {todos.length >= MAX_TODOS ? (
            <p className="text-sm text-muted-foreground">
              This world is at its limit of {MAX_TODOS} to-dos. Clear some finished ones.
            </p>
          ) : null}
        </div>
      )}

      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent title="Edit to-do">
          {editing ? (
            <EditTodo key={editing.id} todo={editing} onClose={() => setEditing(null)} />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export { TodosPage as Component };
