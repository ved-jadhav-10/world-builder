import {
  commentPlainText,
  displayToTokens,
  mentionedUserIds,
  normalizeCommentMentions,
  parseCommentMentions,
} from './comment-mentions';

/*
 * The text of a party board post (M101). It is plain text. Paragraphs are separated by a blank
 * line, and a single line break stays a line break. Two things in it are more than words:
 *
 * - a mention of a member, `@[Name](user:<id>)`, the same token comments use (comment-mentions.ts);
 * - a link to an entry, `[[entry:<id>]]`, which holds only the entry's id. The name is never
 *   stored: the server looks it up for each reader, so someone who cannot see the entry sees no
 *   name for it, and a renamed entry reads right everywhere.
 *
 * The box people type in shows `@Name` and `[[Entry name]]`; `tokensToBoardDisplay` and
 * `displayToBoardTokens` convert between that and the stored form. Nothing here renders HTML:
 * the page draws the segments as text, so a post can never carry markup.
 */

const ENTRY_TOKEN = /\[\[entry:([0-9A-Fa-f-]{36})\]\]/g;

export const boardEntryToken = (id: string): string => `[[entry:${id}]]`;

/** What stands where a link to an entry the reader cannot open would be. */
export const HIDDEN_ENTRY_TEXT = 'an entry you cannot open';

/** The entries a body links to, once each, in order of first mention. */
export function boardEntryIds(body: string): string[] {
  return [...new Set([...body.matchAll(ENTRY_TOKEN)].map((m) => m[1]!.toLowerCase()))];
}

/** The members a body mentions, once each. */
export const boardMentionedIds = (body: string): string[] => mentionedUserIds(body);

/** Line breaks as `\n`, and no more than one blank line in a row. */
export const tidyBoardText = (text: string): string =>
  text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n');

/**
 * Checks a body on its way in. A mention of someone not in `people` (a user id to name) becomes
 * plain `@Name` text, and one that is kept is given the name the server knows. A link to an
 * entry that is not in `entries` (the ids the writer may see) becomes plain words, so nothing
 * stored points at an entry the writer could not open. Returns the cleaned body and the ids kept.
 */
export function normalizeBoardBody(
  body: string,
  allowed: { people: ReadonlyMap<string, string>; entries: ReadonlySet<string> },
): { body: string; mentioned: string[]; linked: string[] } {
  const { body: withPeople, ids: mentioned } = normalizeCommentMentions(
    tidyBoardText(body),
    allowed.people,
  );
  const linked = new Set<string>();
  const cleaned = withPeople.replace(ENTRY_TOKEN, (_all, id: string) => {
    const key = id.toLowerCase();
    if (!allowed.entries.has(key)) return 'an entry';
    linked.add(key);
    return boardEntryToken(key);
  });
  return { body: cleaned, mentioned, linked: [...linked] };
}

export type BoardSegment =
  | { type: 'text'; text: string }
  | { type: 'break' }
  | { type: 'mention'; id: string; name: string }
  | { type: 'entry'; id: string };

/** A body as paragraphs, each a list of text, line breaks, mentions and entry links. */
export function splitBoardBody(body: string): BoardSegment[][] {
  const paragraphs = tidyBoardText(body)
    .split(/\n{2,}/)
    .map((p) => p.replace(/^\n+|\n+$/g, ''))
    .filter((p) => p.trim() !== '');
  return paragraphs.map((paragraph) => {
    const segments: BoardSegment[] = [];
    const text = (value: string) => {
      value.split('\n').forEach((line, index) => {
        if (index > 0) segments.push({ type: 'break' });
        if (line !== '') segments.push({ type: 'text', text: line });
      });
    };
    // Mentions and entry links, in the order they stand in the paragraph.
    const found: { start: number; end: number; segment: BoardSegment }[] = [];
    for (const mention of parseCommentMentions(paragraph)) {
      found.push({
        start: mention.start,
        end: mention.end,
        segment: { type: 'mention', id: mention.id, name: mention.name },
      });
    }
    for (const match of paragraph.matchAll(ENTRY_TOKEN)) {
      found.push({
        start: match.index,
        end: match.index + match[0].length,
        segment: { type: 'entry', id: match[1]!.toLowerCase() },
      });
    }
    found.sort((a, b) => a.start - b.start);
    let at = 0;
    for (const item of found) {
      if (item.start < at) continue;
      if (item.start > at) text(paragraph.slice(at, item.start));
      segments.push(item.segment);
      at = item.end;
    }
    if (at < paragraph.length) text(paragraph.slice(at));
    return segments;
  });
}

