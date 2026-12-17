import {
  buildFieldValuesSchema,
  describeFieldValue,
  isGmOnlyField,
  parseFieldValues,
} from './fields';
import type { RichTextDoc } from './schemas/entity';
import type { FieldDefinition, FieldType } from './schemas/entity-type';
import { SECRET_BLOCK_NODE, SPOILER_BLOCK_NODE } from './secret-blocks';

/*
 * Moving an entry to another type: its field values are carried over by a mapping from the old
 * type's fields to the new type's. Everything here is pure, so the dialog (to preview) and the
 * API (to do it) agree. A value that cannot be carried over is never lost silently: it is
 * returned in `leftOut`, and can be written at the end of the article as a note.
 */

/** Which source field goes to which target field (`null` = leave it out). Fields not listed are left out. */
export type FieldMapping = Record<string, string | null>;

const TEXT_LIKE: readonly FieldType[] = ['text', 'long_text', 'date'];
const LIST_KINDS: readonly FieldType[] = [
  'palette',
  'abilities',
  'qa',
  'inventory',
  'links',
  'statBlock',
  'encounter',
];

/**
 * Can a value of one kind be put in a field of another? The same kind always can. Anything can be
 * written out as long text, and anything simple as short text; text can be read back as a number,
 * a yes or no, a link or a choice, and a value that does not fit is left out for that entry.
 */
export function fieldKindsCompatible(from: FieldType, to: FieldType): boolean {
  if (from === to) return true;
  if (to === 'long_text') return true;
  if (LIST_KINDS.includes(from)) return false;
  if (to === 'text' || to === 'date') return true;
  if (TEXT_LIKE.includes(from)) {
    return ['number', 'boolean', 'url', 'select', 'multi_select'].includes(to);
  }
  if (from === 'select') return to === 'multi_select';
  if (from === 'multi_select') return to === 'select';
  return false;
}

const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Would a value move into a field that shows it to more people, or sooner, than where it is now?
 * A GM-only field going into one everyone can see does, and so does a field held back until a
 * chapter going into one that is not held back until that same chapter, or a field held back until
 * a day going into one that opens on an earlier day or none. (A field that is GM only after the
 * move shows it to no one, so it never does.)
 */
export function exposesValue(field: FieldDefinition, targetField: FieldDefinition): boolean {
  if (isGmOnlyField(targetField)) return false;
  if (isGmOnlyField(field)) return true;
  if (
    field.revealChapterId !== undefined &&
    field.revealChapterId !== targetField.revealChapterId
  ) {
    return true;
  }
  return (
    field.revealDay !== undefined &&
    (targetField.revealDay === undefined || targetField.revealDay < field.revealDay)
  );
}

/**
 * A starting mapping for the dialog. A field goes to the field with the same label (ignoring case)
 * or, failing that, the same key and kind, if the kinds fit. A GM-only or held-back field is never
 * suggested for a field that shows it more widely or sooner: that has to be chosen on purpose.
 */
export function suggestFieldMapping(
  source: readonly FieldDefinition[],
  target: readonly FieldDefinition[],
): FieldMapping {
  const taken = new Set<string>();
  const mapping: FieldMapping = {};
  for (const field of source) {
    const match =
      target.find((t) => !taken.has(t.key) && sameText(t.label, field.label)) ??
      target.find((t) => !taken.has(t.key) && t.key === field.key && t.type === field.type);
    const fits =
      match && fieldKindsCompatible(field.type, match.type) && !exposesValue(field, match);
    mapping[field.key] = fits ? match.key : null;
    if (fits) taken.add(match.key);
  }
  return mapping;
}

/** Source keys that are GM-only or held back, but go to a field that shows them more widely or sooner. */
export function exposedFieldKeys(
  source: readonly FieldDefinition[],
  target: readonly FieldDefinition[],
  mapping: FieldMapping,
): string[] {
  return source.flatMap((field) => {
    const to = mapping[field.key];
    const targetField = to ? target.find((t) => t.key === to) : undefined;
    return targetField && exposesValue(field, targetField) ? [field.key] : [];
  });
}

/** Why a mapping cannot be used, in words, or null when it is fine. */
export function mappingProblem(
  source: readonly FieldDefinition[],
  target: readonly FieldDefinition[],
  mapping: FieldMapping,
): string | null {
  const used = new Set<string>();
  for (const [key, to] of Object.entries(mapping)) {
    const field = source.find((f) => f.key === key);
    if (!field) return `The old type has no field “${key}”`;
    if (to === null) continue;
    const targetField = target.find((t) => t.key === to);
    if (!targetField) return `The new type has no field “${to}”`;
    if (!fieldKindsCompatible(field.type, targetField.type)) {
      return `“${field.label}” cannot go into “${targetField.label}”: they hold different kinds of value`;
    }
    if (used.has(to)) return `Two fields are going into “${targetField.label}”`;
    used.add(to);
  }
  return null;
}

/** Does a field value count as filled in? */
export function hasFieldValue(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return false;
  return !(Array.isArray(value) && value.length === 0);
}

