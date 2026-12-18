import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  CREATURE_TYPE_KEY,
  ENCOUNTER_FIELD_KEY,
  ENCOUNTER_TYPE_KEY,
  findSrdMonster,
  GAME_SYSTEM_VARIABLE,
  GAME_SYSTEMS,
  initiativeBonus,
  levelFromFieldValue,
  readAnyStatBlock,
  SRD_52_STATEMENT,
  SRD_MONSTERS,
  srdEntryBody,
  srdSummary,
  STAT_BLOCK_FIELD_KEY,
  pf2eInitiativeBonus,
  statBlockXp,
  USES_SRD_VARIABLE,
  type FieldDefinition,
  type GameSystem,
  type RosterCharacter,
  type RosterCreature,
  type SrdAddInput,
  type SrdAddResult,
  type SrdList,
  type SystemPackRoster,
  type SystemPackSetInput,
  type SystemPackState,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { entities, entityTypes, worldVariables } from '../../db/schema';
import { badRequest } from '../../errors';
import { createEntity } from '../entities/service';
import { createEntityType, updateEntityType } from '../entity-types/service';

/*
 * System packs, server side: "D&D 5th edition (2024 rules)" and "Pathfinder 2e (remaster, ORC)". The world has
 * no settings column, so the choice is two variables of the world with reserved names (see
 * system-pack.ts in shared): `__game_system` and `__uses_srd`. They are never listed with the
 * GM's variables. Switching a pack on only adds (a stat block field, an Encounter type); switching
 * it off only changes the variable, so nothing is ever removed or renamed.
 */

type TypeRow = typeof entityTypes.$inferSelect;

async function readVariables(db: DbOrTx, worldId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ name: worldVariables.name, value: worldVariables.value })
    .from(worldVariables)
    .where(
      and(
        eq(worldVariables.worldId, worldId),
        inArray(worldVariables.name, [GAME_SYSTEM_VARIABLE, USES_SRD_VARIABLE]),
      ),
    );
  return new Map(rows.map((row) => [row.name, row.value]));
}

async function writeVariable(
  db: DbOrTx,
  worldId: string,
  name: string,
  kind: 'text' | 'yes_no',
  value: string,
) {
  const [existing] = await db
    .select({ id: worldVariables.id })
    .from(worldVariables)
    .where(and(eq(worldVariables.worldId, worldId), eq(worldVariables.name, name)));
  if (existing) {
    await db.update(worldVariables).set({ value }).where(eq(worldVariables.id, existing.id));
  } else {
    await db.insert(worldVariables).values({
      worldId,
      name,
      kind,
      value,
      note: 'Kept by the app for the game system. Not shown with your variables.',
    });
  }
}

/** Whether SRD material was added to the world (a book then carries the SRD attribution). */
export async function worldUsesSrd(db: DbOrTx, worldId: string): Promise<boolean> {
  return (await readVariables(db, worldId)).get(USES_SRD_VARIABLE) === 'true';
}

