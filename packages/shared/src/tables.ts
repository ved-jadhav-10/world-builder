import { formatDiceResult, parseDice, rollTerms, type DiceResult, type Rand } from './dice';
import {
  isGeneratorToken,
  matchEntries,
  parseCurly,
  poolHasType,
  substituteVariables,
  variableKey,
  type CurlyToken,
  type EntryPool,
  type EntryQuery,
  type NameSource,
  type PickedEntry,
} from './generators';
import {
  MIN_NAME_TRAINING,
  buildNameModel,
  generateName,
  nameWords,
  type NameModel,
} from './name-generator';
import {
  MAX_ANSWER_LENGTH,
  MAX_ASK_CHOICES,
  MAX_CHAIN_DEPTH,
  MAX_INLINE_TOKENS,
  MAX_RESULT_LENGTH,
  MAX_ROW_TEXT,
  MAX_ROW_WEIGHT,
  MAX_TABLE_ROWS,
  type TableRowInput,
} from './schemas/tables';

/**
 * Rollable tables. A row has a weight; rolling picks a position from 1 to the total weight, so
 * a table of weights 3, 3, 4 is a d10 where 1-3, 4-6 and 7-10 pick the rows. Row text can hold
 * `[[2d6]]` to roll dice in place, and `{{Other table}}` to roll another table and splice in
 * its result. Since M86 it can also pick entries of the world, ask questions and make names
 * (see generators.ts).
 */

export interface TableLike {
  id: string;
  name: string;
  rows: { weight: number; text: string }[];
}

export interface RowRange {
  from: number;
  to: number;
}

/** The roll values each row answers to, as inclusive ranges. */
export function rowRanges(rows: { weight: number }[]): RowRange[] {
  let next = 1;
  return rows.map((row) => {
    const range = { from: next, to: next + row.weight - 1 };
    next += row.weight;
    return range;
  });
}

export const totalWeight = (rows: { weight: number }[]): number =>
  rows.reduce((sum, row) => sum + row.weight, 0);

export const formatRange = (range: RowRange): string =>
  range.from === range.to ? String(range.from) : `${range.from}-${range.to}`;

/** What happened to one `[[…]]` or `{{…}}` inside a row. */
export type InlineRoll =
  | { kind: 'dice'; source: string; dice: DiceResult }
  | { kind: 'table'; source: string; result: TableRollResult }
  | { kind: 'entry'; source: string; entry: PickedEntry }
  | { kind: 'name'; source: string; name: string }
  | { kind: 'ask'; source: string; name: string; answer: string }
  /** Nothing to pick (no entry matched): a plain note, not a mistake. */
  | { kind: 'none'; source: string; reason: string }
  | { kind: 'missing'; source: string; reason: string };

/** The result as text with entries as links: a piece of plain text, or an entry to link to. */
export type ResultPart = { text: string } | { entry: PickedEntry };

export interface TableRollResult {
  tableId: string;
  tableName: string;
  /** The position rolled, 1 to the table's total weight. */
  roll: number;
  total: number;
  rowIndex: number;
  range: RowRange;
  /** The row as written. */
  text: string;
  /** The row with its inline rolls filled in (an entry shows as its name). */
  result: string;
  /** The same result in pieces, so an entry can be a link. Only there when an entry was picked. */
  parts?: ResultPart[];
  inline: InlineRoll[];
}

export type TableRollOutcome = { ok: true; result: TableRollResult } | { ok: false; error: string };

const INLINE = /\[\[([^\]]*)\]\]|\{\{([^}]*)\}\}/g;

const normaliseName = (name: string) => name.trim().toLowerCase();

// Entries travel through the text of a roll as these private-use marks, so a chain can splice a
// nested result in as a string and still know which words were an entry. They are stripped from
// everything a person types, and turned into `parts` before a result leaves this file.
const MARK_OPEN = '\uE000';
const MARK_MID = '\uE001';
const MARK_CLOSE = '\uE002';
const MARKS = /[\uE000\uE001\uE002]/g;
const stripMarks = (text: string) => text.replace(MARKS, '');
const MARKED_ENTRY = /\uE000([^\uE001]*)\uE001([^\uE002]*)\uE002/g;

