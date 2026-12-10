import { z } from 'zod';
import type { Audience } from './audience';
import { encounterSchema, readEncounter } from './encounter';
import { idSchema } from './schemas/common';
import { readStatBlock, statBlockSchema, statBlockSummary } from './stat-block';
import type { FieldDefinition } from './schemas/entity-type';

/** How many colours a palette holds. */
export const MAX_PALETTE_COLORS = 12;

/** One thing a character or species can do, with a limited number of uses if it has charges. */
export const abilitySchema = z
  .object({
    name: z.string().trim().min(1, 'Name the ability').max(80),
    description: z.string().trim().max(1000).default(''),
    charges: z
      .object({
        max: z.number().int().min(1).max(99),
        current: z.number().int().min(0).max(99),
        /** When the charges come back, such as "long rest" or "at dawn". */
        recharge: z.string().trim().max(40).default(''),
      })
      .refine((c) => c.current <= c.max, { path: ['current'], message: 'More than the maximum' })
      .nullable()
      .default(null),
  })
  .strict();
export type Ability = z.infer<typeof abilitySchema>;

/**
 * One thing a shop or merchant sells, or that a character owns. A price is free text so it can be
 * "5 gp" or "a favour".
 */
export const shopItemSchema = z
  .object({
    name: z.string().trim().min(1, 'Name the item').max(80),
    price: z.string().trim().max(40).default(''),
    /** How many are left; null means there is no limit. On a possessions list it is how many are owned. */
    stock: z.number().int().min(0).max(99_999).nullable().default(null),
    description: z.string().trim().max(500).default(''),
    /** An entry this item is, such as an Item entry. Players are never sent one they cannot see. */
    entityId: idSchema.optional(),
  })
  .strict();
export type ShopItem = z.infer<typeof shopItemSchema>;

/** A web link with a name, such as a soundtrack track on Spotify, YouTube or Tabletop Audio. */
export const labelledLinkSchema = z
  .object({
    label: z.string().trim().max(80).default(''),
    // http(s) only, so a stored link can never become a javascript: URL.
    url: z.url({ protocol: /^https?$/ }).max(2000),
  })
  .strict();
export type LabelledLink = z.infer<typeof labelledLinkSchema>;

/** A question and the answer written for it, such as in a character interview. */
export const qaSchema = z
  .object({
    question: z.string().trim().min(1, 'Write the question').max(200),
    answer: z.string().trim().max(2000).default(''),
  })
  .strict();
export type QaPair = z.infer<typeof qaSchema>;

/** The classic character interview, to start a questionnaire from. */
export const CHARACTER_INTERVIEW_QUESTIONS = [
  'What is your earliest memory?',
  'What do you want more than anything?',
  'What are you most afraid of?',
  'What would you never forgive?',
  'Who do you trust, and why?',
  'What is your worst habit?',
  'What would you die for?',
  'What lie do you tell yourself?',
  'What do you do when no one is watching?',
  'What secret would ruin you if it came out?',
  'How do you speak to someone you look down on?',
  'What is the best thing that ever happened to you?',
  'What is the worst thing you have done?',
  'What do you keep in your pockets?',
  'Where do you go when you need to think?',
  'How do you take your tea, or whatever you drink?',
  'What would you change about yourself?',
  'What do other people get wrong about you?',
  'Who taught you the most, and what?',
  'What does home smell like?',
] as const;

const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a #rrggbb colour');

/** Empty form inputs arrive as '' — store them as "no value". */
const emptyToNull = (value: unknown) => (value === '' ? null : value);

function valueSchemaFor(field: FieldDefinition): z.ZodType {
  switch (field.type) {
    case 'text':
      return z.string().trim().max(2000);
    case 'long_text':
      return z.string().max(20_000);
    case 'number':
      return z.number();
    case 'date':
      // Free text until custom calendars land (e.g. "3rd of Frostfall, 412 AE").
      return z.string().trim().max(100);
    case 'select':
      return field.options?.length ? z.enum(field.options) : z.never();
    case 'multi_select':
      return field.options?.length ? z.array(z.enum(field.options)).max(100) : z.never();
    case 'boolean':
      return z.boolean();
    case 'url':
      // http(s) only, so a stored link can never become a javascript: URL.
      return z.url({ protocol: /^https?$/ });
    case 'palette':
      return z.array(hexColorSchema.transform((c) => c.toLowerCase())).max(MAX_PALETTE_COLORS);
    case 'abilities':
      return z.array(abilitySchema).max(40);
    case 'qa':
      return z.array(qaSchema).max(60);
    case 'inventory':
      return z.array(shopItemSchema).max(100);
    case 'links':
      return z.array(labelledLinkSchema).max(40);
    case 'statBlock':
      return statBlockSchema;
    case 'encounter':
      return encounterSchema;
  }
}

