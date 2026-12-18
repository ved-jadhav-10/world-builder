import {
  PF2E_BAND_LABELS,
  PF2E_BASE_PARTY_SIZE,
  PF2E_CHARACTER_ADJUSTMENT,
  PF2E_DIFFICULTIES,
  PF2E_DIFFICULTY_LABELS,
  type Pf2eDifficulty,
  type Pf2eDifficultyReading,
} from '@atlas/shared';
import { NativeSelect } from '@/components/ui/inputs';
import { cn } from '@/lib/utils';

/**
 * The difficulty part of the encounter builder for a Pathfinder 2e world: the XP budget for the
 * party's size at each threat, what the creatures come to against the party's level, and a warning
 * for a creature too far from that level to count.
 */
export function Pf2eDifficultySection({
  reading,
  target,
  locked,
  onTarget,
}: {
  reading: Pf2eDifficultyReading;
  target: Pf2eDifficulty;
  locked: boolean;
  onTarget: (next: Pf2eDifficulty) => void;
}) {
  const hasParty = reading.partyLevel !== null;
  const extra = reading.partySize - PF2E_BASE_PARTY_SIZE;
  return (
    <section className="space-y-2" aria-label="Difficulty">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium">Difficulty</h3>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          Aim for
          <NativeSelect
            aria-label="Target difficulty"
            className="h-8 w-auto"
            disabled={locked}
            value={target}
            onChange={(event) => onTarget(event.target.value as Pf2eDifficulty)}
          >
            {PF2E_DIFFICULTIES.map((d) => (
              <option key={d} value={d}>
                {PF2E_DIFFICULTY_LABELS[d]}
              </option>
            ))}
          </NativeSelect>
        </label>
      </div>
      {hasParty ? (
        <p className="text-sm text-muted-foreground">
          Party level {reading.partyLevel}, {reading.partySize}{' '}
          {reading.partySize === 1 ? 'character' : 'characters'}
          {extra === 0
            ? ' (the size the budgets are written for)'
            : extra > 0
              ? ` (${extra} more than ${PF2E_BASE_PARTY_SIZE}: the budget grows for each)`
              : ` (${-extra} fewer than ${PF2E_BASE_PARTY_SIZE}: the budget shrinks for each)`}
          . When levels differ, the average is used.
        </p>
      ) : null}
      <table className="w-full max-w-md text-sm">
        <thead>
          <tr className="text-left text-xs text-muted-foreground">
            <th className="font-normal">Budget</th>
            <th className="text-right font-normal">XP</th>
            <th className="text-right font-normal">Per character more or fewer</th>
          </tr>
        </thead>
        <tbody>
          {PF2E_DIFFICULTIES.map((d) => (
            <tr key={d} className={cn(d === target && 'font-medium')}>
              <td>
                {PF2E_DIFFICULTY_LABELS[d]}
                {d === target ? ' (target)' : ''}
              </td>
              <td className="text-right tabular-nums">{reading.budget[d].toLocaleString()}</td>
              <td className="text-right tabular-nums text-muted-foreground">
                {PF2E_CHARACTER_ADJUSTMENT[d]}
              </td>
            </tr>
          ))}
          <tr className="border-t">
            <td>This encounter</td>
            <td className="text-right tabular-nums">{reading.total.toLocaleString()}</td>
            <td />
          </tr>
        </tbody>
      </table>
      <p className="text-sm" aria-live="polite">
        <strong>{PF2E_BAND_LABELS[reading.band]}</strong>
        {!hasParty ? ' Add the party to see the budget.' : ''}
        {hasParty && reading.total > 0
          ? reading.remaining >= 0
            ? ` ${reading.remaining.toLocaleString()} XP left before the ${PF2E_DIFFICULTY_LABELS[target].toLowerCase()} budget.`
            : ` ${Math.abs(reading.remaining).toLocaleString()} XP over the ${PF2E_DIFFICULTY_LABELS[target].toLowerCase()} budget.`
          : ''}
      </p>
      {reading.outOfRange > 0 ? (
        <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">
          {reading.outOfRange} {reading.outOfRange === 1 ? 'creature is' : 'creatures are'} more
          than 4 levels from the party level, where the XP table stops. They are left out of the
          total; the fight may be far easier or far deadlier than the number says.
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        A creature is worth XP by its level compared with the party's (4 below to 4 above). The
        budget is what you may spend: a total at or under a threat's budget is that threat. This is
        a guide, not a rule book: hazards and other adjustments are yours to add.
      </p>
    </section>
  );
}
