import { useState } from 'react';
import { useLocation } from 'react-router';
import { toast } from 'sonner';
import { statBlockRollLabel } from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useRollDice, useStatBlockRoll } from '@/api/table-queries';
import { isCompanionPath } from '@/lib/companion';
import { rollerKind } from '@/lib/roll-helpers';
import { useWorld } from '@/lib/world-context';

/**
 * Rolls dice from a stat block. The GM and co-GMs roll into the roll log for themselves, under a
 * label that says what was rolled (the server keeps labels off any GM roll the players can see,
 * so a creature's name never reaches them). A player can roll from a stat block they were shown
 * (so their own character, or a creature the GM shared): the roll goes to the table under their
 * name, or to the GM alone if they tick the box. Anyone else sees plain numbers.
 */
export function useStatBlockRoller(creature?: string, entityId?: string) {
  const { world, canEdit, audience, previewing, base } = useWorld();
  // The phone companion needs targets a thumb can hit (at least 56 px, as the rest of it has).
  const big = isCompanionPath(useLocation().pathname, base);
  const gmRoll = useRollDice(world.id);
  const playerRoll = useStatBlockRoll(world.id);
  const [secret, setSecret] = useState(false);
  const kind = rollerKind({ role: world.role, audience, previewing, canEdit });
  // A player's roll names its entry on the server, so it needs to know which entry this is.
  const mode = kind === 'player' && !entityId ? null : kind;
  const roll = (expression: string, what?: string) => {
    const label = what ? statBlockRollLabel(creature, what) : undefined;
    const options = {
      onSuccess: (entry: { summary: string }) =>
        label ? toast(label, { description: entry.summary }) : toast(entry.summary),
      onError: (error: unknown) => toast.error(errorMessage(error)),
    };
    if (mode === 'gm') {
      gmRoll.mutate({ expression, visibility: 'gm', label }, options);
    } else if (mode === 'player' && entityId) {
      playerRoll.mutate(
        { entityId, expression, what: what ?? expression, visibility: secret ? 'gm' : 'player' },
        options,
      );
    }
  };
  return { enabled: mode !== null, mode, roll, secret, setSecret, big };
}
