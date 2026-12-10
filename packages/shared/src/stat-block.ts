import { z } from 'zod';
import { parseDice, type Rand } from './dice';
import { MAX_ROLL_LABEL } from './schemas/tables';

/*
 * The stat block field of the "D&D 5th edition (2024 rules)" system pack. A creature's numbers
 * kept as a structured value: the six ability scores (their modifiers are worked out, never
 * stored), saving throws and skills (proficiency comes from the Challenge Rating unless the GM
 * overrides it), defences, senses, and traits and actions with text. The Challenge Rating tables
 * below are the ones printed in the System Reference Document 5.2.1 ("Monsters": Experience
 * Points by Challenge Rating, Proficiency Bonus by Challenge Rating).
 */

export const ABILITY_KEYS = ['str', 'dex', 'con', 'int', 'wis', 'cha'] as const;
export type AbilityKey = (typeof ABILITY_KEYS)[number];
export const ABILITY_LABELS: Record<AbilityKey, string> = {
  str: 'Str',
  dex: 'Dex',
  con: 'Con',
  int: 'Int',
  wis: 'Wis',
  cha: 'Cha',
};
export const ABILITY_NAMES: Record<AbilityKey, string> = {
  str: 'Strength',
  dex: 'Dexterity',
  con: 'Constitution',
  int: 'Intelligence',
  wis: 'Wisdom',
  cha: 'Charisma',
};

/** The eighteen skills and the ability each one uses. */
export const SKILL_ABILITIES = {
  acrobatics: 'dex',
  animal_handling: 'wis',
  arcana: 'int',
  athletics: 'str',
  deception: 'cha',
  history: 'int',
  insight: 'wis',
  intimidation: 'cha',
  investigation: 'int',
  medicine: 'wis',
  nature: 'int',
  perception: 'wis',
  performance: 'cha',
  persuasion: 'cha',
  religion: 'int',
  sleight_of_hand: 'dex',
  stealth: 'dex',
  survival: 'wis',
} as const satisfies Record<string, AbilityKey>;
export type SkillKey = keyof typeof SKILL_ABILITIES;
export const SKILL_KEYS = Object.keys(SKILL_ABILITIES) as SkillKey[];
export const SKILL_LABELS: Record<SkillKey, string> = {
  acrobatics: 'Acrobatics',
  animal_handling: 'Animal Handling',
  arcana: 'Arcana',
  athletics: 'Athletics',
  deception: 'Deception',
  history: 'History',
  insight: 'Insight',
  intimidation: 'Intimidation',
  investigation: 'Investigation',
  medicine: 'Medicine',
  nature: 'Nature',
  perception: 'Perception',
  performance: 'Performance',
  persuasion: 'Persuasion',
  religion: 'Religion',
  sleight_of_hand: 'Sleight of Hand',
  stealth: 'Stealth',
  survival: 'Survival',
};

export const CREATURE_SIZES = ['Tiny', 'Small', 'Medium', 'Large', 'Huge', 'Gargantuan'] as const;
export type CreatureSize = (typeof CREATURE_SIZES)[number];

/**
 * Challenge Rating and what it brings, from SRD 5.2.1 ("Experience Points by Challenge Rating"
 * and "Proficiency Bonus by Challenge Rating"). CR 0 is worth 0 XP here; the SRD allows 10.
 */
export const CHALLENGE_RATINGS = [
  '0',
  '1/8',
  '1/4',
  '1/2',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '10',
  '11',
  '12',
  '13',
  '14',
  '15',
  '16',
  '17',
  '18',
  '19',
  '20',
  '21',
  '22',
  '23',
  '24',
  '25',
  '26',
  '27',
  '28',
  '29',
  '30',
] as const;
export type ChallengeRating = (typeof CHALLENGE_RATINGS)[number];

