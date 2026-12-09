/**
 * The `{{…}}` things a table row can hold beyond `{{Other table}}`:
 *
 *   {{entry: Creature}}                      an entry of the world (a type), by name as a link
 *   {{entry: Creature #forest}}              … tagged forest (more tags narrow it further)
 *   {{entry: Creature where Habitat = bog}}  … whose field has that value (`~` for "contains")
 *   {{ask: Culture}}                         asks the roller first; its choices are the rows of a
 *                                            table called Culture, if there is one
 *   {{ask: Culture | Elvish, Dwarven}}       … or a list written here (or `| Some table`)
 *   {{$Culture}} and $Culture                the answer, in a row, a chained table or a filter
 *   {{name: Elvish names}}                   a new name in the style of the names in that table
 *   {{name: entries Character #elf}}         … or in the style of the names of entries
 *
 * Parsing is pure and never throws: a malformed token comes back as `{ kind: 'error' }` with
 * words that can be shown to the person writing the table.
 */

export interface EntryQuery {
  /** The entry type, by name or key. */
  type: string;
  /** Lower-case tag names an entry must all have. */
  tags: string[];
  /** A field the entry must have a value in: `is` means equal to it, `has` means contains it. */
  field: { name: string; op: 'is' | 'has'; value: string } | null;
}

export type NameSource = { kind: 'table'; name: string } | { kind: 'entries'; query: EntryQuery };

export type CurlyToken =
  | { kind: 'table'; name: string }
  | { kind: 'var'; name: string }
  | { kind: 'ask'; name: string; list: string[] | null; listTable: string | null }
  | { kind: 'entry'; query: EntryQuery }
  | { kind: 'name'; from: NameSource }
  | { kind: 'error'; message: string };

/** What a variable is called when looked up: trimmed, one space between words, lower case. */
export const variableKey = (name: string): string => name.trim().replace(/\s+/g, ' ').toLowerCase();

const KEYWORD = /^\s*(entry|ask|name)\s*:\s*([\s\S]*)$/i;
const VARIABLE_TOKEN = /^\s*\$([\s\S]+?)\s*$/;
const VARIABLE_IN_TEXT = /\$\(([^)]+)\)|\$([\p{L}\p{N}_-]+)/gu;

/** Whether the inside of `{{…}}` is one of the new kinds rather than a table's name. */
export const isGeneratorToken = (inner: string): boolean =>
  KEYWORD.test(inner) || VARIABLE_TOKEN.test(inner);

/**
 * Puts answers in place of `$Name` and `$(Two words)`. Gives the name of the first variable that
 * has no answer when there is one.
 */
export function substituteVariables(
  text: string,
  answers: ReadonlyMap<string, string>,
): { ok: true; text: string } | { ok: false; missing: string } {
  let missing: string | null = null;
  const out = text.replace(VARIABLE_IN_TEXT, (all, spaced: string | undefined, word?: string) => {
    const name = (spaced ?? word ?? '').trim();
    const value = answers.get(variableKey(name));
    if (value === undefined) {
      missing ??= name;
      return all;
    }
    return value;
  });
  return missing === null ? { ok: true, text: out } : { ok: false, missing };
}

const unquote = (value: string) => {
  const trimmed = value.trim();
  const match = /^"([^"]*)"$|^'([^']*)'$/.exec(trimmed);
  return match ? (match[1] ?? match[2] ?? '').trim() : trimmed;
};

/**
 * Reads `Creature #forest #night where Habitat = bog`: the type, tags (a tag with spaces is
 * quoted: `#"deep forest"`), and one field condition at the end.
 */
