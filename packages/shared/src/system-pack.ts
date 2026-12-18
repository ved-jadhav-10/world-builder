import { z } from 'zod';

/*
 * System packs: optional, per-world game-system extras. The core of the app stays system-neutral;
 * a pack only adds fields, an entry type and some tools when the owner or a co-GM switches it on,
 * and switching it off only hides the tools (it never removes or renames anything).
 *
 * There are two packs. "D&D 5th edition (2024 rules)": stat blocks (stat-block.ts), the encounter
 * builder (encounter.ts) and an opt-in compendium of SRD 5.2.1 creatures (srd-monsters.ts).
 * "Pathfinder 2e (remaster, ORC)": stat blocks (pf2e-stat-block.ts) and the encounter budget
 * (pf2e-encounter.ts), mechanics only, with no creatures. Both keep their stat blocks in the same
 * field type, told apart by a marker inside the value (stat-block-any.ts).
 */

export const GAME_SYSTEMS = ['none', 'dnd5e_2024', 'pf2e_remaster'] as const;
export type GameSystem = (typeof GAME_SYSTEMS)[number];

export const GAME_SYSTEM_LABELS: Record<GameSystem, string> = {
  none: 'None',
  dnd5e_2024: 'D&D 5th edition (2024 rules)',
  pf2e_remaster: 'Pathfinder 2e (remaster, ORC)',
};

/** The keys the pack gives the things it adds. */
export const STAT_BLOCK_FIELD_KEY = 'stat_block';
export const ENCOUNTER_FIELD_KEY = 'encounter';
export const CREATURE_TYPE_KEY = 'creature';
export const ENCOUNTER_TYPE_KEY = 'encounter';

/**
 * The pack's switches are kept as variables of the world whose names begin with two underscores
 * (the world has no settings column to hold them). They are never listed with the GM's own
 * variables and cannot be made by hand.
 */
export const PACK_VARIABLE_PREFIX = '__';
export const GAME_SYSTEM_VARIABLE = '__game_system';
export const USES_SRD_VARIABLE = '__uses_srd';
export const isPackVariableName = (name: string): boolean => name.startsWith(PACK_VARIABLE_PREFIX);

export const systemPackSetSchema = z.object({
  system: z.enum(GAME_SYSTEMS),
  /** Also give the Character type a stat block field (for player characters and important NPCs). */
  statBlockOnCharacter: z.boolean().default(false),
});
export type SystemPackSetInput = z.input<typeof systemPackSetSchema>;

/** What the GM's pages need to know about the pack. */
export interface SystemPackState {
  system: GameSystem;
  /** Whether SRD material has been added to this world (the Legal page of a book then names it). */
  usesSrd: boolean;
  creatureTypeId: string | null;
  encounterTypeId: string | null;
  /** Whether the Character type has a stat block field already. */
  characterHasStatBlock: boolean;
}

/** A creature a stat block can be built into an encounter from. */
export interface RosterCreature {
  id: string;
  name: string;
  /** Which game system the creature's stat block is for. */
  system: 'dnd5e' | 'pf2e';
  /** Challenge Rating (D&D 5e); empty for a Pathfinder 2e creature. */
  cr: string;
  /** XP of the creature (D&D 5e); 0 for a Pathfinder 2e creature, whose XP depends on the party level. */
  xp: number;
  /** A Pathfinder 2e creature's level; null for a D&D 5e one. */
  level: number | null;
  ac: number;
  hp: number;
  hpFormula: string;
  /** Initiative bonus: the stat block's own, or its Dexterity modifier (Perception in Pathfinder 2e). */
  initiativeBonus: number;
}

/** A character a party can be read from; `level` is null when the entry has no level to read. */
export interface RosterCharacter {
  id: string;
  name: string;
  level: number | null;
}

export interface SystemPackRoster {
  creatures: RosterCreature[];
  characters: RosterCharacter[];
  /** The Character field the levels were read from, or null when the type has none. */
  levelFieldLabel: string | null;
}

export const MAX_SRD_ADD = 100;

export const srdAddSchema = z.object({
  keys: z
    .array(z.string().trim().min(1).max(80))
    .min(1, 'Pick at least one monster')
    .max(MAX_SRD_ADD),
  /** What to do with a monster that is already in the world: leave it, or add another copy. */
  duplicate: z.enum(['skip', 'copy']).default('skip'),
});
export type SrdAddInput = z.input<typeof srdAddSchema>;

export interface SrdListItem {
  key: string;
  name: string;
  size: string;
  kind: string;
  cr: string;
  /** The entry of that name already in the world, if any. */
  existingId: string | null;
}

export interface SrdList {
  monsters: SrdListItem[];
  /** The statement the SRD asks every work that uses it to carry. */
  attribution: string;
  licence: string;
}

export interface SrdAddResult {
  added: { key: string; name: string; entityId: string }[];
  skipped: { key: string; name: string }[];
}
