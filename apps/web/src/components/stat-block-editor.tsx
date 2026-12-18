import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  ABILITY_KEYS,
  ABILITY_LABELS,
  ABILITY_NAMES,
  CHALLENGE_RATINGS,
  CREATURE_SIZES,
  SKILL_KEYS,
  SKILL_LABELS,
  abilityModifier,
  proficiencyForCr,
  saveBonus,
  signed,
  skillBonus,
  statBlockSchema,
  statBlockXp,
  type StatBlock,
} from '@atlas/shared';
import { Button } from '@/components/ui/button';
import { Input, Label, NativeSelect, Textarea } from '@/components/ui/inputs';
import {
  FEATURE_LISTS,
  changeFeature,
  cycleSkill,
  emptyFeature,
  toInteger,
  toggleSave,
} from '@/lib/stat-block-ui';
import { cn } from '@/lib/utils';

/** A whole-number box that lets you clear it and type again; it reports only numbers it can read. */
export function IntBox({
  value,
  onChange,
  label,
  min,
  max,
  className,
  placeholder,
  nullable = false,
}: {
  value: number | null;
  onChange: (value: number | null) => void;
  label: string;
  min?: number;
  max?: number;
  className?: string;
  placeholder?: string;
  nullable?: boolean;
}) {
  // What is being typed shows as typed (even half-finished); otherwise the stored number shows.
  const [typed, setTyped] = useState<string | null>(null);
  const text = typed ?? (value === null ? '' : String(value));
  return (
    <Input
      inputMode="numeric"
      aria-label={label}
      placeholder={placeholder}
      value={text}
      onBlur={() => setTyped(null)}
      className={cn('h-8 px-2', className)}
      onChange={(event) => {
        const next = event.target.value;
        setTyped(next);
        if (next.trim() === '' && nullable) return onChange(null);
        const n = toInteger(next);
        if (n === null) return;
        onChange(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n)));
      }}
    />
  );
}