/**
 * A field value in words, for exports, history lists and the arc tracker. Empty values give an
 * empty string. Lists of abilities and questions are written out one per entry.
 */
export function describeFieldValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'object' && !Array.isArray(value)) {
    // A stat block or an encounter: one line, so it fits a list or a search result.
    const block = readStatBlock(value);
    if (block) return statBlockSummary(block);
    const encounter = readEncounter(value);
    if (encounter) {
      const creatures = encounter.creatures.reduce((sum, item) => sum + item.count, 0);
      return `${creatures} ${creatures === 1 ? 'creature' : 'creatures'}, party of ${encounter.party.length}`;
    }
    return '';
  }
  if (!Array.isArray(value)) return String(value);
  const parts = value.flatMap((item): string[] => {
    if (typeof item === 'string') return [item];
    if (!item || typeof item !== 'object') return [];
    const { name, charges, question, answer, price, stock, label, url } = item as {
      label?: unknown;
      url?: unknown;
      name?: unknown;
      price?: unknown;
      stock?: unknown;
      charges?: { max?: unknown } | null;
      question?: unknown;
      answer?: unknown;
    };
    if (typeof url === 'string') {
      return [typeof label === 'string' && label ? `${label} (${url})` : url];
    }
    if (typeof name === 'string' && typeof price === 'string') {
      const stocked = typeof stock === 'number' ? `${stock} in stock` : '';
      const detail = [price, stocked].filter(Boolean).join(', ');
      return [detail ? `${name} (${detail})` : name];
    }
    if (typeof name === 'string') {
      return [
        charges && typeof charges.max === 'number' ? `${name} (${charges.max} charges)` : name,
      ];
    }
    if (typeof question === 'string') {
      return [typeof answer === 'string' && answer ? `${question} ${answer}` : question];
    }
    return [];
  });
  const objects = value.some((item) => item && typeof item === 'object');
  return parts.join(objects ? '; ' : ', ');
}

/**
 * Builds the validator for an entity's `fields` object from its type's field schema.
 * Unknown keys (e.g. fields since removed from the type) are stripped.
 */
export function buildFieldValuesSchema(fieldSchema: readonly FieldDefinition[]) {
  const shape: Record<string, z.ZodType> = {};
  for (const field of fieldSchema) {
    shape[field.key] = z.preprocess(emptyToNull, valueSchemaFor(field).nullable().optional());
  }
  return z.object(shape);
}

/** Validates field values and drops empty ones so stored JSON stays tidy. */
export function parseFieldValues(
  fieldSchema: readonly FieldDefinition[],
  values: Record<string, unknown>,
): Record<string, unknown> {
  const parsed = buildFieldValuesSchema(fieldSchema).parse(values);
  return Object.fromEntries(
    Object.entries(parsed).filter(
      ([, value]) =>
        value !== null && value !== undefined && !(Array.isArray(value) && value.length === 0),
    ),
  );
}

/**
 * Whether only the GM may see a field: the ones marked so, and an encounter (it names the
 * creatures the GM plans to use, so it is the GM's whatever the flag says).
 */
export const isGmOnlyField = (field: FieldDefinition): boolean =>
  field.gmOnly === true || field.type === 'encounter';

/** The keys of fields only the GM may see. */
export function gmOnlyFieldKeys(fieldSchema: readonly FieldDefinition[]): string[] {
  return fieldSchema.filter(isGmOnlyField).map((field) => field.key);
}

/**
 * The field definitions an audience is told about: everyone but the GM misses the GM-only ones,
 * and no one but the GM is told which chapter of the manuscript a field waits for.
 */
export function fieldSchemaFor(
  fieldSchema: readonly FieldDefinition[],
  audience: Audience,
): FieldDefinition[] {
  if (audience === 'gm') return [...fieldSchema];
  return fieldSchema
    .filter((field) => !isGmOnlyField(field))
    .map(({ revealChapterId: _chapter, ...field }) => field);
}

/**
 * The keys of fields the reader wiki holds back, because `isRevealed` says the reader has not yet
 * reached the chapter they wait for. A field with no chapter is never held back.
 */
export function heldBackFieldKeys(
  fieldSchema: readonly FieldDefinition[],
  isRevealed: (chapterId: string) => boolean,
): string[] {
  return fieldSchema
    .filter((field) => field.revealChapterId !== undefined && !isRevealed(field.revealChapterId))
    .map((field) => field.key);
}

/** Values without the given keys (the input comes back unchanged when none of them is there). */
export function withoutFieldKeys(
  values: Record<string, unknown>,
  keys: ReadonlySet<string>,
): Record<string, unknown> {
  if (keys.size === 0 || !Object.keys(values).some((key) => keys.has(key))) return values;
  return Object.fromEntries(Object.entries(values).filter(([key]) => !keys.has(key)));
}