function toParts(raw: string): ResultPart[] {
  const parts: ResultPart[] = [];
  let at = 0;
  for (const match of raw.matchAll(MARKED_ENTRY)) {
    if (match.index > at) parts.push({ text: raw.slice(at, match.index) });
    parts.push({ entry: { id: match[1]!, name: match[2]! } });
    at = match.index + match[0].length;
  }
  if (at < raw.length) parts.push({ text: raw.slice(at) });
  return parts;
}

/** Cuts parts to a length in characters (an entry counts by its name), ending with a mark. */
function limitParts(parts: ResultPart[], max: number): ResultPart[] {
  let used = 0;
  const out: ResultPart[] = [];
  for (const part of parts) {
    const text = 'text' in part ? part.text : part.entry.name;
    if (used + text.length > max) {
      const room = max - used;
      out.push({ text: 'text' in part && room > 0 ? `${part.text.slice(0, room)}…` : '…' });
      return out;
    }
    used += text.length;
    out.push(part);
  }
  return out;
}

const plain = (parts: ResultPart[]) =>
  parts.map((part) => ('text' in part ? part.text : part.entry.name)).join('');

export interface RollOptions {
  /** Answers to `{{ask: …}}` questions, by question. Blank ones are filled from the choices. */
  answers?: Record<string, string>;
  /**
   * The entries a generator may use: only those the person this roll is for can see. Without it,
   * `{{entry:…}}` and `{{name: entries …}}` report that there is no world to read.
   */
  pool?: EntryPool;
  /**
   * For a roll by someone who may not see every table: `find` only knows the tables they can see,
   * so a chain (or a name list) into any other table is not an error that names it. It reads the
   * same whether the table is hidden or does not exist, and shows a neutral note instead.
   */
  neutralUnseen?: boolean;
}

/** What a chain into a table the roller cannot see shows, so the result tells them nothing. */
export const UNSEEN_TABLE_NOTE = 'Nothing comes up';

/** A question a table asks before it is rolled. */
export interface TableQuestion {
  name: string;
  /** What can be answered, or null when it is free text. */
  choices: string[] | null;
}

/** The plain words of a row, with `[[…]]` and `{{…}}` taken out, for a list of choices. */
const rowWords = (text: string) =>
  text
    .replace(/\{\{[^}]*\}\}|\[\[[^\]]*\]\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function choicesFrom(table: TableLike | undefined): string[] | null {
  if (!table) return null;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const row of table.rows) {
    const text = rowWords(row.text);
    if (!text || seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    out.push(text);
    if (out.length >= MAX_ASK_CHOICES) break;
  }
  return out.length > 0 ? out : null;
}

/**
 * The questions a table asks (in its rows and in the tables it chains to by name), in order, each
 * once. A question's choices come from its list, from the table it names, or from a table of the
 * same name; with none of those it is free text.
 */
export function collectQuestions(
  table: TableLike,
  find: (name: string) => TableLike | undefined = () => undefined,
): TableQuestion[] {
  const questions = new Map<string, TableQuestion>();
  const visit = (current: TableLike, path: string[]) => {
    for (const row of current.rows) {
      for (const match of row.text.matchAll(/\{\{([^}]*)\}\}/g)) {
        const token = parseCurly(match[1]!);
        if (token.kind === 'ask') {
          const key = variableKey(token.name);
          if (questions.has(key)) continue;
          const fromTable = token.listTable ? find(token.listTable) : undefined;
          // A single word after the bar that is no table is a list of one.
          const list = token.list ?? (token.listTable && !fromTable ? [token.listTable] : null);
          questions.set(key, {
            name: token.name,
            choices: list ?? choicesFrom(fromTable ?? find(token.name)),
          });
        } else if (token.kind === 'table' && path.length < MAX_CHAIN_DEPTH) {
          const other = find(token.name);
          if (other && !path.includes(other.id) && other.id !== current.id) {
            visit(other, [...path, current.id]);
          }
        }
      }
    }
  };
  visit(table, []);
  return [...questions.values()];
}

