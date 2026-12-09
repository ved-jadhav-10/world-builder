import type { Rand } from './dice';

/**
 * Makes new names in the style of a list of names. A small character-level Markov model: it learns
 * which letter tends to follow the last two (or the last one, when two were never seen) and walks
 * from a start marker to an end marker. Pure; the random source is passed in, so tests are seeded.
 */

/** Learning stops after this many different words, so a huge world cannot make a huge model. */
export const MAX_NAME_TRAINING = 2000;
/** A training word longer than this is skipped; it is not a name. */
export const MAX_NAME_WORD = 30;
export const MIN_NAME_WORD = 2;
/** A model needs a few words to say anything of its own. */
export const MIN_NAME_TRAINING = 3;
/** Generated names are never longer than this, however long the training names are. */
export const MAX_NAME_LENGTH = 20;

const START = '^';
const END = '$';
const TRIES = 40;

export interface NameModel {
  /** Next-letter counts after a context of one or two letters (the start marker counts). */
  follows: Map<string, Map<string, number>>;
  /** The training words, lower case, so a result that copies one can be told apart. */
  words: Set<string>;
  minLength: number;
  maxLength: number;
}

/**
 * Picks single names out of free text, such as the rows of a table or the names of entries:
 * split at commas, semicolons and line breaks, then at spaces, keeping words made of letters
 * (with ' and - inside). `{{…}}` and `[[…]]` are dropped. Duplicates (ignoring case) are removed.
 */
export function nameWords(texts: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const text of texts) {
    const clean = text.replace(/\{\{[^}]*\}\}|\[\[[^\]]*\]\]/g, ' ');
    for (const piece of clean.split(/[,;\n]+/)) {
      for (const raw of piece.split(/\s+/)) {
        const word = raw.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
        if (word.length < MIN_NAME_WORD || word.length > MAX_NAME_WORD) continue;
        if (!/^\p{L}[\p{L}'’-]*$/u.test(word)) continue;
        const key = word.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(word);
        if (out.length >= MAX_NAME_TRAINING) return out;
      }
    }
  }
  return out;
}

export function buildNameModel(words: readonly string[]): NameModel {
  const follows = new Map<string, Map<string, number>>();
  const known = new Set<string>();
  let minLength = Infinity;
  let maxLength = 0;
  const count = (context: string, next: string) => {
    const row = follows.get(context) ?? new Map<string, number>();
    row.set(next, (row.get(next) ?? 0) + 1);
    follows.set(context, row);
  };
  for (const raw of words.slice(0, MAX_NAME_TRAINING)) {
    const word = raw.toLowerCase();
    known.add(word);
    minLength = Math.min(minLength, word.length);
    maxLength = Math.max(maxLength, word.length);
    const letters = [START, ...word, END];
    for (let i = 1; i < letters.length; i++) {
      count(letters[i - 1]!, letters[i]!);
      count(letters.slice(Math.max(0, i - 2), i).join(''), letters[i]!);
    }
  }
  return {
    follows,
    words: known,
    minLength: Number.isFinite(minLength) ? minLength : 0,
    maxLength,
  };
}

function pickWeighted(row: Map<string, number>, rand: Rand): string {
  let total = 0;
  for (const count of row.values()) total += count;
  let at = rand(total);
  for (const [letter, count] of row) {
    if (at < count) return letter;
    at -= count;
  }
  return END;
}

function walk(model: NameModel, rand: Rand, limit: number): string {
  const letters: string[] = [];
  let guard = 0;
  while (guard++ < limit + 5) {
    const context = [START, ...letters].slice(-2).join('');
    const row = model.follows.get(context) ?? model.follows.get(letters.at(-1) ?? START);
    if (!row) break;
    const next = pickWeighted(row, rand);
    if (next === END) break;
    letters.push(next);
    if (letters.length >= limit) break;
  }
  return letters.join('');
}

const capitalise = (word: string) =>
  word.replace(
    /(^|-)(\p{L})/gu,
    (_all, lead: string, letter: string) => lead + letter.toUpperCase(),
  );

/** Whether a made-up word looks like a name: no letter three times running, and no stray marks. */
const looksFine = (word: string) => !/(.)\1\1/u.test(word) && /\p{L}$/u.test(word);

export interface GeneratedName {
  name: string;
  /** True when every try came out as one of the training names (a very small list). */
  copied: boolean;
}

/**
 * A new name from the model: not shorter than the shortest training name (at least 3 letters) and
 * not longer than the longest plus a few, never a copy of a training name when a few tries can
 * avoid it.
 */
export function generateName(model: NameModel, rand: Rand): GeneratedName {
  const min = Math.max(3, Math.min(model.minLength, 5));
  const max = Math.min(MAX_NAME_LENGTH, model.maxLength + 3);
  let fallback: string | null = null;
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const word = walk(model, rand, max);
    if (word.length < min || word.length > max || !looksFine(word)) continue;
    if (!model.words.has(word)) return { name: capitalise(word), copied: false };
    fallback ??= word;
  }
  return { name: capitalise(fallback ?? [...model.words][0] ?? 'Nameless'), copied: true };
}
