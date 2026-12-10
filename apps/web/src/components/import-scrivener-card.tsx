import { useQueryClient } from '@tanstack/react-query';
import { FolderInput, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  groupToNotes,
  nextImportBatch,
  planToImportNodes,
  readScrivener,
  ScrivenerError,
  type ManuscriptImportResult,
  type ManuscriptNode,
  type MarkdownImportResult,
  type ScrivenerProject,
} from '@atlas/shared';
import { api, errorMessage } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Input, Label, NativeSelect } from '@/components/ui/inputs';
import { noteBatches } from '@/lib/import-batches';
import { readScrivenerFiles, ScrivenerFilesError, tooLargeNote } from '@/lib/scrivener-files';
import { useWorld } from '@/lib/world-context';

interface Report {
  book: boolean;
  scenes: number;
  words: number;
  entries: MarkdownImportResult;
}

const listAnd = (parts: string[]) =>
  parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;

const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** World settings › Import: a Scrivener project becomes a book, and its research becomes entries. */
export function ImportScrivenerCard() {
  const { world, types, canEdit, previewing } = useWorld();
  const qc = useQueryClient();
  const zipInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [project, setProject] = useState<ScrivenerProject | null>(null);
  const [notices, setNotices] = useState<string[]>([]);
  const [bookTitle, setBookTitle] = useState('');
  const [groupTypes, setGroupTypes] = useState<Record<string, string>>({});
  // The titles of the books already in the manuscript: a second import of the same book would
  // make a second copy, so the card says so while the title matches one.
  const [bookTitles, setBookTitles] = useState<string[]>([]);
  const [report, setReport] = useState<Report | null>(null);
  const allowed = canEdit && !previewing;
  const sameName = bookTitles.includes(bookTitle.trim().toLowerCase());

  async function read(list: FileList | null) {
    const picked = [...(list ?? [])];
    if (!picked.length) return;
    setReport(null);
    setError('');
    setProject(null);
    try {
      setBusy('Reading the project…');
      const files = await readScrivenerFiles(picked);
      // Reading a big project is slow; let the message show before the page is busy.
      await new Promise((resolve) => setTimeout(resolve, 0));
      const read = readScrivener(files.files);
      const title = read.manuscript?.bookTitle ?? read.name;
      const tree = await api<ManuscriptNode[]>('GET', `/worlds/${world.id}/manuscript`).catch(
        () => [],
      );
      setBookTitles(
        tree.filter((node) => node.kind === 'book').map((node) => node.title.trim().toLowerCase()),
      );
      setProject(read);
      setBookTitle(title);
      setNotices([tooLargeNote(files.tooLarge)].filter(Boolean));
      setGroupTypes(
        Object.fromEntries(
          read.groups.map((group) => [
            group.id,
            types.some((type) => type.key === group.suggestedTypeKey) ? group.suggestedTypeKey : '',
          ]),
        ),
      );
    } catch (caught) {
      const message =
        caught instanceof ScrivenerError || caught instanceof ScrivenerFilesError
          ? caught.message
          : 'That could not be read as a Scrivener project.';
      setError(message);
      toast.error(message);
    } finally {
      setBusy('');
      if (zipInput.current) zipInput.current.value = '';
      if (folderInput.current) folderInput.current.value = '';
    }
  }

  async function run() {
    if (!project) return;
    setError('');
    const done = { items: 0, total: 0 };
    try {
      const total: Report = {
        book: Boolean(project.manuscript),
        scenes: 0,
        words: 0,
        entries: { created: 0, skipped: [], byType: {} },
      };
      if (project.manuscript) {
        const all = planToImportNodes(project.manuscript, bookTitle);
        done.total = all.length;
        const ids: string[] = [];
        for (let start = 0; start < all.length;) {
          setBusy(`Making the book… (${start.toLocaleString()} of ${all.length.toLocaleString()})`);
          const batch = nextImportBatch(all, start, ids);
          const part = await api<ManuscriptImportResult>(
            'POST',
            `/worlds/${world.id}/import/manuscript`,
            { nodes: batch.nodes },
          );
          ids.push(...part.ids);
          total.scenes += part.scenes;
          total.words += part.words;
          start = batch.end;
          done.items = start;
        }
      }
      for (const group of project.groups) {
        const typeKey = groupTypes[group.id];
        if (!typeKey || group.docs.length === 0) continue;
        const batches = noteBatches(groupToNotes(group, typeKey));
        for (const [index, notes] of batches.entries()) {
          setBusy(`Making entries from “${group.title}”… (${index + 1} of ${batches.length})`);
          const part = await api<MarkdownImportResult>(
            'POST',
            `/worlds/${world.id}/import/markdown`,
            { notes, defaultTypeKey: typeKey },
          );
          total.entries.created += part.created;
          total.entries.skipped.push(...part.skipped);
          for (const [name, n] of Object.entries(part.byType)) {
            total.entries.byType[name] = (total.entries.byType[name] ?? 0) + n;
          }
        }
      }
      setReport(total);
      setProject(null);
      toast.success('Scrivener project brought in');
    } catch (caught) {
      const kept = done.items
        ? ` ${count(done.items, 'item')} of ${done.total.toLocaleString()} were already made and are kept; delete the book in the manuscript to start over.`
        : '';
      setError(`${errorMessage(caught)}${kept}`);
      toast.error(errorMessage(caught));
    } finally {
      setBusy('');
      void qc.invalidateQueries();
    }
  }

  const plan = project?.manuscript ?? null;
  const skipped = project?.skipped;
  const left = skipped
    ? [
        skipped.pictures + skipped.pdfs + skipped.webPages + skipped.otherFiles
          ? `${listAnd(
              [
                [skipped.pictures, 'picture'] as const,
                [skipped.pdfs, 'PDF'] as const,
                [skipped.webPages, 'web page'] as const,
                [skipped.otherFiles, 'other file'] as const,
              ]
                .filter(([n]) => n > 0)
                .map(([n, word]) => count(n, word)),
            )} (not text)`
          : '',
        skipped.trash ? `${count(skipped.trash, 'item')} in the Trash` : '',
        skipped.templates ? `${count(skipped.templates, 'template page')}` : '',
        skipped.empty ? `${count(skipped.empty, 'empty document')}` : '',
      ].filter(Boolean)
    : [];

  return (
    <section className="space-y-3 rounded-xl border bg-card p-5">
      <h2 className="font-semibold">Import a Scrivener project</h2>
      <p className="text-sm text-muted-foreground">
        The Draft becomes a book in the manuscript: folders become parts and chapters, and documents
        become scenes with their text, formatting and synopsis. Research, Characters and Places can
        become entries (GM-only). Choose the project’s <code>.scriv</code> folder, or a zip of it.
        Scrivener 2 and 3 projects work; Scrivener 1 projects need to be opened and saved in a newer
        Scrivener first.
      </p>
      <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
        <li>
          Scene notes, comments written into the text and footnotes are kept at the end of the scene
          in a GM-only block, so a copy for beta readers leaves them out.
        </li>
        <li>
          Labels, status and keywords become tags on entries. The Trash is never imported. Pictures,
          PDFs and web pages are not brought in; the preview says how many were left out.
        </li>
        <li>
          Underline and strikethrough, colours, fonts, tables and footnote numbers are not kept; the
          text itself always is. Nothing is changed in your project.
        </li>
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="outline"
          disabled={!allowed || !!busy}
          onClick={() => folderInput.current?.click()}
        >
          <FolderInput /> Choose a .scriv folder
        </Button>
        <Button
          variant="outline"
          disabled={!allowed || !!busy}
          onClick={() => zipInput.current?.click()}
        >
          <Upload /> Choose a zip
        </Button>
        <input
          ref={folderInput}
          type="file"
          className="hidden"
          aria-label="Scrivener project folder"
          // Not in React's types, but every current browser supports picking a folder this way.
          {...({ webkitdirectory: '' } as object)}
          multiple
          onChange={(event) => void read(event.target.files)}
        />
        <input
          ref={zipInput}
          type="file"
          className="hidden"
          aria-label="Zip of a Scrivener project"
          accept=".zip"
          onChange={(event) => void read(event.target.files)}
        />
      </div>
      {!allowed ? (
        <p className="text-sm text-muted-foreground">
          Only the GM, or an editor, can import, and not while previewing as a player.
        </p>
      ) : null}
      {busy ? (
        <p className="text-sm text-muted-foreground" role="status">
          {busy}
        </p>
      ) : null}
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}

      {project ? (
        <div className="space-y-3 rounded-lg border bg-background p-4">
          <p className="text-sm font-medium">
            “{project.name}” (Scrivener {project.version})
          </p>
          {plan ? (
            <div className="space-y-2">
              <div className="max-w-md space-y-1.5">
                <Label htmlFor="scrivener-book-title">Book title</Label>
                <Input
                  id="scrivener-book-title"
                  value={bookTitle}
                  maxLength={200}
                  onChange={(event) => setBookTitle(event.target.value)}
                />
              </div>
              {sameName ? (
                <p className="text-sm text-amber-700 dark:text-amber-400">
                  A book with this title is already in the manuscript. Importing adds another one;
                  change the title if that is not what you want.
                </p>
              ) : null}
              <p className="text-sm">
                {count(plan.scenes, 'scene')} in {count(plan.chapters, 'chapter')}
                {plan.parts ? ` and ${count(plan.parts, 'part')}` : ''}, {count(plan.words, 'word')}
                .
                {plan.flattened
                  ? ` ${count(plan.flattened, 'scene')} sat in folders nested deeper than a chapter and were moved up into it.`
                  : ''}
              </p>
              {skipped?.scenesWithNotes || skipped?.annotations || skipped?.footnotes ? (
                <p className="text-sm text-muted-foreground">
                  Kept in a GM-only block:{' '}
                  {[
                    skipped.scenesWithNotes
                      ? `notes on ${count(skipped.scenesWithNotes, 'scene')}`
                      : '',
                    skipped.annotations ? count(skipped.annotations, 'comment') : '',
                    skipped.footnotes ? count(skipped.footnotes, 'footnote') : '',
                  ]
                    .filter(Boolean)
                    .join(', ')}
                  .
                </p>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              This project has no Draft text to make a book from.
            </p>
          )}

          {project.groups.length ? (
            <div className="space-y-2">
              <p className="text-sm font-medium">Documents outside the Draft</p>
              {project.groups.map((group) => (
                <div key={group.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="min-w-56">
                    {group.title} ({count(group.docs.length, 'document')})
                  </span>
                  <NativeSelect
                    aria-label={`What to make of ${group.title}`}
                    className="w-auto min-w-48"
                    value={groupTypes[group.id] ?? ''}
                    onChange={(event) =>
                      setGroupTypes((current) => ({ ...current, [group.id]: event.target.value }))
                    }
                  >
                    <option value="">Don’t bring in</option>
                    {types.map((type) => (
                      <option key={type.key} value={type.key}>
                        Make {type.name} entries
                      </option>
                    ))}
                  </NativeSelect>
                </div>
              ))}
            </div>
          ) : null}

          {left.length ? (
            <p className="text-sm text-muted-foreground">Left out: {left.join('; ')}.</p>
          ) : null}
          {[...notices, ...project.warnings].length ? (
            <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              {[...notices, ...project.warnings].map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          ) : null}
          <Button
            disabled={
              !allowed || !!busy || (!plan && Object.values(groupTypes).every((key) => !key))
            }
            onClick={() => void run()}
          >
            Import
          </Button>
        </div>
      ) : null}

      {report ? (
        <div className="space-y-1 text-sm" role="status">
          {report.book ? (
            <p>
              Made the book: {count(report.scenes, 'scene')}, {count(report.words, 'word')}. Find it
              in the manuscript.
            </p>
          ) : null}
          <p>
            Made {count(report.entries.created, 'entry', 'entries')}
            {Object.keys(report.entries.byType).length
              ? ` (${Object.entries(report.entries.byType)
                  .map(([name, n]) => `${n} ${name}`)
                  .join(', ')})`
              : ''}
            .
            {report.entries.skipped.length
              ? ` Left alone, because the name is already taken: ${report.entries.skipped.slice(0, 8).join(', ')}${report.entries.skipped.length > 8 ? ` and ${report.entries.skipped.length - 8} more` : ''}.`
              : ''}
          </p>
        </div>
      ) : null}
    </section>
  );
}
