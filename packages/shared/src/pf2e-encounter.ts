/*
 * The encounter budget of the "Pathfinder 2e (remaster, ORC)" system pack: how much XP of
 * creatures a fight for a party may hold at each threat, and what one creature is worth by how
 * its level compares with the party's. Only the numbers of the published tables are here (Game
 * Mastery, "Building Encounters"); there are no words from the rulebooks. They are mechanics
 * published under the ORC License; the pack's notice is in book-legal.ts.
 */

export const PF2E_DIFFICULTIES = ['trivial', 'low', 'moderate', 'severe', 'extreme'] as const;
export type Pf2eDifficulty = (typeof PF2E_DIFFICULTIES)[number];
export const PF2E_DIFFICULTY_LABELS: Record<Pf2eDifficulty, string> = {
  trivial: 'Trivial',
  low: 'Low',
  moderate: 'Moderate',
  severe: 'Severe',
  extreme: 'Extreme',
};

/** The party size the budgets are written for. */
export const PF2E_BASE_PARTY_SIZE = 4;

/** XP budget of each threat for a party of four characters. */
export const PF2E_BUDGET_FOR_FOUR: Record<Pf2eDifficulty, number> = {
  trivial: 40,
  low: 60,
  moderate: 80,
  severe: 120,
  extreme: 160,
};

/** What each character more (or fewer) than four adds to (or takes from) the budget. */
export const PF2E_CHARACTER_ADJUSTMENT: Record<Pf2eDifficulty, number> = {
  trivial: 10,
  low: 20,
  moderate: 20,
  severe: 30,
  extreme: 40,
};

export const PF2E_MIN_LEVEL_DIFFERENCE = -4;
export const PF2E_MAX_LEVEL_DIFFERENCE = 4;

/** XP of one creature by its level minus the party's level, from -4 to +4. */
export const PF2E_CREATURE_XP: Record<number, number> = {
  [-4]: 10,
  [-3]: 15,
  [-2]: 20,
  [-1]: 30,
  0: 40,
  1: 60,
  2: 80,
  3: 120,
  4: 160,
};

/** The XP budget of every threat for a party of this many characters (never below zero). */
export function pf2eBudget(partySize: number): Record<Pf2eDifficulty, number> {
  const extra = partySize - PF2E_BASE_PARTY_SIZE;
  const budget = {} as Record<Pf2eDifficulty, number>;
  for (const difficulty of PF2E_DIFFICULTIES) {
    budget[difficulty] = Math.max(
      0,
      PF2E_BUDGET_FOR_FOUR[difficulty] + extra * PF2E_CHARACTER_ADJUSTMENT[difficulty],
    );
  }
  return budget;
}

/**
 * The party's level when the characters are not all the same: the average, rounded to the nearest
 * level. Null with no characters.
 */
export function pf2ePartyLevel(levels: readonly number[]): number | null {
  if (levels.length === 0) return null;
  const mean = levels.reduce((sum, level) => sum + level, 0) / levels.length;
  return Math.min(20, Math.max(1, Math.round(mean)));
}

/** A creature's XP against a party level, or null when its level is too far from the party's to count. */
export function pf2eCreatureXp(creatureLevel: number, partyLevel: number): number | null {
  const difference = creatureLevel - partyLevel;
  if (difference < PF2E_MIN_LEVEL_DIFFERENCE || difference > PF2E_MAX_LEVEL_DIFFERENCE) return null;
  return PF2E_CREATURE_XP[difference] ?? null;
}

/** What the builder shows for a creature outside the table. */
export const pf2eOutOfRangeWarning = (creatureLevel: number, partyLevel: number): string =>
  `Level ${creatureLevel} is ${Math.abs(creatureLevel - partyLevel)} ${
    Math.abs(creatureLevel - partyLevel) === 1 ? 'level' : 'levels'
  } ${creatureLevel > partyLevel ? 'above' : 'below'} the party (level ${partyLevel}). The table only covers 4 levels below to 4 above, so it is left out of the total.`;

export interface Pf2eCreatureEntry {
  /** A creature's own level. */
  level: number;
  count: number;
}

