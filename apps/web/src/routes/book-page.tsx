import { ArrowDown, ArrowUp, BookOpen, Download, Eye, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import {
  BOOK_AUDIENCE_LABELS,
  BOOK_AUDIENCES,
  BOOK_PAPERS,
  BOOK_STYLE_LABELS,
  BOOK_STYLES,
  MAX_BOOK_ENTRIES,
  type BookAudience,
  type BookPaper,
  type BookStyle,
} from '@atlas/shared';
import { makeBook, saveBlob } from '@/api/book-queries';
import { useImages } from '@/api/gm-queries';
import { useEntityIndex, useTags } from '@/api/queries';
import { useSystemPack } from '@/api/system-pack-queries';
import { BookLegalPanel } from '@/components/book-legal-panel';
import { Button } from '@/components/ui/button';
import { Input, Label, NativeSelect } from '@/components/ui/inputs';
import { PageSpinner } from '@/components/ui/misc';
import { addEntries, keepExisting, moveEntry, removeEntry, sortByName } from '@/lib/book-picker';
import { bookRequest, loadBookChoices, saveBookChoices, type BookChoices } from '@/lib/book-prefs';
import { errorMessage } from '@/api/client';
import { useWorld } from '@/lib/world-context';

/**
 * World settings › Publish as a book: pick entries and their order, a title page, a style and
 * who it is for, and get a PDF (shown here first). The server decides what each audience may see.
 * The last choices are remembered for this world in this browser.
 */
export function BookPage() {
  const { world, base, canEdit, types, typeById } = useWorld();
  // Adding SRD monsters puts the SRD notice on the Legal page whatever is ticked.
  const pack = useSystemPack(world.id, canEdit);
  const index = useEntityIndex(world.id);
  const tags = useTags(world.id);
  const images = useImages(world.id);
  const [choices, setChoices] = useState<BookChoices>(() => loadBookChoices(world.id, world.name));
  const [busy, setBusy] = useState<'preview' | 'download' | null>(null);
  const [preview, setPreview] = useState<{ url: string; note: string } | null>(null);
  const previewUrl = useRef<string | null>(null);
  const [typeToAdd, setTypeToAdd] = useState('');
  const [tagToAdd, setTagToAdd] = useState('');
  const [oneToAdd, setOneToAdd] = useState('');

  const entries = useMemo(() => index.data ?? [], [index.data]);
  const byId = useMemo(() => new Map(entries.map((entry) => [entry.id, entry])), [entries]);
  const nameOf = (id: string) => byId.get(id)?.name ?? '';

  // A remembered list may name entries that were deleted since: those are simply not in the book.
  const chosen = useMemo(
    () => keepExisting(choices.entryIds, new Set(entries.map((entry) => entry.id))),
    [choices.entryIds, entries],
  );

  useEffect(() => saveBookChoices(world.id, choices), [world.id, choices]);
  useEffect(
    () => () => {
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    },
    [],
  );

  const set = (patch: Partial<BookChoices>) => setChoices((current) => ({ ...current, ...patch }));
  const add = (ids: string[]) => set({ entryIds: addEntries(chosen, ids) });

  async function run(kind: 'preview' | 'download') {
    setBusy(kind);
    try {
      const result = await makeBook(
        world,
        bookRequest({ ...choices, entryIds: chosen }),
        kind === 'preview',
      );
      const note =
        result.skipped > 0
          ? `${result.skipped} ${result.skipped === 1 ? 'entry was' : 'entries were'} left out because ${choices.audience === 'player' ? 'players cannot see' : 'they no longer exist'}.`
          : '';
      if (kind === 'download') {
        saveBlob(result.blob, `${choices.title.trim() || world.slug}.pdf`);
        if (note) toast.message(note);
      } else {
        if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
        previewUrl.current = URL.createObjectURL(result.blob);
        setPreview({ url: previewUrl.current, note });
      }
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  if (!canEdit) {
    return (
      <p className="text-sm text-muted-foreground">
        Switch back to your own view to publish a book.
      </p>
    );
  }
  if (index.isPending) return <PageSpinner />;

  const ready = chosen.length > 0 && choices.title.trim() !== '';
  const notChosen = sortByName(
    entries.map((e) => e.id).filter((id) => !chosen.includes(id)),
    nameOf,
  );

  return (
    <div className="max-w-4xl space-y-8">
      <div>
        <Link to={`${base}/settings`} className="text-xs text-muted-foreground hover:underline">
          World settings
        </Link>
        <h1 className="mt-1 flex items-center gap-2 font-serif text-2xl font-semibold">
          <BookOpen className="size-5" /> Publish as a book
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Turn entries into a printable book (PDF): a title page, contents, one chapter for each
          kind of entry, and a Legal page for the licences you use. Your choices are remembered for
          this world on this computer.
        </p>
      </div>

      <section className="space-y-4 rounded-xl border bg-card p-5">
        <h2 className="font-semibold">Entries</h2>
        <div className="flex flex-wrap items-end gap-4">
          <div className="space-y-1.5">
            <Label htmlFor="book-add-type">Add every entry of a kind</Label>
            <div className="flex gap-2">
              <NativeSelect
                id="book-add-type"
                className="w-44"
                value={typeToAdd}
                onChange={(event) => setTypeToAdd(event.target.value)}
              >
                <option value="">Choose a kind…</option>
                {types.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.name}
                  </option>
                ))}
              </NativeSelect>
              <Button
                variant="outline"
                disabled={!typeToAdd}
                onClick={() => {
                  add(
                    sortByName(
                      entries.filter((e) => e.typeId === typeToAdd).map((e) => e.id),
                      nameOf,
                    ),
                  );
                  setTypeToAdd('');
                }}
              >
                Add
              </Button>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="book-add-tag">Add every entry with a tag</Label>
            <div className="flex gap-2">
              <NativeSelect
                id="book-add-tag"
                className="w-44"
                value={tagToAdd}
                onChange={(event) => setTagToAdd(event.target.value)}
              >
                <option value="">{tags.data?.length ? 'Choose a tag…' : 'No tags yet'}</option>
                {(tags.data ?? []).map((tag) => (
                  <option key={tag.id} value={tag.id}>
                    {tag.name}
                  </option>
                ))}
              </NativeSelect>
              <Button
                variant="outline"
                disabled={!tagToAdd}
                onClick={() => {
                  add(
                    sortByName(
                      entries.filter((e) => e.tagIds.includes(tagToAdd)).map((e) => e.id),
                      nameOf,
                    ),
                  );
                  setTagToAdd('');
                }}
              >
                Add
              </Button>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="book-add-one">Add one entry</Label>
            <div className="flex gap-2">
              <NativeSelect
                id="book-add-one"
                className="w-52"
                value={oneToAdd}
                onChange={(event) => setOneToAdd(event.target.value)}
              >
                <option value="">Choose an entry…</option>
                {notChosen.map((id) => (
                  <option key={id} value={id}>
                    {nameOf(id)}
                  </option>
                ))}
              </NativeSelect>
              <Button
                variant="outline"
                disabled={!oneToAdd}
                onClick={() => {
                  add([oneToAdd]);
                  setOneToAdd('');
                }}
              >
                Add
              </Button>
            </div>
          </div>
        </div>

        {chosen.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing chosen yet.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>
                {chosen.length} of {MAX_BOOK_ENTRIES} entries, printed in this order
                {choices.groupByType
                  ? ' (grouped by kind, kinds in the order they first appear)'
                  : ''}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => set({ entryIds: sortByName(chosen, nameOf) })}
              >
                Sort by name
              </Button>
              <Button variant="ghost" size="sm" onClick={() => set({ entryIds: [] })}>
                <X /> Clear
              </Button>
            </div>
            <ol className="max-h-80 space-y-1 overflow-y-auto rounded-lg border p-2">
              {chosen.map((id, position) => (
                <li
                  key={id}
                  className="flex items-center gap-2 rounded px-2 py-1 text-sm hover:bg-muted/50"
                >
                  <span className="w-7 text-right text-xs text-muted-foreground">
                    {position + 1}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{nameOf(id)}</span>
                  <span className="text-xs text-muted-foreground">
                    {typeById.get(byId.get(id)?.typeId ?? '')?.name}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    aria-label={`Move ${nameOf(id)} up`}
                    disabled={position === 0}
                    onClick={() => set({ entryIds: moveEntry(chosen, id, -1) })}
                  >
                    <ArrowUp />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    aria-label={`Move ${nameOf(id)} down`}
                    disabled={position === chosen.length - 1}
                    onClick={() => set({ entryIds: moveEntry(chosen, id, 1) })}
                  >
                    <ArrowDown />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    aria-label={`Take ${nameOf(id)} out`}
                    onClick={() => set({ entryIds: removeEntry(chosen, id) })}
                  >
                    <Trash2 />
                  </Button>
                </li>
              ))}
            </ol>
          </>
        )}
      </section>

      <section className="space-y-4 rounded-xl border bg-card p-5">
        <h2 className="font-semibold">Title page</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="book-title">Title</Label>
            <Input
              id="book-title"
              value={choices.title}
              maxLength={200}
              onChange={(event) => set({ title: event.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="book-subtitle">Subtitle (optional)</Label>
            <Input
              id="book-subtitle"
              value={choices.subtitle}
              maxLength={200}
              onChange={(event) => set({ subtitle: event.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="book-author">Author (your name if left empty)</Label>
            <Input
              id="book-author"
              value={choices.author}
              maxLength={200}
              onChange={(event) => set({ author: event.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="book-cover">Cover picture (optional)</Label>
            <NativeSelect
              id="book-cover"
              value={choices.coverImageId ?? ''}
              onChange={(event) => set({ coverImageId: event.target.value || null })}
            >
              <option value="">No picture</option>
              {(images.data ?? []).map((image) => (
                <option key={image.id} value={image.id}>
                  {image.caption || image.entityName || 'Untitled picture'}
                </option>
              ))}
            </NativeSelect>
          </div>
        </div>
      </section>

      <section className="space-y-4 rounded-xl border bg-card p-5">
        <h2 className="font-semibold">Look and audience</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="book-style">Style</Label>
            <NativeSelect
              id="book-style"
              value={choices.style}
              onChange={(event) => set({ style: event.target.value as BookStyle })}
            >
              {BOOK_STYLES.map((style) => (
                <option key={style} value={style}>
                  {BOOK_STYLE_LABELS[style]}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="book-paper">Paper</Label>
            <NativeSelect
              id="book-paper"
              value={choices.paper}
              onChange={(event) => set({ paper: event.target.value as BookPaper })}
            >
              {BOOK_PAPERS.map((paper) => (
                <option key={paper} value={paper}>
                  {paper === 'a4' ? 'A4' : 'US Letter'}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="book-audience">Who is it for?</Label>
            <NativeSelect
              id="book-audience"
              value={choices.audience}
              onChange={(event) => set({ audience: event.target.value as BookAudience })}
            >
              {BOOK_AUDIENCES.map((audience) => (
                <option key={audience} value={audience}>
                  {BOOK_AUDIENCE_LABELS[audience]}
                </option>
              ))}
            </NativeSelect>
            <p className="text-xs text-muted-foreground">
              {choices.audience === 'player'
                ? 'Entries players cannot see are left out, and so are secret blocks, GM-only fields and the parts of "Show only when" blocks whose condition is false right now.'
                : 'Everything you wrote is printed, including secret blocks and both branches of "Show only when" blocks (marked). Do not hand this copy to players.'}
            </p>
          </div>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input
              type="checkbox"
              checked={choices.groupByType}
              onChange={(event) => set({ groupByType: event.target.checked })}
            />
            Start a new chapter for each kind of entry
          </label>
        </div>
      </section>

      <BookLegalPanel
        value={choices.licences}
        onChange={(licences) => set({ licences })}
        srdLocked={pack.data?.usesSrd === true}
        system={pack.data?.system}
      />

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          disabled={!ready || busy !== null}
          onClick={() => void run('preview')}
        >
          <Eye /> {busy === 'preview' ? 'Making the preview…' : 'Preview'}
        </Button>
        <Button disabled={!ready || busy !== null} onClick={() => void run('download')}>
          <Download /> {busy === 'download' ? 'Making the PDF…' : 'Download PDF'}
        </Button>
        {!ready ? (
          <span className="text-xs text-muted-foreground">
            Choose at least one entry and give the book a title.
          </span>
        ) : null}
      </div>

      {preview ? (
        <section className="space-y-2">
          {preview.note ? (
            <p className="text-sm text-amber-700 dark:text-amber-300">{preview.note}</p>
          ) : null}
          <iframe
            title="Preview of the book"
            src={preview.url}
            className="h-[80vh] w-full rounded-lg border bg-muted"
          />
        </section>
      ) : null}
    </div>
  );
}

export { BookPage as Component };
