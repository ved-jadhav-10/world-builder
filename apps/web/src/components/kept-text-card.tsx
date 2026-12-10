import { useCallback, useEffect, useState } from 'react';
import { richTextBlocks } from '@atlas/shared';
import { Button } from '@/components/ui/button';
import { KeptTextDialog, LetItGoButton } from '@/components/offline-copy-note';
import { copyKeptText, keptCopyText } from '@/lib/kept-text';
import { useSession } from '@/lib/auth-client';
import { forgetKeptCopyOf, listKeptCopies, type KeptCopyListing } from '@/lib/offline-room';

const KIND_LABEL = { entity: 'Entry text', scene: 'Scene text', other: 'Text' } as const;

function KeptRow({ copy, onGone }: { copy: KeptCopyListing; onGone: () => void }) {
  const [viewing, setViewing] = useState(false);
  const { data: session } = useSession();
  const preview = richTextBlocks(copy.text).join(' ').slice(0, 140);
  return (
    <li className="space-y-2 rounded-lg border bg-card p-3">
      <p className="text-sm font-medium">
        {KIND_LABEL[copy.kind]}, kept {new Date(copy.at).toLocaleString()}
      </p>
      <p className="line-clamp-2 text-sm text-muted-foreground">{preview || '(It was empty.)'}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => setViewing(true)}>
          View it
        </Button>
        <Button size="sm" variant="outline" onClick={() => void copyKeptText(keptCopyText(copy))}>
          Copy it
        </Button>
        <LetItGoButton
          onConfirm={() => {
            if (session) void forgetKeptCopyOf(session.user.id, copy.docName).then(onGone);
          }}
        />
      </div>
      <KeptTextDialog copy={copy} open={viewing} onOpenChange={setViewing} />
    </li>
  );
}

/**
 * Text this device set aside for the signed-in person (written offline and not merged, or written
 * by someone who lost the right to edit). It is also offered on the page it was written for, but a
 * scene or entry the person can no longer open has no such page, so every copy is listed here.
 * It shows nothing when there are none.
 */
export function KeptTextCard() {
  const { data: session } = useSession();
  const userId = session?.user.id;
  const [copies, setCopies] = useState<KeptCopyListing[] | null>(null);
  const load = useCallback(() => {
    if (userId) void listKeptCopies(userId).then(setCopies);
  }, [userId]);
  useEffect(load, [load]);

  if (!copies || copies.length === 0) return null;
  return (
    <section className="space-y-3" aria-label="Text kept on this device">
      <h2 className="font-serif text-lg font-semibold">Text kept on this device</h2>
      <div className="max-w-xl space-y-3 rounded-xl border bg-card p-5">
        <p className="text-sm text-muted-foreground">
          Words you wrote offline that could not be merged into the current text, or that you wrote
          before you lost the right to edit. Nothing here is sent anywhere. Copy what you need, then
          let it go.
        </p>
        <ul className="space-y-2">
          {copies.map((copy) => (
            <KeptRow key={copy.docName} copy={copy} onGone={load} />
          ))}
        </ul>
      </div>
    </section>
  );
}
