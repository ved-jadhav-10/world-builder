import {
  encounterSchema,
  type Pf2eAbility,
  type Pf2eSpellcasting,
  type Pf2eStrike,
  type AbilityKey,
  type EncounterPartyMember,
  type EncounterValue,
  type InitiativeState,
  type RosterCreature,
  type SkillKey,
  type StatBlock,
  type StatBlockFeature,
  combatantSchema,
} from '@atlas/shared';
import { z } from 'zod';

/*
 * Pure helpers for the stat block editor and the encounter builder (system packs), kept apart
 * from the components so they can be tested.
 */

export type FeatureList = 'traits' | 'actions' | 'bonusActions' | 'reactions' | 'legendaryActions';

export const FEATURE_LISTS: { key: FeatureList; label: string; add: string }[] = [
  { key: 'traits', label: 'Traits', add: 'Add a trait' },
  { key: 'actions', label: 'Actions', add: 'Add an action' },
  { key: 'bonusActions', label: 'Bonus actions', add: 'Add a bonus action' },
  { key: 'reactions', label: 'Reactions', add: 'Add a reaction' },
  { key: 'legendaryActions', label: 'Legendary actions', add: 'Add a legendary action' },
];

/** Proficient in a saving throw or not. Switching on uses the worked-out bonus. */
export function toggleSave(block: StatBlock, ability: AbilityKey): StatBlock {
  const has = block.saves.some((save) => save.ability === ability);
  return {
    ...block,
    saves: has
      ? block.saves.filter((save) => save.ability !== ability)
      : [...block.saves, { ability, bonus: null }],
  };
}

/** Each press of a skill goes to the next level: not proficient, proficient, expertise, not proficient. */
export function cycleSkill(block: StatBlock, skill: SkillKey): StatBlock {
  const entry = block.skills.find((item) => item.skill === skill);
  if (!entry)
    return { ...block, skills: [...block.skills, { skill, expertise: false, bonus: null }] };
  if (!entry.expertise) {
    return {
      ...block,
      skills: block.skills.map((item) =>
        item.skill === skill ? { ...item, expertise: true } : item,
      ),
    };
  }
  return { ...block, skills: block.skills.filter((item) => item.skill !== skill) };
}

export const emptyFeature = (): StatBlockFeature => ({ name: '', text: '' });

/** Replaces one entry of a list (or removes it when `next` is null). */
export function changeFeature(
  block: StatBlock,
  list: FeatureList,
  index: number,
  next: StatBlockFeature | null,
): StatBlock {
  const items = block[list];
  return {
    ...block,
    [list]:
      next === null
        ? items.filter((_, i) => i !== index)
        : items.map((item, i) => (i === index ? next : item)),
  };
}

/** Whole numbers from a text box; empty or not a number gives null. */
export function toInteger(text: string): number | null {
  const trimmed = text.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) return null;
  return Number.parseInt(trimmed, 10);
}

// ---- Pathfinder 2e stat blocks ------------------------------------------------------------------

/** The traits typed as "Humanoid, Goblin" as a list: trimmed, no empties, no repeats (any case), at most 20. */
export function parseTraits(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(',')) {
    const trait = part.trim().slice(0, 40);
    if (!trait || seen.has(trait.toLowerCase())) continue;
    seen.add(trait.toLowerCase());
    out.push(trait);
  }
  return out.slice(0, 20);
}

/** Replaces one entry of a list (or removes it when `next` is null); a bad index changes nothing. */
export function changeAt<T>(items: readonly T[], index: number, next: T | null): T[] {
  if (index < 0 || index >= items.length) return [...items];
  return next === null
    ? items.filter((_, i) => i !== index)
    : items.map((item, i) => (i === index ? next : item));
}

export const emptyPf2eStrike = (): Pf2eStrike => ({
  name: '',
  kind: 'melee',
  bonus: 0,
  traits: '',
  damage: [{ dice: '1d6', type: '' }],
  effects: '',
});
export const emptyPf2eAbility = (): Pf2eAbility => ({
  name: '',
  cost: 'none',
  traits: '',
  text: '',
});
export const emptyPf2eSpellcasting = (): Pf2eSpellcasting => ({
  name: '',
  dc: null,
  attack: null,
  text: '',
});

// ---- Encounters --------------------------------------------------------------------------------

const MAX_COUNT = 99;

/** Sets how many of a creature are in the encounter (adds it, or removes it when the count is 0). */
export function setCreatureCount(
  value: EncounterValue,
  entityId: string,
  count: number,
): EncounterValue {
  const wanted = Math.min(MAX_COUNT, Math.max(0, Math.trunc(count)));
  const has = value.creatures.some((item) => item.entityId === entityId);
  if (wanted === 0) {
    return { ...value, creatures: value.creatures.filter((item) => item.entityId !== entityId) };
  }
  if (!has) return { ...value, creatures: [...value.creatures, { entityId, count: wanted }] };
  return {
    ...value,
    creatures: value.creatures.map((item) =>
      item.entityId === entityId ? { ...item, count: wanted } : item,
    ),
  };
}

/** The creatures of an encounter that the roster knows, with their numbers; the rest are returned as missing. */
export function resolveCreatures(
  value: EncounterValue,
  roster: readonly RosterCreature[],
): { found: (RosterCreature & { count: number })[]; missing: number } {
  const byId = new Map(roster.map((creature) => [creature.id, creature]));
  const found: (RosterCreature & { count: number })[] = [];
  let missing = 0;
  for (const item of value.creatures) {
    const creature = byId.get(item.entityId);
    if (creature) found.push({ ...creature, count: item.count });
    else missing += 1;
  }
  return { found, missing };
}

export const partyLevels = (party: readonly EncounterPartyMember[]): number[] =>
  party.map((member) => member.level);

/** Reads an encounter field's value, with defaults, for a form (anything unreadable gives an empty one). */
export function readEncounterValue(value: unknown): EncounterValue {
  const parsed = encounterSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : encounterSchema.parse({});
}

// ---- A run of an encounter (kept in this browser) ----------------------------------------------

export const runStorageKey = (worldId: string, entityId: string) =>
  `atlas.encounter-run.${worldId}.${entityId}`;

const runSchema = z.object({
  combatants: z.array(combatantSchema).max(40),
  round: z.number().int().min(1).max(999),
  turn: z.number().int().min(0).max(40),
});

/** The saved state of a run, or null when there is none or it is unreadable. */
export function parseRunState(raw: string | null): InitiativeState | null {
  if (!raw) return null;
  try {
    const parsed = runSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    const { combatants, round, turn } = parsed.data;
    return {
      combatants,
      round,
      turn: combatants.length === 0 ? 0 : Math.min(turn, combatants.length - 1),
    };
  } catch {
    return null;
  }
}

/** Appends the run's combatants to a GM screen's initiative list, up to the most it holds. */
export function mergeCombatants(
  existing: InitiativeState,
  added: InitiativeState['combatants'],
  max: number,
): { state: InitiativeState; dropped: number } {
  const room = Math.max(0, max - existing.combatants.length);
  const taken = added.slice(0, room);
  const used = new Set(existing.combatants.map((c) => c.id));
  const renamed = taken.map((c) => {
    let id = c.id;
    for (let n = 2; used.has(id); n++) id = `${c.id}-${n}`;
    used.add(id);
    return { ...c, id };
  });
  return {
    state: { ...existing, combatants: [...existing.combatants, ...renamed] },
    dropped: added.length - taken.length,
  };
}