export interface Pf2eDifficultyReading {
  budget: Record<Pf2eDifficulty, number>;
  partyLevel: number | null;
  partySize: number;
  /** XP of the creatures that are within four levels of the party. */
  total: number;
  /** How many creatures (counting each of a group) were left out for being outside that range. */
  outOfRange: number;
  /** The lowest threat whose budget holds the total ("none" with no party or nothing to count, "over" past Extreme). */
  band: Pf2eDifficulty | 'none' | 'over';
  /** XP still to spend before the encounter passes the target's budget (negative when over it). */
  remaining: number;
}

export function pf2eReadDifficulty(
  levels: readonly number[],
  creatures: readonly Pf2eCreatureEntry[],
  target: Pf2eDifficulty,
): Pf2eDifficultyReading {
  const partyLevel = pf2ePartyLevel(levels);
  const budget = pf2eBudget(levels.length);
  let total = 0;
  let outOfRange = 0;
  if (partyLevel !== null) {
    for (const creature of creatures) {
      const xp = pf2eCreatureXp(creature.level, partyLevel);
      if (xp === null) outOfRange += creature.count;
      else total += xp * creature.count;
    }
  }
  let band: Pf2eDifficultyReading['band'] = 'none';
  if (partyLevel !== null && total > 0) {
    band = PF2E_DIFFICULTIES.find((d) => total <= budget[d]) ?? 'over';
  }
  return {
    budget,
    partyLevel,
    partySize: levels.length,
    total,
    outOfRange,
    band,
    remaining: budget[target] - total,
  };
}

export const PF2E_BAND_LABELS: Record<Pf2eDifficultyReading['band'], string> = {
  none: 'Nothing to measure yet',
  trivial: 'Trivial',
  low: 'Low',
  moderate: 'Moderate',
  severe: 'Severe',
  extreme: 'Extreme',
  over: 'Beyond extreme',
};

/**
 * Conditions a run view offers, with the ones that carry a number marked. Names only: the rules
 * text of each condition is not here.
 */
export const PF2E_CONDITIONS: { name: string; valued: boolean }[] = [
  { name: 'Blinded', valued: false },
  { name: 'Clumsy', valued: true },
  { name: 'Confused', valued: false },
  { name: 'Dazzled', valued: false },
  { name: 'Deafened', valued: false },
  { name: 'Doomed', valued: true },
  { name: 'Drained', valued: true },
  { name: 'Dying', valued: true },
  { name: 'Enfeebled', valued: true },
  { name: 'Fascinated', valued: false },
  { name: 'Fatigued', valued: false },
  { name: 'Fleeing', valued: false },
  { name: 'Frightened', valued: true },
  { name: 'Grabbed', valued: false },
  { name: 'Hidden', valued: false },
  { name: 'Immobilized', valued: false },
  { name: 'Off-guard', valued: false },
  { name: 'Paralyzed', valued: false },
  { name: 'Persistent damage', valued: false },
  { name: 'Petrified', valued: false },
  { name: 'Prone', valued: false },
  { name: 'Quickened', valued: false },
  { name: 'Restrained', valued: false },
  { name: 'Sickened', valued: true },
  { name: 'Slowed', valued: true },
  { name: 'Stunned', valued: true },
  { name: 'Stupefied', valued: true },
  { name: 'Unconscious', valued: false },
  { name: 'Wounded', valued: true },
];

const MAX_CONDITION_VALUE = 9;

/** "Frightened 2" as its name and number; a condition with no number has a null value. */
export function splitCondition(text: string): { name: string; value: number | null } {
  const match = /^(.*\S)\s+(\d{1,2})$/.exec(text.trim());
  if (!match) return { name: text.trim(), value: null };
  return { name: match[1]!, value: Number(match[2]) };
}

/** Whether a condition on the list carries a number. */
export const isValuedCondition = (name: string): boolean =>
  PF2E_CONDITIONS.some((c) => c.valued && c.name.toLowerCase() === name.toLowerCase());

/**
 * Steps a valued condition up or down by one ("Frightened 1" to "Frightened 2"). Going below 1
 * removes it (null). A condition with no number cannot be stepped and comes back as it was.
 */
export function stepCondition(text: string, delta: 1 | -1): string | null {
  const { name, value } = splitCondition(text);
  if (value === null) return text;
  const next = value + delta;
  if (next < 1) return null;
  return `${name} ${Math.min(MAX_CONDITION_VALUE, next)}`;
}

/** What is stored when a condition from the list is added: a valued one starts at 1. */
export const newCondition = (name: string): string =>
  isValuedCondition(name) ? `${name} 1` : name;