type Converted = { ok: true; value: unknown; unmatched?: string[] } | { ok: false };

const optionMatch = (options: readonly string[] | undefined, text: string) =>
  options?.find((option) => sameText(option, text));

const stringValue = (value: unknown, from: FieldType): string =>
  typeof value === 'string' && from !== 'multi_select' ? value : describeFieldValue(value);

/** Carries one value into a field of another kind; `ok: false` when it does not fit. */
function convertValue(value: unknown, from: FieldDefinition, to: FieldDefinition): Converted {
  if (from.type === to.type && from.type !== 'select' && from.type !== 'multi_select') {
    return { ok: true, value };
  }
  if (to.type === 'text' || to.type === 'long_text' || to.type === 'date') {
    const text = stringValue(value, from.type);
    return text ? { ok: true, value: text } : { ok: false };
  }
  switch (to.type) {
    case 'select': {
      const wanted = Array.isArray(value)
        ? value.length === 1
          ? String(value[0])
          : ''
        : stringValue(value, from.type);
      const option = optionMatch(to.options, wanted);
      return option ? { ok: true, value: option } : { ok: false };
    }
    case 'multi_select': {
      const parts = Array.isArray(value)
        ? value.map(String)
        : stringValue(value, from.type)
            .split(/[,;]/)
            .map((part) => part.trim())
            .filter(Boolean);
      const matched: string[] = [];
      const unmatched: string[] = [];
      for (const part of parts) {
        const option = optionMatch(to.options, part);
        if (option) {
          if (!matched.includes(option)) matched.push(option);
        } else unmatched.push(part);
      }
      return matched.length > 0 ? { ok: true, value: matched, unmatched } : { ok: false };
    }
    case 'number': {
      const text = stringValue(value, from.type).trim().replace(/,/g, '');
      const number = text === '' ? Number.NaN : Number(text);
      return Number.isFinite(number) ? { ok: true, value: number } : { ok: false };
    }
    case 'boolean': {
      const text = stringValue(value, from.type).trim().toLowerCase();
      if (['yes', 'true', 'y', '1'].includes(text)) return { ok: true, value: true };
      if (['no', 'false', 'n', '0'].includes(text)) return { ok: true, value: false };
      return { ok: false };
    }
    case 'url':
      return { ok: true, value: stringValue(value, from.type).trim() };
    default:
      return { ok: false };
  }
}

/** Why a value was not carried over. */
export type LeftOutReason = 'not_mapped' | 'does_not_fit' | 'gm_only' | 'held_back';

export interface LeftOutValue {
  /** The old type's field key. */
  key: string;
  label: string;
  /** Whether the old field was GM-only: it then goes in a secret block of the note. */
  gmOnly: boolean;
  /** The chapter the old field waited for on the reader wiki: the note then waits for it too. */
  revealChapterId?: string;
  /** The in-world day the old field waited for: the note then waits for it too. */
  revealDay?: number;
  /** The value in words (for a value that partly fitted: only the part that did not). */
  text: string;
  reason: LeftOutReason;
}

export interface RemappedFields {
  /** The new field values, valid for the new type. */
  fields: Record<string, unknown>;
  leftOut: LeftOutValue[];
}

/**
 * The field values an entry has after moving to another type. A GM-only field is carried into a
 * field everyone can see, or a held-back one into a field that is not held back until the same
 * chapter, only when its key is in `revealGmOnly`; otherwise it is left out (and stays secret, or
 * held back, in the note). Values that do not fit the new field are left out too.
 */
export function remapFieldValues(input: {
  source: readonly FieldDefinition[];
  target: readonly FieldDefinition[];
  mapping: FieldMapping;
  values: Record<string, unknown>;
  revealGmOnly?: readonly string[];
}): RemappedFields {
  const reveal = new Set(input.revealGmOnly ?? []);
  const carried: Record<string, unknown> = {};
  const leftOut: LeftOutValue[] = [];
  const out = (field: FieldDefinition, value: unknown, reason: LeftOutReason) =>
    leftOut.push({
      key: field.key,
      label: field.label,
      gmOnly: Boolean(field.gmOnly),
      ...(field.revealChapterId ? { revealChapterId: field.revealChapterId } : {}),
      ...(field.revealDay !== undefined ? { revealDay: field.revealDay } : {}),
      text: describeFieldValue(value),
      reason,
    });

  for (const field of input.source) {
    const value = input.values[field.key];
    if (!hasFieldValue(value)) continue;
    const to = input.mapping[field.key];
    const targetField = to ? input.target.find((t) => t.key === to) : undefined;
    if (!targetField || !fieldKindsCompatible(field.type, targetField.type)) {
      out(field, value, 'not_mapped');
      continue;
    }
    if (exposesValue(field, targetField) && !reveal.has(field.key)) {
      out(field, value, field.gmOnly ? 'gm_only' : 'held_back');
      continue;
    }
    const converted = convertValue(value, field, targetField);
    const checked = converted.ok
      ? buildFieldValuesSchema([targetField]).safeParse({ [targetField.key]: converted.value })
      : null;
    if (!converted.ok || !checked?.success) {
      out(field, value, 'does_not_fit');
      continue;
    }
    carried[targetField.key] = converted.value;
    if (converted.unmatched && converted.unmatched.length > 0) {
      out(field, converted.unmatched, 'does_not_fit');
    }
  }
  return { fields: parseFieldValues(input.target, carried), leftOut };
}