const CR_XP: Record<ChallengeRating, number> = {
  '0': 0,
  '1/8': 25,
  '1/4': 50,
  '1/2': 100,
  '1': 200,
  '2': 450,
  '3': 700,
  '4': 1100,
  '5': 1800,
  '6': 2300,
  '7': 2900,
  '8': 3900,
  '9': 5000,
  '10': 5900,
  '11': 7200,
  '12': 8400,
  '13': 10000,
  '14': 11500,
  '15': 13000,
  '16': 15000,
  '17': 18000,
  '18': 20000,
  '19': 22000,
  '20': 25000,
  '21': 33000,
  '22': 41000,
  '23': 50000,
  '24': 62000,
  '25': 75000,
  '26': 90000,
  '27': 105000,
  '28': 120000,
  '29': 135000,
  '30': 155000,
};

export const isChallengeRating = (value: string): value is ChallengeRating =>
  (CHALLENGE_RATINGS as readonly string[]).includes(value);

export const xpForCr = (cr: ChallengeRating): number => CR_XP[cr];

/** The proficiency bonus of a creature of this Challenge Rating. */
export function proficiencyForCr(cr: ChallengeRating): number {
  const rating = cr.includes('/') ? 0 : Number(cr);
  if (rating <= 4) return 2;
  if (rating <= 8) return 3;
  if (rating <= 12) return 4;
  if (rating <= 16) return 5;
  if (rating <= 20) return 6;
  if (rating <= 24) return 7;
  if (rating <= 28) return 8;
  return 9;
}

/** A bonus written the way stat blocks do: +3, -1, +0. */
export const signed = (n: number): string => (n >= 0 ? `+${n}` : `-${Math.abs(n)}`);

export const abilityModifier = (score: number): number => Math.floor((score - 10) / 2);

const abilityScore = z.number().int().min(1).max(30);
const bonus = z.number().int().min(-20).max(40);

/** A trait or action: a name and the words that go with it. Dice in the words can be rolled. */
export const statBlockFeatureSchema = z
  .object({
    name: z.string().trim().min(1, 'Name it').max(80),
    text: z.string().trim().max(3000).default(''),
  })
  .strict();
export type StatBlockFeature = z.infer<typeof statBlockFeatureSchema>;

const featureList = z.array(statBlockFeatureSchema).max(30).default([]);
const shortText = (max: number) => z.string().trim().max(max).default('');

