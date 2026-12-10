import { useState } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import type { LiveEditing } from '@/lib/use-live-editing';
import { useKeptCopy } from '@/lib/use-kept-copy';
import { copyKeptText, keptCopyText } from '@/lib/kept-text';
import type { KeptCopy } from '@/lib/offline-room';

/** What the note needs of a live editor: the copy, and the ways to deal with it. */
type CopyHolder = Pick<LiveEditing, 'keptCopy' | 'dismissKeptCopy'> &
  Partial<Pick<LiveEditing, 'active' | 'restoreKeptCopy'>>;

/** The kept text, read in a dialog, with a way to copy it. */
export function KeptTextDialog({
  copy,
  open,
  onOpenChange,
}: {
  copy: KeptCopy;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const text = keptCopyText(copy);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Your offline text"
        description={`Kept ${new Date(copy.at).toLocaleString()}`}
      >
        <pre className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap rounded-md bg-muted p-3 font-serif text-sm">
          {text || '(It was empty.)'}
        </pre>
        <DialogFooter className="mt-0">
          <Button variant="outline" onClick={() => void copyKeptText(text)}>
            Copy it
          </Button>
          <Button onClick={() => onOpenChange(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function LetItGoButton({ onConfirm }: { onConfirm: () => void }) {
  return (
    <ConfirmDialog
      trigger={
        <Button size="sm" variant="ghost">
          Let it go
        </Button>
      }
      title="Let go of your offline text?"
      description="It is deleted from this device and cannot be brought back."
      confirmLabel="Let it go"
      onConfirm={onConfirm}
    />
  );
}

/**
 * Shown when text written offline could not be merged with what the server has now (it was
 * restored, imported or changed by someone else meanwhile), or when the writer lost the right to
 * edit while offline. The offline text is not merged and not thrown away: it is kept on this
 * device, and here the writer can read it, copy it, put it back in place of the current text (only
 * while the page can edit), or let it go.
 */
export function OfflineCopyNote({ live }: { live: CopyHolder }) {
  const [viewing, setViewing] = useState(false);
  const copy = live.keptCopy;
  if (!copy) return null;
  const text = keptCopyText(copy);

  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-amber-500/40 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
    >
      <p className="min-w-[14rem] flex-1">
        Your offline text was kept separately. This text was changed somewhere else while you were
        away, or you can no longer edit it, so what you wrote offline was not merged in.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => setViewing(true)}>
          View it
        </Button>
        <Button size="sm" variant="outline" onClick={() => void copyKeptText(text)}>
          Copy it
        </Button>
        {live.active && live.restoreKeptCopy ? (
          <ConfirmDialog
            trigger={<Button size="sm">Put it back</Button>}
            title="Put your offline text back?"
            description="It replaces the text that is here now. You can undo this with the history."
            confirmLabel="Put it back"
            destructive={false}
            onConfirm={() => live.restoreKeptCopy?.()}
          />
        ) : null}
        <LetItGoButton onConfirm={() => live.dismissKeptCopy()} />
      </div>
      <KeptTextDialog copy={copy} open={viewing} onOpenChange={setViewing} />
    </div>
  );
}

/**
 * The kept copy for a document on a page: the live editor's own when the page is editing live,
 * otherwise read from the device, so someone who can no longer edit (or whose live editing was
 * given up) can still reach the text they wrote offline. Without edit rights it has no
 * "Put it back".
 */
export function KeptCopyNote({ docName, live }: { docName: string; live: LiveEditing }) {
  const own = useKeptCopy(live.wanted ? null : docName);
  if (live.wanted) return <OfflineCopyNote live={live} />;
  return own ? <OfflineCopyNote live={own} /> : null;
}

/** The kept copy for a document the page can no longer show (it was deleted, or is out of reach). */
export function KeptCopyAlone({ docName }: { docName: string }) {
  const own = useKeptCopy(docName);
  return own ? <OfflineCopyNote live={own} /> : null;
}
