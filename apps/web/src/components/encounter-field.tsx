import { Dices, Monitor, Plus, Swords, Trash2, Users } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  BAND_LABELS,
  ENCOUNTER_DIFFICULTIES,
  ENCOUNTER_DIFFICULTY_LABELS,
  MAX_COMBATANTS,
  MAX_ENCOUNTER_CREATURES,
  MAX_PARTY_SIZE,
  buildCombatants,
  pf2eCreatureXp,
  pf2eReadDifficulty,
  pf2ePartyLevel,
  readDifficulty,
  startCombat,
  type EncounterDifficulty,
  type EncounterValue,
  type InitiativeState,
  type Pf2eDifficulty,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useGmScreen, useSaveGmScreen } from '@/api/gm-screen-queries';
import { useRoster, useSystemPack } from '@/api/system-pack-queries';
import { InitiativeWidget } from '@/components/initiative-widget';
import { Pf2eDifficultySection } from '@/components/pf2e-encounter-parts';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/inputs';
import { Spinner } from '@/components/ui/misc';
import {
  mergeCombatants,
  parseRunState,
  partyLevels,
  readEncounterValue,
  resolveCreatures,
  runStorageKey,
  setCreatureCount,
  toInteger,
} from '@/lib/stat-block-ui';
import { cn } from '@/lib/utils';
import { useWorld } from '@/lib/world-context';

const rand = (max: number) => Math.floor(Math.random() * max);

/**
 * The encounter builder (and its run view), for the GM. The plan (creatures, party, target) is
 * saved in the entry with the rest of its fields. A run in progress is kept only in this browser.
 */
