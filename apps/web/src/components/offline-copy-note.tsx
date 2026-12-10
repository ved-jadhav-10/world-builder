import { useState } from 'react';
import { toast } from 'sonner';
import { richTextBlocks } from '@atlas/shared';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import type { LiveEditing } from '@/lib/use-live-editing';

/**
 * Shown when text written offline could not be merged with what the server has now (it was
 * restored, imported or changed by someone else meanwhile), or when the writer lost the right to
 * edit while offline. The offline text is not merged and not thrown away: it is kept on this
 * device, and here the writer can read it, copy it, put it back in place of the current text, or
 * let it go.
 */
export function OfflineCopyNote({ live }: { live: LiveEditing }) {
  const [viewing, setViewing] = useState(false);
  const copy = live.keptCopy;
  if (!copy) return null;
  const text = richTextBlocks(copy.text).join('\n\n');
  const when = new Date(copy.at).toLocaleString();

  const copyText = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copied');
    } catch {
      toast.error('Could not copy. Select the text and copy it by hand.');
    }
  };

  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-amber-500/40 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
    >
      <p className="min-w-0 flex-1">
        Your offline text was kept separately. This text was changed somewhere else while you were
        away, or you can no longer edit it, so what you wrote offline was not merged in.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => setViewing(true)}>
          View it
        </Button>
        <Button size="sm" variant="outline" onClick={() => void copyText()}>
          Copy it
        </Button>
        {live.active ? (
          <ConfirmDialog
            trigger={<Button size="sm">Put it back</Button>}
            title="Put your offline text back?"
            description="It replaces the text that is here now. You can undo this with the history."
            confirmLabel="Put it back"
            destructive={false}
            onConfirm={() => live.restoreKeptCopy()}
          />
        ) : null}
        <ConfirmDialog
          trigger={
            <Button size="sm" variant="ghost">
              Let it go
            </Button>
          }
          title="Let go of your offline text?"
          description="It is deleted from this device and cannot be brought back."
          confirmLabel="Let it go"
          onConfirm={() => live.dismissKeptCopy()}
        />
      </div>
      <Dialog open={viewing} onOpenChange={setViewing}>
        <DialogContent title="Your offline text" description={`Kept ${when}`}>
          <pre className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap rounded-md bg-muted p-3 font-serif text-sm">
            {text || '(It was empty.)'}
          </pre>
          <DialogFooter className="mt-0">
            <Button variant="outline" onClick={() => void copyText()}>
              Copy it
            </Button>
            <Button onClick={() => setViewing(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