/** What a book's Legal page needs to know about the world's game system and SRD material. */
export async function worldLicenceFacts(
  db: DbOrTx,
  worldId: string,
): Promise<{ usesSrd: boolean; system: GameSystem }> {
  const vars = await readVariables(db, worldId);
  const stored = vars.get(GAME_SYSTEM_VARIABLE);
  return {
    usesSrd: vars.get(USES_SRD_VARIABLE) === 'true',
    system: GAME_SYSTEMS.find((key) => key === stored) ?? 'none',
  };
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const findType = (types: TypeRow[], key: string, names: string[]) =>
  types.find((type) => type.key === key) ??
  types.find((type) => names.some((name) => sameName(type.name, name)));

const loadTypes = (db: DbOrTx, worldId: string) =>
  db.select().from(entityTypes).where(eq(entityTypes.worldId, worldId));

const hasField = (fields: readonly FieldDefinition[], type: FieldDefinition['type']) =>
  fields.some((field) => field.type === type);

export async function getPackState(db: DbOrTx, worldId: string): Promise<SystemPackState> {
  const [vars, types] = await Promise.all([readVariables(db, worldId), loadTypes(db, worldId)]);
  const stored = vars.get(GAME_SYSTEM_VARIABLE);
  const system: GameSystem = GAME_SYSTEMS.find((key) => key === stored) ?? 'none';
  const creature = findType(types, CREATURE_TYPE_KEY, ['creature', 'creatures']);
  const encounter = findType(types, ENCOUNTER_TYPE_KEY, ['encounter', 'encounters']);
  const character = types.find((type) => type.key === 'character');
  return {
    system,
    usesSrd: vars.get(USES_SRD_VARIABLE) === 'true',
    creatureTypeId: creature?.id ?? null,
    encounterTypeId: encounter?.id ?? null,
    characterHasStatBlock: character ? hasField(character.fieldSchema, 'statBlock') : false,
  };
}

/** The key a new field of this label can have: the preferred one, or that with a number after it. */
function freeKey(fields: readonly FieldDefinition[], preferred: string): string {
  const taken = new Set(fields.map((field) => field.key));
  if (!taken.has(preferred)) return preferred;
  for (let n = 2; ; n++) if (!taken.has(`${preferred}_${n}`)) return `${preferred}_${n}`;
}

/** Adds a field of a kind to a type unless it has one already; never touches the others. */
async function ensureField(
  db: DbOrTx,
  worldId: string,
  type: TypeRow,
  kind: 'statBlock' | 'encounter',
) {
  if (hasField(type.fieldSchema, kind)) return;
  if (type.fieldSchema.length >= 60) {
    throw badRequest(`${type.name} already has as many fields as a type can hold`);
  }
  const field: FieldDefinition =
    kind === 'statBlock'
      ? {
          key: freeKey(type.fieldSchema, STAT_BLOCK_FIELD_KEY),
          label: 'Stat block',
          type: 'statBlock',
          gmOnly: true,
        }
      : {
          key: freeKey(type.fieldSchema, ENCOUNTER_FIELD_KEY),
          label: 'Encounter',
          type: 'encounter',
          gmOnly: true,
        };
  await updateEntityType(db, worldId, type.id, { fieldSchema: [...type.fieldSchema, field] });
}

/**
 * Switches a game system on or off (or from one to another: the types and fields it needs are
 * added and nothing the other one made is touched, so every stat block is kept). On: a stat block field on the Creature type (made if the
 * world has none) and, if asked, on Character; an Encounter type with its encounter field.
 * Idempotent: calling it again changes nothing. Off: only the switch is turned off.
 */
export async function setSystemPack(
  db: DbOrTx,
  worldId: string,
  input: SystemPackSetInput,
): Promise<SystemPackState> {
  if (input.system === 'none') {
    await writeVariable(db, worldId, GAME_SYSTEM_VARIABLE, 'text', 'none');
    return getPackState(db, worldId);
  }
  const types = await loadTypes(db, worldId);
  const creature = findType(types, CREATURE_TYPE_KEY, ['creature', 'creatures']);
  if (creature) {
    await ensureField(db, worldId, creature, 'statBlock');
  } else {
    await createEntityType(db, worldId, {
      name: 'Creature',
      icon: 'paw-print',
      color: '#b91c1c',
      startLabel: 'Born',
      endLabel: 'Died',
      fieldSchema: [
        { key: STAT_BLOCK_FIELD_KEY, label: 'Stat block', type: 'statBlock', gmOnly: true },
      ],
    });
  }
  const character = types.find((type) => type.key === 'character');
  if (input.statBlockOnCharacter && character)
    await ensureField(db, worldId, character, 'statBlock');

  const encounter = findType(types, ENCOUNTER_TYPE_KEY, ['encounter', 'encounters']);
  if (encounter) {
    await ensureField(db, worldId, encounter, 'encounter');
  } else {
    await createEntityType(db, worldId, {
      name: 'Encounter',
      icon: 'swords',
      color: '#b45309',
      startLabel: 'Starts',
      endLabel: 'Ends',
      fieldSchema: [
        { key: ENCOUNTER_FIELD_KEY, label: 'Encounter', type: 'encounter', gmOnly: true },
      ],
    });
  }
  await writeVariable(db, worldId, GAME_SYSTEM_VARIABLE, 'text', input.system);
  return getPackState(db, worldId);
}

async function requirePackOn(db: DbOrTx, worldId: string): Promise<SystemPackState> {
  const state = await getPackState(db, worldId);
  if (state.system === 'none') throw badRequest('Switch on a game system for this world first');
  return state;
}

// ---- Roster: what the encounter builder picks from --------------------------------------------

const statKeyOf = (type: Pick<TypeRow, 'fieldSchema'>) =>
  type.fieldSchema.find((field) => field.type === 'statBlock')?.key ?? null;

export async function getRoster(db: DbOrTx, worldId: string): Promise<SystemPackRoster> {
  await requirePackOn(db, worldId);
  const types = await loadTypes(db, worldId);

  const creatures: RosterCreature[] = [];
  for (const type of types) {
    const key = statKeyOf(type);
    if (!key) continue;
    const rows = await db
      .select({ id: entities.id, name: entities.name, fields: entities.fields })
      .from(entities)
      .where(and(eq(entities.typeId, type.id), isNull(entities.deletedAt)))
      .orderBy(sql`lower(${entities.name})`);
    for (const row of rows) {
      const any = readAnyStatBlock(row.fields[key]);
      if (!any) continue;
      if (any.system === 'pf2e') {
        const block = any.block;
        creatures.push({
          id: row.id,
          name: row.name,
          system: 'pf2e',
          cr: '',
          xp: 0,
          level: block.level,
          ac: block.ac,
          hp: block.hp,
          hpFormula: '',
          // Perception doubles as initiative.
          initiativeBonus: pf2eInitiativeBonus(block),
        });
        continue;
      }
      const block = any.block;
      creatures.push({
        id: row.id,
        name: row.name,
        system: 'dnd5e',
        cr: block.cr,
        xp: statBlockXp(block),
        level: null,
        ac: block.ac,
        hp: block.hp,
        hpFormula: block.hpFormula,
        initiativeBonus: initiativeBonus(block),
      });
    }
  }

  const characterType = types.find((type) => type.key === 'character');
  const levelField = characterType?.fieldSchema.find(
    (field) =>
      (field.key === 'level' || sameName(field.label, 'level')) &&
      (field.type === 'number' || field.type === 'text'),
  );
  const characters: RosterCharacter[] = [];
  if (characterType) {
    const rows = await db
      .select({ id: entities.id, name: entities.name, fields: entities.fields })
      .from(entities)
      .where(and(eq(entities.typeId, characterType.id), isNull(entities.deletedAt)))
      .orderBy(sql`lower(${entities.name})`);
    for (const row of rows) {
      characters.push({
        id: row.id,
        name: row.name,
        level: levelField ? levelFromFieldValue(row.fields[levelField.key]) : null,
      });
    }
  }
  return { creatures, characters, levelFieldLabel: levelField?.label ?? null };
}

// ---- The SRD compendium -----------------------------------------------------------------------

async function creatureNames(db: DbOrTx, typeId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: entities.id, name: entities.name })
    .from(entities)
    .where(and(eq(entities.typeId, typeId), isNull(entities.deletedAt)));
  return new Map(rows.map((row) => [row.name.trim().toLowerCase(), row.id]));
}

