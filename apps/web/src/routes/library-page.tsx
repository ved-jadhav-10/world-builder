import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import {
  BookMarked,
  ChevronLeft,
  Copy,
  Eye,
  LogOut,
  Pencil,
  Plus,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  LIBRARY_ITEM_KIND_LABELS,
  LIBRARY_MEMBER_ROLE_HELP,
  LIBRARY_MEMBER_ROLES,
  LIBRARY_ROLE_LABELS,
  MAX_LIBRARY_ITEMS,
  MAX_LIBRARY_NOTE,
  SHARED_LIBRARY_NOTE,
  chainedTableNames,
  hasRole,
  type LibraryItem,
  type LibraryItemKind,
  type LibraryItemSummary,
  type LibraryMemberRole,
  type LibrarySummary,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import {
  useAddLibraryMember,
  useCreateLibrary,
  useDeleteLibrary,
  useDeleteLibraryItem,
  useLibraries,
  useLibraryItem,
  useLibraryItems,
  useLibraryMembers,
  useLibraryPeople,
  useRemoveLibraryMember,
  useRenameLibrary,
  useSetLibraryMemberRole,
  useUpdateLibraryItem,
} from '@/api/library-queries';
import { useWorlds } from '@/api/queries';
import { Brand } from '@/components/brand';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { CopyPlanForm } from '@/components/from-library-dialog';
import { LibraryItemRow } from '@/components/library-parts';
import { usePageSize } from '@/lib/use-page-size';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { Input, Label, NativeSelect, Textarea } from '@/components/ui/inputs';
import { EmptyState, PageSpinner } from '@/components/ui/misc';
import { UserMenu } from '@/components/user-menu';
import { useSession } from '@/lib/auth-client';
import {
  docPreviewText,
  fieldPreview,
  ITEM_KIND_ORDER,
  itemCountLabel,
  libraryRoleLabel,
} from '@/lib/library-ui';
import { cn } from '@/lib/utils';

function NewLibraryDialog({ onMade }: { onMade: (id: string) => void }) {
  const create = useCreateLibrary();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');

  function submit(event: FormEvent) {
    event.preventDefault();
    create.mutate(name, {
      onSuccess: (library) => {
        setOpen(false);
        setName('');
        onMade(library.id);
        toast.success('Library made. Add people to it from its page.');
      },
      onError: (e) => toast.error(errorMessage(e)),
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className="w-full max-sm:h-12">
          <Plus /> New shared library
        </Button>
      </DialogTrigger>
      <DialogContent
        title="New shared library"
        description="A pool you and the people you pick can add to and copy from, such as a party’s homebrew."
      >
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="library-name">Name</Label>
            <Input
              id="library-name"
              value={name}
              maxLength={80}
              required
              autoFocus
              className="max-sm:h-12"
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <p className="text-[13px] text-muted-foreground">{SHARED_LIBRARY_NOTE}.</p>
          <DialogFooter className="mt-0">
            <Button
              type="submit"
              className="max-sm:h-14"
              disabled={create.isPending || !name.trim()}
            >
              Make library
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RenameLibraryDialog({ library }: { library: LibrarySummary }) {
  const rename = useRenameLibrary(library.id);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(library.name);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setName(library.name);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="max-sm:h-12">
          <Pencil /> Rename
        </Button>
      </DialogTrigger>
      <DialogContent title="Rename library">
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            rename.mutate(name, {
              onSuccess: () => setOpen(false),
              onError: (e) => toast.error(errorMessage(e)),
            });
          }}
        >
          <Input
            aria-label="Name"
            value={name}
            maxLength={80}
            required
            autoFocus
            className="max-sm:h-12"
            onChange={(event) => setName(event.target.value)}
          />
          <DialogFooter className="mt-0">
            <Button
              type="submit"
              className="max-sm:h-12"
              disabled={rename.isPending || !name.trim()}
            >
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** What a frozen copy holds, in words, so the person can check it before copying it anywhere. */
function ItemPreview({ item }: { item: LibraryItem }) {
  const { snapshot } = item;
  const fields = fieldPreview(snapshot);
  const body =
    snapshot.kind === 'entry' || snapshot.kind === 'template' ? docPreviewText(snapshot.body) : '';
  return (
    <div className="space-y-4 text-sm">
      <p className="text-muted-foreground">
        {LIBRARY_ITEM_KIND_LABELS[item.kind]}
        {item.sourceWorldName ? ` · from ${item.sourceWorldName}` : ''}
      </p>
      {item.note ? <p>{item.note}</p> : null}
      {snapshot.kind === 'entry' || snapshot.kind === 'template' ? (
        <>
          <p>
            <span className="text-muted-foreground">Type: </span>
            {snapshot.type.name}
          </p>
          {snapshot.summary ? <p>{snapshot.summary}</p> : null}
          {fields.length > 0 ? (
            <dl className="space-y-1">
              {fields.map((field) => (
                <div key={field.label} className="flex flex-wrap gap-x-2">
                  <dt className="text-muted-foreground">{field.label}:</dt>
                  <dd className="min-w-0 break-words">{field.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {body ? <p className="whitespace-pre-line text-[13px]">{body}</p> : null}
          {snapshot.kind === 'entry' && snapshot.tags.length > 0 ? (
            <p className="text-muted-foreground">Tags: {snapshot.tags.join(', ')}</p>
          ) : null}
        </>
      ) : null}
      {snapshot.kind === 'table' ? (
        <>
          {snapshot.description ? <p>{snapshot.description}</p> : null}
          <ol className="list-decimal space-y-0.5 pl-5">
            {snapshot.rows.slice(0, 15).map((row, index) => (
              <li key={index} className="break-words">
                {row.text} <span className="text-muted-foreground">(weight {row.weight})</span>
              </li>
            ))}
          </ol>
          {snapshot.rows.length > 15 ? (
            <p className="text-muted-foreground">and {snapshot.rows.length - 15} more rows</p>
          ) : null}
          {chainedTableNames(snapshot.rows).length > 0 ? (
            <p className="text-muted-foreground">
              Rolls into {snapshot.chained.map((n) => `“${n}”`).join(', ')} by name.
            </p>
          ) : null}
        </>
      ) : null}
      {snapshot.kind === 'type' || snapshot.kind === 'template' ? (
        <ul className="space-y-0.5">
          {snapshot.type.fieldSchema.map((field) => (
            <li key={field.key}>
              {field.label}{' '}
              <span className="text-muted-foreground">
                ({field.type}
                {field.gmOnly ? ', GM only' : ''})
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {item.gmContent ? (
        <p className="rounded-md bg-muted px-3 py-2 text-[13px]">
          This holds the GM’s secrets. Only owners and co-GMs of{' '}
          {item.sourceWorldName ?? 'its world'} can see it.
        </p>
      ) : null}
      {item.leftOut ? (
        <p className="rounded-md bg-muted px-3 py-2 text-[13px]">
          Secret blocks and GM-only fields were left out when it was saved.
        </p>
      ) : null}
    </div>
  );
}

function PreviewDialog({ libraryId, item }: { libraryId: string; item: LibraryItemSummary }) {
  const [open, setOpen] = useState(false);
  const full = useLibraryItem(libraryId, open ? item.id : null);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="max-sm:h-12"
          aria-label={`Look at ${item.name}`}
        >
          <Eye /> Look
        </Button>
      </DialogTrigger>
      <DialogContent title={item.name} className="max-w-xl">
        {full.data ? <ItemPreview item={full.data} /> : <PageSpinner />}
      </DialogContent>
    </Dialog>
  );
}

/** Pick one of the worlds you can edit, then copy the item into it. */
function CopyToWorldDialog({ libraryId, item }: { libraryId: string; item: LibraryItemSummary }) {
  const worlds = useWorlds();
  const editable = (worlds.data ?? []).filter((world) => hasRole(world.role, 'editor'));
  const [open, setOpen] = useState(false);
  const [worldId, setWorldId] = useState('');
  const [started, setStarted] = useState(false);
  const world = editable.find((w) => w.id === worldId) ?? editable[0];
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setStarted(false);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="max-sm:h-12">
          <Copy /> Copy to a world
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Copy “${item.name}” to a world`}
        description="You can copy into worlds you own or are a co-GM in."
      >
        {worlds.isPending ? (
          <PageSpinner />
        ) : !world ? (
          <p className="text-sm text-muted-foreground">
            You are not an owner or co-GM of any world yet.
          </p>
        ) : started ? (
          <CopyPlanForm
            key={world.id}
            worldId={world.id}
            base={`/w/${world.slug}`}
            libraryId={libraryId}
            itemId={item.id}
            onBack={() => setStarted(false)}
          />
        ) : (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="copy-world">World</Label>
              <NativeSelect
                id="copy-world"
                className="max-sm:h-12"
                value={world.id}
                onChange={(event) => setWorldId(event.target.value)}
              >
                {editable.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <DialogFooter className="mt-0">
              <Button className="max-sm:h-14" onClick={() => setStarted(true)}>
                Next
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function EditItemDialog({ libraryId, item }: { libraryId: string; item: LibraryItemSummary }) {
  const update = useUpdateLibraryItem(libraryId);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(item.name);
  const [note, setNote] = useState(item.note);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setName(item.name);
          setNote(item.note);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="max-sm:h-12" aria-label={`Edit ${item.name}`}>
          <Pencil /> Edit
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Name and note"
        description="Only the name and note change. What is saved inside stays as it was."
      >
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            update.mutate(
              { id: item.id, name: name.trim(), note },
              {
                onSuccess: () => setOpen(false),
                onError: (e) => toast.error(errorMessage(e)),
              },
            );
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="item-name">Name</Label>
            <Input
              id="item-name"
              value={name}
              maxLength={120}
              required
              className="max-sm:h-12"
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="item-note">Note</Label>
            <Textarea
              id="item-note"
              value={note}
              maxLength={MAX_LIBRARY_NOTE}
              className="min-h-16"
              onChange={(event) => setNote(event.target.value)}
            />
          </div>
          <DialogFooter className="mt-0">
            <Button
              type="submit"
              className="max-sm:h-14"
              disabled={update.isPending || !name.trim()}
            >
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Members({ library }: { library: LibrarySummary }) {
  const isOwner = library.role === 'owner';
  const members = useLibraryMembers(library.id);
  const people = useLibraryPeople(isOwner);
  const add = useAddLibraryMember(library.id);
  const setRole = useSetLibraryMemberRole(library.id);
  const remove = useRemoveLibraryMember(library.id);
  const [personId, setPersonId] = useState('');
  const [role, setRole2] = useState<LibraryMemberRole>('viewer');
  const inLibrary = new Set((members.data ?? []).map((m) => m.userId));
  const choices = (people.data ?? []).filter((person) => !inLibrary.has(person.id));
  const fail = (e: unknown) => toast.error(errorMessage(e));

  return (
    <section className="space-y-3" aria-labelledby="members-heading">
      <h2 id="members-heading" className="flex items-center gap-2 font-serif text-xl font-medium">
        <Users className="size-5" /> People
      </h2>
      <ul className="divide-y rounded-xl border bg-card">
        {(members.data ?? []).map((member) => (
          <li key={member.userId} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
            <span className="min-w-32 flex-1 truncate text-sm font-medium">{member.name}</span>
            {isOwner && member.role !== 'owner' ? (
              <NativeSelect
                aria-label={`What ${member.name} can do`}
                className="h-9 w-auto max-sm:h-12"
                value={member.role}
                onChange={(event) =>
                  setRole.mutate(
                    { userId: member.userId, role: event.target.value as LibraryMemberRole },
                    { onError: fail },
                  )
                }
              >
                {LIBRARY_MEMBER_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {LIBRARY_ROLE_LABELS[r]}
                  </option>
                ))}
              </NativeSelect>
            ) : (
              <span className="text-sm text-muted-foreground">
                {LIBRARY_ROLE_LABELS[member.role]}
              </span>
            )}
            {isOwner && member.role !== 'owner' ? (
              <Button
                variant="ghost"
                size="sm"
                className="max-sm:h-12"
                aria-label={`Remove ${member.name}`}
                onClick={() => remove.mutate(member.userId, { onError: fail })}
              >
                <X /> Remove
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {isOwner ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const userId = personId || choices[0]?.id;
            if (!userId) return;
            add.mutate(
              { userId, role },
              {
                onSuccess: () => setPersonId(''),
                onError: fail,
              },
            );
          }}
        >
          <div className="min-w-48 flex-1 space-y-1.5">
            <Label htmlFor="add-person">Add someone from your worlds</Label>
            <NativeSelect
              id="add-person"
              className="max-sm:h-12"
              value={personId || choices[0]?.id || ''}
              disabled={choices.length === 0}
              onChange={(event) => setPersonId(event.target.value)}
            >
              {choices.length === 0 ? <option value="">Nobody else to add</option> : null}
              {choices.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="add-role">Can</Label>
            <NativeSelect
              id="add-role"
              className="max-sm:h-12"
              value={role}
              onChange={(event) => setRole2(event.target.value as LibraryMemberRole)}
            >
              {LIBRARY_MEMBER_ROLES.map((r) => (
                <option key={r} value={r}>
                  {LIBRARY_ROLE_LABELS[r]}: {LIBRARY_MEMBER_ROLE_HELP[r].toLowerCase()}
                </option>
              ))}
            </NativeSelect>
          </div>
          <Button
            type="submit"
            className="max-sm:h-12"
            disabled={add.isPending || choices.length === 0}
          >
            <Plus /> Add
          </Button>
        </form>
      ) : null}
      <p className="text-[13px] text-muted-foreground">
        Only people who share a world with you can be added. {SHARED_LIBRARY_NOTE}.
      </p>
    </section>
  );
}

function LibraryPanel({
  library,
  onGone,
}: {
  library: LibrarySummary;
  onGone: (id: string) => void;
}) {
  const canWrite = library.role === 'owner' || library.role === 'editor';
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<LibraryItemKind | ''>('');
  const page = usePageSize();
  const items = useLibraryItems(library.id, { q, kind, limit: page.limit });
  const remove = useDeleteLibraryItem(library.id);
  const deleteLibrary = useDeleteLibrary(library.id);
  const leave = useRemoveLibraryMember(library.id);
  const { data: session } = useSession();
  const fail = (e: unknown) => toast.error(errorMessage(e));

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="break-words font-serif text-3xl font-medium">{library.name}</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {library.kind === 'personal'
                ? 'Only you can see this library. It keeps everything, secret blocks too.'
                : `Owned by ${library.owner.name}. You are ${
                    library.role === 'owner'
                      ? 'the owner'
                      : `a${library.role === 'editor' ? 'n editor' : ' viewer'}`
                  }.`}{' '}
              {itemCountLabel(library.itemCount)} of {MAX_LIBRARY_ITEMS.toLocaleString()}.
            </p>
          </div>
          {library.kind === 'shared' ? (
            <div className="flex flex-wrap items-center gap-1">
              {library.role === 'owner' ? (
                <>
                  <RenameLibraryDialog library={library} />
                  <ConfirmDialog
                    title={`Delete “${library.name}”?`}
                    description="Everything in it is removed for everyone in it. Copies already made in worlds stay."
                    onConfirm={() =>
                      deleteLibrary.mutateAsync().then(
                        () => onGone(library.id),
                        (e) => fail(e),
                      )
                    }
                    trigger={
                      <Button variant="ghost" size="sm" className="max-sm:h-12">
                        <Trash2 /> Delete
                      </Button>
                    }
                  />
                </>
              ) : (
                <ConfirmDialog
                  title={`Leave “${library.name}”?`}
                  description="You will no longer see what is in it. The owner can add you again."
                  confirmLabel="Leave"
                  onConfirm={() =>
                    leave.mutateAsync(session?.user.id ?? '').then(
                      () => onGone(library.id),
                      (e) => fail(e),
                    )
                  }
                  trigger={
                    <Button variant="ghost" size="sm" className="max-sm:h-12">
                      <LogOut /> Leave
                    </Button>
                  }
                />
              )}
            </div>
          ) : null}
        </div>
        {library.kind === 'shared' ? (
          <p className="text-[13px] text-muted-foreground">{SHARED_LIBRARY_NOTE}.</p>
        ) : null}
      </div>

      <section className="space-y-3" aria-label="Items">
        <div className="flex flex-wrap gap-2">
          <div className="relative min-w-48 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="Search by name"
              placeholder="Search by name"
              className="pl-9 max-sm:h-12"
              value={q}
              onChange={(event) => {
                setQ(event.target.value);
                page.reset();
              }}
            />
          </div>
          <NativeSelect
            aria-label="Kind"
            className="w-auto max-sm:h-12"
            value={kind}
            onChange={(event) => {
              setKind(event.target.value as LibraryItemKind | '');
              page.reset();
            }}
          >
            <option value="">All kinds</option>
            {ITEM_KIND_ORDER.map((k) => (
              <option key={k} value={k}>
                {LIBRARY_ITEM_KIND_LABELS[k]}
              </option>
            ))}
          </NativeSelect>
        </div>
        {items.isPending ? (
          <PageSpinner />
        ) : (items.data?.items.length ?? 0) === 0 ? (
          <EmptyState
            icon={<BookMarked />}
            title={q || kind ? 'Nothing matches' : 'Nothing here yet'}
          >
            {q || kind ? (
              <p>Try another word or kind.</p>
            ) : (
              <p>
                Open an entry, table, entry type or template in one of your worlds and choose “Save
                to library”.
              </p>
            )}
          </EmptyState>
        ) : (
          <ul className="divide-y rounded-xl border bg-card">
            {items.data!.items.map((item) => (
              <LibraryItemRow
                key={item.id}
                item={item}
                actions={
                  <>
                    <PreviewDialog libraryId={library.id} item={item} />
                    <CopyToWorldDialog libraryId={library.id} item={item} />
                    {canWrite ? (
                      <>
                        <EditItemDialog libraryId={library.id} item={item} />
                        <ConfirmDialog
                          title={`Remove “${item.name}”?`}
                          description="It is removed from this library. Copies already made in worlds stay."
                          confirmLabel="Remove"
                          onConfirm={() => remove.mutateAsync(item.id).catch(fail)}
                          trigger={
                            <Button
                              variant="ghost"
                              size="sm"
                              className="max-sm:h-12"
                              aria-label={`Remove ${item.name}`}
                            >
                              <Trash2 /> Remove
                            </Button>
                          }
                        />
                      </>
                    ) : null}
                  </>
                }
              />
            ))}
          </ul>
        )}
        {items.data?.nextCursor ? (
          <Button variant="outline" className="w-full max-sm:h-12" onClick={page.more}>
            Show more ({items.data.total - items.data.items.length} left)
          </Button>
        ) : null}
        <p className="text-[13px] text-muted-foreground">
          Items are frozen copies. Pictures are not kept. A library holds up to{' '}
          {MAX_LIBRARY_ITEMS.toLocaleString()} items.
        </p>
      </section>

      {library.kind === 'shared' ? <Members library={library} /> : null}
    </div>
  );
}

/**
 * The content library: things kept once and copied into any world you edit. Outside every world,
 * so it is reached from the front page.
 */
export function Component() {
  const libraries = useLibraries();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const list = libraries.data ?? [];
  const selected = list.find((library) => library.id === selectedId) ?? list[0];

  return (
    <div className="min-h-dvh">
      <header className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-4 px-4">
        <Brand to="/" />
        <div className="w-52">
          <UserMenu />
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 pb-16 pt-6">
        <Link
          to="/"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ChevronLeft className="size-3" /> Your worlds
        </Link>
        <h1 className="mt-1 font-serif text-4xl font-medium">Your library</h1>
        <p className="mt-2 max-w-2xl text-muted-foreground">
          Monsters, characters, tables, entry types and templates you want to use in more than one
          world. Save them from a world, then copy them into any world you edit.
        </p>

        {libraries.isPending ? (
          <div className="mt-8">
            <PageSpinner />
          </div>
        ) : (
          <div className="mt-8 grid gap-8 lg:grid-cols-[15rem_minmax(0,1fr)]">
            <nav aria-label="Libraries" className="space-y-1">
              {list.map((library) => (
                <button
                  key={library.id}
                  type="button"
                  aria-current={library.id === selected?.id ? 'page' : undefined}
                  onClick={() => setSelectedId(library.id)}
                  className={cn(
                    'flex min-h-12 w-full flex-col justify-center rounded-md px-3 py-1.5 text-left text-sm hover:bg-muted',
                    library.id === selected?.id && 'bg-accent text-accent-foreground',
                  )}
                >
                  <span className="truncate font-medium">{library.name}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {libraryRoleLabel(library)} · {itemCountLabel(library.itemCount)}
                  </span>
                </button>
              ))}
              <div className="pt-2">
                <NewLibraryDialog onMade={setSelectedId} />
              </div>
            </nav>
            <div className="min-w-0">
              {selected ? (
                <LibraryPanel
                  key={selected.id}
                  library={selected}
                  onGone={() => setSelectedId(null)}
                />
              ) : null}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
