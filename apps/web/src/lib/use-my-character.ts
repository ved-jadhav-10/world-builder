import { useCallback, useSyncExternalStore } from 'react';
import { useSession } from '@/lib/auth-client';
import { CHARACTER_EVENT, readMyCharacter, writeMyCharacter } from '@/lib/companion';

const subscribe = (callback: () => void) => {
  window.addEventListener(CHARACTER_EVENT, callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(CHARACTER_EVENT, callback);
    window.removeEventListener('storage', callback);
  };
};

/**
 * The entry this person said is their character in this world (kept on this device; see
 * lib/companion.ts), and a way to change it. `id` is null when none is chosen.
 */
export function useMyCharacter(worldId: string) {
  const { data: session } = useSession();
  const userId = session?.user.id ?? null;
  const id = useSyncExternalStore(
    subscribe,
    () => (userId ? readMyCharacter(userId, worldId) : null),
    () => null,
  );
  const set = useCallback(
    (entityId: string | null) => {
      if (userId) writeMyCharacter(userId, worldId, entityId);
    },
    [userId, worldId],
  );
  return { id, set, userId };
}