export const statBlockSchema = z
  .object({
    /** One of the sizes, or two: "Medium or Small". */
    size: z.string().trim().min(1, 'Pick a size').max(40).default('Medium'),
    /** The creature type, with any tag: "Fey (Goblinoid)". */
    kind: z.string().trim().min(1, 'Give a creature type').max(60),
    alignment: shortText(60),
    ac: z.number().int().min(0).max(40),
    /** What gives the armour class: "natural armor", "leather armor, shield". */
    acNote: shortText(80),
    /** Hit points on average. */
    hp: z.number().int().min(0).max(99_999),
    /** The dice the hit points come from: "3d6", "8d8 + 24". */
    hpFormula: shortText(40),
    speed: shortText(160),
    abilities: z
      .object({
        str: abilityScore,
        dex: abilityScore,
        con: abilityScore,
        int: abilityScore,
        wis: abilityScore,
        cha: abilityScore,
      })
      .strict(),
    /** Left empty, initiative is the Dexterity modifier. */
    initiative: bonus.nullable().default(null),
    /** Proficient saving throws. A bonus of null means "ability modifier + proficiency bonus". */
    saves: z
      .array(
        z.object({ ability: z.enum(ABILITY_KEYS), bonus: bonus.nullable().default(null) }).strict(),
      )
      .max(6)
      .default([]),
    /** Proficient skills; expertise doubles the proficiency bonus. A bonus of null is worked out. */
    skills: z
      .array(
        z
          .object({
            skill: z.enum(SKILL_KEYS as [SkillKey, ...SkillKey[]]),
            expertise: z.boolean().default(false),
            bonus: bonus.nullable().default(null),
          })
          .strict(),
      )
      .max(18)
      .default([]),
    damageVulnerabilities: shortText(200),
    damageResistances: shortText(200),
    damageImmunities: shortText(200),
    conditionImmunities: shortText(200),
    gear: shortText(200),
    /** Senses other than passive Perception, which is worked out: "Darkvision 60 ft." */
    senses: shortText(200),
    languages: shortText(200),
    cr: z.enum(CHALLENGE_RATINGS).default('0'),
    /** XP when it is not the table's (a CR 0 creature is worth 0 or 10). */
    xpOverride: z.number().int().min(0).max(1_000_000).nullable().default(null),
    /** Left empty, the proficiency bonus comes from the Challenge Rating. */
    proficiencyBonus: z.number().int().min(2).max(9).nullable().default(null),
    traits: featureList,
    actions: featureList,
    bonusActions: featureList,
    reactions: featureList,
    legendaryActions: featureList,
    /** The paragraph before the legendary actions: how many a turn, what the lair adds. */
    legendaryIntro: shortText(1000),
    /** Where the numbers came from, shown under the stat block: "SRD 5.2.1". */
    source: shortText(200),
  })
  .strict()
  .superRefine((block, ctx) => {
    if (block.hpFormula && !parseDice(block.hpFormula).ok) {
      ctx.addIssue({
        code: 'custom',
        path: ['hpFormula'],
        message: 'Write hit dice like 3d6 or 8d8 + 24',
      });
    }
    const dupes = (items: readonly string[], path: string, message: string) => {
      if (new Set(items).size !== items.length)
        ctx.addIssue({ code: 'custom', path: [path], message });
    };
    dupes(
      block.saves.map((s) => s.ability),
      'saves',
      'Each saving throw can be listed once',
    );
    dupes(
      block.skills.map((s) => s.skill),
      'skills',
      'Each skill can be listed once',
    );
  });
export type StatBlock = z.infer<typeof statBlockSchema>;
export type StatBlockInput = z.input<typeof statBlockSchema>;

/** The starting point of the form editor. */
export const blankStatBlock = (): StatBlock =>
  statBlockSchema.parse({
    size: 'Medium',
    kind: 'Humanoid',
    ac: 10,
    hp: 4,
    hpFormula: '1d8',
    speed: '30 ft.',
    abilities: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
    cr: '0',
  });

// ---- Worked-out numbers ------------------------------------------------------------------------

export const statBlockProficiency = (block: StatBlock): number =>
  block.proficiencyBonus ?? proficiencyForCr(block.cr);

export const statBlockModifier = (block: StatBlock, ability: AbilityKey): number =>
  abilityModifier(block.abilities[ability]);

/** The saving throw bonus of an ability: the modifier, plus proficiency when proficient. */
export function saveBonus(block: StatBlock, ability: AbilityKey): number {
  const mod = statBlockModifier(block, ability);
  const entry = block.saves.find((save) => save.ability === ability);
  if (!entry) return mod;
  return entry.bonus ?? mod + statBlockProficiency(block);
}

export function skillBonus(block: StatBlock, skill: SkillKey): number {
  const mod = statBlockModifier(block, SKILL_ABILITIES[skill]);
  const entry = block.skills.find((item) => item.skill === skill);
  if (!entry) return mod;
  return entry.bonus ?? mod + statBlockProficiency(block) * (entry.expertise ? 2 : 1);
}

export const initiativeBonus = (block: StatBlock): number =>
  block.initiative ?? statBlockModifier(block, 'dex');

export const passivePerception = (block: StatBlock): number => 10 + skillBonus(block, 'perception');

export const statBlockXp = (block: StatBlock): number => block.xpOverride ?? xpForCr(block.cr);

/** The average of a dice formula, rounded down like hit points are: 3d6 gives 10. Null if it is not dice. */
export function averageOfDice(formula: string): number | null {
  const parsed = parseDice(formula);
  if (!parsed.ok) return null;
  let total = 0;
  for (const term of parsed.terms) {
    total +=
      term.sign *
      (term.kind === 'constant'
        ? term.value
        : term.keep
          ? (term.keep.count * (term.sides + 1)) / 2
          : (term.count * (term.sides + 1)) / 2);
  }
  return Math.max(0, Math.floor(total));
}