interface Run {
  rand: Rand;
  find: (name: string) => TableLike | undefined;
  answers: Map<string, string>;
  pool: EntryPool | undefined;
  neutralUnseen: boolean;
  /** How many more dice and `{{…}}` pieces this roll may work out. */
  budget: number;
  models: Map<string, NameModel | string>;
}

interface Rolled {
  result: TableRollResult;
  /** The result with entries still marked, for splicing into a row that chained to this table. */
  raw: string;
}

/**
 * Rolls a table. `find` looks other tables up by name for chaining; it should return only
 * tables the roller may use. A chain that loops back or goes too deep stays as plain text.
 * `options` carries answers to questions and the entries a generator may read.
 */
export function rollTable(
  table: TableLike,
  rand: Rand,
  find: (name: string) => TableLike | undefined = () => undefined,
  path: string[] = [],
  options: RollOptions = {},
): TableRollOutcome {
  const answers = new Map<string, string>();
  for (const [name, value] of Object.entries(options.answers ?? {})) {
    const clean = stripMarks(value).trim().slice(0, MAX_ANSWER_LENGTH);
    if (clean) answers.set(variableKey(name), clean);
  }
  // A question left blank is answered at random from its choices, so $Name always has a value.
  for (const question of collectQuestions(table, find)) {
    const key = variableKey(question.name);
    if (!answers.has(key) && question.choices && question.choices.length > 0) {
      answers.set(key, question.choices[rand(question.choices.length)]!);
    }
  }
  const run: Run = {
    rand,
    find,
    answers,
    pool: options.pool,
    neutralUnseen: options.neutralUnseen === true,
    budget: MAX_INLINE_TOKENS,
    models: new Map(),
  };
  const outcome = rollRow(table, run, path);
  return outcome.ok ? { ok: true, result: outcome.rolled.result } : outcome;
}

function rollRow(
  table: TableLike,
  run: Run,
  path: string[],
): { ok: true; rolled: Rolled } | { ok: false; error: string } {
  const total = totalWeight(table.rows);
  if (table.rows.length === 0 || total < 1) {
    return { ok: false, error: `“${table.name}” has no rows to roll` };
  }
  const roll = run.rand(total) + 1;
  const ranges = rowRanges(table.rows);
  const rowIndex = ranges.findIndex((range) => roll >= range.from && roll <= range.to);
  const row = table.rows[rowIndex]!;
  const here = [...path, table.id];

  const inline: InlineRoll[] = [];
  const text = stripMarks(row.text).replace(
    INLINE,
    (match, dice: string | undefined, curly: string | undefined) => {
      if (run.budget <= 0) {
        inline.push({ kind: 'missing', source: match, reason: 'Too much to work out in one roll' });
        return match;
      }
      run.budget--;
      if (dice !== undefined) {
        const parsed = parseDice(dice);
        if (!parsed.ok) {
          inline.push({ kind: 'missing', source: match, reason: parsed.error });
          return match;
        }
        const rolled = rollTerms(parsed.terms, run.rand);
        inline.push({ kind: 'dice', source: match, dice: rolled });
        return String(rolled.total);
      }
      return expandCurly(match, curly ?? '', run, here, inline);
    },
  );

  const parts = limitParts(toParts(text.trim()), MAX_RESULT_LENGTH);
  return {
    ok: true,
    rolled: {
      raw: text,
      result: {
        tableId: table.id,
        tableName: table.name,
        roll,
        total,
        rowIndex,
        range: ranges[rowIndex]!,
        text: row.text,
        result: plain(parts),
        ...(parts.some((part) => 'entry' in part) ? { parts } : {}),
        inline,
      },
    },
  };
}

