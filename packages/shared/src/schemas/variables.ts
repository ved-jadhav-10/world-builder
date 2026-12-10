import { z } from 'zod';
import { isReservedConditionWord, type VariableValue, type VariableValues } from '../conditions';
import { idSchema } from './common';
import { isPackVariableName } from '../system-pack';

/*
 * World variables: flags and numbers the GM sets for the whole world (`war_started` = yes,
 * `year` = 3, `faction` = "Red"), which "Show only when…" blocks in articles read. Only GMs ever
 * see them; players see just the text they decide.
 */

export const VARIABLE_KINDS = ['yes_no', 'number', 'text'] as const;
export type VariableKind = (typeof VARIABLE_KINDS)[number];

export const VARIABLE_KIND_LABELS: Record<VariableKind, string> = {
  yes_no: 'Yes or no',
  number: 'Number',
  text: 'Text',
};

export const MAX_VARIABLES_PER_WORLD = 200;
export const MAX_VARIABLE_TEXT_LENGTH = 200;

/** A simple name: a letter or underscore, then letters, digits and underscores. */
export const VARIABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;

export const variableNameSchema = z
  .string()
  .trim()
  .regex(
    VARIABLE_NAME_PATTERN,
    'Use a simple name: letters, numbers and underscores, starting with a letter (up to 40), like war_started',
  )
  .refine((name) => !isPackVariableName(name), {
    message: 'Names that start with two underscores are kept for the app. Pick another',
  })
  .refine((name) => !isReservedConditionWord(name), {
    message:
      'That word is used to write conditions (and, or, not, true, false, yes, no). Pick another',
  });

const YES = new Set(['true', 'yes', '1', 'on']);
const NO = new Set(['false', 'no', '0', 'off']);

/**
 * The value as it is kept: "true" or "false" for yes/no, a plain number for a number, the text as
 * typed. Returns null when it does not fit the kind.
 */
export function normalizeVariableValue(kind: VariableKind, raw: string): string | null {
  const text = String(raw ?? '');
  if (kind === 'yes_no') {
    const word = text.trim().toLowerCase();
    return YES.has(word) ? 'true' : NO.has(word) ? 'false' : null;
  }
  if (kind === 'number') {
    const trimmed = text.trim();
    if (!/^-?\d+(\.\d+)?$/.test(trimmed)) return null;
    const value = Number(trimmed);
    return Number.isFinite(value) && Math.abs(value) <= 1e12 ? String(value) : null;
  }
  return text.length <= MAX_VARIABLE_TEXT_LENGTH ? text : null;
}

/** What a stored value means when a condition reads it. */
export function variableValueOf(kind: VariableKind, stored: string): VariableValue {
  if (kind === 'yes_no') return stored === 'true';
  if (kind === 'number') {
    const value = Number(stored);
    return Number.isFinite(value) ? value : 0;
  }
  return stored;
}

/** The lookup a condition reads, from the world's saved variables. */
export function variableValuesOf(
  variables: readonly { name: string; kind: VariableKind; value: string }[],
): VariableValues {
  return new Map(
    variables.map((variable) => [
      variable.name.toLowerCase(),
      variableValueOf(variable.kind, variable.value),
    ]),
  );
}

const noteSchema = z.string().trim().max(300).default('');

const valueFitsKind = (data: { kind: VariableKind; value: string }) =>
  normalizeVariableValue(data.kind, data.value) !== null;
const VALUE_MESSAGE = {
  message: 'That value does not fit the kind: use yes or no, a number, or some text',
  path: ['value'],
};

const baseSchema = z.object({
  name: variableNameSchema,
  kind: z.enum(VARIABLE_KINDS),
  value: z.string().max(MAX_VARIABLE_TEXT_LENGTH + 20),
  note: noteSchema,
});

export const variableCreateSchema = baseSchema
  .refine(valueFitsKind, VALUE_MESSAGE)
  .transform((data) => ({ ...data, value: normalizeVariableValue(data.kind, data.value)! }));
export type VariableCreateInput = z.input<typeof variableCreateSchema>;

/**
 * Any part can change. Changing the kind needs a value that fits the new kind, so send both
 * together; a new value alone must fit the kind the variable already has (checked by the server).
 */
export const variableUpdateSchema = z.object({
  name: variableNameSchema.optional(),
  kind: z.enum(VARIABLE_KINDS).optional(),
  value: z
    .string()
    .max(MAX_VARIABLE_TEXT_LENGTH + 20)
    .optional(),
  note: z.string().trim().max(300).optional(),
});
export type VariableUpdateInput = z.input<typeof variableUpdateSchema>;

export const variableParamsSchema = z.object({ worldId: idSchema, id: idSchema });

export interface WorldVariable {
  id: string;
  name: string;
  kind: VariableKind;
  /** "true" or "false", a number as text, or the text itself. */
  value: string;
  note: string;
  /** How many entries have a "show only when" block that reads it. */
  entryCount: number;
  createdAt: string;
  updatedAt: string;
}

/** `GET /variables`: the variables, and names that blocks read but that do not exist. */
export interface VariableList {
  variables: WorldVariable[];
  /** Names used in conditions with no variable behind them (they count as false). */
  missing: { name: string; entryCount: number }[];
}