export function parseEntryQuery(args: string): EntryQuery | { error: string } {
  const text = args.trim();
  if (!text) return { error: 'Say which kind of entry, such as {{entry: Creature}}' };
  const stop = /(?:^|\s)(?=#|where(?:\s|$))/i.exec(text);
  const type = (stop ? text.slice(0, stop.index) : text).trim();
  if (!type) return { error: 'Say which kind of entry first, then its tags: Creature #forest' };
  const query: EntryQuery = { type, tags: [], field: null };
  let rest = stop ? text.slice(stop.index).trim() : '';
  while (rest) {
    if (rest.startsWith('#')) {
      const match = /^#(?:"([^"]+)"|([^\s#]+))\s*/.exec(rest);
      if (!match) return { error: 'A tag needs a name after the #' };
      query.tags.push((match[1] ?? match[2]!).trim().toLowerCase());
      rest = rest.slice(match[0].length);
      continue;
    }
    if (/^where$/i.test(rest)) return { error: 'A field condition looks like: where Habitat = bog' };
    const where = /^where\s+([\s\S]+)$/i.exec(rest);
    if (!where) return { error: `I did not understand “${rest.slice(0, 30)}”` };
    const clause = /^(.+?)\s*(=|~|\bis\b|\bcontains\b|\bhas\b)\s*([\s\S]+)$/i.exec(where[1]!);
    if (!clause) return { error: 'A field condition looks like: where Habitat = bog' };
    const value = unquote(clause[3]!);
    if (!value) return { error: 'A field condition needs a value after the =' };
    const op = clause[2]!.toLowerCase();
    query.field = {
      name: unquote(clause[1]!),
      op: op === '=' || op === 'is' ? 'is' : 'has',
      value,
    };
    rest = '';
  }
  return query;
}

/** Reads the inside of one `{{…}}`. Variables in a keyword token's text must be filled in first. */
export function parseCurly(inner: string): CurlyToken {
  const variable = VARIABLE_TOKEN.exec(inner);
  if (variable) return { kind: 'var', name: variable[1]!.replace(/^\((.*)\)$/, '$1').trim() };
  const keyword = KEYWORD.exec(inner);
  if (!keyword) {
    const name = inner.trim();
    return name ? { kind: 'table', name } : { kind: 'error', message: 'Empty braces' };
  }
  const word = keyword[1]!.toLowerCase();
  const args = keyword[2]!.trim();

  if (word === 'entry') {
    const query = parseEntryQuery(args);
    return 'error' in query ? { kind: 'error', message: query.error } : { kind: 'entry', query };
  }

  if (word === 'ask') {
    const [question = '', ...afterBar] = args.split('|');
    const name = question.trim();
    if (!name) return { kind: 'error', message: 'Say what to ask, such as {{ask: Culture}}' };
    if (afterBar.length === 0) return { kind: 'ask', name, list: null, listTable: null };
    const choices = afterBar.join('|').trim();
    if (!choices) return { kind: 'error', message: 'Nothing after the | in this question' };
    // One word or phrase with no comma is a table's name; a list has commas.
    if (!choices.includes(',') && /\p{L}/u.test(choices)) {
      return { kind: 'ask', name, list: null, listTable: choices };
    }
    const list = [
      ...new Set(
        choices
          .split(',')
          .map((c) => c.trim())
          .filter(Boolean),
      ),
    ];
    return { kind: 'ask', name, list, listTable: null };
  }

  // name:
  if (!args) {
    return {
      kind: 'error',
      message: 'Say which names to learn from, such as {{name: Elvish names}}',
    };
  }
  const entries = /^entries(?:\s+([\s\S]*))?$/i.exec(args);
  if (entries) {
    const query = parseEntryQuery(entries[1] ?? '');
    return 'error' in query
      ? { kind: 'error', message: query.error }
      : { kind: 'name', from: { kind: 'entries', query } };
  }
  return { kind: 'name', from: { kind: 'table', name: args } };
}

// ---- The world's entries, as a roll sees them -----------------------------------------------------

/** An entry as a generator may see it: only what the person rolling is allowed to see. */
export interface EntryRecord {
  id: string;
  name: string;
  /** Names the entry's type goes by, lower case (its name and its key). */
  typeKeys: string[];
  /** Lower-case tag names. */
  tags: string[];
  /** Field values by lower-case label and key, each as the list of values it holds. */
  fields: Record<string, string[]>;
}

export interface EntryPool {
  /** Every type that exists, each with the names it goes by (lower case). */
  types: string[][];
  entries: EntryRecord[];
}

export interface PickedEntry {
  id: string;
  name: string;
}

const singular = (word: string) =>
  word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word;
const sameWord = (a: string, b: string) => singular(a.toLowerCase()) === singular(b.toLowerCase());
const norm = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

/** Whether the type of a query exists in the pool (so a typo is told apart from "no match"). */
export const poolHasType = (pool: EntryPool, type: string): boolean =>
  pool.types.some((keys) => keys.some((key) => sameWord(key, norm(type))));

export function matchEntries(pool: EntryPool, query: EntryQuery): EntryRecord[] {
  const type = norm(query.type);
  const tags = query.tags.map(norm);
  const field = query.field;
  const wanted = field ? norm(field.value) : '';
  return pool.entries.filter((entry) => {
    if (!entry.typeKeys.some((key) => sameWord(key, type))) return false;
    if (!tags.every((tag) => entry.tags.includes(tag))) return false;
    if (!field) return true;
    const values = entry.fields[norm(field.name)];
    if (!values) return false;
    return field.op === 'is'
      ? values.some((value) => norm(value) === wanted)
      : values.some((value) => norm(value).includes(wanted));
  });
}

// ---- Checking a row for the editor ------------------------------------------------------------------

/**
 * Plain-language problems in the text of one row, for the table editor: a dice expression that
 * does not parse, braces that never close, or a `{{entry:…}}`, `{{ask:…}}` or `{{name:…}}` that
 * cannot be read. Nothing here stops a table from being saved.
 */
export function describeProblems(
  text: string,
  checkDice: (expression: string) => string | null,
): string[] {
  const problems: string[] = [];
  const opens = (text.match(/\{\{/g) ?? []).length;
  const closes = (text.match(/\}\}/g) ?? []).length;
  if (opens !== closes) problems.push('A {{ is missing its }} (or the other way round)');
  const openDice = (text.match(/\[\[/g) ?? []).length;
  const closeDice = (text.match(/\]\]/g) ?? []).length;
  if (openDice !== closeDice) problems.push('A [[ is missing its ]] (or the other way round)');
  for (const match of text.matchAll(/\[\[([^\]]*)\]\]/g)) {
    const problem = checkDice(match[1]!);
    if (problem) problems.push(`[[${match[1]}]]: ${problem}`);
  }
  for (const match of text.matchAll(/\{\{([^}]*)\}\}/g)) {
    const token = parseCurly(match[1]!);
    if (token.kind === 'error') problems.push(`{{${match[1]}}}: ${token.message}`);
  }
  return problems;
}