/** Rolls hit points from a formula, or null when the formula is empty or not dice. */
export function rollHitPoints(formula: string, rand: Rand): number | null {
  const parsed = parseDice(formula);
  if (!parsed.ok) return null;
  let total = 0;
  for (const term of parsed.terms) {
    if (term.kind === 'constant') {
      total += term.sign * term.value;
      continue;
    }
    let sum = 0;
    for (let i = 0; i < term.count; i++) sum += rand(term.sides) + 1;
    total += term.sign * sum;
  }
  return Math.max(1, total);
}

// ---- Dice in text ------------------------------------------------------------------------------

/** A piece of an action's text: plain words, an attack bonus to roll, or damage dice to roll. */
export type RollSegment =
  | { kind: 'text'; text: string }
  | { kind: 'attack'; text: string; bonus: number }
  | { kind: 'damage'; text: string; expression: string };

const MINUS = /[−–]/g;

/** The bonus of "+5" or "−1" (the SRD writes a real minus sign). */
const bonusOf = (text: string): number => Number(text.replace(MINUS, '-'));

// "Attack Roll: +4", "+5 to hit", or a damage expression like "2d6 + 3" (also "1d4").
const ROLLABLE =
  /(?<=Attack Roll:\s*)([+−–-]\d+)|([+−–-]\d+)(?=\s+to hit)|\b(\d+d\d+(?:\s*[+−–-]\s*\d+)*)\b/g;

/**
 * Splits an action's text so attack bonuses and damage dice can be clicked to roll. Attack bonuses
 * are those after "Attack Roll:" (the 2024 wording) or before "to hit" (the older wording); dice
 * are any NdM with the plain modifiers that follow it, so "5 (1d6 + 2) Slashing damage, plus 2
 * (1d4)" gives two rolls. Anything the dice parser would refuse stays plain text.
 */
export function rollSegments(text: string): RollSegment[] {
  const segments: RollSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(ROLLABLE)) {
    const start = match.index ?? 0;
    const found = match[0];
    let segment: RollSegment | null = null;
    if (match[1] ?? match[2]) {
      segment = { kind: 'attack', text: found, bonus: bonusOf(found) };
    } else {
      const expression = found.replace(/\s+/g, '').replace(MINUS, '-');
      if (parseDice(expression).ok) segment = { kind: 'damage', text: found, expression };
    }
    if (!segment) continue;
    if (start > last) segments.push({ kind: 'text', text: text.slice(last, start) });
    segments.push(segment);
    last = start + found.length;
  }
  if (last < text.length) segments.push({ kind: 'text', text: text.slice(last) });
  return segments;
}

/**
 * What a roll from a stat block is called in the toast and the roll log: the creature, then what
 * was rolled ("Goblin Warrior: Scimitar attack"). Cut to the length the roll log accepts.
 */
export function statBlockRollLabel(creature: string | undefined, what: string): string {
  const label = creature?.trim() ? `${creature.trim()}: ${what}` : what;
  return label.length > MAX_ROLL_LABEL ? `${label.slice(0, MAX_ROLL_LABEL - 1)}…` : label;
}

/** The dice expression that rolls an attack with this bonus. */
export const attackExpression = (bonus: number): string =>
  bonus === 0 ? '1d20' : `1d20${bonus > 0 ? '+' : '-'}${Math.abs(bonus)}`;

// ---- In words (exports, history, search results) ----------------------------------------------

const withNote = (value: string | number, note: string) =>
  note ? `${value} (${note})` : `${value}`;

