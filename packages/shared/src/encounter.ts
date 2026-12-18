import { z } from 'zod';
import { idSchema } from './schemas/common';
import type { Combatant } from './schemas/gm-screen';
import type { Rand } from './dice';
import { PF2E_DIFFICULTIES } from './pf2e-encounter';

/*
 * The encounter builder of the "D&D 5th edition (2024 rules)" system pack: the value of an
 * Encounter entry's encounter field, the XP budget a party has, and how the creatures chosen
 * measure against it.
 */

export const ENCOUNTER_DIFFICULTIES = ['low', 'moderate', 'high'] as const;
export type EncounterDifficulty = (typeof ENCOUNTER_DIFFICULTIES)[number];
export const ENCOUNTER_DIFFICULTY_LABELS: Record<EncounterDifficulty, string> = {
  low: 'Low',
  moderate: 'Moderate',
  high: 'High',
};

/**
 * XP Budget per Character: for each character level 1 to 20, the XP a character brings to an
 * encounter of Low, Moderate and High difficulty.
 * Source: System Reference Document 5.2.1 (Wizards of the Coast, CC BY 4.0), "Gameplay Toolbox",
 * "Combat Encounter Difficulty", Step 2: Determine Your XP Budget (the "XP Budget per Character"
 * table, page 202 of SRD_CC_v5.2.1.pdf); the same table is in the 2024 Dungeon Master's Guide.
 * The three worked examples printed under it are in encounter.test.ts.
 */
export const XP_BUDGET_PER_CHARACTER: Record<number, Record<EncounterDifficulty, number>> = {
  1: { low: 50, moderate: 75, high: 100 },
  2: { low: 100, moderate: 150, high: 200 },
  3: { low: 150, moderate: 225, high: 400 },
  4: { low: 250, moderate: 375, high: 500 },
  5: { low: 500, moderate: 750, high: 1100 },
  6: { low: 600, moderate: 1000, high: 1400 },
  7: { low: 750, moderate: 1300, high: 1700 },
  8: { low: 1000, moderate: 1700, high: 2100 },
  9: { low: 1300, moderate: 2000, high: 2600 },
  10: { low: 1600, moderate: 2300, high: 3100 },
  11: { low: 1900, moderate: 2900, high: 4100 },
  12: { low: 2200, moderate: 3700, high: 4700 },
  13: { low: 2600, moderate: 4200, high: 5400 },
  14: { low: 2900, moderate: 4900, high: 6200 },
  15: { low: 3300, moderate: 5400, high: 7800 },
  16: { low: 3800, moderate: 6100, high: 9800 },
  17: { low: 4500, moderate: 7200, high: 11700 },
  18: { low: 5000, moderate: 8700, high: 14200 },
  19: { low: 5500, moderate: 10700, high: 17200 },
  20: { low: 6400, moderate: 13200, high: 22000 },
};

export const MIN_PARTY_LEVEL = 1;
export const MAX_PARTY_LEVEL = 20;
export const MAX_PARTY_SIZE = 20;
export const MAX_ENCOUNTER_CREATURES = 40;
export const MAX_CREATURE_COUNT = 99;

export const encounterCreatureSchema = z
  .object({
    /** A Creature entry with a stat block. */
    entityId: idSchema,
    count: z.number().int().min(1).max(MAX_CREATURE_COUNT),
  })
  .strict();
export type EncounterCreature = z.infer<typeof encounterCreatureSchema>;

export const encounterPartyMemberSchema = z
  .object({
    /** A Character entry this member is read from; the level below is what counts. */
    entityId: idSchema.optional(),
    name: z.string().trim().max(80).default(''),
    level: z.number().int().min(MIN_PARTY_LEVEL).max(MAX_PARTY_LEVEL),
  })
  .strict();
export type EncounterPartyMember = z.infer<typeof encounterPartyMemberSchema>;

/** What an Encounter entry keeps: the creatures, how many of each, and the party they face. */
export const encounterSchema = z
  .object({
    creatures: z.array(encounterCreatureSchema).max(MAX_ENCOUNTER_CREATURES).default([]),
    party: z.array(encounterPartyMemberSchema).max(MAX_PARTY_SIZE).default([]),
    /** The difficulty the GM is aiming for; the builder shows how close the creatures come. */
    target: z.enum(ENCOUNTER_DIFFICULTIES).default('moderate'),
    /** The same for a Pathfinder 2e world, kept apart so switching systems loses neither. */
    pf2eTarget: z.enum(PF2E_DIFFICULTIES).optional(),
  })
  .strict();
