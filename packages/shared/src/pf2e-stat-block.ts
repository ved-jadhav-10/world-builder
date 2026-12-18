import { z } from 'zod';
import { parseDice, type DiceResult } from './dice';
import { signed } from './stat-block';

/*
 * The stat block of the "Pathfinder 2e (remaster, ORC)" system pack. It is stored in the same
 * `statBlock` field type as the D&D 5e one and told apart by a `system: 'pf2e'` key inside the
 * value (a value with no such key is a 5e one, exactly as before), so no migration is needed.
 *
 * Everything here is a plain number or a line of words the GM types. The pack ships no creatures,
 * no rules text and no compendium: only the shape of a stat block, the multiple attack penalty,
 * the degrees of success and (in pf2e-encounter.ts) the encounter budget tables, which are
 * mechanics published under the ORC License (see the pack's licence notice in book-legal.ts).
 */

export const PF2E_SYSTEM = 'pf2e' as const;

export const PF2E_RARITIES = ['common', 'uncommon', 'rare', 'unique'] as const;
export type Pf2eRarity = (typeof PF2E_RARITIES)[number];
export const PF2E_RARITY_LABELS: Record<Pf2eRarity, string> = {
  common: 'Common',
  uncommon: 'Uncommon',
  rare: 'Rare',
  unique: 'Unique',
};

export const PF2E_SIZES = ['Tiny', 'Small', 'Medium', 'Large', 'Huge', 'Gargantuan'] as const;

/** The six abilities of the game, with their modifiers typed in (the game has no scores for creatures). */
export const PF2E_ABILITY_KEYS = ['str', 'dex', 'con', 'int', 'wis', 'cha'] as const;
export type Pf2eAbilityKey = (typeof PF2E_ABILITY_KEYS)[number];
export const PF2E_ABILITY_LABELS: Record<Pf2eAbilityKey, string> = {
  str: 'Str',
  dex: 'Dex',
  con: 'Con',
  int: 'Int',
  wis: 'Wis',
  cha: 'Cha',
};
export const PF2E_ABILITY_NAMES: Record<Pf2eAbilityKey, string> = {
  str: 'Strength',
  dex: 'Dexterity',
  con: 'Constitution',
  int: 'Intelligence',
  wis: 'Wisdom',
  cha: 'Charisma',
};

export const PF2E_SAVE_KEYS = ['fortitude', 'reflex', 'will'] as const;
export type Pf2eSaveKey = (typeof PF2E_SAVE_KEYS)[number];
export const PF2E_SAVE_LABELS: Record<Pf2eSaveKey, string> = {
  fortitude: 'Fortitude',
  reflex: 'Reflex',
  will: 'Will',
};

/** What an ability or action costs to use. */
export const PF2E_ACTION_COSTS = ['one', 'two', 'three', 'reaction', 'free', 'none'] as const;
export type Pf2eActionCost = (typeof PF2E_ACTION_COSTS)[number];

/** In words, for the editor and the exports. "none" is a passive ability: nothing to spend. */
export const PF2E_ACTION_COST_LABELS: Record<Pf2eActionCost, string> = {
  one: 'One action',
  two: 'Two actions',
  three: 'Three actions',
  reaction: 'Reaction',
  free: 'Free action',
  none: 'No action (passive)',
};

/** The symbols printed on a sheet (always with a text label next to them for screen readers). */
export const PF2E_ACTION_SYMBOLS: Record<Pf2eActionCost, string> = {
  one: '◆',
  two: '◆◆',
  three: '◆◆◆',
  reaction: '↩',
  free: '◇',
  none: '',
};

/** The cost as it reads in a line of text: "(2 actions)", or an empty string for a passive one. */
export const PF2E_ACTION_COST_TEXT: Record<Pf2eActionCost, string> = {
  one: '(1 action)',
  two: '(2 actions)',
  three: '(3 actions)',
  reaction: '(reaction)',
  free: '(free action)',
  none: '',
};

const bonus = z.number().int().min(-10).max(60);
const shortText = (max: number) => z.string().trim().max(max).default('');