/** The standing lines of a stat block, as label and text, in the order a stat block reads. */
export function statBlockSections(block: StatBlock): { label: string; text: string }[] {
  const out: { label: string; text: string }[] = [];
  const add = (label: string, text: string) => {
    if (text) out.push({ label, text });
  };
  add('Type', `${block.size} ${block.kind}${block.alignment ? `, ${block.alignment}` : ''}`);
  add('Armor Class', withNote(block.ac, block.acNote));
  const init = initiativeBonus(block);
  add('Initiative', `${signed(init)} (${10 + init})`);
  add('Hit Points', block.hpFormula ? `${block.hp} (${block.hpFormula})` : `${block.hp}`);
  add('Speed', block.speed);
  add(
    'Abilities',
    ABILITY_KEYS.map((key) => {
      const mod = statBlockModifier(block, key);
      return `${ABILITY_LABELS[key]} ${block.abilities[key]} (${signed(mod)}, save ${signed(saveBonus(block, key))})`;
    }).join('; '),
  );
  add(
    'Skills',
    block.skills
      .map((item) => `${SKILL_LABELS[item.skill]} ${signed(skillBonus(block, item.skill))}`)
      .join(', '),
  );
  add('Vulnerabilities', block.damageVulnerabilities);
  add('Resistances', block.damageResistances);
  add('Immunities', [block.damageImmunities, block.conditionImmunities].filter(Boolean).join('; '));
  add('Gear', block.gear);
  add(
    'Senses',
    [block.senses, `Passive Perception ${passivePerception(block)}`].filter(Boolean).join('; '),
  );
  add('Languages', block.languages || 'None');
  add(
    'Challenge',
    `${block.cr} (XP ${statBlockXp(block)}; PB ${signed(statBlockProficiency(block))})`,
  );
  return out;
}

const featureLines = (items: readonly StatBlockFeature[]) =>
  items.map((item) => (item.text ? `${item.name}. ${item.text}` : item.name)).join('\n');

/** The lists of traits and actions, as label and text (one paragraph per feature). */
export function statBlockFeatureSections(block: StatBlock): { label: string; text: string }[] {
  const lists: [string, string][] = [
    ['Traits', featureLines(block.traits)],
    ['Actions', featureLines(block.actions)],
    ['Bonus Actions', featureLines(block.bonusActions)],
    ['Reactions', featureLines(block.reactions)],
    [
      'Legendary Actions',
      [block.legendaryIntro, featureLines(block.legendaryActions)].filter(Boolean).join('\n'),
    ],
  ];
  return lists.flatMap(([label, text]) => (text ? [{ label, text }] : []));
}

/** One line: what a stat block comes to when it has to fit in a list or a search result. */
export function statBlockSummary(block: StatBlock): string {
  return [
    `${block.size} ${block.kind}`,
    `AC ${block.ac}`,
    `HP ${block.hp}${block.hpFormula ? ` (${block.hpFormula})` : ''}`,
    `CR ${block.cr}`,
  ].join(', ');
}

/** The whole stat block as plain text lines, for Markdown and PDF exports. */
export function statBlockText(block: StatBlock): string {
  return [...statBlockSections(block), ...statBlockFeatureSections(block)]
    .map((section) =>
      ['Traits', 'Actions', 'Bonus Actions', 'Reactions', 'Legendary Actions'].includes(
        section.label,
      )
        ? `${section.label}\n${section.text}`
        : `${section.label}: ${section.text}`,
    )
    .join('\n');
}

/** The stat block as a Markdown list and sections, for the Markdown export. */
export function statBlockMarkdown(block: StatBlock): string {
  const lines = statBlockSections(block).map((s) => `- **${s.label}:** ${s.text}`);
  for (const section of statBlockFeatureSections(block)) {
    lines.push('', `**${section.label}**`, '');
    lines.push(...section.text.split('\n').map((line) => `- ${line}`));
  }
  if (block.source) lines.push('', `*${block.source}*`);
  return lines.join('\n');
}

/**
 * Reads a stored value as a stat block, or null when it is not one (an older value, or a hand-made
 * import). Never throws.
 */
export function readStatBlock(value: unknown): StatBlock | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const parsed = statBlockSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
