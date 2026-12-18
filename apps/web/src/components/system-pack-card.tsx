import { Swords } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  GAME_SYSTEMS,
  GAME_SYSTEM_LABELS,
  PF2E_COMPATIBILITY_NOTE,
  hasRole,
  pf2ePackNotice,
  type GameSystem,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useSetSystemPack, useSystemPack } from '@/api/system-pack-queries';
import { SrdDialog } from '@/components/srd-dialog';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/inputs';
import { Spinner } from '@/components/ui/misc';
import { useWorld } from '@/lib/world-context';

/**
 * World settings › Game system: an optional pack of tools for one rules system. It is off by
 * default and the rest of the app never needs it. Switching it off only hides the tools.
 */
export function SystemPackCard() {
  const { world } = useWorld();
  const isGm = hasRole(world.role, 'editor');
  const pack = useSystemPack(world.id, isGm);
  const set = useSetSystemPack(world.id);
  const [system, setSystem] = useState<GameSystem | null>(null);
  const [onCharacter, setOnCharacter] = useState<boolean | null>(null);
  if (!isGm) return null;

  const state = pack.data;
  const chosen = system ?? state?.system ?? 'none';
  const withCharacter = onCharacter ?? state?.characterHasStatBlock ?? false;
  const changed =
    state !== undefined &&
    (chosen !== state.system ||
      (chosen !== 'none' && withCharacter && !state.characterHasStatBlock));

  async function save() {
    try {
      await set.mutateAsync({ system: chosen, statBlockOnCharacter: withCharacter });
      setSystem(null);
      setOnCharacter(null);
      toast.success(chosen === 'none' ? 'Game system switched off' : 'Game system switched on');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <section className="space-y-4 rounded-xl border bg-card p-5">
      <div>
        <h2 className="flex items-center gap-2 font-semibold">
          <Swords className="size-4" /> Game system
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Optional tools for a tabletop rules system. They stay out of the way unless you switch
          them on, and nothing else in {world.name} depends on them.
        </p>
      </div>

      {!state ? (
        <Spinner />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              aria-label="Game system"
              className="w-auto"
              value={chosen}
              disabled={set.isPending}
              onChange={(event) => setSystem(event.target.value as GameSystem)}
            >
              {GAME_SYSTEMS.map((key) => (
                <option key={key} value={key}>
                  {GAME_SYSTEM_LABELS[key]}
                </option>
              ))}
            </NativeSelect>
            <Button disabled={!changed || set.isPending} onClick={() => void save()}>
              Save
            </Button>
          </div>

          {chosen !== 'none' ? (
            <div className="space-y-3 text-sm">
              <p className="text-muted-foreground">
                Switching on adds a <strong>Stat block</strong> field to Creature and an{' '}
                <strong>Encounter</strong> entry type with a budget and run view (both made if they
                are missing). Stat blocks and encounters are for the GM only; reveal a stat block on
                its field if you want players to see it. Nothing is lost if you switch it off or
                change to the other system: the tools are only hidden, and every stat block you made
                is kept (each one remembers which game it is for).
              </p>
              {chosen === 'pf2e_remaster' ? <Pf2eNotice /> : null}
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={withCharacter}
                  disabled={state.characterHasStatBlock || set.isPending}
                  onChange={(event) => setOnCharacter(event.target.checked)}
                />
                Also give Character a stat block field
                {state.characterHasStatBlock ? ' (already there)' : ''}
              </label>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {state.system !== 'none'
                ? 'Press Save to switch it off.'
                : 'No system is on. Stat blocks and the encounter builder are hidden.'}
            </p>
          )}

          {state.system === 'dnd5e_2024' ? (
            <div className="space-y-2 border-t pt-4">
              <h3 className="text-sm font-medium">SRD monsters</h3>
              <p className="text-sm text-muted-foreground">
                About forty monsters from the System Reference Document 5.2.1, free to use under the
                Creative Commons Attribution 4.0 licence. Each carries the attribution note, and a
                book made from this world names the SRD on its Legal page.
                {state.usesSrd ? ' This world already uses SRD material.' : ''}
              </p>
              <SrdDialog trigger={<Button variant="outline">Add monsters from the SRD</Button>} />
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

/**
 * What the Pathfinder 2e pack is, and the ORC notice and credit it puts on a book's Legal page.
 * The pack has numbers and shapes only: no creatures, no rules text, no art.
 */
function Pf2eNotice() {
  const notice = pf2ePackNotice();
  return (
    <div className="space-y-2 rounded-lg border border-dashed p-3">
      <p>
        This pack has the stat block shape, the multiple attack penalty, degrees of success and the
        encounter budget tables only. It has no creatures, no rules text and no art: you type
        everything in. {PF2E_COMPATIBILITY_NOTE}
      </p>
      <h3 className="text-sm font-medium">{notice.heading}</h3>
      <p className="whitespace-pre-line text-xs text-muted-foreground">{notice.text}</p>
      <p className="text-xs text-muted-foreground">
        A book made from this world carries this notice on its Legal page, ticked and locked. It has
        not been reviewed by a lawyer.
      </p>
    </div>
  );
}
