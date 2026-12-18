import { Dices } from 'lucide-react';
import {
  ABILITY_KEYS,
  ABILITY_LABELS,
  attackExpression,
  initiativeBonus,
  passivePerception,
  rollSegments,
  saveBonus,
  signed,
  SKILL_LABELS,
  skillBonus,
  statBlockModifier,
  statBlockProficiency,
  statBlockXp,
  type StatBlock,
  type StatBlockFeature,
} from '@atlas/shared';
import { useStatBlockRoller } from '@/lib/use-stat-block-roller';
import { cn } from '@/lib/utils';

export type Roller = ReturnType<typeof useStatBlockRoller>;

export function RollButton({
  roller,
  expression,
  label,
  children,
  className,
  check,
}: {
  roller: Roller;
  expression: string;
  label: string;
  children: React.ReactNode;
  className?: string;
  /** A Pathfinder 2e d20 check: the toast names a natural 20 or 1 and the degree against the DC. */
  check?: { dc: number | null };
}) {
  if (!roller.enabled) return <span className={className}>{children}</span>;
  return (
    <button
      type="button"
      title={`Roll ${expression}`}
      aria-label={`Roll ${label}: ${expression}`}
      onClick={() => roller.roll(expression, label, check ? { check: true, dc: check.dc } : {})}
      className={cn(
        'rounded border border-primary/30 bg-primary/5 px-1 font-medium text-primary hover:bg-primary/15 focus-visible:outline-2 focus-visible:outline-primary',
        roller.big && 'inline-flex min-h-14 min-w-14 items-center justify-center px-2 text-base',
        className,
      )}
    >
      {children}
    </button>
  );
}

/** The words of a feature, with attack bonuses and damage dice you can click to roll. */
export function RollText({
  text,
  roller,
  feature,
}: {
  text: string;
  roller: Roller;
  feature: string;
}) {
  return (
    <>
      {rollSegments(text).map((segment, index) => {
        if (segment.kind === 'text') return <span key={index}>{segment.text}</span>;
        if (segment.kind === 'attack') {
          return (
            <RollButton
              key={index}
              roller={roller}
              expression={attackExpression(segment.bonus)}
              label={`${feature} attack`}
            >
              {segment.text}
            </RollButton>
          );
        }
        return (
          <RollButton
            key={index}
            roller={roller}
            expression={segment.expression}
            label={`${feature} damage`}
          >
            {segment.text}
          </RollButton>
        );
      })}
    </>
  );
}

export function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <p>
      <strong className="text-primary">{label}</strong> {children}
    </p>
  );
}