/** An ability or an action: what it is called, what it costs, its traits and its words. */
export const pf2eAbilitySchema = z
  .object({
    name: z.string().trim().min(1, 'Name it').max(80),
    cost: z.enum(PF2E_ACTION_COSTS).default('none'),
    /** Comma-separated: "attack, fire". */
    traits: shortText(160),
    text: shortText(3000),
  })
  .strict();
export type Pf2eAbility = z.infer<typeof pf2eAbilitySchema>;

export const pf2eDamageSchema = z
  .object({
    /** The dice, with any flat part: "1d8+4". */
    dice: z.string().trim().min(1, 'Write the damage dice').max(40),
    /** "piercing", "fire", "bludgeoning plus 1d6 fire". */
    type: shortText(60),
  })
  .strict()
  .superRefine((damage, ctx) => {
    if (!parseDice(damage.dice).ok) {
      ctx.addIssue({
        code: 'custom',
        path: ['dice'],
        message: 'Write damage dice like 1d8+4',
      });
    }
  });
export type Pf2eDamage = z.infer<typeof pf2eDamageSchema>;

export const pf2eStrikeSchema = z
  .object({
    name: z.string().trim().min(1, 'Name the strike').max(80),
    kind: z.enum(['melee', 'ranged']).default('melee'),
    bonus,
    /** Comma-separated: "agile, finesse, reach 10 feet". An "agile" strike has the smaller penalty. */
    traits: shortText(160),
    damage: z.array(pf2eDamageSchema).max(4).default([]),
    /** What else happens on a hit: "plus Improved Grab". */
    effects: shortText(300),
  })
  .strict();
export type Pf2eStrike = z.infer<typeof pf2eStrikeSchema>;

export const pf2eSpellcastingSchema = z
  .object({
    /** "Primal Innate Spells", "Arcane Prepared Spells". */
    name: z.string().trim().min(1, 'Name it').max(80),
    dc: z.number().int().min(0).max(80).nullable().default(null),
    attack: bonus.nullable().default(null),
    /** The spells, as the GM writes them: "Cantrips (3rd) detect magic; 2nd invisibility". */
    text: shortText(3000),
  })
  .strict();
export type Pf2eSpellcasting = z.infer<typeof pf2eSpellcastingSchema>;

export const pf2eStatBlockSchema = z
  .object({
    /** What marks the value as a Pathfinder 2e one (a value without it is a D&D 5e one). */
    system: z.literal(PF2E_SYSTEM),
    level: z.number().int().min(-1).max(30),
    rarity: z.enum(PF2E_RARITIES).default('common'),
    size: z.string().trim().min(1, 'Pick a size').max(40).default('Medium'),
    /** The creature's traits other than rarity and size: "Humanoid", "Goblin". */
    traits: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
    perception: bonus,
    /** Senses besides Perception itself: "darkvision". */
    senses: shortText(200),
    languages: shortText(200),
    skills: z
      .array(z.object({ name: z.string().trim().min(1, 'Name the skill').max(40), bonus }).strict())
      .max(30)
      .default([]),
    /** The ability modifiers (not scores). */
    abilityMods: z
      .object({
        str: z.number().int().min(-5).max(15),
        dex: z.number().int().min(-5).max(15),
        con: z.number().int().min(-5).max(15),
        int: z.number().int().min(-5).max(15),
        wis: z.number().int().min(-5).max(15),
        cha: z.number().int().min(-5).max(15),
      })
      .strict(),
    items: shortText(300),
    ac: z.number().int().min(0).max(80),
    acNote: shortText(120),
    saves: z.object({ fortitude: bonus, reflex: bonus, will: bonus }).strict(),
    /** "+1 status to all saves against magic". */
    saveNote: shortText(200),
    hp: z.number().int().min(0).max(99_999),
    /** "negative healing", "fast healing 10". */
    hpNote: shortText(200),
    hardness: z.number().int().min(0).max(100).default(0),
    immunities: shortText(200),
    weaknesses: shortText(200),
    resistances: shortText(200),
    speed: shortText(160),
    strikes: z.array(pf2eStrikeSchema).max(20).default([]),
    spellcasting: z.array(pf2eSpellcastingSchema).max(6).default([]),
    /** Passive abilities, reactions and free actions: what a creature has besides its strikes. */
    abilities: z.array(pf2eAbilitySchema).max(30).default([]),
    /** What the creature does with its actions. */
    actions: z.array(pf2eAbilitySchema).max(30).default([]),
    /** Where the numbers came from, shown under the stat block: "Homebrew". */
    source: shortText(200),
  })
  .strict()
  .superRefine((block, ctx) => {
    const names = block.skills.map((skill) => skill.name.toLowerCase());
    if (new Set(names).size !== names.length) {
      ctx.addIssue({ code: 'custom', path: ['skills'], message: 'Each skill can be listed once' });
    }
  });
