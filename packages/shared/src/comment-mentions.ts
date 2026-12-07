/*
 * People mentioned in a comment. The stored text holds a mention as `@[Display Name](user:<id>)`,
 * inside the body itself, so the words and the mentions can never drift apart (an edit that
 * removes the name removes the mention). The server checks every token on the way in and turns
 * the ones that name nobody it may notify into plain `@Name` text; a stored body therefore only
 * holds tokens for real members who could see what was being discussed.
 *
 * The box people type in shows plain `@Name`; `tokensToDisplay` and `displayToTokens` convert
 * between the two. Nothing here knows about email addresses: a mention carries a name and an id.
 */

/** `@[Name](user:id)`. Names cannot hold brackets, parentheses or line breaks. */
const TOKEN = /@\[([^[\]()\n]{1,80})\]\(user:([A-Za-z0-9_-]{1,200})\)/g;

/** A name as it may appear inside a mention token. */
export const mentionName = (name: string): string =>
  name
    .replace(/[[\]()\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'Someone';

export const commentMentionToken = (id: string, name: string): string =>
  `@[${mentionName(name)}](user:${id})`;

export interface CommentMention {
  id: string;
  name: string;
  /** Offsets of the whole token in the body. */
  start: number;
  end: number;
}

/** Every mention token in a body, in order (the same person can appear more than once). */
export function parseCommentMentions(body: string): CommentMention[] {
  return [...body.matchAll(TOKEN)].map((match) => ({
    id: match[2]!,
    name: match[1]!,
    start: match.index,
    end: match.index + match[0].length,
  }));
}

/** The people a body mentions, once each, in order of first mention. */
export function mentionedUserIds(body: string): string[] {
  return [...new Set(parseCommentMentions(body).map((m) => m.id))];
}

export type CommentSegment =
  { type: 'text'; text: string } | { type: 'mention'; id: string; name: string };

/** A body cut into plain text and mentions, for drawing the mentions highlighted. */
export function splitCommentBody(body: string): CommentSegment[] {
  const segments: CommentSegment[] = [];
  let at = 0;
  for (const mention of parseCommentMentions(body)) {
    if (mention.start > at) segments.push({ type: 'text', text: body.slice(at, mention.start) });
    segments.push({ type: 'mention', id: mention.id, name: mention.name });
    at = mention.end;
  }
  if (at < body.length) segments.push({ type: 'text', text: body.slice(at) });
  return segments;
}

/** The body as plain words, each mention as `@Name`, for excerpts and notifications. */
export const commentPlainText = (body: string): string =>
  body.replace(TOKEN, (_all, name: string) => `@${name}`);

/**
 * Checks every token against the people who may be mentioned (`names` maps a user id to their
 * current name). A token for someone else is kept as plain `@Name` text; a token for a person
 * on the list is rewritten with the name the server knows, so a made-up name cannot be attached
 * to a real id. Returns the cleaned body and the people mentioned, once each.
 */
export function normalizeCommentMentions(
  body: string,
  names: ReadonlyMap<string, string>,
): { body: string; ids: string[] } {
  const ids = new Set<string>();
  const cleaned = body.replace(TOKEN, (_all, name: string, id: string) => {
    const known = names.get(id);
    if (known === undefined) return `@${name}`;
    ids.add(id);
    return commentMentionToken(id, known);
  });
  return { body: cleaned, ids: [...ids] };
}

export interface MentionPerson {
  id: string;
  name: string;
}

/** The body as typed (`@Name`), and the people its tokens named, so editing can keep them. */
export function tokensToDisplay(body: string): { text: string; people: MentionPerson[] } {
  const people = new Map<string, MentionPerson>();
  for (const mention of parseCommentMentions(body)) {
    people.set(mention.id, { id: mention.id, name: mention.name });
  }
  return { text: commentPlainText(body), people: [...people.values()] };
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Turns the typed `@Name` of each picked person back into a token. Longer names go first, so
 * `@Ann Lee` is not read as `@Ann`; a name must end at a word boundary, so `@Anna` is not `@Ann`.
 * Two people with the same name cannot be told apart; the first one picked wins.
 */
export function displayToTokens(text: string, people: readonly MentionPerson[]): string {
  const byName = new Map<string, MentionPerson>();
  for (const person of people) {
    const name = mentionName(person.name);
    if (!byName.has(name.toLowerCase())) byName.set(name.toLowerCase(), { ...person, name });
  }
  if (byName.size === 0) return text;
  const names = [...byName.values()].map((p) => p.name).sort((a, b) => b.length - a.length);
  const pattern = new RegExp(
    `(^|[^\\p{L}\\p{N}_])@(${names.map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}_])`,
    'giu',
  );
  return text.replace(pattern, (_all, before: string, name: string) => {
    const person = byName.get(name.toLowerCase())!;
    return `${before}${commentMentionToken(person.id, person.name)}`;
  });
}

/**
 * The `@word` being typed at the caret, for the picker: where it starts (at the `@`) and what
 * has been typed after it. Null when the caret is not inside one. The `@` must start the text or
 * follow a space or line break, so an email address typed in a comment does not open the picker.
 */
export function mentionQueryAt(
  text: string,
  caret: number,
): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = /(^|\s)@([^\s@]{0,40}(?: [^\s@]{0,40})?)$/u.exec(before);
  if (!match) return null;
  return { start: caret - match[2]!.length - 1, query: match[2]! };
}