function expandCurly(
  match: string,
  inner: string,
  run: Run,
  here: string[],
  inline: InlineRoll[],
): string {
  const missing = (reason: string) => {
    inline.push({ kind: 'missing', source: match, reason });
    return match;
  };

  // A table whose name looks like one of the new tokens ("Name: Elves") still works as a table.
  let token: CurlyToken =
    isGeneratorToken(inner) && run.find(inner)
      ? { kind: 'table', name: inner.trim() }
      : parseCurly(inner);
  if (token.kind === 'error') return missing(token.message);

  if (token.kind === 'ask') {
    const answer = run.answers.get(variableKey(token.name));
    if (answer === undefined) return missing(`No answer to “${token.name}”`);
    inline.push({ kind: 'ask', source: match, name: token.name, answer });
    return '';
  }
  if (token.kind === 'var') {
    const answer = run.answers.get(variableKey(token.name));
    if (answer === undefined) {
      return missing(`No answer to “${token.name}”: ask it with {{ask: ${token.name}}}`);
    }
    return answer;
  }

  // The rest may use $variables in their words.
  const filled = substituteVariables(inner, run.answers);
  if (!filled.ok) return missing(`No answer to “${filled.missing}”`);
  if (filled.text !== inner) token = parseCurly(filled.text);
  if (token.kind === 'error') return missing(token.message);

  if (token.kind === 'table') {
    const other = run.find(token.name);
    if (!other && run.neutralUnseen) {
      inline.push({ kind: 'none', source: match, reason: UNSEEN_TABLE_NOTE });
      return `(${UNSEEN_TABLE_NOTE.toLowerCase()})`;
    }
    if (!other) return missing(`No table called “${token.name}”`);
    if (here.includes(other.id) || here.length >= MAX_CHAIN_DEPTH) {
      return missing('Tables chain back to themselves');
    }
    const nested = rollRow(other, run, here);
    if (!nested.ok) return missing(nested.error);
    inline.push({ kind: 'table', source: match, result: nested.rolled.result });
    return nested.rolled.raw;
  }

  if (token.kind === 'entry') {
    const found = pickEntry(token.query, run);
    if ('error' in found) return missing(found.error);
    if ('none' in found) {
      inline.push({ kind: 'none', source: match, reason: found.none });
      return `(${found.none.toLowerCase()})`;
    }
    inline.push({ kind: 'entry', source: match, entry: found.entry });
    return `${MARK_OPEN}${found.entry.id}${MARK_MID}${stripMarks(found.entry.name)}${MARK_CLOSE}`;
  }

  if (token.kind === 'name') {
    const made = makeName(token.from, run);
    // A name list from a table the roller cannot see reads like a chain into one: a neutral note.
    if ('unseen' in made) {
      inline.push({ kind: 'none', source: match, reason: UNSEEN_TABLE_NOTE });
      return `(${UNSEEN_TABLE_NOTE.toLowerCase()})`;
    }
    if ('error' in made) return missing(made.error);
    inline.push({ kind: 'name', source: match, name: made.name });
    return made.name;
  }
  return missing('Not understood');
}

function pickEntry(
  query: EntryQuery,
  run: Run,
): { entry: PickedEntry } | { none: string } | { error: string } {
  if (!run.pool) return { error: 'There is no world to read entries from here' };
  if (!poolHasType(run.pool, query.type)) return { error: `No entry type called “${query.type}”` };
  const matches = matchEntries(run.pool, query);
  if (matches.length === 0) return { none: 'No matching entry' };
  const chosen = matches[run.rand(matches.length)]!;
  return { entry: { id: chosen.id, name: chosen.name } };
}

function makeName(
  from: NameSource,
  run: Run,
): { name: string } | { error: string } | { unseen: true } {
  const key = from.kind === 'table' ? `table:${normaliseName(from.name)}` : JSON.stringify(from);
  let model = run.models.get(key);
  if (model === undefined) {
    let words: string[];
    let label: string;
    if (from.kind === 'table') {
      const source = run.find(from.name);
      if (!source) {
        return run.neutralUnseen ? { unseen: true } : { error: `No table called “${from.name}”` };
      }
      label = `“${source.name}”`;
      words = nameWords(source.rows.map((row) => row.text));
    } else {
      if (!run.pool) return { error: 'There is no world to read entries from here' };
      if (!poolHasType(run.pool, from.query.type)) {
        return { error: `No entry type called “${from.query.type}”` };
      }
      label = `those ${from.query.type} entries`;
      words = nameWords(matchEntries(run.pool, from.query).map((entry) => entry.name));
    }
    model =
      words.length < MIN_NAME_TRAINING
        ? `Needs at least ${MIN_NAME_TRAINING} names in ${label} to learn from (found ${words.length})`
        : buildNameModel(words);
    run.models.set(key, model);
  }
  if (typeof model === 'string') return { error: model };
  return { name: generateName(model, run.rand).name };
}