export function EncounterField({
  id,
  value,
  onChange,
  disabled,
  entityId,
  entityName,
}: {
  id: string;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled?: boolean;
  entityId?: string;
  entityName?: string;
}) {
  const { world, canEdit, audience } = useWorld();
  const isGm = canEdit && audience === 'gm';
  const roster = useRoster(world.id, isGm);
  const pack = useSystemPack(world.id, isGm);
  // Which game's creatures are offered: the one the world has switched on. A stat block of the
  // other game stays in its entry but is not counted here.
  const pf2e = pack.data?.system === 'pf2e_remaster';
  const encounter = useMemo(() => readEncounterValue(value), [value]);
  const set = (patch: Partial<EncounterValue>) => onChange({ ...encounter, ...patch });

  const offered = useMemo(
    () => (roster.data?.creatures ?? []).filter((c) => (c.system === 'pf2e') === pf2e),
    [roster.data, pf2e],
  );
  const { found, missing } = useMemo(
    () => resolveCreatures(encounter, offered),
    [encounter, offered],
  );
  const levels = partyLevels(encounter.party);
  const reading = readDifficulty(levels, found, encounter.target);
  const pf2eTarget: Pf2eDifficulty = encounter.pf2eTarget ?? 'moderate';
  const pf2eReading = pf2eReadDifficulty(
    levels,
    found.map((c) => ({ level: c.level ?? 0, count: c.count })),
    pf2eTarget,
  );
  const partyLevel = pf2ePartyLevel(levels);
  const locked = disabled || !isGm;

  const [pickId, setPickId] = useState('');
  const [pickCharacter, setPickCharacter] = useState('');
  const [level, setLevel] = useState('1');
  const [running, setRunning] = useState(false);

  if (!isGm) return null;
  if (roster.isPending || pack.isPending) return <Spinner />;

  const creatures = offered;
  const otherSystem = (roster.data?.creatures.length ?? 0) - offered.length;
  const characters = (roster.data?.characters ?? []).filter(
    (c) => c.level !== null && !encounter.party.some((member) => member.entityId === c.id),
  );
  const unusedCreatures = creatures.filter(
    (c) => !encounter.creatures.some((item) => item.entityId === c.id),
  );
  const partyFull = encounter.party.length >= MAX_PARTY_SIZE;
  const creaturesFull = encounter.creatures.length >= MAX_ENCOUNTER_CREATURES;

  return (
    <div id={id} className="space-y-5">
      <section className="space-y-2" aria-label="Party">
        <h3 className="flex items-center gap-1.5 text-sm font-medium">
          <Users className="size-4" /> Party
        </h3>
        {encounter.party.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Add the characters this encounter is for, or just their levels.
          </p>
        ) : (
          <ul className="space-y-1.5">
            {encounter.party.map((member, index) => (
              <li key={index} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-24 flex-1">{member.name || `Level ${member.level}`}</span>
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  Level
                  <NativeSelect
                    aria-label={`Level of ${member.name || `character ${index + 1}`}`}
                    className="h-8 w-20"
                    disabled={locked}
                    value={member.level}
                    onChange={(event) =>
                      set({
                        party: encounter.party.map((m, i) =>
                          i === index ? { ...m, level: Number(event.target.value) } : m,
                        ),
                      })
                    }
                  >
                    {Array.from({ length: 20 }, (_, n) => n + 1).map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
                {locked ? null : (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${member.name || `level ${member.level}`} from the party`}
                    onClick={() => set({ party: encounter.party.filter((_, i) => i !== index) })}
                  >
                    <Trash2 />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {locked ? null : (
          <div className="flex flex-wrap items-center gap-2">
            {characters.length > 0 ? (
              <>
                <NativeSelect
                  aria-label="Add a character to the party"
                  className="h-8 w-auto max-w-56"
                  value={pickCharacter}
                  onChange={(event) => setPickCharacter(event.target.value)}
                >
                  <option value="">Add a character…</option>
                  {characters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} (level {c.level})
                    </option>
                  ))}
                </NativeSelect>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!pickCharacter || partyFull}
                  onClick={() => {
                    const c = characters.find((item) => item.id === pickCharacter);
                    if (!c || c.level === null) return;
                    set({
                      party: [...encounter.party, { entityId: c.id, name: c.name, level: c.level }],
                    });
                    setPickCharacter('');
                  }}
                >
                  <Plus /> Add
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={partyFull}
                  onClick={() =>
                    set({
                      party: [
                        ...encounter.party,
                        ...characters
                          .slice(0, MAX_PARTY_SIZE - encounter.party.length)
                          .map((c) => ({ entityId: c.id, name: c.name, level: c.level ?? 1 })),
                      ],
                    })
                  }
                >
                  Add all
                </Button>
              </>
            ) : null}
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              Or a level
              <Input
                aria-label="Level to add"
                inputMode="numeric"
                className="h-8 w-16 px-2"
                value={level}
                onChange={(event) => setLevel(event.target.value)}
              />
            </label>
            <Button
              variant="outline"
              size="sm"
              disabled={partyFull || (toInteger(level) ?? 0) < 1 || (toInteger(level) ?? 0) > 20}
              onClick={() =>
                set({ party: [...encounter.party, { name: '', level: toInteger(level) ?? 1 }] })
              }
            >
              <Plus /> Add a level
            </Button>
          </div>
        )}
        {roster.data && roster.data.levelFieldLabel === null && characters.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Characters can be added by name once their type has a field called Level.
          </p>
        ) : null}
      </section>

      <section className="space-y-2" aria-label="Creatures">
        <h3 className="flex items-center gap-1.5 text-sm font-medium">
          <Swords className="size-4" /> Creatures
        </h3>
        {found.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {creatures.length === 0
              ? pf2e
                ? 'No creatures with a Pathfinder 2e stat block yet. Add a Creature entry and give it a stat block.'
                : 'No creatures with a stat block yet. Add some from the Creature list (it can add monsters from the SRD).'
              : 'Pick the creatures that are in this fight.'}
          </p>
        ) : (
          <ul className="space-y-1.5">
            {found.map((creature) => (
              <li key={creature.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-28 flex-1">
                  {creature.name}{' '}
                  <span className="text-xs text-muted-foreground">
                    {pf2e
                      ? `Level ${creature.level ?? 0}, ${
                          partyLevel === null
                            ? 'add the party to see its XP'
                            : pf2eCreatureXp(creature.level ?? 0, partyLevel) === null
                              ? 'too far from the party level to count'
                              : `${pf2eCreatureXp(creature.level ?? 0, partyLevel)} XP each`
                        }`
                      : `CR ${creature.cr}, ${creature.xp.toLocaleString()} XP each`}
                  </span>
                </span>
                <Input
                  aria-label={`How many ${creature.name}`}
                  inputMode="numeric"
                  className="h-8 w-16 px-2 text-center"
                  disabled={locked}
                  value={creature.count}
                  onChange={(event) => {
                    const n = toInteger(event.target.value);
                    if (n !== null) onChange(setCreatureCount(encounter, creature.id, n));
                  }}
                />
                <span className="w-24 text-right text-xs tabular-nums text-muted-foreground">
                  {pf2e
                    ? partyLevel !== null &&
                      pf2eCreatureXp(creature.level ?? 0, partyLevel) !== null
                      ? `${(pf2eCreatureXp(creature.level ?? 0, partyLevel) ?? 0) * creature.count} XP`
                      : 'not counted'
                    : `${(creature.xp * creature.count).toLocaleString()} XP`}
                </span>
                {locked ? null : (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${creature.name}`}
                    onClick={() => onChange(setCreatureCount(encounter, creature.id, 0))}
                  >
                    <Trash2 />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {missing > 0 ? (
          <p className="text-xs text-amber-700 dark:text-amber-300">
            {missing} {missing === 1 ? 'creature' : 'creatures'} in this plan no longer{' '}
            {missing === 1 ? 'exists' : 'exist'} or {missing === 1 ? 'has' : 'have'} no stat block
            for this game system.{' '}
            {locked ? null : (
              <button
                type="button"
                className="underline"
                onClick={() =>
                  set({
                    creatures: encounter.creatures.filter((item) =>
                      creatures.some((c) => c.id === item.entityId),
                    ),
                  })
                }
              >
                Remove {missing === 1 ? 'it' : 'them'}
              </button>
            )}
          </p>
        ) : null}
        {otherSystem > 0 ? (
          <p className="text-xs text-muted-foreground">
            {otherSystem} {otherSystem === 1 ? 'creature has' : 'creatures have'} a stat block for
            the other game system and {otherSystem === 1 ? 'is' : 'are'} not offered here.
          </p>
        ) : null}
        {locked || unusedCreatures.length === 0 ? null : (
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              aria-label="Add a creature"
              className="h-8 w-auto max-w-64"
              value={pickId}
              onChange={(event) => setPickId(event.target.value)}
            >
              <option value="">Add a creature…</option>
              {unusedCreatures.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({pf2e ? `level ${c.level ?? 0}` : `CR ${c.cr}`})
                </option>
              ))}
            </NativeSelect>
            <Button
              variant="outline"
              size="sm"
              disabled={!pickId || creaturesFull}
              onClick={() => {
                onChange(setCreatureCount(encounter, pickId, 1));
                setPickId('');
              }}
            >
              <Plus /> Add
            </Button>
          </div>
        )}
      </section>

      {pf2e ? (
        <Pf2eDifficultySection
          reading={pf2eReading}
          target={pf2eTarget}
          locked={locked}
          onTarget={(pf2eTarget) => set({ pf2eTarget })}
        />
      ) : (
        <section className="space-y-2" aria-label="Difficulty">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium">Difficulty</h3>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              Aim for
              <NativeSelect
                aria-label="Target difficulty"
                className="h-8 w-auto"
                disabled={locked}
                value={encounter.target}
                onChange={(event) => set({ target: event.target.value as EncounterDifficulty })}
              >
                {ENCOUNTER_DIFFICULTIES.map((d) => (
                  <option key={d} value={d}>
                    {ENCOUNTER_DIFFICULTY_LABELS[d]}
                  </option>
                ))}
              </NativeSelect>
            </label>
          </div>
          <table className="w-full max-w-md text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="font-normal">Budget</th>
                <th className="text-right font-normal">XP</th>
              </tr>
            </thead>
            <tbody>
              {ENCOUNTER_DIFFICULTIES.map((d) => (
                <tr key={d} className={cn(d === encounter.target && 'font-medium')}>
                  <td>
                    {ENCOUNTER_DIFFICULTY_LABELS[d]}
                    {d === encounter.target ? ' (target)' : ''}
                  </td>
                  <td className="text-right tabular-nums">{reading.budget[d].toLocaleString()}</td>
                </tr>
              ))}
              <tr className="border-t">
                <td>This encounter</td>
                <td className="text-right tabular-nums">{reading.total.toLocaleString()}</td>
              </tr>
            </tbody>
          </table>
          <p className="text-sm" aria-live="polite">
            <strong>{BAND_LABELS[reading.band]}</strong>
            {levels.length === 0 ? ' Add the party to see the budget.' : ''}
            {levels.length > 0 && reading.total > 0
              ? reading.remaining >= 0
                ? ` ${reading.remaining.toLocaleString()} XP left before the ${ENCOUNTER_DIFFICULTY_LABELS[encounter.target].toLowerCase()} budget.`
                : ` ${Math.abs(reading.remaining).toLocaleString()} XP over the ${ENCOUNTER_DIFFICULTY_LABELS[encounter.target].toLowerCase()} budget.`
              : ''}
          </p>
          <p className="text-xs text-muted-foreground">
            XP budget per character from the 2024 rules (SRD 5.2.1, “Building Combat Encounters”).
            The budget is what you may spend: a total at or under Low is a Low fight.
          </p>
        </section>
      )}

      {entityId ? (
        <section className="space-y-2" aria-label="Run">
          {running ? (
            <RunView
              worldId={world.id}
              entityId={entityId}
              entityName={entityName ?? 'Encounter'}
              runnable={found.map((c) => ({
                entityId: c.id,
                name: c.name,
                hp: c.hp,
                initiativeBonus: c.initiativeBonus,
                count: c.count,
              }))}
              party={encounter.party}
              pf2e={pf2e}
              onClose={() => setRunning(false)}
            />
          ) : (
            <Button
              variant="outline"
              disabled={found.length === 0 && encounter.party.length === 0}
              onClick={() => setRunning(true)}
            >
              <Dices /> Run this encounter
            </Button>
          )}
        </section>
      ) : null}
    </div>
  );
}

function RunView({
  worldId,
  entityId,
  entityName,
  runnable,
  party,
  pf2e,
  onClose,
}: {
  worldId: string;
  entityId: string;
  entityName: string;
  runnable: Parameters<typeof buildCombatants>[0];
  party: Parameters<typeof buildCombatants>[1];
  pf2e: boolean;
  onClose: () => void;
}) {
  const key = runStorageKey(worldId, entityId);
  const [state, setState] = useState<InitiativeState | null>(() => {
    try {
      return parseRunState(localStorage.getItem(key));
    } catch {
      return null;
    }
  });
  const screen = useGmScreen(worldId);
  const saveScreen = useSaveGmScreen(worldId);

  // Keep the run in this browser so a reload does not lose the fight.
  useEffect(() => {
    try {
      if (state) localStorage.setItem(key, JSON.stringify(state));
      else localStorage.removeItem(key);
    } catch {
      // Storage may be full or off; the run still works for this visit.
    }
  }, [key, state]);

  const begin = () =>
    setState(
      startCombat({ combatants: buildCombatants(runnable, party, rand), round: 1, turn: 0 }),
    );

  const sendToScreen = async () => {
    if (!state || !screen.data) return;
    const widgets = screen.data.widgets;
    const existing = widgets.find((w) => w.type === 'initiative');
    try {
      if (existing && existing.type === 'initiative') {
        const { state: merged, dropped } = mergeCombatants(
          existing,
          state.combatants,
          MAX_COMBATANTS,
        );
        await saveScreen.mutateAsync(
          widgets.map((w) => (w.id === existing.id ? { ...existing, ...merged } : w)),
        );
        toast.success(
          dropped > 0
            ? `Added to the GM screen's initiative list; ${dropped} did not fit.`
            : "Added to the GM screen's initiative list",
        );
      } else {
        await saveScreen.mutateAsync([
          ...widgets,
          {
            id: crypto.randomUUID().slice(0, 8),
            title: entityName.slice(0, 80),
            type: 'initiative',
            ...state,
          },
        ]);
        toast.success('Put on the GM screen as an initiative widget');
      }
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  return (
    <div className="space-y-3 rounded-lg border bg-background p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium">Running {entityName}</h3>
        <Button variant="outline" size="sm" onClick={begin}>
          <Dices /> {state ? 'Roll initiative again' : 'Roll initiative'}
        </Button>
        {state ? (
          <Button
            variant="outline"
            size="sm"
            disabled={saveScreen.isPending || !screen.data}
            onClick={() => void sendToScreen()}
          >
            <Monitor /> Send to the GM screen
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          onClick={() => {
            setState(null);
            onClose();
          }}
        >
          End the run
        </Button>
      </div>
      {state ? (
        <InitiativeWidget
          widget={{ id: 'run', title: '', type: 'initiative', ...state }}
          system={pf2e ? 'pf2e' : undefined}
          onChange={(patch) => setState({ ...state, ...patch })}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          Rolls a d20 plus the initiative bonus for each creature (Perception, in Pathfinder 2e), at
          its average hit points. Type each player's initiative in once they roll, then press Sort
          and restart.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        The run is kept only in this browser. Ending it, or clearing your browser data, loses it;
        the encounter plan above is saved with the entry.
      </p>
    </div>
  );
}
