import { useCallback, useEffect, useState } from 'react';
import { useSession } from '@/lib/auth-client';
import { roomKey } from '@/lib/offline-keys';
import { forgetKeptCopy, readKeptCopy, type KeptCopy } from '@/lib/offline-room';

/**
 * The text this person's device set aside for a document (`entity:<id>`, `scene:<id>`), read with
 * no live connection behind it. The live-editing hook reads the same copy for people who can edit;
 * this is for everyone else (someone who lost the right to edit while away still owns the text
 * they wrote), so it can be read, copied and let go, but never put back. Pass null to keep it off.
 */
export function useKeptCopy(docName: string | null) {
  const { data: session } = useSession();
  const userId = session?.user.id ?? null;
  const [copy, setCopy] = useState<KeptCopy | null>(null);

  useEffect(() => {
    if (!docName || !userId) return;
    let cancelled = false;
    void readKeptCopy(roomKey(userId, docName)).then((found) => {
      if (!cancelled) setCopy(found ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [docName, userId]);

  const dismiss = useCallback(() => {
    if (docName && userId) void forgetKeptCopy(roomKey(userId, docName));
    setCopy(null);
  }, [docName, userId]);

  return docName && userId ? { keptCopy: copy, dismissKeptCopy: dismiss } : null;
}
