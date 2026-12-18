import { Plus, Trash2 } from 'lucide-react';
import {
  CC_LICENCE_LINKS,
  legalNotices,
  licencesWithPacks,
  MAX_BOOK_WORKS,
  NON_SRD_WARNING,
  type BookCcWork,
  type BookLicences,
  type BookOrcWork,
  type GameSystem,
} from '@atlas/shared';
import { Button } from '@/components/ui/button';
import { Input, Label, NativeSelect } from '@/components/ui/inputs';

function Check({
  id,
  checked,
  onChange,
  disabled,
  children,
}: {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label htmlFor={id} className="flex cursor-pointer items-start gap-2 text-sm">
      <input
        id={id}
        type="checkbox"
        className="mt-1"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{children}</span>
    </label>
  );
}

const blankCc = (): BookCcWork => ({
  licence: 'cc_by',
  title: '',
  author: '',
  link: '',
  modified: false,
});
const blankOrc = (): BookOrcWork => ({ title: '', copyright: '', author: '' });

/**
 * "What does the book use?": ticks that become the Legal page. Each choice adds the statement its
 * licence requires, worded as the licence's own source words it (see `book-legal.ts` in shared).
 */
export function BookLegalPanel({
  value,
  onChange,
  srdLocked = false,
  system = 'none',
}: {
  value: BookLicences;
  onChange: (next: BookLicences) => void;
  /** The world has SRD monsters added, so the SRD 5.2 notice is always printed. */
  srdLocked?: boolean;
  /** The world's game system: Pathfinder 2e always carries the ORC Notice and its credit. */
  system?: GameSystem;
}) {
  const set = (patch: Partial<BookLicences>) => onChange({ ...value, ...patch });
  const orcLocked = system === 'pf2e_remaster';
  const notices = legalNotices(licencesWithPacks(value, { usesSrd: srdLocked, system }));

  return (
    <section className="space-y-4 rounded-xl border bg-card p-5">
      <div>
        <h2 className="font-semibold">Legal page</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Tick what the book uses. Each choice adds the notice that licence asks for to a Legal page
          at the end. This is a helper, not legal advice: read the licences.
        </p>
      </div>

      <div className="space-y-2">
        <Check
          id="lic-srd52"
          checked={value.srd52 || srdLocked}
          disabled={srdLocked}
          onChange={(srd52) => set({ srd52 })}
        >
          Material from the <strong>D&amp;D System Reference Document 5.2</strong> (published as
          5.2.1), under Creative Commons Attribution 4.0
          {srdLocked ? ' (always on: this world has SRD monsters in it)' : ''}
        </Check>
        <Check id="lic-srd51" checked={value.srd51} onChange={(srd51) => set({ srd51 })}>
          Material from the <strong>D&amp;D System Reference Document 5.1</strong>, under Creative
          Commons Attribution 4.0
        </Check>
        <Check
          id="lic-orc"
          checked={value.orc || orcLocked}
          disabled={orcLocked}
          onChange={(orc) => set({ orc })}
        >
          Material under the <strong>ORC License</strong> (such as Pathfinder 2e or Starfinder
          rules)
          {orcLocked ? ' (always on: this world uses the Pathfinder 2e game system)' : ''}
        </Check>
      </div>

      <p className="rounded-md border border-amber-500/50 bg-amber-500/5 p-3 text-xs">
        {NON_SRD_WARNING}
      </p>

      {value.orc || orcLocked ? (
        <div className="space-y-2 rounded-lg border border-dashed p-3">
          <h3 className="text-sm font-medium">Works used under the ORC License</h3>
          <p className="text-xs text-muted-foreground">
            The ORC License asks you to credit each work and its creators. Use the credit line its
            publisher gives you.
          </p>
          {value.orcWorks.map((work, index) => (
            <div key={index} className="flex flex-wrap items-center gap-2">
              {(['title', 'copyright', 'author'] as const).map((field) => (
                <Input
                  key={field}
                  aria-label={`ORC work ${index + 1} ${field}`}
                  className="h-8 min-w-36 flex-1 text-sm"
                  placeholder={
                    field === 'title'
                      ? 'Title'
                      : field === 'copyright'
                        ? 'Copyright notice'
                        : 'Author'
                  }
                  maxLength={200}
                  value={work[field]}
                  onChange={(event) =>
                    set({
                      orcWorks: value.orcWorks.map((w, i) =>
                        i === index ? { ...w, [field]: event.target.value } : w,
                      ),
                    })
                  }
                />
              ))}
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Remove ORC work ${index + 1}`}
                onClick={() => set({ orcWorks: value.orcWorks.filter((_, i) => i !== index) })}
              >
                <Trash2 />
              </Button>
            </div>
          ))}
          {value.orcWorks.length < MAX_BOOK_WORKS ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => set({ orcWorks: [...value.orcWorks, blankOrc()] })}
            >
              <Plus /> Add a work
            </Button>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="orc-reserved">
              What your book keeps as its own (Reserved Material)
            </Label>
            <Input
              id="orc-reserved"
              maxLength={500}
              placeholder="Names, places and art of your own world, if you want to keep them back"
              value={value.orcReserved}
              onChange={(event) => set({ orcReserved: event.target.value })}
            />
          </div>
        </div>
      ) : null}

      <div className="space-y-2 rounded-lg border border-dashed p-3">
        <h3 className="text-sm font-medium">Other Creative Commons works</h3>
        <p className="text-xs text-muted-foreground">
          Art, maps or text under CC BY or CC BY-SA: give its title, author and a link.
        </p>
        {value.ccWorks.map((work, index) => {
          const change = (patch: Partial<BookCcWork>) =>
            set({ ccWorks: value.ccWorks.map((w, i) => (i === index ? { ...w, ...patch } : w)) });
          return (
            <div key={index} className="space-y-1.5 rounded-md bg-muted/30 p-2">
              <div className="flex flex-wrap items-center gap-2">
                <NativeSelect
                  aria-label={`Licence of work ${index + 1}`}
                  className="h-8 w-auto"
                  value={work.licence}
                  onChange={(event) =>
                    change({ licence: event.target.value as BookCcWork['licence'] })
                  }
                >
                  <option value="cc_by">CC BY 4.0</option>
                  <option value="cc_by_sa">CC BY-SA 4.0</option>
                </NativeSelect>
                <Input
                  aria-label={`Title of work ${index + 1}`}
                  className="h-8 min-w-40 flex-1 text-sm"
                  placeholder="Title"
                  maxLength={200}
                  value={work.title}
                  onChange={(event) => change({ title: event.target.value })}
                />
                <Input
                  aria-label={`Author of work ${index + 1}`}
                  className="h-8 min-w-32 flex-1 text-sm"
                  placeholder="Author"
                  maxLength={200}
                  value={work.author}
                  onChange={(event) => change({ author: event.target.value })}
                />
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove work ${index + 1}`}
                  onClick={() => set({ ccWorks: value.ccWorks.filter((_, i) => i !== index) })}
                >
                  <Trash2 />
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Input
                  aria-label={`Link of work ${index + 1}`}
                  className="h-8 min-w-56 flex-1 text-sm"
                  placeholder="Link to the work"
                  maxLength={300}
                  value={work.link}
                  onChange={(event) => change({ link: event.target.value })}
                />
                <Check
                  id={`cc-modified-${index}`}
                  checked={work.modified}
                  onChange={(modified) => change({ modified })}
                >
                  The book changes it
                </Check>
              </div>
              {work.licence === 'cc_by_sa' ? (
                <p className="text-xs text-muted-foreground">
                  ShareAlike: what you make from it must be shared under the same licence (
                  {CC_LICENCE_LINKS.cc_by_sa.name}).
                </p>
              ) : null}
            </div>
          );
        })}
        {value.ccWorks.length < MAX_BOOK_WORKS ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => set({ ccWorks: [...value.ccWorks, blankCc()] })}
          >
            <Plus /> Add a work
          </Button>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="own-copyright">Your own copyright line</Label>
        <Input
          id="own-copyright"
          maxLength={300}
          placeholder="© 2026 Your Name. All rights reserved."
          value={value.copyrightLine}
          onChange={(event) => set({ copyrightLine: event.target.value })}
        />
      </div>

      <details className="rounded-md border p-3 text-sm">
        <summary className="cursor-pointer font-medium">
          What the Legal page will say{notices.length === 0 ? ' (nothing yet, so no page)' : ''}
        </summary>
        <div className="mt-2 space-y-3">
          {notices.map((notice, index) => (
            <div key={index}>
              <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {notice.heading}
              </h4>
              <p className="whitespace-pre-line text-sm">{notice.text}</p>
            </div>
          ))}
        </div>
      </details>
    </section>
  );
}