/**
 * The body as plain words, for an excerpt: mentions as `@Name`, and each entry link as that
 * entry's name if `nameOf` knows it for this reader, else `HIDDEN_ENTRY_TEXT`.
 */
export function boardPlainText(
  body: string,
  nameOf: (entryId: string) => string | null = () => null,
): string {
  return commentPlainText(body).replace(
    ENTRY_TOKEN,
    (_all, id: string) => nameOf(id.toLowerCase()) ?? HIDDEN_ENTRY_TEXT,
  );
}

/** The name shown inside a typed `[[...]]`. */
export const boardEntryLabel = (name: string): string =>
  name
    .replace(/[[\]\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'entry';

export interface BoardPickedEntry {
  id: string;
  name: string;
}

/**
 * The body as typed: `@Name` for a mention and `[[Name]]` for an entry link whose name is in
 * `names` (an id to name). A link the reader cannot name is left as its token, so editing the
 * post does not lose it.
 */
export function tokensToBoardDisplay(
  body: string,
  names: Readonly<Record<string, string>>,
): { text: string; people: { id: string; name: string }[]; entries: BoardPickedEntry[] } {
  const entries = new Map<string, BoardPickedEntry>();
  const text = commentPlainText(body).replace(ENTRY_TOKEN, (all, id: string) => {
    const key = id.toLowerCase();
    const name = names[key];
    if (name === undefined) return all;
    const label = boardEntryLabel(name);
    entries.set(key, { id: key, name: label });
    return `[[${label}]]`;
  });
  const people = new Map<string, { id: string; name: string }>();
  for (const mention of parseCommentMentions(body)) {
    people.set(mention.id, { id: mention.id, name: mention.name });
  }
  return { text, people: [...people.values()], entries: [...entries.values()] };
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Turns the typed `[[Name]]` of each picked entry back into its token. Mentions are turned back
 * by `displayToTokens` in comment-mentions.ts, which the caller runs as well.
 */
export function displayToBoardEntryTokens(
  text: string,
  entries: readonly BoardPickedEntry[],
): string {
  if (entries.length === 0) return text;
  const byName = new Map<string, BoardPickedEntry>();
  for (const entry of entries) {
    const label = boardEntryLabel(entry.name);
    if (!byName.has(label)) byName.set(label, { id: entry.id, name: label });
  }
  const pattern = new RegExp(
    `\\[\\[(${[...byName.keys()]
      .sort((a, b) => b.length - a.length)
      .map(escapeRegExp)
      .join('|')})\\]\\]`,
    'g',
  );
  return text.replace(pattern, (_all, name: string) => boardEntryToken(byName.get(name)!.id));
}

/**
 * The typed box turned into the stored body: `[[Name]]` of each picked entry becomes its link
 * and `@Name` of each person its mention. Entries go first, so a name with an `@` in it is not
 * read as a mention.
 */
export function displayToBoardBody(
  text: string,
  people: readonly { id: string; name: string }[],
  entries: readonly BoardPickedEntry[],
): string {
  return displayToTokens(displayToBoardEntryTokens(text, entries), people);
}

/**
 * A few words of `text` around the first place one of `terms` (lower-case words; a match may be
 * the start of a word, as in the search) appears, cut at word edges and marked with … where text
 * was left out. With no match the text starts the snippet.
 */
export function boardSnippet(text: string, terms: readonly string[], max = 140): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const lower = flat.toLowerCase();
  const at = terms.reduce((best, term) => {
    const found = term ? lower.indexOf(term) : -1;
    return found >= 0 && (best < 0 || found < best) ? found : best;
  }, -1);
  let start = at <= 0 ? 0 : Math.max(0, at - Math.floor(max / 3));
  if (start > 0) {
    const space = flat.indexOf(' ', start);
    if (space >= 0 && space < at) start = space + 1;
  }
  let end = Math.min(flat.length, start + max);
  if (end < flat.length) {
    const space = flat.lastIndexOf(' ', end);
    if (space > start + max / 2) end = space;
  }
  return `${start > 0 ? '…' : ''}${flat.slice(start, end).trim()}${end < flat.length ? '…' : ''}`;
}
