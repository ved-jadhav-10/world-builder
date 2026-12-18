import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  PF2E_ABILITY_KEYS,
  PF2E_ABILITY_LABELS,
  PF2E_ABILITY_NAMES,
  PF2E_ACTION_COSTS,
  PF2E_ACTION_COST_LABELS,
  PF2E_ACTION_SYMBOLS,
  PF2E_RARITIES,
  PF2E_RARITY_LABELS,
  PF2E_SAVE_KEYS,
  PF2E_SAVE_LABELS,
  PF2E_SIZES,
  pf2eStatBlockSchema,
  type Pf2eAbility,
  type Pf2eStatBlock,
} from '@atlas/shared';
import { IntBox, TextRow } from '@/components/stat-block-editor';
import { Button } from '@/components/ui/button';
import { Input, Label, NativeSelect, Textarea } from '@/components/ui/inputs';
import {
  changeAt,
  emptyPf2eAbility,
  emptyPf2eSpellcasting,
  emptyPf2eStrike,
  parseTraits,
} from '@/lib/stat-block-ui';

/** The cost menu: words first, with the symbol the sheet will draw. */
const costOption = (cost: (typeof PF2E_ACTION_COSTS)[number]) =>
  PF2E_ACTION_SYMBOLS[cost]
    ? `${PF2E_ACTION_SYMBOLS[cost]} ${PF2E_ACTION_COST_LABELS[cost]}`
    : PF2E_ACTION_COST_LABELS[cost];

