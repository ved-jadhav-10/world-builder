import { z } from 'zod';
import { idSchema } from './common';
import { rollVisibilitySchema } from './tables';

/** A player's own roll: logged for the table by default, or sent to the GM alone. */
export const playerRollSchema = z.object({
  expression: z.string().trim().min(1, 'Type a roll, such as 2d6+3').max(200),
  visibility: rollVisibilitySchema.default('player'),
});
export type PlayerRollInput = z.input<typeof playerRollSchema>;

/** One of the signed-in person's own notes, with the entry it is on. */
export const myJournalSchema = z.object({
  entityId: idSchema,
  entityName: z.string(),
  typeId: idSchema,
  body: z.string(),
  updatedAt: z.string(),
});
export type MyJournal = z.infer<typeof myJournalSchema>;
