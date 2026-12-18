import { ChevronRight, Eye, EyeOff, Heart, Plus, Shuffle, X } from 'lucide-react';
import { useState } from 'react';
import {
  MAX_COMBATANTS,
  MAX_CONDITIONS,
  PF2E_CONDITIONS,
  applyDamage,
  insertCombatant,
  isDown,
  isValuedCondition,
  newCondition,
  nextTurn,
  removeCombatant,
  splitCondition,
  startCombat,
  stepCondition,
  type Combatant,
  type GmWidget,
  type InitiativeState,
} from '@atlas/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/inputs';
import { cn } from '@/lib/utils';

type Widget = Extract<GmWidget, { type: 'initiative' }>;

const COMMON_CONDITIONS = [
  'Blinded',
  'Charmed',
  'Frightened',
  'Grappled',
  'Poisoned',
  'Prone',
  'Restrained',
  'Stunned',
  'Unconscious',
];

const toInt = (value: string): number | null => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : null;
};

function CombatantRow({
  combatant,
  active,
  onChange,
  onRemove,
  system,
}: {
  combatant: Combatant;
  active: boolean;
  onChange: (next: Combatant) => void;
  onRemove: () => void;
  /** The game system of the fight: Pathfinder 2e offers its own conditions, some with a number. */
  system?: 'pf2e';
}) {
  const [delta, setDelta] = useState('');
  const down = isDown(combatant);
  const amount = toInt(delta);
  const usable = amount !== null && amount > 0;
  return (
    <li
      aria-current={active ? 'step' : undefined}
      className={cn(
        'space-y-1.5 rounded-md border bg-card p-2 text-sm',
        active && 'border-primary ring-1 ring-primary',
        down && 'opacity-60',
      )}
    >
      <div className="flex items-center gap-1.5">
        <Input
          type="number"
          aria-label={`Initiative of ${combatant.name}`}
          value={combatant.initiative ?? ''}
          placeholder="Init"
          onChange={(event) => onChange({ ...combatant, initiative: toInt(event.target.value) })}
          className="h-8 w-16 px-2 text-center tabular-nums"
        />
        <span className={cn('min-w-0 flex-1 truncate font-medium', down && 'line-through')}>
          {combatant.name}
        </span>
        {combatant.hp !== null ? (
          <span className="tabular-nums" aria-label={`${combatant.hp} hit points`}>
            <Heart className="mr-1 inline size-3.5 text-destructive" />
            {combatant.hp}
            {combatant.maxHp !== null ? ` / ${combatant.maxHp}` : ''}
          </span>
        ) : null}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-pressed={combatant.hidden === true}
          aria-label={
            combatant.hidden
              ? `${combatant.name} is hidden from players. Show them`
              : `Hide ${combatant.name} from players`
          }
          title={
            combatant.hidden ? 'Hidden from players' : 'Shown to players when you share the order'
          }
          onClick={() => onChange({ ...combatant, hidden: !combatant.hidden })}
        >
          {combatant.hidden ? <EyeOff /> : <Eye />}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Remove ${combatant.name}`}
          onClick={onRemove}
        >
          <X />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {combatant.hp !== null ? (
          <>
            <Input
              type="number"
              aria-label={`Amount for ${combatant.name}`}
              value={delta}
              placeholder="Amount"
              onChange={(event) => setDelta(event.target.value)}
              className="h-8 w-24 px-2 tabular-nums"
            />
            <Button
              variant="outline"
              size="sm"
              disabled={!usable}
              onClick={() => {
                onChange(applyDamage(combatant, amount ?? 0));
                setDelta('');
              }}
            >
              Damage
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!usable}
              onClick={() => {
                onChange(applyDamage(combatant, -(amount ?? 0)));
                setDelta('');
              }}
            >
              Heal
            </Button>
          </>
        ) : null}
        <select
          aria-label={`Add a condition to ${combatant.name}`}
          value=""
          disabled={combatant.conditions.length >= MAX_CONDITIONS}
          onChange={(event) => {
            const condition =
              system === 'pf2e' ? newCondition(event.target.value) : event.target.value;
            if (condition && !combatant.conditions.includes(condition)) {
              onChange({ ...combatant, conditions: [...combatant.conditions, condition] });
            }
          }}
          className="h-8 rounded-md border bg-card px-2 text-[13px]"
        >
          <option value="">+ Condition</option>
          {(system === 'pf2e' ? PF2E_CONDITIONS.map((c) => c.name) : COMMON_CONDITIONS)
            .filter(
              (c) =>
                !combatant.conditions.some(
                  (have) => splitCondition(have).name.toLowerCase() === c.toLowerCase(),
                ),
            )
            .map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
        </select>
        {combatant.conditions.map((condition) => {
          const valued =
            system === 'pf2e' &&
            splitCondition(condition).value !== null &&
            isValuedCondition(splitCondition(condition).name);
          // Replaces one condition of the list, or drops it (null).
          const change = (next: string | null) =>
            onChange({
              ...combatant,
              conditions: combatant.conditions.flatMap((c) =>
                c === condition ? (next === null ? [] : [next]) : [c],
              ),
            });
          return (
            <span key={condition} className="inline-flex items-center gap-0.5">
              {valued ? (
                <button
                  type="button"
                  aria-label={`Lower ${splitCondition(condition).name} on ${combatant.name}`}
                  onClick={() => change(stepCondition(condition, -1))}
                  className="size-6 rounded-full border bg-muted text-xs hover:bg-muted/60"
                >
                  −
                </button>
              ) : null}
              <button
                type="button"
                aria-label={`Clear ${condition} from ${combatant.name}`}
                onClick={() => change(null)}
                className="inline-flex items-center gap-1 rounded-full border bg-muted px-2 py-0.5 text-xs hover:bg-muted/60"
              >
                {condition} <X className="size-3" />
              </button>
              {valued ? (
                <button
                  type="button"
                  aria-label={`Raise ${splitCondition(condition).name} on ${combatant.name}`}
                  onClick={() => change(stepCondition(condition, 1))}
                  className="size-6 rounded-full border bg-muted text-xs hover:bg-muted/60"
                >
                  +
                </button>
              ) : null}
            </span>
          );
        })}
      </div>
    </li>
  );
}

export function InitiativeWidget({
  widget,
  onChange,
  system,
}: {
  widget: Widget;
  onChange: (patch: Partial<Widget>) => void;
  /** Pathfinder 2e fights get that game's conditions (some with a number). */
  system?: 'pf2e';
}) {
  const [name, setName] = useState('');
  const [initiative, setInitiative] = useState('');
  const [hp, setHp] = useState('');
  const state: InitiativeState = widget;
  const set = (next: InitiativeState) =>
    onChange({ combatants: next.combatants, round: next.round, turn: next.turn });

  const add = () => {
    const trimmed = name.trim();
    if (!trimmed || widget.combatants.length >= MAX_COMBATANTS) return;
    const maxHp = toInt(hp);
    const tracked = maxHp !== null && maxHp > 0 ? maxHp : null;
    set(
      insertCombatant(state, {
        id: crypto.randomUUID().slice(0, 8),
        name: trimmed,
        initiative: toInt(initiative),
        hp: tracked,
        maxHp: tracked,
        conditions: [],
        entityId: null,
      }),
    );
    setName('');
    setInitiative('');
    setHp('');
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium tabular-nums">Round {widget.round}</span>
        <Button
          size="sm"
          disabled={widget.combatants.length === 0}
          onClick={() => set(nextTurn(state))}
        >
          Next turn <ChevronRight />
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={widget.combatants.length === 0}
          onClick={() => set(startCombat(state))}
        >
          <Shuffle /> Sort and restart
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={widget.combatants.length === 0}
          onClick={() => set({ combatants: [], round: 1, turn: 0 })}
        >
          Clear
        </Button>
      </div>
      <label className="flex items-center gap-2 text-[13px] text-muted-foreground">
        <input
          type="checkbox"
          checked={widget.shareWithPlayers === true}
          onChange={(event) => onChange({ shareWithPlayers: event.target.checked })}
          className="size-4 accent-primary"
        />
        Show the order to players (names, rolls and whose turn; never HP or conditions)
      </label>

      {widget.combatants.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Add the people in the fight. They sort by initiative, and turns skip anyone at 0 HP.
        </p>
      ) : (
        <ol className="space-y-1.5" aria-label="Turn order">
          {widget.combatants.map((combatant, index) => (
            <CombatantRow
              system={system}
              key={combatant.id}
              combatant={combatant}
              active={index === widget.turn}
              onChange={(next) =>
                set({
                  ...state,
                  combatants: widget.combatants.map((c) => (c.id === next.id ? next : c)),
                })
              }
              onRemove={() => set(removeCombatant(state, combatant.id))}
            />
          ))}
        </ol>
      )}

      <form
        className="flex flex-wrap items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <Input
          aria-label="Combatant name"
          value={name}
          maxLength={80}
          placeholder="Name"
          onChange={(event) => setName(event.target.value)}
          className="h-8 min-w-28 flex-1"
        />
        <Input
          type="number"
          aria-label="New combatant initiative"
          value={initiative}
          placeholder="Init"
          onChange={(event) => setInitiative(event.target.value)}
          className="h-8 w-16 px-2"
        />
        <Input
          type="number"
          aria-label="New combatant hit points"
          value={hp}
          placeholder="HP"
          onChange={(event) => setHp(event.target.value)}
          className="h-8 w-16 px-2"
        />
        <Button type="submit" variant="outline" size="sm" disabled={!name.trim()}>
          <Plus /> Add
        </Button>
      </form>
    </div>
  );
}