const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const heading = (text: string) => ({
  type: 'heading',
  attrs: { level: 3 },
  content: [{ type: 'text', text }],
});
const bullets = (items: readonly LeftOutValue[]) => ({
  type: 'bulletList',
  content: items.map((item) => ({
    type: 'listItem',
    content: [paragraph(`${item.label}: ${item.text}`)],
  })),
});

/**
 * The article with a note of the left-out values at its end. Values from GM-only fields go in a
 * secret block of their own, so moving never shows a player what only the GM could see. Values from
 * fields held back until a chapter go in a spoiler block for that chapter, so the reader wiki keeps
 * them back as before.
 */
export function appendLeftOutNote(
  body: RichTextDoc | null,
  leftOut: readonly LeftOutValue[],
  oldTypeName: string,
): RichTextDoc | null {
  const kept = leftOut.filter((item) => item.text !== '');
  if (kept.length === 0) return body;
  const secret = kept.filter((item) => item.gmOnly);
  const isHeld = (item: LeftOutValue) =>
    Boolean(item.revealChapterId) || item.revealDay !== undefined;
  const held = kept.filter((item) => !item.gmOnly && isHeld(item));
  const visible = kept.filter((item) => !item.gmOnly && !isHeld(item));
  const title = `Left over from ${oldTypeName}`;
  const added: unknown[] = [];
  if (visible.length > 0) added.push(heading(title), bullets(visible));
  // One block per place a value waits for: a chapter, a day, or both (a day inside a chapter).
  const waits = (item: LeftOutValue) => `${item.revealChapterId ?? ''}|${item.revealDay ?? ''}`;
  for (const key of new Set(held.map(waits))) {
    const group = held.filter((item) => waits(item) === key);
    const { revealChapterId: chapterId, revealDay } = group[0]!;
    let content: unknown[] = [heading(title), bullets(group)];
    if (revealDay !== undefined) {
      content = [{ type: SPOILER_BLOCK_NODE, attrs: { chapterId: '', revealDay }, content }];
    }
    if (chapterId) added.push({ type: SPOILER_BLOCK_NODE, attrs: { chapterId }, content });
    else added.push(...content);
  }
  if (secret.length > 0) {
    added.push({
      type: SECRET_BLOCK_NODE,
      content: [heading(`${title} (GM only)`), bullets(secret)],
    });
  }
  return { ...(body ?? { type: 'doc' as const }), content: [...(body?.content ?? []), ...added] };
}

/** Things worth knowing when entries leave or join a type the app treats specially. */
export function typeMoveNotices(sourceKey: string, targetKey: string): string[] {
  const notices: string[] = [];
  const special: Record<string, string> = {
    character: 'Characters are the people the continuity checker looks at',
    session: 'Sessions are listed on the Sessions page',
    quest: 'Quests are listed on the Quests page',
  };
  for (const [key, what] of Object.entries(special)) {
    if (sourceKey === key) notices.push(`${what}; these entries will no longer count there.`);
    else if (targetKey === key) notices.push(`${what}; these entries will now appear there.`);
  }
  return notices;
}

/**
 * The field changes of a progression (a change an entry goes through in the story) after the
 * entry moved. A null means "no longer has this", and goes along with a mapped field. Changes to
 * fields that are left out are dropped (and counted), because a key the new type does not know
 * would otherwise float in the entry's state with nothing to hide it from players.
 */
export function remapChangedFields(input: {
  source: readonly FieldDefinition[];
  target: readonly FieldDefinition[];
  mapping: FieldMapping;
  changes: Record<string, unknown>;
  revealGmOnly?: readonly string[];
}): { fields: Record<string, unknown>; dropped: number } {
  const reveal = new Set(input.revealGmOnly ?? []);
  const fields: Record<string, unknown> = {};
  let dropped = 0;
  for (const [key, value] of Object.entries(input.changes)) {
    const field = input.source.find((f) => f.key === key);
    const to = input.mapping[key];
    const targetField = to ? input.target.find((t) => t.key === to) : undefined;
    if (!field || !targetField || !fieldKindsCompatible(field.type, targetField.type)) {
      dropped += 1;
      continue;
    }
    if (exposesValue(field, targetField) && !reveal.has(key)) {
      dropped += 1;
      continue;
    }
    if (value === null || value === undefined) {
      fields[targetField.key] = null;
      continue;
    }
    const one = remapFieldValues({
      source: [field],
      target: [targetField],
      mapping: { [key]: targetField.key },
      values: { [key]: value },
      revealGmOnly: [...reveal],
    });
    if (targetField.key in one.fields) fields[targetField.key] = one.fields[targetField.key];
    else dropped += 1;
  }
  return { fields, dropped };
}