function Features({
  title,
  intro,
  items,
  roller,
}: {
  title: string;
  intro?: string;
  items: readonly StatBlockFeature[];
  roller: Roller;
}) {
  if (items.length === 0 && !intro) return null;
  return (
    <section className="mt-3">
      <h3 className="border-b border-primary/60 pb-0.5 text-lg font-semibold text-primary">
        {title}
      </h3>
      {intro ? <p className="mt-1.5 whitespace-pre-line">{intro}</p> : null}
      <ul className="mt-1.5 space-y-1.5">
        {items.map((item, index) => (
          <li key={index} className="whitespace-pre-line">
            <strong className="italic">{item.name}.</strong>{' '}
            <RollText text={item.text} roller={roller} feature={item.name} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * A stat block as the classic sheet: ruled in the app's colour, in the app's serif. For the GM and
 * for players the attack bonuses, damage dice, hit dice, initiative, checks and saves are buttons
 * that roll.
 */
export function StatBlockSheet({
  block,
  name,
  entityId,
}: {
  block: StatBlock;
  name?: string;
  /** Which entry this is, so a player's roll can be named for it by the server. */
  entityId?: string;
}) {
  const roller = useStatBlockRoller(name, entityId);
  const init = initiativeBonus(block);
  const pb = statBlockProficiency(block);
  const skills = block.skills
    .map((item) => ({ item, bonus: skillBonus(block, item.skill) }))
    .map(({ item, bonus }) => ({ label: SKILL_LABELS[item.skill], bonus, key: item.skill }));
  const immunities = [block.damageImmunities, block.conditionImmunities].filter(Boolean).join('; ');

  return (
    <article
      aria-label={name ? `Stat block: ${name}` : 'Stat block'}
      className="rounded-sm border-y-[3px] border-primary bg-card px-4 py-3 font-serif text-sm leading-relaxed shadow-sm"
    >
      {name ? <h2 className="text-xl font-bold text-primary">{name}</h2> : null}
      <p className="italic">
        {block.size} {block.kind}
        {block.alignment ? `, ${block.alignment}` : ''}
      </p>
      <div className="my-2 border-t-2 border-primary/70" />

      <Line label="Armor Class">
        {block.ac}
        {block.acNote ? ` (${block.acNote})` : ''}
      </Line>
      <Line label="Initiative">
        <RollButton roller={roller} expression={attackExpression(init)} label="Initiative">
          {signed(init)}
        </RollButton>{' '}
        ({10 + init})
      </Line>
      <Line label="Hit Points">
        {block.hp}
        {block.hpFormula ? (
          <>
            {' ('}
            <RollButton
              roller={roller}
              expression={block.hpFormula.replace(/\s+/g, '')}
              label="Hit dice"
            >
              {block.hpFormula}
            </RollButton>
            {')'}
          </>
        ) : null}
      </Line>
      {block.speed ? <Line label="Speed">{block.speed}</Line> : null}
      <div className="my-2 border-t-2 border-primary/70" />

      <table className="w-full text-center">
        <thead>
          <tr className="text-primary">
            {ABILITY_KEYS.map((key) => (
              <th key={key} scope="col" className="font-semibold">
                {ABILITY_LABELS[key]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            {ABILITY_KEYS.map((key) => (
              <td key={key}>{block.abilities[key]}</td>
            ))}
          </tr>
          <tr>
            {ABILITY_KEYS.map((key) => (
              <td key={key}>
                <span className="text-xs text-muted-foreground">Check </span>
                <RollButton
                  roller={roller}
                  expression={attackExpression(statBlockModifier(block, key))}
                  label={`${ABILITY_LABELS[key]} check`}
                >
                  {signed(statBlockModifier(block, key))}
                </RollButton>
              </td>
            ))}
          </tr>
          <tr>
            {ABILITY_KEYS.map((key) => (
              <td key={key}>
                <span className="text-xs text-muted-foreground">Save </span>
                <RollButton
                  roller={roller}
                  expression={attackExpression(saveBonus(block, key))}
                  label={`${ABILITY_LABELS[key]} save`}
                >
                  {signed(saveBonus(block, key))}
                </RollButton>
              </td>
            ))}
          </tr>
        </tbody>
      </table>
      <div className="my-2 border-t-2 border-primary/70" />

      {skills.length > 0 ? (
        <Line label="Skills">
          {skills.map((skill, index) => (
            <span key={skill.key}>
              {index > 0 ? ', ' : ''}
              {skill.label}{' '}
              <RollButton
                roller={roller}
                expression={attackExpression(skill.bonus)}
                label={`${skill.label} check`}
              >
                {signed(skill.bonus)}
              </RollButton>
            </span>
          ))}
        </Line>
      ) : null}
      {block.damageVulnerabilities ? (
        <Line label="Vulnerabilities">{block.damageVulnerabilities}</Line>
      ) : null}
      {block.damageResistances ? <Line label="Resistances">{block.damageResistances}</Line> : null}
      {immunities ? <Line label="Immunities">{immunities}</Line> : null}
      {block.gear ? <Line label="Gear">{block.gear}</Line> : null}
      <Line label="Senses">
        {[block.senses, `Passive Perception ${passivePerception(block)}`]
          .filter(Boolean)
          .join('; ')}
      </Line>
      <Line label="Languages">{block.languages || 'None'}</Line>
      <Line label="Challenge">
        {block.cr} (XP {statBlockXp(block).toLocaleString()}; PB {signed(pb)})
      </Line>

      <Features title="Traits" items={block.traits} roller={roller} />
      <Features title="Actions" items={block.actions} roller={roller} />
      <Features title="Bonus Actions" items={block.bonusActions} roller={roller} />
      <Features title="Reactions" items={block.reactions} roller={roller} />
      <Features
        title="Legendary Actions"
        intro={block.legendaryIntro}
        items={block.legendaryActions}
        roller={roller}
      />

      {block.source ? (
        <p className="mt-3 border-t border-primary/40 pt-1.5 text-xs italic text-muted-foreground">
          {block.source}
        </p>
      ) : null}
      {roller.mode === 'gm' ? (
        <p className="mt-2 flex items-center gap-1 text-xs text-muted-foreground">
          <Dices className="size-3.5" /> Click a bonus or dice to roll it. Rolls go to the roll log
          for the GM only.
        </p>
      ) : null}
      {roller.mode === 'player' ? (
        <div className="mt-2 space-y-1 text-xs text-muted-foreground">
          <p className="flex items-center gap-1">
            <Dices className="size-3.5" /> Click a bonus or dice to roll it. The table sees your
            roll in the roll log.
          </p>
          <label className={cn('flex items-center gap-2', roller.big && 'min-h-14 text-sm')}>
            <input
              type="checkbox"
              checked={roller.secret}
              onChange={(event) => roller.setSecret(event.target.checked)}
              className={cn('accent-primary', roller.big ? 'size-5' : 'size-3.5')}
            />
            Only the GM sees my rolls
          </label>
        </div>
      ) : null}
    </article>
  );
}
