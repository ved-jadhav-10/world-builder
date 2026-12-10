import { toast } from 'sonner';
import { statBlockRollLabel } from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useRollDice } from '@/api/table-queries';
import { useWorld } from '@/lib/world-context';

/**
 * Rolls dice from a stat block. Only the GM and co-GMs can (the roll log is theirs), so for anyone
 * else the numbers stay plain text. The result shows as a short message and is kept in the roll log,
 * for the GM only, under a label that says what was rolled (the server keeps labels off any roll
 * the players can see, so a creature's name never reaches them).
 */
export function useStatBlockRoller(creature?: string) {
  const { world, canEdit, audience } = useWorld();
  const mutation = useRollDice(world.id);
  const enabled = canEdit && audience === 'gm';
  const roll = (expression: string, what?: string) => {
    const label = what ? statBlockRollLabel(creature, what) : undefined;
    mutation.mutate(
      { expression, visibility: 'gm', label },
      {
        onSuccess: (entry) =>
          label ? toast(label, { description: entry.summary }) : toast(entry.summary),
        onError: (error) => toast.error(errorMessage(error)),
      },
    );
  };
  return { enabled, roll };
}
