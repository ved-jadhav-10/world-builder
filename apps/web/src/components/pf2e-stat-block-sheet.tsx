import { Dices } from 'lucide-react';
import { useState } from 'react';
import {
  PF2E_ABILITY_KEYS,
  PF2E_ABILITY_LABELS,
  PF2E_ACTION_COST_LABELS,
  PF2E_ACTION_SYMBOLS,
  PF2E_RARITY_LABELS,
  PF2E_SAVE_KEYS,
  PF2E_SAVE_LABELS,
  attackExpression,
  criticalDamageExpression,
  signed,
  strikeAttacks,
  strikeRollWhat,
  type Pf2eAbility,
  type Pf2eActionCost,
  type Pf2eStatBlock,
} from '@atlas/shared';
import { Line, RollButton, RollText, type Roller } from '@/components/stat-block-sheet';
import { Input } from '@/components/ui/inputs';
import { toInteger } from '@/lib/stat-block-ui';
import { useStatBlockRoller } from '@/lib/use-stat-block-roller';
import { cn } from '@/lib/utils';

/** The cost of an action as symbols, with its words for screen readers and as a tooltip. */
function ActionCost({ cost }: { cost: Pf2eActionCost }) {
  if (cost === 'none') return null;
  return (
    <span
      role="img"
      aria-label={PF2E_ACTION_COST_LABELS[cost]}
      title={PF2E_ACTION_COST_LABELS[cost]}
      className="font-sans text-primary"
    >
      {PF2E_ACTION_SYMBOLS[cost]}
    </span>
  );
}