export type Pf2eStatBlock = z.infer<typeof pf2eStatBlockSchema>;
export type Pf2eStatBlockInput = z.input<typeof pf2eStatBlockSchema>;

/** The starting point of the form editor. */
export const blankPf2eStatBlock = (): Pf2eStatBlock =>
  pf2eStatBlockSchema.parse({
    system: PF2E_SYSTEM,
    level: 1,
    size: 'Medium',
    traits: [],
    perception: 5,
    abilityMods: { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 },
    ac: 15,
    saves: { fortitude: 5, reflex: 5, will: 5 },
    hp: 20,
  });

/** Whether a stored value is marked as a Pathfinder 2e stat block (it may still be unreadable). */
export const isPf2eStatBlockValue = (value: unknown): boolean =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  (value as { system?: unknown }).system === PF2E_SYSTEM;

/** Reads a stored value as a Pathfinder 2e stat block, or null when it is not one. Never throws. */
export function readPf2eStatBlock(value: unknown): Pf2eStatBlock | null {
  if (!isPf2eStatBlockValue(value)) return null;
  const parsed = pf2eStatBlockSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

// ---- Worked-out numbers ------------------------------------------------------------------------

/** Perception doubles as initiative. */
export const pf2eInitiativeBonus = (block: Pf2eStatBlock): number => block.perception;

/** Whether a comma-separated list of traits holds the one named (whole words, any case). */
export const hasTrait = (traits: string, trait: string): boolean =>
  traits
    .split(/[,;]/)
    .map((item) => item.trim().toLowerCase())
    .includes(trait.toLowerCase());

/**
 * The multiple attack penalty: the second attack in a turn takes -5 and the third and later -10,
 * or -4 and -8 for an agile strike. `attackNumber` is 1, 2 or 3 (more counts as 3).
 */
export function multipleAttackPenalty(attackNumber: number, agile: boolean): number {
  if (attackNumber <= 1) return 0;
  if (attackNumber === 2) return agile ? -4 : -5;
  return agile ? -8 : -10;
}

export const isAgile = (strike: Pick<Pf2eStrike, 'traits'>): boolean =>
  hasTrait(strike.traits, 'agile');

export interface StrikeAttack {
  /** 1 for the first attack of a turn, 2 for the second, 3 for the third. */
  attackNumber: 1 | 2 | 3;
  penalty: number;
  /** The strike's bonus with the penalty taken off. */
  bonus: number;
  /** "1st", "2nd", "3rd". */
  ordinal: string;
}

/** The three attack rolls of a strike with the multiple attack penalty on each. */
export function strikeAttacks(strike: Pick<Pf2eStrike, 'bonus' | 'traits'>): StrikeAttack[] {
  const agile = isAgile(strike);
  return ([1, 2, 3] as const).map((attackNumber) => {
    const penalty = multipleAttackPenalty(attackNumber, agile);
    return {
      attackNumber,
      penalty,
      bonus: strike.bonus + penalty,
      ordinal: ['1st', '2nd', '3rd'][attackNumber - 1]!,
    };
  });
}

/** The roll note of one attack of a strike: "Dagger strike, 2nd attack (-5)". */
export function strikeRollWhat(name: string, attack: StrikeAttack): string {
  const penalty = attack.penalty === 0 ? '' : ` (${signed(attack.penalty)})`;
  return `${name} strike, ${attack.ordinal} attack${penalty}`;
}

/**
 * The dice of a critical hit: dice and flat amounts are doubled ("1d8+4" gives "2d8+8"). Null for
 * an expression with kept dice or exploding dice, which the rule does not cover.
 */
export function criticalDamageExpression(expression: string): string | null {
  const parsed = parseDice(expression);
  if (!parsed.ok) return null;
  let out = '';
  for (const [index, term] of parsed.terms.entries()) {
    const sign = term.sign === -1 ? '-' : index === 0 ? '' : '+';
    if (term.kind === 'constant') {
      out += `${sign}${term.value * 2}`;
    } else {
      if (term.keep || term.explode) return null;
      out += `${sign}${term.count * 2}d${term.sides}`;
    }
  }
  return out;
}

// ---- Degrees of success ------------------------------------------------------------------------

export const DEGREES_OF_SUCCESS = [
  'critical_failure',
  'failure',
  'success',
  'critical_success',
] as const;
export type DegreeOfSuccess = (typeof DEGREES_OF_SUCCESS)[number];
export const DEGREE_LABELS: Record<DegreeOfSuccess, string> = {
  critical_failure: 'Critical failure',
  failure: 'Failure',
  success: 'Success',
  critical_success: 'Critical success',
};

/**
 * The degree of success of a d20 check against a DC: 10 or more over is a critical success, 10 or
 * more under a critical failure; a natural 20 improves the degree by one step and a natural 1
 * worsens it by one.
 */
export function degreeOfSuccess(natural: number, total: number, dc: number): DegreeOfSuccess {
  let step = total >= dc + 10 ? 3 : total >= dc ? 2 : total <= dc - 10 ? 0 : 1;
  if (natural === 20) step += 1;
  else if (natural === 1) step -= 1;
  return DEGREES_OF_SUCCESS[Math.min(3, Math.max(0, step))]!;
}

/** The face a single d20 landed on in a logged roll, or null when the roll is not one d20 check. */
export function naturalD20(result: DiceResult): number | null {
  const first = result.terms[0];
  if (!first || first.kind !== 'dice' || first.sign !== 1) return null;
  if (!/^1d20$/i.test(first.label)) return null;
  return first.dice[0]?.value ?? null;
}

/**
 * What to say about a finished d20 check: the degree against the DC when there is one, and the
 * natural 20 or 1 either way. Empty for a roll that is not a d20 check.
 */
export function checkOutcomeNote(result: DiceResult, dc: number | null): string {
  const natural = naturalD20(result);
  if (natural === null) return '';
  const parts: string[] = [];
  if (dc !== null) parts.push(DEGREE_LABELS[degreeOfSuccess(natural, result.total, dc)]);
  if (natural === 20) parts.push('natural 20');
  else if (natural === 1) parts.push('natural 1');
  return parts.join(', ');
}

// ---- In words (exports, history, search results) -----------------------------------------------

const list = (items: readonly string[]) => items.filter(Boolean).join(', ');

const withNote = (value: string | number, note: string) =>
  note ? `${value} (${note})` : `${value}`;

/** Level, rarity, size and traits on one line. */
export const pf2eTraitLine = (block: Pf2eStatBlock): string =>
  list([PF2E_RARITY_LABELS[block.rarity], block.size, ...block.traits]);

/** What a strike reads like in a line: "Melee dagger +9 (agile, finesse), Damage 1d4+3 piercing". */
export function pf2eStrikeLine(strike: Pf2eStrike): string {
  const damage = strike.damage
    .map((part) => (part.type ? `${part.dice} ${part.type}` : part.dice))
    .join(' plus ');
  const head = `${strike.kind === 'melee' ? 'Melee' : 'Ranged'} ${PF2E_ACTION_COST_TEXT.one} ${strike.name} ${signed(strike.bonus)}${strike.traits ? ` (${strike.traits})` : ''}`;
  return [head, damage ? `Damage ${damage}` : '', strike.effects].filter(Boolean).join(', ');
}

export function pf2eAbilityLine(item: Pf2eAbility): string {
  const head = [item.name, PF2E_ACTION_COST_TEXT[item.cost], item.traits ? `(${item.traits})` : '']
    .filter(Boolean)
    .join(' ');
  return item.text ? `${head}. ${item.text}` : head;
}

export function pf2eSpellcastingLine(item: Pf2eSpellcasting): string {
  const head = [
    item.name,
    item.dc !== null || item.attack !== null
      ? `(${[item.dc !== null ? `DC ${item.dc}` : '', item.attack !== null ? `attack ${signed(item.attack)}` : ''].filter(Boolean).join(', ')})`
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  return item.text ? `${head}. ${item.text}` : head;
}

/** The standing lines of a stat block, as label and text, in the order a stat block reads. */
export function pf2eStatBlockSections(block: Pf2eStatBlock): { label: string; text: string }[] {
  const out: { label: string; text: string }[] = [];
  const add = (label: string, text: string) => {
    if (text) out.push({ label, text });
  };
  add('Creature', `Level ${block.level}; ${pf2eTraitLine(block)}`);
  add('Perception', [signed(block.perception), block.senses].filter(Boolean).join('; '));
  add('Languages', block.languages);
  add('Skills', block.skills.map((skill) => `${skill.name} ${signed(skill.bonus)}`).join(', '));
  add(
    'Abilities',
    PF2E_ABILITY_KEYS.map(
      (key) => `${PF2E_ABILITY_LABELS[key]} ${signed(block.abilityMods[key])}`,
    ).join(', '),
  );
  add('Items', block.items);
  add('Armor Class', withNote(block.ac, block.acNote));
  add(
    'Saves',
    [
      PF2E_SAVE_KEYS.map((key) => `${PF2E_SAVE_LABELS[key]} ${signed(block.saves[key])}`).join(
        ', ',
      ),
      block.saveNote,
    ]
      .filter(Boolean)
      .join('; '),
  );
  add('Hit Points', withNote(block.hp, block.hpNote));
  add('Hardness', block.hardness > 0 ? String(block.hardness) : '');
  add('Immunities', block.immunities);
  add('Weaknesses', block.weaknesses);
  add('Resistances', block.resistances);
  add('Speed', block.speed);
  return out;
}

const lines = (items: readonly string[]) => items.join('\n');

/** The lists of strikes, spellcasting, abilities and actions, as label and text (a line each). */
export function pf2eStatBlockFeatureSections(
  block: Pf2eStatBlock,
): { label: string; text: string }[] {
  const lists: [string, string][] = [
    ['Abilities and reactions', lines(block.abilities.map(pf2eAbilityLine))],
    ['Strikes', lines(block.strikes.map(pf2eStrikeLine))],
    ['Spellcasting', lines(block.spellcasting.map(pf2eSpellcastingLine))],
    ['Actions', lines(block.actions.map(pf2eAbilityLine))],
  ];
  return lists.flatMap(([label, text]) => (text ? [{ label, text }] : []));
}

/** One line: what a stat block comes to when it has to fit in a list or a search result. */
export function pf2eStatBlockSummary(block: Pf2eStatBlock): string {
  return [
    `Level ${block.level} ${block.size}`,
    `AC ${block.ac}`,
    `HP ${block.hp}`,
    `Perception ${signed(block.perception)}`,
  ].join(', ');
}

const FEATURE_LABELS = ['Abilities and reactions', 'Strikes', 'Spellcasting', 'Actions'];

/** The whole stat block as plain text lines, for Markdown and PDF exports. */
export function pf2eStatBlockText(block: Pf2eStatBlock): string {
  const text = [...pf2eStatBlockSections(block), ...pf2eStatBlockFeatureSections(block)]
    .map((section) =>
      FEATURE_LABELS.includes(section.label)
        ? `${section.label}\n${section.text}`
        : `${section.label}: ${section.text}`,
    )
    .join('\n');
  return block.source ? `${text}\n${block.source}` : text;
}

/** The stat block as a Markdown list and sections, for the Markdown export. */
export function pf2eStatBlockMarkdown(block: Pf2eStatBlock): string {
  const out = pf2eStatBlockSections(block).map((s) => `- **${s.label}:** ${s.text}`);
  for (const section of pf2eStatBlockFeatureSections(block)) {
    out.push('', `**${section.label}**`, '');
    out.push(...section.text.split('\n').map((line) => `- ${line}`));
  }
  if (block.source) out.push('', `*${block.source}*`);
  return out.join('\n');
}