/** The SRD compendium is the D&D pack's; the Pathfinder pack ships no creatures. */
async function requireDndPack(db: DbOrTx, worldId: string): Promise<SystemPackState> {
  const state = await requirePackOn(db, worldId);
  if (state.system !== 'dnd5e_2024') {
    throw badRequest('The SRD monsters belong to the D&D 5th edition game system');
  }
  return state;
}

export async function listSrd(db: DbOrTx, worldId: string): Promise<SrdList> {
  const state = await requireDndPack(db, worldId);
  const existing = state.creatureTypeId
    ? await creatureNames(db, state.creatureTypeId)
    : new Map<string, string>();
  return {
    monsters: SRD_MONSTERS.map(({ key, name, statBlock }) => ({
      key,
      name,
      size: statBlock.size,
      kind: statBlock.kind,
      cr: statBlock.cr,
      existingId: existing.get(name.toLowerCase()) ?? null,
    })),
    attribution: SRD_52_STATEMENT,
    licence: 'Creative Commons Attribution 4.0 International',
  };
}

/**
 * Adds creatures from the SRD as GM-only Creature entries with their stat blocks, each carrying
 * the attribution sentence in its text, and marks the world as using SRD content. A creature
 * already in the world (an entry of that name) is left alone, or added again as "Name (2)".
 */
export async function addSrdMonsters(
  db: DbOrTx,
  worldId: string,
  userId: string,
  input: SrdAddInput & { duplicate: 'skip' | 'copy' },
): Promise<SrdAddResult> {
  const state = await requireDndPack(db, worldId);
  const types = await loadTypes(db, worldId);
  const type = types.find((row) => row.id === state.creatureTypeId);
  const statKey = type ? statKeyOf(type) : null;
  if (!type || !statKey) throw badRequest('This world has no Creature type with a stat block');
  const monsters = [...new Set(input.keys)].map((key) => {
    const monster = findSrdMonster(key);
    if (!monster) throw badRequest(`“${key}” is not in the SRD list`);
    return monster;
  });

  const names = await creatureNames(db, type.id);
  const result: SrdAddResult = { added: [], skipped: [] };
  for (const monster of monsters) {
    let name = monster.name;
    if (names.has(name.toLowerCase())) {
      if (input.duplicate === 'skip') {
        result.skipped.push({ key: monster.key, name: monster.name });
        continue;
      }
      let n = 2;
      do name = `${monster.name} (${n++})`;
      while (names.has(name.toLowerCase()));
    }
    const created = await createEntity(db, worldId, userId, {
      typeId: type.id,
      name,
      aliases: [],
      summary: srdSummary(monster.statBlock),
      fields: { [statKey]: monster.statBlock },
      body: srdEntryBody(),
      visibility: 'gm',
      startDay: null,
      endDay: null,
      scopeBookIds: [],
      revealNodeId: null,
      revealDay: null,
    });
    names.set(name.toLowerCase(), created.id);
    result.added.push({ key: monster.key, name, entityId: created.id });
  }
  if (result.added.length > 0)
    await writeVariable(db, worldId, USES_SRD_VARIABLE, 'yes_no', 'true');
  return result;
}
