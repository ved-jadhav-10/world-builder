import { useMemo, useState } from 'react';
import { isRevealed, type Handout } from '@atlas/shared';
import { useSharedInitiative } from '@/api/gm-screen-queries';
import { useHandouts } from '@/api/handout-queries';
import {
  isNewHandout,
  newestHandoutsFirst,
  readOpenedHandouts,
  withOpened,
  writeOpenedHandouts,
  type OpenedHandouts,
} from '@/lib/companion';
import { useMyCharacter } from '@/lib/use-my-character';
import { useWorld } from '@/lib/world-context';

/** The handouts this person can see, newest first, and which of them they have not opened yet. */
export function useCompanionHandouts() {
  const { world } = useWorld();
  const { userId } = useMyCharacter(world.id);
  const query = useHandouts(world.id, { poll: 8000 });
  // What was opened is read from this device until the person opens something new here.
  const key = `${userId}:${world.id}`;
  const [marked, setMarked] = useState<{ key: string; map: OpenedHandouts } | null>(null);
  const opened = useMemo<OpenedHandouts>(
    () => (marked?.key === key ? marked.map : userId ? readOpenedHandouts(userId, world.id) : {}),
    [marked, key, userId, world.id],
  );

  const handouts = useMemo(
    () => newestHandoutsFirst((query.data ?? []).filter((h) => isRevealed(h.visibility))),
    [query.data],
  );
  const markOpened = (handout: Handout) => {
    const map = withOpened(opened, handout, query.data ?? []);
    setMarked({ key, map });
    if (userId) writeOpenedHandouts(userId, world.id, map);
  };
  const newCount = handouts.filter((h) => isNewHandout(h, opened)).length;
  return { query, handouts, opened, markOpened, newCount };
}
export type CompanionHandouts = ReturnType<typeof useCompanionHandouts>;

/** The initiative order the GM shares, for the Fight tab and its badge. */
export function useCompanionFight() {
  const { world, audience } = useWorld();
  return useSharedInitiative(world.id, audience === 'player' || audience === 'gm');
}
export type CompanionFight = ReturnType<typeof useCompanionFight>;