/** Field values without the GM-only ones, for anyone but the GM. */
export function fieldValuesFor(
  fieldSchema: readonly FieldDefinition[],
  values: Record<string, unknown>,
  audience: Audience,
): Record<string, unknown> {
  if (audience === 'gm') return values;
  const hidden = new Set(gmOnlyFieldKeys(fieldSchema));
  if (hidden.size === 0) return values;
  return Object.fromEntries(Object.entries(values).filter(([key]) => !hidden.has(key)));
}

// ---- Shops: wares linked to entries, and selling into a character's possessions ---------------

/** The built-in key of the wares list a shop or merchant has. */
export const WARES_FIELD_KEY = 'wares';
/** The built-in key of a character's list of owned things. There `stock` means "how many". */
export const POSSESSIONS_FIELD_KEY = 'possessions';

const isShopItemList = (value: unknown): value is ShopItem[] => Array.isArray(value);

/** Every entry id linked from the inventory fields of one entry's values. */
export function wareLinkIds(
  fieldSchema: readonly FieldDefinition[],
  values: Record<string, unknown>,
): string[] {
  const ids = new Set<string>();
  for (const field of fieldSchema) {
    const items = values[field.key];
    if (field.type !== 'inventory' || !isShopItemList(items)) continue;
    for (const item of items) {
      if (item && typeof item.entityId === 'string') ids.add(item.entityId);
    }
  }
  return [...ids];
}

/**
 * The values with the entry link taken off every ware whose entry `canSeeEntry` refuses, so a
 * player is never told that a hidden entry exists. The item keeps its own name and price.
 */
export function redactWareLinks(
  fieldSchema: readonly FieldDefinition[],
  values: Record<string, unknown>,
  canSeeEntry: (entityId: string) => boolean,
): Record<string, unknown> {
  let changed = false;
  const next = { ...values };
  for (const field of fieldSchema) {
    const items = values[field.key];
    if (field.type !== 'inventory' || !isShopItemList(items)) continue;
    if (!items.some((item) => item && typeof item.entityId === 'string')) continue;
    next[field.key] = items.map((item) => {
      if (!item || typeof item.entityId !== 'string' || canSeeEntry(item.entityId)) return item;
      changed = true;
      const { entityId: _hidden, ...rest } = item;
      return rest;
    });
  }
  return changed ? next : values;
}

/** Why a sale or a purchase could not go through, in words for the person who tried. */
export type ShopResult<T> = ({ ok: true } & T) | { ok: false; reason: string };

/**
 * Takes `qty` of the ware at `index` out of a shop's list. The name guards against a list that
 * changed since the page was loaded. A ware with no limit never runs out.
 */
export function sellWare(
  items: readonly ShopItem[],
  index: number,
  name: string,
  qty: number,
): ShopResult<{ items: ShopItem[]; sold: ShopItem }> {
  const ware = items[index];
  if (!ware || ware.name !== name) {
    return { ok: false, reason: 'The list of wares has changed. Reload and try again.' };
  }
  if (ware.stock !== null && ware.stock < qty) {
    return {
      ok: false,
      reason:
        ware.stock === 0 ? `${ware.name} is sold out` : `Only ${ware.stock} ${ware.name} in stock`,
    };
  }
  const left: ShopItem = ware.stock === null ? ware : { ...ware, stock: ware.stock - qty };
  return { ok: true, items: items.map((item, i) => (i === index ? left : item)), sold: ware };
}

const MAX_SHOP_STOCK = 99_999;
const MAX_SHOP_ITEMS = 100;
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Adds `qty` of a bought ware to a list of possessions. It joins what the character already has
 * of the same entry (or, for an unlinked ware, of the same name) by raising the count; the price
 * stays what was paid the first time. A new possession is a copy of the ware with the count set.
 */
export function addPossession(
  possessions: readonly ShopItem[],
  bought: ShopItem,
  qty: number,
): ShopResult<{ items: ShopItem[] }> {
  const index = possessions.findIndex((owned) =>
    bought.entityId
      ? owned.entityId === bought.entityId
      : !owned.entityId && sameName(owned.name, bought.name),
  );
  if (index >= 0) {
    // A possession with no count counts as one thing.
    const total = (possessions[index]!.stock ?? 1) + qty;
    if (total > MAX_SHOP_STOCK)
      return { ok: false, reason: `That would be more than ${MAX_SHOP_STOCK}` };
    return {
      ok: true,
      items: possessions.map((owned, i) => (i === index ? { ...owned, stock: total } : owned)),
    };
  }
  if (possessions.length >= MAX_SHOP_ITEMS) {
    return { ok: false, reason: `A list holds up to ${MAX_SHOP_ITEMS} items` };
  }
  const item: ShopItem = {
    name: bought.name,
    price: bought.price,
    stock: qty,
    description: bought.description,
    ...(bought.entityId ? { entityId: bought.entityId } : {}),
  };
  return { ok: true, items: [...possessions, item] };
}
