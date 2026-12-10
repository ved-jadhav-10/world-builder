import { useQueryClient } from '@tanstack/react-query';
import { Upload } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  brewToNotes,
  MAX_BREW_CHARS,
  readBrew,
  type BrewSplit,
  type EntityType,
  type MarkdownImportResult,
} from '@atlas/shared';
import { api, errorMessage } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Label, NativeSelect, Textarea } from '@/components/ui/inputs';
import { noteBatches } from '@/lib/import-batches';
import { useWorld } from '@/lib/world-context';

const NEW_TYPE = '__new__';
const NEW_TYPE_NAME = 'Handbook';

const entriesWord = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'entry' : 'entries'}`;

/** World settings › Import: a Homebrewery brew, pasted or from a file, becomes entries. */
export function ImportHomebreweryCard() {
  const { world, types, canEdit, previewing } = useWorld();
  const qc = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [split, setSplit] = useState<BrewSplit>('page');
  const [typeKey, setTypeKey] = useState(NEW_TYPE);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [report, setReport] = useState<MarkdownImportResult | null>(null);
  const allowed = canEdit && !previewing;

  const existing = types.find((type) => type.name.toLowerCase() === NEW_TYPE_NAME.toLowerCase());
  // Read as you type, so what is about to be made is always on the page.
  const read = useMemo(() => (text.trim() ? readBrew(text, split) : null), [text, split]);

  async function pick(list: FileList | null) {
    const file = list?.[0];
    if (!file) return;
    setError('');
    if (file.size > MAX_BREW_CHARS * 4) {
      setError('That file is too large to be a brew. Paste the part you want instead.');
    } else {
      setText(await file.text());
      setReport(null);
    }
    if (fileInput.current) fileInput.current.value = '';
  }

  async function run() {
    if (!read || !read.entries.length) return;
    setError('');
    setReport(null);
    try {
      let key = typeKey;
      if (key === NEW_TYPE) {
        if (existing) key = existing.key;
        else {
          setBusy(`Making the ${NEW_TYPE_NAME} type…`);
          key = (
            await api<EntityType>('POST', `/worlds/${world.id}/entity-types`, {
              name: NEW_TYPE_NAME,
            })
          ).key;
        }
      }
      const batches = noteBatches(brewToNotes(read, key));
      const total: MarkdownImportResult = { created: 0, skipped: [], byType: {} };
      for (const [index, notes] of batches.entries()) {
        setBusy(`Making entries… (${index + 1} of ${batches.length})`);
        const part = await api<MarkdownImportResult>(
          'POST',
          `/worlds/${world.id}/import/markdown`,
          { notes, defaultTypeKey: key },
        );
        total.created += part.created;
        total.skipped.push(...part.skipped);
        for (const [name, n] of Object.entries(part.byType)) {
          total.byType[name] = (total.byType[name] ?? 0) + n;
        }
      }
      setReport(total);
      toast.success(`${entriesWord(total.created)} brought in`);
    } catch (caught) {
      setError(errorMessage(caught));
      toast.error(errorMessage(caught));
    } finally {
      setBusy('');
      void qc.invalidateQueries();
    }
  }

  return (
    <section className="space-y-3 rounded-xl border bg-card p-5">
      <h2 className="font-semibold">Import a Homebrewery brew</h2>
      <p className="text-sm text-muted-foreground">
        In Homebrewery, open the brew, choose Get Link or Download, and copy its text, or save the
        file. Paste it here or choose the file (<code>.md</code> or <code>.txt</code>). Nothing is
        fetched from the web, so a link on its own does not work.
      </p>
      <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
        <li>
          The brew is cut into entries at each page break, at each top-level heading, or both. Note
          and descriptive boxes become quotes, stat-block lines such as Armor Class keep their
          labels, and tables become plain aligned text.
        </li>
        <li>
          Pictures are not brought in or linked; the preview lists them so you can add them
          yourself. Page numbers, contents lists, styling and HTML are dropped. Entries are GM-only.
        </li>
      </ul>
      <div className="space-y-1.5">
        <Label htmlFor="brew-text">The brew’s text</Label>
        <Textarea
          id="brew-text"
          className="min-h-32 font-mono text-xs"
          placeholder="Paste the brew here"
          value={text}
          disabled={!allowed || !!busy}
          onChange={(event) => {
            setText(event.target.value);
            setReport(null);
          }}
        />
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <Button
          variant="outline"
          disabled={!allowed || !!busy}
          onClick={() => fileInput.current?.click()}
        >
          <Upload /> Choose a file
        </Button>
        <input
          ref={fileInput}
          type="file"
          className="hidden"
          aria-label="Brew file"
          accept=".md,.markdown,.txt"
          onChange={(event) => void pick(event.target.files)}
        />
        <div className="space-y-1.5">
          <Label htmlFor="brew-split">Cut it into entries</Label>
          <NativeSelect
            id="brew-split"
            className="w-auto min-w-56"
            value={split}
            onChange={(event) => setSplit(event.target.value as BrewSplit)}
          >
            <option value="page">At each page break</option>
            <option value="heading">At each top-level heading</option>
            <option value="both">At page breaks and headings</option>
            <option value="none">Keep it as one entry</option>
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="brew-type">Make them</Label>
          <NativeSelect
            id="brew-type"
            className="w-auto min-w-56"
            value={typeKey}
            onChange={(event) => setTypeKey(event.target.value)}
          >
            <option value={NEW_TYPE}>
              {existing ? `${existing.name} entries` : `A new type called ${NEW_TYPE_NAME}`}
            </option>
            {types
              .filter((type) => type.id !== existing?.id)
              .map((type) => (
                <option key={type.key} value={type.key}>
                  {type.name} entries
                </option>
              ))}
          </NativeSelect>
        </div>
      </div>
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

      {read ? (
        <div className="space-y-2 rounded-lg border bg-background p-4">
          <p className="text-sm font-medium">
            {read.title ? `“${read.title}”: ` : ''}
            {entriesWord(read.entries.length)} from {read.pages.toLocaleString()}{' '}
            {read.pages === 1 ? 'page' : 'pages'}
          </p>
          {read.entries.length ? (
            <ul className="max-h-48 list-disc space-y-0.5 overflow-auto pl-5 text-sm">
              {read.entries.slice(0, 200).map((entry, index) => (
                <li key={`${index}-${entry.title}`}>{entry.title}</li>
              ))}
              {read.entries.length > 200 ? (
                <li className="text-muted-foreground">and {read.entries.length - 200} more</li>
              ) : null}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">
              There is nothing to bring in: the pages held only pictures or layout.
            </p>
          )}
          {read.leftOut ? (
            <p className="text-sm text-muted-foreground">
              {read.leftOut === 1 ? '1 page' : `${read.leftOut} pages`} held only pictures or layout
              and {read.leftOut === 1 ? 'is' : 'are'} left out.
            </p>
          ) : null}
          {read.images.length ? (
            <div className="space-y-1">
              <p className="text-sm text-muted-foreground">
                Pictures not brought in ({read.images.length}), to add yourself:
              </p>
              <ul className="max-h-32 list-disc space-y-0.5 overflow-auto pl-5 text-xs text-muted-foreground">
                {read.images.slice(0, 50).map((image, index) => (
                  // Shown as text only: the address is never loaded or linked.
                  <li key={`${index}-${image.url}`} className="break-all">
                    {image.entry}: {image.alt || 'picture'} ({image.url})
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {read.warnings.length ? (
            <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              {read.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          ) : null}
          <Button
            disabled={!allowed || !!busy || read.entries.length === 0}
            onClick={() => void run()}
          >
            Import {entriesWord(read.entries.length)}
          </Button>
        </div>
      ) : null}

      {report ? (
        <p className="text-sm" role="status">
          Brought in {entriesWord(report.created)}
          {Object.keys(report.byType).length
            ? ` (${Object.entries(report.byType)
                .map(([name, n]) => `${n} ${name}`)
                .join(', ')})`
            : ''}
          .
          {report.skipped.length
            ? ` Left alone, because the name is already taken: ${report.skipped.slice(0, 8).join(', ')}${report.skipped.length > 8 ? ` and ${report.skipped.length - 8} more` : ''}.`
            : ''}
        </p>
      ) : null}
    </section>
  );
}