export type EncounterValue = z.infer<typeof encounterSchema>;

export const emptyEncounter = (): EncounterValue => encounterSchema.parse({});

/** Reads a stored value as an encounter, or null when it is not one. */
export function readEncounter(value: unknown): EncounterValue | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const parsed = encounterSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** What each difficulty comes to for a party: the per-character amounts added up. */
export function xpBudget(levels: readonly number[]): Record<EncounterDifficulty, number> {
  const budget: Record<EncounterDifficulty, number> = { low: 0, moderate: 0, high: 0 };
  for (const level of levels) {
    const row =
      XP_BUDGET_PER_CHARACTER[Math.min(MAX_PARTY_LEVEL, Math.max(MIN_PARTY_LEVEL, level))];
    if (!row) continue;
    for (const difficulty of ENCOUNTER_DIFFICULTIES) budget[difficulty] += row[difficulty];
  }
  return budget;
}

/** A creature's worth: its XP and how many there are. */
export interface XpEntry {
  xp: number;
  count: number;
}

export const totalXp = (entries: readonly XpEntry[]): number =>
  entries.reduce((sum, entry) => sum + entry.xp * entry.count, 0);

/** Where the creatures' XP falls against the budget. */
export interface DifficultyReading {
  budget: Record<EncounterDifficulty, number>;
  total: number;
  /**
   * The lowest difficulty whose budget holds the total (the budget is what you may spend: 200 XP is
   * Low for a budget of 200, 201 is Moderate). "none" when there is no party or no creature yet,
   * and "over" when the total goes past the High budget.
   */
  band: EncounterDifficulty | 'none' | 'over';
  /** XP still to spend before the encounter passes the target's budget (negative when over it). */
  remaining: number;
}

export function readDifficulty(
  levels: readonly number[],
  entries: readonly XpEntry[],
  target: EncounterDifficulty,
): DifficultyReading {
  const budget = xpBudget(levels);
  const total = totalXp(entries);
  let band: DifficultyReading['band'] = 'none';
  if (levels.length > 0 && total > 0) {
    if (total > budget.high) band = 'over';
    else if (total > budget.moderate) band = 'high';
    else if (total > budget.low) band = 'moderate';
    else band = 'low';
  }
  return { budget, total, band, remaining: budget[target] - total };
}

export const BAND_LABELS: Record<DifficultyReading['band'], string> = {
  none: 'Nothing to measure yet',
  low: 'Low',
  moderate: 'Moderate',
  high: 'High',
  over: 'Beyond high',
};

// ---- Running the encounter --------------------------------------------------------------------

/** What the run view needs to know of a creature to put it in the turn order. */
export interface RunCreature {
  entityId: string;
  name: string;
  hp: number;
  /** Dexterity modifier or the stat block's initiative bonus. */
  initiativeBonus: number;
}

const newId = (prefix: string, index: number) => `${prefix}${index}`;

/**
 * The turn order of a fresh run: one combatant for each creature (rolling d20 plus its initiative
 * bonus, with HP at its average) and one for each player character (initiative left for the GM to
 * type in). Two of the same creature are named "Goblin Warrior 1" and "Goblin Warrior 2".
 */
export function buildCombatants(
  creatures: readonly (RunCreature & { count: number })[],
  party: readonly { name: string }[],
  rand: Rand,
): Combatant[] {
  const combatants: Combatant[] = [];
  creatures.forEach((creature, creatureIndex) => {
    for (let n = 1; n <= creature.count; n++) {
      combatants.push({
        id: newId(`c${creatureIndex}-`, n),
        name: creature.count > 1 ? `${creature.name} ${n}` : creature.name,
        initiative: rand(20) + 1 + creature.initiativeBonus,
        hp: creature.hp,
        maxHp: creature.hp,
        conditions: [],
        entityId: creature.entityId,
      });
    }
  });
  party.forEach((member, index) => {
    combatants.push({
      id: newId('p', index + 1),
      name: member.name.trim() || `Player ${index + 1}`,
      initiative: null,
      hp: null,
      maxHp: null,
      conditions: [],
      entityId: null,
    });
  });
  return combatants;
}

/** A party member's level from a Character entry's field value (a number, or text like "Level 5"). */
export function levelFromFieldValue(value: unknown): number | null {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number.parseInt(/\d+/.exec(value)?.[0] ?? '', 10)
        : Number.NaN;
  return Number.isInteger(n) && n >= MIN_PARTY_LEVEL && n <= MAX_PARTY_LEVEL ? n : null;
}
