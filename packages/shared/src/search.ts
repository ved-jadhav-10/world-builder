import { stripConditionalBlocks } from './conditional-blocks';
import {
  SPOILER_BLOCK_NODE,
  spoilerDateUnset,
  spoilerRevealDay,
  stripSecretBlocks,
  withoutDateSpoilerBlocks,
} from './secret-blocks';

/** Postgres caps a tsvector at 1 MB; stay well under it. */
const MAX_SEARCH_TEXT = 200_000;

/** Extracts the visible text from a TipTap/ProseMirror JSON document. */
export function richTextToPlainText(doc: unknown): string {
  const parts: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const { text, content } = node as { text?: unknown; content?: unknown };
    if (typeof text === 'string') parts.push(text);
    if (Array.isArray(content)) content.forEach(walk);
  };
  walk(doc);
  return parts.join(' ');
}

export interface SearchableEntity {
  name: string;
  aliases: readonly string[];
  summary: string;
  body: unknown;
  fields: Record<string, unknown>;
}

/** The words of one field value: a text, or the texts inside a list of abilities or questions. */
function fieldValueText(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) {
    // Lists of abilities or questions are found by their words too.
    return value.flatMap((item): string[] => {
      if (typeof item === 'string') return [item];
      if (item && typeof item === 'object') {
        return Object.values(item).filter((v): v is string => typeof v === 'string');
      }
      return [];
    });
  }
  return [];
}

/** The text an entity is found by: name, aliases, summary, body and text-like field values. */
export function deriveSearchText(
  entity: SearchableEntity,
  /** Fields only the GM sees, or that wait for a date: their words are not searchable by anyone. */
  hiddenFieldKeys: readonly string[] = [],
): string {
  const hidden = new Set(hiddenFieldKeys);
  const fieldText = Object.entries(entity.fields)
    .filter(([key]) => !hidden.has(key))
    .flatMap(([, value]) => fieldValueText(value));
  return [
    entity.name,
    ...entity.aliases,
    entity.summary,
    // Secret blocks are the GM's alone, so their words are not searchable by anyone. Search text
    // is the same for every audience and cannot know the variables, so the words of a "show only
    // when" block are left out too, and so are the blocks that wait for an in-world date.
    richTextToPlainText(
      withoutDateSpoilerBlocks(stripConditionalBlocks(stripSecretBlocks(entity.body))),
    ),
    ...fieldText,
  ]
    .filter(Boolean)
    .join(' ')
    .slice(0, MAX_SEARCH_TEXT);
}

/** The words of every spoiler block that waits for an in-world date (or has none picked yet). */
function dateSpoilerText(doc: unknown): string {
  const parts: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const { type, content } = node as { type?: unknown; content?: unknown };
    if (
      type === SPOILER_BLOCK_NODE &&
      (spoilerRevealDay(node) !== null || spoilerDateUnset(node))
    ) {
      parts.push(richTextToPlainText(node));
      return;
    }
    if (Array.isArray(content)) content.forEach(walk);
  };
  walk(doc);
  return parts.join(' ');
}

/**
 * The words only the GM can search by (M103): what `deriveSearchText` leaves out so that the
 * search text is the same for every audience. That is the values of GM-only fields and of fields
 * that wait for a date (`hiddenFieldKeys`, from `searchHiddenFieldKeys`) and the text of
 * spoiler blocks that wait for an in-world date. Secret blocks and "show only when" blocks stay
 * out, as in the shared text. Empty when the entry has none, which is almost always.
 */
export function deriveGmSearchText(
  entity: Pick<SearchableEntity, 'body' | 'fields'>,
  hiddenFieldKeys: readonly string[],
): string {
  const hidden = new Set(hiddenFieldKeys);
  return [
    ...Object.entries(entity.fields)
      .filter(([key]) => hidden.has(key))
      .flatMap(([, value]) => fieldValueText(value)),
    dateSpoilerText(stripConditionalBlocks(stripSecretBlocks(entity.body))),
  ]
    .filter(Boolean)
    .join(' ')
    .slice(0, MAX_SEARCH_TEXT);
}
