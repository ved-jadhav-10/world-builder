import { z } from 'zod';
import { idSchema, visibilitySchema } from './common';

export const MAX_TABLE_ROWS = 500;
export const MAX_ROW_TEXT = 500;
export const MAX_ROW_WEIGHT = 10_000;
/** Chained tables (`{{Other table}}`) are followed this deep, then left as plain text. */
export const MAX_CHAIN_DEPTH = 4;
/** A roll works out at most this many dice and `{{…}}` pieces, however tables chain. */
export const MAX_INLINE_TOKENS = 100;
/** A rolled result is cut to this many characters. */
export const MAX_RESULT_LENGTH = 2000;
/** A question offers at most this many choices. */
export const MAX_ASK_CHOICES = 50;
export const MAX_ANSWERS = 20;
/** A label a roll can carry ("Goblin Warrior: Scimitar attack") is cut to this many characters. */
export const MAX_ROLL_LABEL = 80;
export const MAX_ANSWER_LENGTH = 200;
/** The log keeps this many rolls per world; older ones are dropped as new ones arrive. */
export const ROLL_LOG_LIMIT = 500;

export const tableRowInputSchema = z.object({
  weight: z.number().int().min(1).max(MAX_ROW_WEIGHT),
  text: z.string().trim().min(1, 'A row needs some text').max(MAX_ROW_TEXT),
});
export type TableRowInput = z.infer<typeof tableRowInputSchema>;

const nameSchema = z.string().trim().min(1, 'Give the table a name').max(120);

export const rollTableCreateSchema = z.object({
  name: nameSchema,
  description: z.string().trim().max(1000).default(''),
  visibility: visibilitySchema.default('gm'),
  rows: z.array(tableRowInputSchema).max(MAX_TABLE_ROWS).default([]),
});
export type RollTableCreateInput = z.input<typeof rollTableCreateSchema>;

/** Sending `rows` replaces all of them, in the order given. */
export const rollTableUpdateSchema = z.object({
  name: nameSchema.optional(),
  description: z.string().trim().max(1000).optional(),
  visibility: visibilitySchema.optional(),
  rows: z.array(tableRowInputSchema).max(MAX_TABLE_ROWS).optional(),
});
export type RollTableUpdateInput = z.input<typeof rollTableUpdateSchema>;

/** Who sees a roll afterwards: only the GM, or the players too. */
export const ROLL_VISIBILITIES = ['gm', 'player'] as const;
export const rollVisibilitySchema = z.enum(ROLL_VISIBILITIES);
export type RollVisibility = z.infer<typeof rollVisibilitySchema>;

export const diceRollSchema = z.object({
  expression: z.string().trim().min(1, 'Type a roll, such as 2d6+3').max(200),
  visibility: rollVisibilitySchema.default('gm'),
  /**
   * What was rolled, for the toast and the log. Only a roll kept to the GM carries it: a roll
   * shown to the players keeps its expression, so a label can never carry a GM-only name to them.
   */
  label: z.string().trim().max(MAX_ROLL_LABEL).optional(),
});
export type DiceRollInput = z.input<typeof diceRollSchema>;

export const tableRollSchema = z.object({
  visibility: rollVisibilitySchema.default('gm'),
  /** Answers to the table's questions (`{{ask: …}}`), by question. */
  answers: z
    .record(z.string().max(80), z.string().max(MAX_ANSWER_LENGTH))
    .refine((answers) => Object.keys(answers).length <= MAX_ANSWERS, 'Too many answers')
    .default({}),
  /**
   * A GM's "try": the result is shown but not logged, announced or posted anywhere. Only the
   * GM's route reads it; a player's roll cannot be a test.
   */
  test: z.boolean().optional(),
});
export type TableRollInput = z.input<typeof tableRollSchema>;

/** A player's roll of a table shared with them: logged for the table unless kept to the GM. */
export const playerTableRollSchema = tableRollSchema.omit({ test: true }).extend({
  visibility: rollVisibilitySchema.default('player'),
});
export type PlayerTableRollInput = z.input<typeof playerTableRollSchema>;

/** The most a player's note on a stat block roll ("Dex save") can say. */
export const MAX_STAT_ROLL_WHAT = 60;

/**
 * A player's roll from a stat block they can see. The server names the creature itself, from the
 * entry, so the label can only carry a name the player was already shown.
 */
export const statBlockRollSchema = z.object({
  expression: z.string().trim().min(1, 'Type a roll, such as 2d6+3').max(200),
  /** What was rolled ("Scimitar attack"), after the creature's name. */
  what: z.string().trim().min(1).max(MAX_STAT_ROLL_WHAT),
  visibility: rollVisibilitySchema.default('player'),
});
export type StatBlockRollInput = z.input<typeof statBlockRollSchema>;

export const entityRollParamsSchema = z.object({ worldId: idSchema, entityId: idSchema });

export const rollLogQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const tableParamsSchema = z.object({ worldId: idSchema, id: idSchema });

/** Turns a roll from the log into a new entry of the chosen type. */
export const rollToEntrySchema = z.object({
  typeId: idSchema,
  name: z.string().trim().min(1, 'Give the entry a name').max(200),
});
export type RollToEntryInput = z.input<typeof rollToEntrySchema>;

export const rollParamsSchema = z.object({ worldId: idSchema, rollId: idSchema });

export const exampleParamsSchema = z.object({
  worldId: idSchema,
  key: z.string().trim().min(1).max(60),
});