function AbilityList({
  title,
  addLabel,
  items,
  onChange,
}: {
  title: string;
  addLabel: string;
  items: readonly Pf2eAbility[];
  onChange: (next: Pf2eAbility[]) => void;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{title}</legend>
      {items.map((item, index) => (
        <div key={index} className="space-y-1.5 rounded-md border bg-card p-2">
          <div className="flex flex-wrap gap-1.5">
            <Input
              className="h-8 min-w-40 flex-1"
              aria-label={`${title} name`}
              placeholder="Name"
              maxLength={80}
              value={item.name}
              onChange={(event) =>
                onChange(changeAt(items, index, { ...item, name: event.target.value }))
              }
            />
            <NativeSelect
              aria-label={`${title} cost`}
              className="h-8 w-auto"
              value={item.cost}
              onChange={(event) =>
                onChange(
                  changeAt(items, index, {
                    ...item,
                    cost: event.target.value as Pf2eAbility['cost'],
                  }),
                )
              }
            >
              {PF2E_ACTION_COSTS.map((cost) => (
                <option key={cost} value={cost}>
                  {costOption(cost)}
                </option>
              ))}
            </NativeSelect>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove ${item.name || 'this item'}`}
              onClick={() => onChange(changeAt(items, index, null))}
            >
              <Trash2 />
            </Button>
          </div>
          <Input
            className="h-8"
            aria-label={`${title} traits`}
            placeholder="Traits, separated by commas"
            maxLength={160}
            value={item.traits}
            onChange={(event) =>
              onChange(changeAt(items, index, { ...item, traits: event.target.value }))
            }
          />
          <Textarea
            aria-label={`${title} text`}
            rows={2}
            maxLength={3000}
            placeholder="What it does. Dice such as 2d6 can be rolled from the sheet."
            value={item.text}
            onChange={(event) =>
              onChange(changeAt(items, index, { ...item, text: event.target.value }))
            }
          />
        </div>
      ))}
      {items.length < 30 ? (
        <Button
          variant="outline"
          size="sm"
          onClick={() => onChange([...items, emptyPf2eAbility()])}
        >
          <Plus /> {addLabel}
        </Button>
      ) : null}
    </fieldset>
  );
}

/**
 * The quick form for a Pathfinder 2e stat block. Every number is typed in as the GM wants it; the
 * form works nothing out and only checks the shape (damage dice that can be rolled, one entry per
 * skill).
 */
export function Pf2eStatBlockEditor({
  value,
  onChange,
}: {
  value: Pf2eStatBlock;
  onChange: (next: Pf2eStatBlock) => void;
}) {
  const set = (patch: Partial<Pf2eStatBlock>) => onChange({ ...value, ...patch });
  // The traits box keeps what is being typed (a comma at the end must stay while typing).
  const [traitsText, setTraitsText] = useState(value.traits.join(', '));
  const problem = pf2eStatBlockSchema.safeParse(value);
  const firstIssue = problem.success ? null : problem.error.issues[0];

  return (
    <div className="space-y-5 rounded-lg border bg-background p-4">
      <p className="text-xs text-muted-foreground">
        Pathfinder 2e stat block. Type every number as it should read; nothing is worked out for
        you.
      </p>
      <div className="grid gap-3 sm:grid-cols-4">
        <div className="space-y-1">
          <Label className="text-xs">Level</Label>
          <IntBox
            label="Creature level"
            value={value.level}
            min={-1}
            max={30}
            onChange={(level) => set({ level: level ?? 0 })}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Rarity</Label>
          <NativeSelect
            aria-label="Rarity"
            className="h-8"
            value={value.rarity}
            onChange={(event) => set({ rarity: event.target.value as Pf2eStatBlock['rarity'] })}
          >
            {PF2E_RARITIES.map((rarity) => (
              <option key={rarity} value={rarity}>
                {PF2E_RARITY_LABELS[rarity]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Size</Label>
          <Input
            className="h-8"
            aria-label="Size"
            list="pf2e-stat-block-sizes"
            value={value.size}
            maxLength={40}
            onChange={(event) => set({ size: event.target.value })}
          />
          <datalist id="pf2e-stat-block-sizes">
            {PF2E_SIZES.map((size) => (
              <option key={size} value={size} />
            ))}
          </datalist>
        </div>
        <div className="space-y-1">
          <TextRow
            label="Traits, separated by commas"
            value={traitsText}
            max={400}
            placeholder="Humanoid, Goblin"
            onChange={(text) => {
              setTraitsText(text);
              set({ traits: parseTraits(text) });
            }}
          />
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-4">
        <div className="space-y-1">
          <Label className="text-xs">Perception</Label>
          <IntBox
            label="Perception"
            value={value.perception}
            min={-10}
            max={60}
            onChange={(perception) => set({ perception: perception ?? 0 })}
          />
        </div>
        <div className="sm:col-span-3">
          <TextRow
            label="Senses"
            value={value.senses}
            placeholder="darkvision"
            onChange={(senses) => set({ senses })}
          />
        </div>
        <div className="sm:col-span-4">
          <TextRow
            label="Languages"
            value={value.languages}
            placeholder="Common, Goblin"
            onChange={(languages) => set({ languages })}
          />
        </div>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Skills</legend>
        {value.skills.map((skill, index) => (
          <div key={index} className="flex gap-1.5">
            <Input
              className="h-8"
              aria-label="Skill name"
              placeholder="Stealth"
              maxLength={40}
              value={skill.name}
              onChange={(event) =>
                set({
                  skills: changeAt(value.skills, index, { ...skill, name: event.target.value }),
                })
              }
            />
            <IntBox
              label={`${skill.name || 'Skill'} modifier`}
              value={skill.bonus}
              min={-10}
              max={60}
              className="w-20 text-center"
              onChange={(bonus) =>
                set({ skills: changeAt(value.skills, index, { ...skill, bonus: bonus ?? 0 }) })
              }
            />
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove ${skill.name || 'this skill'}`}
              onClick={() => set({ skills: changeAt(value.skills, index, null) })}
            >
              <Trash2 />
            </Button>
          </div>
        ))}
        {value.skills.length < 30 ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => set({ skills: [...value.skills, { name: '', bonus: 0 }] })}
          >
            <Plus /> Add a skill
          </Button>
        ) : null}
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Ability modifiers</legend>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {PF2E_ABILITY_KEYS.map((key) => (
            <div key={key} className="space-y-1 text-center">
              <Label className="text-xs" title={PF2E_ABILITY_NAMES[key]}>
                {PF2E_ABILITY_LABELS[key]}
              </Label>
              <IntBox
                label={`${PF2E_ABILITY_NAMES[key]} modifier`}
                value={value.abilityMods[key]}
                min={-5}
                max={15}
                className="text-center"
                onChange={(mod) => set({ abilityMods: { ...value.abilityMods, [key]: mod ?? 0 } })}
              />
            </div>
          ))}
        </div>
      </fieldset>

      <TextRow label="Items" value={value.items} max={300} onChange={(items) => set({ items })} />

      <div className="grid gap-3 sm:grid-cols-4">
        <div className="space-y-1">
          <Label className="text-xs">AC</Label>
          <IntBox
            label="AC"
            value={value.ac}
            min={0}
            max={80}
            onChange={(ac) => set({ ac: ac ?? 0 })}
          />
        </div>
        <div className="sm:col-span-3">
          <TextRow
            label="AC note"
            value={value.acNote}
            max={120}
            placeholder="21 with shield raised"
            onChange={(acNote) => set({ acNote })}
          />
        </div>
        {PF2E_SAVE_KEYS.map((key) => (
          <div key={key} className="space-y-1">
            <Label className="text-xs">{PF2E_SAVE_LABELS[key]}</Label>
            <IntBox
              label={PF2E_SAVE_LABELS[key]}
              value={value.saves[key]}
              min={-10}
              max={60}
              onChange={(bonus) => set({ saves: { ...value.saves, [key]: bonus ?? 0 } })}
            />
          </div>
        ))}
        <TextRow
          label="Save note"
          value={value.saveNote}
          placeholder="+1 status to all saves vs. magic"
          onChange={(saveNote) => set({ saveNote })}
        />
        <div className="space-y-1">
          <Label className="text-xs">HP</Label>
          <IntBox
            label="HP"
            value={value.hp}
            min={0}
            max={99999}
            onChange={(hp) => set({ hp: hp ?? 0 })}
          />
        </div>
        <div className="sm:col-span-2">
          <TextRow
            label="HP note"
            value={value.hpNote}
            placeholder="negative healing, fast healing 5"
            onChange={(hpNote) => set({ hpNote })}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Hardness</Label>
          <IntBox
            label="Hardness"
            value={value.hardness}
            min={0}
            max={100}
            onChange={(hardness) => set({ hardness: hardness ?? 0 })}
          />
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <TextRow
          label="Immunities"
          value={value.immunities}
          onChange={(immunities) => set({ immunities })}
        />
        <TextRow
          label="Weaknesses"
          value={value.weaknesses}
          placeholder="cold iron 5"
          onChange={(weaknesses) => set({ weaknesses })}
        />
        <TextRow
          label="Resistances"
          value={value.resistances}
          placeholder="fire 10"
          onChange={(resistances) => set({ resistances })}
        />
      </div>
      <TextRow
        label="Speed"
        value={value.speed}
        max={160}
        placeholder="25 feet, climb 10 feet"
        onChange={(speed) => set({ speed })}
      />

      <AbilityList
        title="Abilities and reactions"
        addLabel="Add an ability"
        items={value.abilities}
        onChange={(abilities) => set({ abilities })}
      />

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Strikes</legend>
        {value.strikes.map((strike, index) => {
          const change = (patch: Partial<typeof strike>) =>
            set({ strikes: changeAt(value.strikes, index, { ...strike, ...patch }) });
          return (
            <div key={index} className="space-y-1.5 rounded-md border bg-card p-2">
              <div className="flex flex-wrap gap-1.5">
                <Input
                  className="h-8 min-w-40 flex-1"
                  aria-label="Strike name"
                  placeholder="Dagger"
                  maxLength={80}
                  value={strike.name}
                  onChange={(event) => change({ name: event.target.value })}
                />
                <NativeSelect
                  aria-label="Strike kind"
                  className="h-8 w-auto"
                  value={strike.kind}
                  onChange={(event) => change({ kind: event.target.value as 'melee' | 'ranged' })}
                >
                  <option value="melee">Melee</option>
                  <option value="ranged">Ranged</option>
                </NativeSelect>
                <IntBox
                  label={`${strike.name || 'Strike'} attack bonus`}
                  value={strike.bonus}
                  min={-10}
                  max={60}
                  className="w-20 text-center"
                  onChange={(bonus) => change({ bonus: bonus ?? 0 })}
                />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove ${strike.name || 'this strike'}`}
                  onClick={() => set({ strikes: changeAt(value.strikes, index, null) })}
                >
                  <Trash2 />
                </Button>
              </div>
              <Input
                className="h-8"
                aria-label="Strike traits"
                placeholder="Traits: agile, finesse, reach 10 feet. An agile strike takes the smaller multiple attack penalty."
                maxLength={160}
                value={strike.traits}
                onChange={(event) => change({ traits: event.target.value })}
              />
              {strike.damage.map((part, partIndex) => (
                <div key={partIndex} className="flex gap-1.5">
                  <Input
                    className="h-8 w-32"
                    aria-label={`${strike.name || 'Strike'} damage dice`}
                    placeholder="1d8+4"
                    maxLength={40}
                    value={part.dice}
                    onChange={(event) =>
                      change({
                        damage: changeAt(strike.damage, partIndex, {
                          ...part,
                          dice: event.target.value,
                        }),
                      })
                    }
                  />
                  <Input
                    className="h-8"
                    aria-label={`${strike.name || 'Strike'} damage type`}
                    placeholder="piercing"
                    maxLength={60}
                    value={part.type}
                    onChange={(event) =>
                      change({
                        damage: changeAt(strike.damage, partIndex, {
                          ...part,
                          type: event.target.value,
                        }),
                      })
                    }
                  />
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Remove this damage"
                    onClick={() => change({ damage: changeAt(strike.damage, partIndex, null) })}
                  >
                    <Trash2 />
                  </Button>
                </div>
              ))}
              {strike.damage.length < 4 ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => change({ damage: [...strike.damage, { dice: '1d6', type: '' }] })}
                >
                  <Plus /> Add damage
                </Button>
              ) : null}
              <Input
                className="h-8"
                aria-label="Strike effects"
                placeholder="What else a hit does: plus Grab"
                maxLength={300}
                value={strike.effects}
                onChange={(event) => change({ effects: event.target.value })}
              />
            </div>
          );
        })}
        {value.strikes.length < 20 ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => set({ strikes: [...value.strikes, emptyPf2eStrike()] })}
          >
            <Plus /> Add a strike
          </Button>
        ) : null}
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Spellcasting</legend>
        {value.spellcasting.map((item, index) => {
          const change = (patch: Partial<typeof item>) =>
            set({ spellcasting: changeAt(value.spellcasting, index, { ...item, ...patch }) });
          return (
            <div key={index} className="space-y-1.5 rounded-md border bg-card p-2">
              <div className="flex flex-wrap gap-1.5">
                <Input
                  className="h-8 min-w-40 flex-1"
                  aria-label="Spellcasting name"
                  placeholder="Primal Innate Spells"
                  maxLength={80}
                  value={item.name}
                  onChange={(event) => change({ name: event.target.value })}
                />
                <IntBox
                  label="Spell DC"
                  nullable
                  placeholder="DC"
                  value={item.dc}
                  min={0}
                  max={80}
                  className="w-20 text-center"
                  onChange={(dc) => change({ dc })}
                />
                <IntBox
                  label="Spell attack bonus"
                  nullable
                  placeholder="attack"
                  value={item.attack}
                  min={-10}
                  max={60}
                  className="w-20 text-center"
                  onChange={(attack) => change({ attack })}
                />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove ${item.name || 'this spellcasting'}`}
                  onClick={() => set({ spellcasting: changeAt(value.spellcasting, index, null) })}
                >
                  <Trash2 />
                </Button>
              </div>
              <Textarea
                aria-label="Spells"
                rows={3}
                maxLength={3000}
                placeholder="The spells, as you want them to read."
                value={item.text}
                onChange={(event) => change({ text: event.target.value })}
              />
            </div>
          );
        })}
        {value.spellcasting.length < 6 ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => set({ spellcasting: [...value.spellcasting, emptyPf2eSpellcasting()] })}
          >
            <Plus /> Add spellcasting
          </Button>
        ) : null}
      </fieldset>

      <AbilityList
        title="Actions"
        addLabel="Add an action"
        items={value.actions}
        onChange={(actions) => set({ actions })}
      />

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