/** A lookup by name (case-insensitive) over some tables, for `rollTable`'s chaining. */
export function tableFinder(tables: TableLike[]): (name: string) => TableLike | undefined {
  const byName = new Map<string, TableLike>();
  for (const table of tables) {
    const key = normaliseName(table.name);
    if (!byName.has(key)) byName.set(key, table);
  }
  return (name) => byName.get(normaliseName(name));
}

/** A one-line account of a roll, for the log. */
export function describeTableRoll(result: TableRollResult): string {
  return `${result.tableName}: ${result.result}`;
}

export function describeDiceRoll(result: DiceResult): string {
  return `${result.expression} → ${formatDiceResult(result)}`;
}

// ---- Importing ---------------------------------------------------------------------------------

export interface TableImport {
  rows: TableRowInput[];
  /** Lines that were skipped or changed, for showing to the person importing. */
  notes: string[];
}

/** Splits one line of comma- or tab-separated values, with "quoted, fields" and "" escapes. */
function splitLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!;
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === delimiter) {
      cells.push(cell);
      cell = '';
    } else cell += char;
  }
  cells.push(cell);
  return cells.map((c) => c.trim());
}

const RANGE_CELL = /^(\d+)\s*[-–—]\s*(\d+)$|^(\d+)$/;
const HEADER_CELL = /^(d\d+|d%|roll|range|weight|result|text)$/i;

/**
 * Reads rows pasted from a spreadsheet or file. Each line is either `range,text` (`1-3,Rain`,
 * `4,Fog`: a range's width is the row's weight, a single number weighs 1), `weight,text` when
 * the header says `weight`, or just the text (weight 1). Commas or tabs both work.
 */
export function parseTableText(input: string): TableImport {
  const lines = input.split(/\r?\n/).filter((line) => line.trim() !== '');
  const notes: string[] = [];
  if (lines.length === 0) return { rows: [], notes };
  const delimiter = lines.some((line) => line.includes('\t')) ? '\t' : ',';

  let weightColumn = false;
  const first = splitLine(lines[0]!, delimiter);
  if (first.length > 1 && HEADER_CELL.test(first[0]!) && !RANGE_CELL.test(first[0]!)) {
    weightColumn = /^weight$/i.test(first[0]!);
    lines.shift();
  }

  const rows: TableRowInput[] = [];
  lines.forEach((line, index) => {
    const cells = splitLine(line, delimiter);
    let weight = 1;
    let text = cells.join(delimiter === '\t' ? '\t' : ', ');
    const match = cells.length > 1 ? RANGE_CELL.exec(cells[0]!) : null;
    if (match) {
      text = cells.slice(1).join(delimiter === '\t' ? '\t' : ', ');
      if (match[3] !== undefined) weight = weightColumn ? Number(match[3]) : 1;
      else {
        const from = Number(match[1]);
        const to = Number(match[2]);
        weight = to >= from ? to - from + 1 : 1;
        if (to < from) notes.push(`Line ${index + 1}: the range runs backwards, so it counts as 1`);
      }
    }
    text = text.trim();
    if (!text) {
      notes.push(`Line ${index + 1}: no text, skipped`);
      return;
    }
    if (weight < 1) {
      notes.push(`Line ${index + 1}: a weight of 0 counts as 1`);
      weight = 1;
    }
    if (weight > MAX_ROW_WEIGHT) {
      notes.push(`Line ${index + 1}: the weight was cut to ${MAX_ROW_WEIGHT}`);
      weight = MAX_ROW_WEIGHT;
    }
    if (text.length > MAX_ROW_TEXT) {
      notes.push(`Line ${index + 1}: the text was cut to ${MAX_ROW_TEXT} characters`);
      text = text.slice(0, MAX_ROW_TEXT);
    }
    rows.push({ weight, text });
  });
  if (rows.length > MAX_TABLE_ROWS) {
    notes.push(`Only the first ${MAX_TABLE_ROWS} rows were kept`);
    rows.length = MAX_TABLE_ROWS;
  }
  return { rows, notes };
}