export function TextRow({
  label,
  value,
  onChange,
  placeholder,
  max = 200,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  max?: number;
}) {
  return (
    <div className="space-y-1">
      <Label className="text-xs">{label}</Label>
      <Input
        className="h-8"
        value={value}
        maxLength={max}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

/**
 * The quick form for a stat block: standing lines, ability scores with saves and skills (bonuses
 * are worked out from the scores and the Challenge Rating), and lists of traits and actions.
 */
export function StatBlockEditor({
  value,
  onChange,
}: {
  value: StatBlock;
  onChange: (next: StatBlock) => void;
}) {
  const set = (patch: Partial<StatBlock>) => onChange({ ...value, ...patch });
  const problem = statBlockSchema.safeParse(value);
  const firstIssue = problem.success ? null : problem.error.issues[0];

  return (
    <div className="space-y-5 rounded-lg border bg-background p-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1">
          <Label className="text-xs">Size</Label>
          <Input
            className="h-8"
            list="stat-block-sizes"
            value={value.size}
            maxLength={40}
            onChange={(event) => set({ size: event.target.value })}
          />
          <datalist id="stat-block-sizes">
            {CREATURE_SIZES.map((size) => (
              <option key={size} value={size} />
            ))}
          </datalist>
        </div>
        <TextRow
          label="Creature type"
          value={value.kind}
          max={60}
          placeholder="Fey (Goblinoid)"
          onChange={(kind) => set({ kind })}
        />
        <TextRow
          label="Alignment"
          value={value.alignment}
          max={60}
          placeholder="Chaotic Neutral"
          onChange={(alignment) => set({ alignment })}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-4">
        <div className="space-y-1">
          <Label className="text-xs">Armor Class</Label>
          <IntBox
            label="Armor Class"
            value={value.ac}
            min={0}
            max={40}
            onChange={(ac) => set({ ac: ac ?? 0 })}
          />
        </div>
        <div className="space-y-1 sm:col-span-3">
          <TextRow
            label="What gives the armor"
            value={value.acNote}
            max={80}
            placeholder="natural armor"
            onChange={(acNote) => set({ acNote })}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Hit Points</Label>
          <IntBox
            label="Hit Points"
            value={value.hp}
            min={0}
            max={99999}
            onChange={(hp) => set({ hp: hp ?? 0 })}
          />
        </div>
        <div className="space-y-1">
          <TextRow
            label="Hit dice"
            value={value.hpFormula}
            max={40}
            placeholder="3d6"
            onChange={(hpFormula) => set({ hpFormula })}
          />
        </div>
        <div className="space-y-1 sm:col-span-2">
          <TextRow
            label="Speed"
            value={value.speed}
            max={160}
            placeholder="30 ft., Fly 60 ft."
            onChange={(speed) => set({ speed })}
          />
        </div>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Abilities</legend>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {ABILITY_KEYS.map((key) => {
            const proficient = value.saves.some((save) => save.ability === key);
            return (
              <div key={key} className="space-y-1 text-center">
                <Label className="text-xs" title={ABILITY_NAMES[key]}>
                  {ABILITY_LABELS[key]}
                </Label>
                <IntBox
                  label={ABILITY_NAMES[key]}
                  value={value.abilities[key]}
                  min={1}
                  max={30}
                  className="text-center"
                  onChange={(score) =>
                    set({ abilities: { ...value.abilities, [key]: score ?? 10 } })
                  }
                />
                <p className="text-xs text-muted-foreground">
                  mod {signed(abilityModifier(value.abilities[key]))}
                </p>
                <button
                  type="button"
                  aria-pressed={proficient}
                  title="Proficient in this saving throw"
                  onClick={() => onChange(toggleSave(value, key))}
                  className={cn(
                    'w-full rounded-full border px-1.5 py-0.5 text-xs transition-colors',
                    proficient
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'bg-card hover:bg-muted',
                  )}
                >
                  Save {signed(saveBonus(value, key))}
                </button>
              </div>
            );
          })}
        </div>
        <div className="max-w-40 space-y-1">
          <Label className="text-xs">Initiative bonus</Label>
          <IntBox
            label="Initiative bonus"
            nullable
            value={value.initiative}
            min={-20}
            max={40}
            placeholder="Dex modifier"
            onChange={(initiative) => set({ initiative })}
          />
        </div>
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Skills</legend>
        <p className="text-xs text-muted-foreground">
          Press a skill once for proficient and twice for expertise; a third press clears it.
        </p>
        <div className="flex flex-wrap gap-1.5">
          {SKILL_KEYS.map((skill) => {
            const entry = value.skills.find((item) => item.skill === skill);
            return (
              <button
                key={skill}
                type="button"
                aria-pressed={Boolean(entry)}
                onClick={() => onChange(cycleSkill(value, skill))}
                className={cn(
                  'rounded-full border px-2.5 py-0.5 text-xs transition-colors',
                  entry
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'bg-card hover:bg-muted',
                )}
              >
                {SKILL_LABELS[skill]} {signed(skillBonus(value, skill))}
                {entry?.expertise ? ' (expertise)' : ''}
              </button>
            );
          })}
        </div>
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        <TextRow
          label="Vulnerabilities"
          value={value.damageVulnerabilities}
          onChange={(damageVulnerabilities) => set({ damageVulnerabilities })}
        />
        <TextRow
          label="Resistances"
          value={value.damageResistances}
          onChange={(damageResistances) => set({ damageResistances })}
        />
        <TextRow
          label="Damage immunities"
          value={value.damageImmunities}
          onChange={(damageImmunities) => set({ damageImmunities })}
        />
        <TextRow
          label="Condition immunities"
          value={value.conditionImmunities}
          onChange={(conditionImmunities) => set({ conditionImmunities })}
        />
        <TextRow label="Gear" value={value.gear} onChange={(gear) => set({ gear })} />
        <TextRow
          label="Senses"
          value={value.senses}
          placeholder="Darkvision 60 ft."
          onChange={(senses) => set({ senses })}
        />
        <TextRow
          label="Languages"
          value={value.languages}
          placeholder="Common, Goblin"
          onChange={(languages) => set({ languages })}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1">
          <Label className="text-xs">Challenge Rating</Label>
          <NativeSelect
            aria-label="Challenge Rating"
            className="h-8"
            value={value.cr}
            onChange={(event) => set({ cr: event.target.value as StatBlock['cr'] })}
          >
            {CHALLENGE_RATINGS.map((cr) => (
              <option key={cr} value={cr}>
                {cr}
              </option>
            ))}
          </NativeSelect>
          <p className="text-xs text-muted-foreground">
            Worth {statBlockXp(value).toLocaleString()} XP.
          </p>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Proficiency bonus</Label>
          <IntBox
            label="Proficiency bonus"
            nullable
            value={value.proficiencyBonus}
            min={2}
            max={9}
            placeholder={`From the CR (${signed(proficiencyForCr(value.cr))})`}
            onChange={(proficiencyBonus) => set({ proficiencyBonus })}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">XP, if not the table's</Label>
          <IntBox
            label="XP override"
            nullable
            value={value.xpOverride}
            min={0}
            max={1000000}
            placeholder="From the CR"
            onChange={(xpOverride) => set({ xpOverride })}
          />
        </div>
      </div>

      {FEATURE_LISTS.map((list) => (
        <fieldset key={list.key} className="space-y-2">
          <legend className="text-sm font-medium">{list.label}</legend>
          {list.key === 'legendaryActions' ? (
            <Textarea
              aria-label="Legendary actions introduction"
              rows={2}
              maxLength={1000}
              placeholder="How many legendary actions it has, and when it can use them."
              value={value.legendaryIntro}
              onChange={(event) => set({ legendaryIntro: event.target.value })}
            />
          ) : null}
          {value[list.key].map((item, index) => (
            <div key={index} className="space-y-1.5 rounded-md border bg-card p-2">
              <div className="flex gap-1.5">
                <Input
                  className="h-8"
                  aria-label={`${list.label} name`}
                  placeholder="Name"
                  maxLength={80}
                  value={item.name}
                  onChange={(event) =>
                    onChange(
                      changeFeature(value, list.key, index, { ...item, name: event.target.value }),
                    )
                  }
                />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove ${item.name || 'this item'}`}
                  onClick={() => onChange(changeFeature(value, list.key, index, null))}
                >
                  <Trash2 />
                </Button>
              </div>
              <Textarea
                aria-label={`${list.label} text`}
                rows={2}
                maxLength={3000}
                placeholder="What it does. Dice such as 2d6 + 3 can be rolled from the sheet."
                value={item.text}
                onChange={(event) =>
                  onChange(
                    changeFeature(value, list.key, index, { ...item, text: event.target.value }),
                  )
                }
              />
            </div>
          ))}
          {value[list.key].length < 30 ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => set({ [list.key]: [...value[list.key], emptyFeature()] })}
            >
              <Plus /> {list.add}
            </Button>
          ) : null}
        </fieldset>
      ))}

      <TextRow
        label="Source (shown under the stat block)"
        value={value.source}
        placeholder="Homebrew"
        onChange={(source) => set({ source })}
      />

      {firstIssue ? (
        <p role="alert" className="text-sm text-destructive">
          {firstIssue.path.length > 0 ? `${firstIssue.path.join(' › ')}: ` : ''}
          {firstIssue.message}
        </p>
      ) : null}
    </div>
  );
}