function Abilities({
  title,
  items,
  roller,
}: {
  title: string;
  items: readonly Pf2eAbility[];
  roller: Roller;
}) {
  if (items.length === 0) return null;
  return (
    <section className="mt-3">
      <h3 className="border-b border-primary/60 pb-0.5 text-lg font-semibold text-primary">
        {title}
      </h3>
      <ul className="mt-1.5 space-y-1.5">
        {items.map((item, index) => (
          <li key={index} className="whitespace-pre-line">
            <strong className="italic">{item.name}</strong> <ActionCost cost={item.cost} />
            {item.traits ? (
              <span className="text-xs text-muted-foreground"> ({item.traits})</span>
            ) : null}
            {item.text ? '. ' : ''}
            <RollText text={item.text} roller={roller} feature={item.name} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * A Pathfinder 2e stat block as a sheet, ruled in the app's colour like the D&D one. For the GM
 * and for players who were shown it, every modifier and damage roll is a button: strikes roll as
 * the first, second and third attack of a turn (the multiple attack penalty is taken off and
 * named), and a DC typed in the footer gives the degree of success after a d20 check.
 */
export function Pf2eStatBlockSheet({
  block,
  name,
  entityId,
}: {
  block: Pf2eStatBlock;
  name?: string;
  /** Which entry this is, so a player's roll can be named for it by the server. */
  entityId?: string;
}) {
  const roller = useStatBlockRoller(name, entityId);
  const [dcText, setDcText] = useState('');
  const dc = toInteger(dcText);
  const check = { dc };
  const traits = [
    { label: PF2E_RARITY_LABELS[block.rarity], emphasis: block.rarity !== 'common' },
    { label: block.size, emphasis: false },
    ...block.traits.map((label) => ({ label, emphasis: false })),
  ];

  return (
    <article
      aria-label={name ? `Stat block: ${name}` : 'Stat block'}
      className="rounded-sm border-y-[3px] border-primary bg-card px-4 py-3 font-serif text-sm leading-relaxed shadow-sm"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        {name ? <h2 className="text-xl font-bold text-primary">{name}</h2> : <span />}
        <p className="font-semibold text-primary">Creature {block.level}</p>
      </div>
      <ul className="mt-1 flex flex-wrap gap-1" aria-label="Traits">
        {traits.map((trait, index) => (
          <li
            key={index}
            className={cn(
              'rounded-sm border px-1.5 text-xs font-semibold uppercase tracking-wide',
              trait.emphasis
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-primary/50 text-primary',
            )}
          >
            {trait.label}
          </li>
        ))}
      </ul>
      <div className="my-2 border-t-2 border-primary/70" />

      <Line label="Perception">
        <RollButton
          roller={roller}
          expression={attackExpression(block.perception)}
          label="Perception (initiative)"
          check={check}
        >
          {signed(block.perception)}
        </RollButton>
        {block.senses ? `; ${block.senses}` : ''}
        <span className="text-xs text-muted-foreground"> (also rolled for initiative)</span>
      </Line>
      {block.languages ? <Line label="Languages">{block.languages}</Line> : null}
      {block.skills.length > 0 ? (
        <Line label="Skills">
          {block.skills.map((skill, index) => (
            <span key={`${skill.name}-${index}`}>
              {index > 0 ? ', ' : ''}
              {skill.name}{' '}
              <RollButton
                roller={roller}
                expression={attackExpression(skill.bonus)}
                label={`${skill.name} check`}
                check={check}
              >
                {signed(skill.bonus)}
              </RollButton>
            </span>
          ))}
        </Line>
      ) : null}
      <Line label="Modifiers">
        {PF2E_ABILITY_KEYS.map((key, index) => (
          <span key={key}>
            {index > 0 ? ', ' : ''}
            {PF2E_ABILITY_LABELS[key]}{' '}
            <RollButton
              roller={roller}
              expression={attackExpression(block.abilityMods[key])}
              label={`${PF2E_ABILITY_LABELS[key]} check`}
              check={check}
            >
              {signed(block.abilityMods[key])}
            </RollButton>
          </span>
        ))}
      </Line>
      {block.items ? <Line label="Items">{block.items}</Line> : null}
      <div className="my-2 border-t-2 border-primary/70" />

      <Line label="AC">
        {block.ac}
        {block.acNote ? ` (${block.acNote})` : ''};
        {PF2E_SAVE_KEYS.map((key, index) => (
          <span key={key}>
            {index > 0 ? ', ' : ' '}
            <strong className="text-primary">{PF2E_SAVE_LABELS[key]}</strong>{' '}
            <RollButton
              roller={roller}
              expression={attackExpression(block.saves[key])}
              label={`${PF2E_SAVE_LABELS[key]} save`}
              check={check}
            >
              {signed(block.saves[key])}
            </RollButton>
          </span>
        ))}
        {block.saveNote ? `; ${block.saveNote}` : ''}
      </Line>
      <Line label="HP">
        {block.hp}
        {block.hpNote ? ` (${block.hpNote})` : ''}
        {block.hardness > 0 ? (
          <>
            ; <strong className="text-primary">Hardness</strong> {block.hardness}
          </>
        ) : null}
        {block.immunities ? (
          <>
            ; <strong className="text-primary">Immunities</strong> {block.immunities}
          </>
        ) : null}
        {block.weaknesses ? (
          <>
            ; <strong className="text-primary">Weaknesses</strong> {block.weaknesses}
          </>
        ) : null}
        {block.resistances ? (
          <>
            ; <strong className="text-primary">Resistances</strong> {block.resistances}
          </>
        ) : null}
      </Line>
      <Abilities title="Abilities and reactions" items={block.abilities} roller={roller} />
      <div className="my-2 border-t-2 border-primary/70" />

      {block.speed ? <Line label="Speed">{block.speed}</Line> : null}

      {block.strikes.length > 0 ? (
        <section className="mt-2" aria-label="Strikes">
          <ul className="space-y-2">
            {block.strikes.map((strike, index) => {
              const attacks = strikeAttacks(strike);
              return (
                <li key={index}>
                  <p>
                    <ActionCost cost="one" />{' '}
                    <strong className="text-primary">
                      {strike.kind === 'melee' ? 'Melee' : 'Ranged'}
                    </strong>{' '}
                    <span className="italic">{strike.name}</span>
                    {strike.traits ? (
                      <span className="text-xs text-muted-foreground"> ({strike.traits})</span>
                    ) : null}
                  </p>
                  <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 pl-4">
                    {attacks.map((attack) => (
                      <span key={attack.attackNumber} className="inline-flex items-center gap-1">
                        <RollButton
                          roller={roller}
                          expression={attackExpression(attack.bonus)}
                          label={strikeRollWhat(strike.name, attack)}
                          check={check}
                        >
                          {attack.ordinal} {signed(attack.bonus)}
                        </RollButton>
                        {attack.penalty !== 0 ? (
                          <span className="text-xs text-muted-foreground">
                            (MAP {signed(attack.penalty)})
                          </span>
                        ) : null}
                      </span>
                    ))}
                  </p>
                  {strike.damage.length > 0 || strike.effects ? (
                    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 pl-4">
                      {strike.damage.length > 0 ? (
                        <strong className="text-primary">Damage</strong>
                      ) : null}
                      {strike.damage.map((part, partIndex) => {
                        const expression = part.dice.replace(/\s+/g, '');
                        const critical = criticalDamageExpression(expression);
                        return (
                          <span key={partIndex} className="inline-flex items-center gap-1">
                            {partIndex > 0 ? <span>plus</span> : null}
                            <RollButton
                              roller={roller}
                              expression={expression}
                              label={`${strike.name} damage`}
                            >
                              {part.dice}
                            </RollButton>
                            {part.type}
                            {critical ? (
                              <RollButton
                                roller={roller}
                                expression={critical}
                                label={`${strike.name} critical damage`}
                                className="text-xs"
                              >
                                crit {critical}
                              </RollButton>
                            ) : null}
                          </span>
                        );
                      })}
                      {strike.effects ? <span>{strike.effects}</span> : null}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {block.spellcasting.length > 0 ? (
        <section className="mt-2" aria-label="Spellcasting">
          <ul className="space-y-1.5">
            {block.spellcasting.map((item, index) => (
              <li key={index} className="whitespace-pre-line">
                <strong className="text-primary">{item.name}</strong>
                {item.dc !== null || item.attack !== null ? ' (' : ''}
                {item.dc !== null ? `DC ${item.dc}` : ''}
                {item.dc !== null && item.attack !== null ? ', ' : ''}
                {item.attack !== null ? (
                  <>
                    attack{' '}
                    <RollButton
                      roller={roller}
                      expression={attackExpression(item.attack)}
                      label={`${item.name} spell attack`}
                      check={check}
                    >
                      {signed(item.attack)}
                    </RollButton>
                  </>
                ) : null}
                {item.dc !== null || item.attack !== null ? ')' : ''}
                {item.text ? '. ' : ''}
                <RollText text={item.text} roller={roller} feature={item.name} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <Abilities title="Actions" items={block.actions} roller={roller} />

      {block.source ? (
        <p className="mt-3 border-t border-primary/40 pt-1.5 text-xs italic text-muted-foreground">
          {block.source}
        </p>
      ) : null}

      {roller.enabled ? (
        <div className="mt-2 space-y-1 text-xs text-muted-foreground">
          <label className={cn('flex items-center gap-2', roller.big && 'min-h-14 text-sm')}>
            DC to check against
            <Input
              aria-label="DC to check against"
              inputMode="numeric"
              placeholder="none"
              className={cn('h-8 w-20 px-2', roller.big && 'h-14 w-24 text-base')}
              value={dcText}
              onChange={(event) => setDcText(event.target.value)}
            />
          </label>
          <p>
            With a DC typed, a check says its degree of success: 10 or more over is a critical
            success, 10 or more under a critical failure, and a natural 20 or 1 moves it one step.
            Without one, only a natural 20 or 1 is named. Strikes show the first, second and third
            attack of a turn with the multiple attack penalty (0, −5, −10; −4 and −8 when agile).
          </p>
          <p className="flex items-center gap-1">
            <Dices className="size-3.5" />{' '}
            {roller.mode === 'gm'
              ? 'Click a bonus or dice to roll it. Rolls go to the roll log for the GM only.'
              : 'Click a bonus or dice to roll it. The table sees your roll in the roll log.'}
          </p>
          {roller.mode === 'player' ? (
            <label className={cn('flex items-center gap-2', roller.big && 'min-h-14 text-sm')}>
              <input
                type="checkbox"
                checked={roller.secret}
                onChange={(event) => roller.setSecret(event.target.checked)}
                className={cn('accent-primary', roller.big ? 'size-5' : 'size-3.5')}
              />
              Only the GM sees my rolls
            </label>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
