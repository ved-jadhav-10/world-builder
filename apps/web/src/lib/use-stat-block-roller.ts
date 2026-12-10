import { toast } from 'sonner';
import { errorMessage } from '@/api/client';
import { useRollDice } from '@/api/table-queries';
import { useWorld } from '@/lib/world-context';

/**
 * Rolls dice from a stat block. Only the GM and co-GMs can (the roll log is theirs), so for anyone
 * else the numbers stay plain text. The result shows as a short message and is kept in the roll log.
 */
export function useStatBlockRoller() {
  const { world, canEdit, audience } = useWorld();
  const mutation = useRollDice(world.id);
  const enabled = canEdit && audience === 'gm';
  const roll = (expression: string) =>
    mutation.mutate(
      { expression, visibility: 'gm' },
      {
        onSuccess: (entry) => toast(entry.summary),
        onError: (error) => toast.error(errorMessage(error)),
      },
    );
  return { enabled, roll };
}
