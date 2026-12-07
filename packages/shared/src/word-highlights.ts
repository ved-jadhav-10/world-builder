/*
 * What the Word check flags, as something an editor can mark and a report can break down by
 * scene. Pure text work with no editor or database in it: a matcher that finds the flagged words
 * and phrases in a stretch of text, the Style Guide's "words to avoid" list read into terms, and
 * the maths behind the per-scene breakdown.
 */
import {
  CLOSE_REPEAT_WINDOW,
  isAdverb,
  isStopWord,
  tokenize,
  tokenizeWithOffsets,
  type WordCheck,
} from './word-check';

/** In the order they win when a word is flagged for more than one reason. */
export const HIGHLIGHT_CATEGORIES = [
  'avoid',
  'watched',
  'crutch',
  'overused',
  'adverb',
  'repeat',
] as const;
export type HighlightCategory = (typeof HIGHLIGHT_CATEGORIES)[number];

const priority = (category: HighlightCategory) => HIGHLIGHT_CATEGORIES.indexOf(category);

/** A word or phrase the Word check flags, with how often it is used in the checked text. */
export interface FlaggedTerm {
  /** Lower-case words with single spaces: "suddenly", "all of a sudden". */
  term: string;
  /** Why it is flagged, strongest reason first. Never "repeat": that depends on the place. */
  categories: Exclude<HighlightCategory, 'repeat'>[];
  count: number;
  perThousand: number;
  /** What the Style Guide says to write instead. */
  suggestion?: string;
  /** The Style Guide entry the word comes from. */
  source?: string;
}

export const ratePerThousand = (count: number, words: number) =>
  words <= 0 ? 0 : Math.round((count / words) * 10_000) / 10;

// ---- Reading the Style Guide ------------------------------------------------------------------

/** One word or phrase from a Style Guide's "words and phrases to avoid", as the writer typed it. */
export interface AvoidEntry {
  term: string;
  suggestion?: string;
  source: string;
}

export const MAX_AVOID_TERMS = 100;
const MAX_TERM_WORDS = 6;
const MAX_SUGGESTION_CHARS = 80;
const ARROW = /\s*(?:->|=>|→)\s*/;
const USE_NOTE = /\(\s*(?:use|try|say|prefer|instead)\s*:?\s*([^)]*)\)/i;
const QUOTES = /^["'“”‘’«»]+|["'“”‘’«»]+$/g;

const clean = (text: string) => text.replace(QUOTES, '').replace(/\s+/g, ' ').trim();

/**
 * Reads a Style Guide's free-text list of words to avoid. Items are separated by commas, semicolons
 * or new lines (a leading dash or bullet is fine). An item can say what to write instead with an
 * arrow ("suddenly -> at once") or a note ("suddenly (use: at once)"); an item with a suggestion
 * runs to the end of its line or semicolon, so the suggestion may hold commas.
 */
export function parseAvoidList(text: string, source: string): AvoidEntry[] {
  const entries: AvoidEntry[] = [];
  const seen = new Set<string>();
  const add = (rawTerm: string, rawSuggestion?: string) => {
    const words = tokenize(rawTerm);
    if (words.length === 0 || words.length > MAX_TERM_WORDS) return;
    const term = words.join(' ');
    if (seen.has(term) || entries.length >= MAX_AVOID_TERMS) return;
    seen.add(term);
    const suggestion = rawSuggestion ? clean(rawSuggestion).slice(0, MAX_SUGGESTION_CHARS) : '';
    entries.push({ term, source, ...(suggestion ? { suggestion } : {}) });
  };

  for (const piece of text.split(/[\n;]+/)) {
    const line = piece.replace(/^\s*(?:[-*•–]\s+)/, '').trim();
    if (!line) continue;
    const note = USE_NOTE.exec(line);
    if (ARROW.test(line)) {
      const [term, ...rest] = line.split(ARROW);
      add(clean(term ?? ''), rest.join(' '));
    } else if (note) {
      add(clean(line.replace(USE_NOTE, '')), note[1]);
    } else {
      for (const item of line.split(',')) add(clean(item));
    }
  }
  return entries;
}

// ---- Building the list of flagged words -------------------------------------------------------

/** Merges lists of flagged terms: one entry per term, every reason kept, strongest first. */
export function mergeFlagged(...lists: FlaggedTerm[][]): FlaggedTerm[] {
  const merged = new Map<string, FlaggedTerm>();
  for (const list of lists) {
    for (const item of list) {
      const known = merged.get(item.term);
      if (!known) {
        merged.set(item.term, { ...item, categories: [...item.categories] });
        continue;
      }
      for (const category of item.categories) {
        if (!known.categories.includes(category)) known.categories.push(category);
      }
      known.categories.sort((a, b) => priority(a) - priority(b));
      known.suggestion ??= item.suggestion;
      known.source ??= item.source;
    }
  }
  return [...merged.values()];
}

/** The words a word check lists: most used, crutch, adverbs and the ones the writer watches. */
export function flaggedFromCheck(check: WordCheck): FlaggedTerm[] {
  const list: FlaggedTerm[] = [];
  const add = (
    words: readonly { word: string; count: number; perThousand: number }[],
    category: FlaggedTerm['categories'][number],
  ) => {
    for (const w of words) {
      list.push({
        term: w.word,
        categories: [category],
        count: w.count,
        perThousand: w.perThousand,
      });
    }
  };
  add(check.topWords, 'overused');
  add(check.crutchWords, 'crutch');
  add(check.adverbs.top, 'adverb');
  add(check.watched, 'watched');
  return mergeFlagged(list);
}

/** Style Guide words to avoid as flagged terms, with how often each is used in the checked text. */
export function flaggedFromAvoid(
  entries: readonly AvoidEntry[],
  counts: ReadonlyMap<string, number>,
  totalWords: number,
): FlaggedTerm[] {
  return entries.map((entry) => {
    const count = counts.get(entry.term) ?? 0;
    return {
      term: entry.term,
      categories: ['avoid'],
      count,
      perThousand: ratePerThousand(count, totalWords),
      source: entry.source,
      ...(entry.suggestion ? { suggestion: entry.suggestion } : {}),
    };
  });
}

// ---- Matching ---------------------------------------------------------------------------------

export interface HighlightMatch {
  /** String offsets into the text that was searched. */
  start: number;
  end: number;
  /** The flagged word or phrase (lower case), or the repeated word for a close repeat. */
  term: string;
  /** The strongest reason this place is flagged. */
  category: HighlightCategory;
}

export interface HighlighterOptions {
  terms: readonly FlaggedTerm[];
  /** Also mark every adverb ending in -ly, not only the ones in `terms`. */
  adverbs?: boolean;
  /** Also mark a word used again within a few words of itself. */
  closeRepeats?: boolean;
  /** Words that are never close repeats, such as the names of characters. */
  ignore?: ReadonlySet<string>;
  /** What the counts were taken over, for the explanations: "this book". */
  scopeLabel?: string;
}

export interface Highlighter {
  /** True when there is nothing to look for. */
  isEmpty: boolean;
  find(text: string): HighlightMatch[];
  /** In plain words, why this place is flagged: one line per reason. */
  explain(match: Pick<HighlightMatch, 'term' | 'category'>): string[];
}

const times = (count: number) => (count === 1 ? 'once' : `${count} times`);

function reasonText(
  term: FlaggedTerm | undefined,
  category: HighlightCategory,
  scope: string,
  options: {
    /** Whether this line says how often the word is used (only one line of a note does). */
    counted?: boolean;
    /** For a crutch word that is also one of the most used. */
    alsoOverused?: boolean;
  } = {},
): string {
  const { counted = true, alsoOverused = false } = options;
  const used = counted && term && term.count > 0 ? `${times(term.count)} in ${scope}` : '';
  const rate = used ? ` (${term!.perThousand} per 1,000 words)` : '';
  switch (category) {
    case 'avoid':
      return (
        `Style Guide${term?.source ? ` "${term.source}"` : ''}: avoid "${term?.term ?? ''}".` +
        (term?.suggestion ? ` Try "${term.suggestion}".` : '')
      );
    case 'watched':
      return used ? `On your watch list. Used ${used}${rate}.` : 'On your watch list.';
    case 'crutch': {
      const name = alsoOverused ? 'A crutch word, and one of the most used' : 'A crutch word';
      return (
        (used ? `${name}: used ${used}${rate}. ` : `${name}. `) +
        'It often pads or softens a sentence.'
      );
    }
    case 'overused':
      return used ? `Used ${used}${rate}.` : 'One of the most used words.';
    case 'adverb':
      return (
        (used ? `An -ly adverb, used ${used}. ` : 'An -ly adverb. ') +
        'A stronger verb often does the job alone.'
      );
    case 'repeat':
      return 'The same word again within a few words.';
  }
}

/**
 * One line per reason a term is flagged, with how often it is used said only once: a word that is
 * both a crutch word and overused would otherwise report the same count twice. That pair becomes
 * one line; any other pair keeps the count on the first line that can carry it.
 */
export function explainTerm(term: FlaggedTerm, scope: string): string[] {
  const { categories } = term;
  const merged = categories.includes('crutch') && categories.includes('overused');
  const lines: string[] = [];
  let counted = false;
  for (const category of categories) {
    if (merged && category === 'overused') continue;
    const options = { counted: category !== 'avoid' && !counted, alsoOverused: merged };
    lines.push(reasonText(term, category, scope, options));
    if (category !== 'avoid') counted = true;
  }
  return lines;
}

/** Does `words` start at span `index`, with only spaces or hyphens between the words? */
function phraseAt(
  spans: readonly { word: string; start: number; end: number }[],
  index: number,
  words: readonly string[],
  text: string,
): boolean {
  for (let k = 0; k < words.length; k += 1) {
    const span = spans[index + k];
    if (!span || span.word !== words[k]) return false;
    if (k > 0 && !/^[\s\-‐‑–—]+$/.test(text.slice(spans[index + k - 1]!.end, span.start))) {
      return false;
    }
  }
  return true;
}

interface Phrase {
  words: string[];
  term: FlaggedTerm;
}

function index(terms: readonly FlaggedTerm[]) {
  const byTerm = new Map<string, FlaggedTerm>();
  const singles = new Map<string, FlaggedTerm>();
  const phrases = new Map<string, Phrase[]>();
  for (const raw of terms) {
    const words = tokenize(raw.term);
    if (words.length === 0) continue;
    const term = words.join(' ');
    if (byTerm.has(term)) continue;
    const item = { ...raw, term };
    byTerm.set(term, item);
    if (words.length === 1) {
      singles.set(term, item);
    } else {
      const list = phrases.get(words[0]!) ?? [];
      list.push({ words, term: item });
      phrases.set(words[0]!, list);
    }
  }
  // The longest phrase wins where two start with the same word.
  for (const list of phrases.values()) list.sort((a, b) => b.words.length - a.words.length);
  return { byTerm, singles, phrases };
}

/** Builds the matcher for a list of flagged terms. Make it once and reuse it. */
export function buildHighlighter(options: HighlighterOptions): Highlighter {
  const { byTerm, singles, phrases } = index(options.terms);
  const scope = options.scopeLabel ?? 'this text';
  const ignore = options.ignore ?? new Set<string>();

  return {
    isEmpty: byTerm.size === 0 && !options.adverbs && !options.closeRepeats,

    find(text) {
      const spans = tokenizeWithOffsets(text);
      const matches: HighlightMatch[] = [];
      const lastSeen = new Map<string, number>();
      let i = 0;
      while (i < spans.length) {
        const span = spans[i]!;
        let length = 1;
        let hit: { term: string; category: HighlightCategory } | null = null;

        const candidates = phrases.get(span.word);
        if (candidates) {
          for (const phrase of candidates) {
            if (phraseAt(spans, i, phrase.words, text)) {
              hit = { term: phrase.term.term, category: phrase.term.categories[0]! };
              length = phrase.words.length;
              break;
            }
          }
        }
        if (!hit) {
          const single = singles.get(span.word);
          if (single) hit = { term: single.term, category: single.categories[0]! };
          else if (options.adverbs && isAdverb(span.word)) {
            hit = { term: span.word, category: 'adverb' };
          } else if (options.closeRepeats && span.word.length >= 4) {
            const last = lastSeen.get(span.word);
            if (
              last !== undefined &&
              i - last <= CLOSE_REPEAT_WINDOW &&
              !isStopWord(span.word) &&
              !ignore.has(span.word)
            ) {
              hit = { term: span.word, category: 'repeat' };
            }
          }
        }
        for (let k = 0; k < length; k += 1) lastSeen.set(spans[i + k]!.word, i + k);
        if (hit) {
          matches.push({
            start: span.start,
            end: spans[i + length - 1]!.end,
            term: hit.term,
            category: hit.category,
          });
        }
        i += length;
      }
      return matches;
    },

    explain(match) {
      if (match.category === 'repeat') return [reasonText(undefined, 'repeat', scope)];
      const term = byTerm.get(match.term);
      if (!term) return [reasonText(undefined, match.category, scope)];
      return explainTerm(term, scope);
    },
  };
}

/**
 * How many times each term is used in a text. Every term is counted on its own, so a word inside
 * a flagged phrase still counts as that word, the way the Word check counts it.
 */
export function countTerms(text: string, terms: readonly string[]): Map<string, number> {
  const { byTerm, singles, phrases } = index(terms.map((term) => ({ term }) as FlaggedTerm));
  const counts = new Map<string, number>();
  if (byTerm.size === 0) return counts;
  const spans = tokenizeWithOffsets(text);
  for (let i = 0; i < spans.length; i += 1) {
    const word = spans[i]!.word;
    if (singles.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
    for (const phrase of phrases.get(word) ?? []) {
      if (phraseAt(spans, i, phrase.words, text)) {
        counts.set(phrase.term.term, (counts.get(phrase.term.term) ?? 0) + 1);
      }
    }
  }
  return counts;
}

/** Where a word or phrase is used in a text, in order. Hyphenated words count as separate words. */
export function findTerm(text: string, term: string): { start: number; end: number }[] {
  const words = tokenize(term);
  if (words.length === 0) return [];
  const spans = tokenizeWithOffsets(text);
  const found: { start: number; end: number }[] = [];
  for (let i = 0; i < spans.length; i += 1) {
    if (phraseAt(spans, i, words, text)) {
      found.push({ start: spans[i]!.start, end: spans[i + words.length - 1]!.end });
    }
  }
  return found;
}

// ---- The breakdown by scene -------------------------------------------------------------------

/** What the server sends for "which scenes lean on this word". */
export interface SceneBreakdown {
  /** What was checked: the whole manuscript (id null) or one book, part, chapter or scene. */
  scope: { id: string | null; title: string; totalWords: number; scenes: number };
  /** The flagged words that appear at least once, most used first. */
  words: BreakdownWord[];
  /** Chapters, in reading order. */
  groups: BreakdownGroup[];
  /** Scenes, in reading order. */
  scenes: BreakdownScene[];
}

export interface BreakdownWord {
  term: string;
  categories: FlaggedTerm['categories'];
  count: number;
  perThousand: number;
  suggestion?: string;
}

export interface BreakdownGroup {
  id: string;
  title: string;
}

export interface BreakdownScene {
  id: string;
  title: string;
  /** The chapter the scene is in. */
  groupId: string;
  words: number;
  /** Uses of each flagged word; a word that is not used here is left out. */
  counts: Record<string, number>;
}

export interface SceneRate {
  id: string;
  title: string;
  groupId: string;
  count: number;
  words: number;
  perThousand: number;
}

/** One word's use in every scene, in the order the scenes were given. */
export function sceneRates(scenes: readonly BreakdownScene[], term: string): SceneRate[] {
  return scenes.map((scene) => {
    const count = scene.counts[term] ?? 0;
    return {
      id: scene.id,
      title: scene.title,
      groupId: scene.groupId,
      count,
      words: scene.words,
      perThousand: ratePerThousand(count, scene.words),
    };
  });
}

export interface GroupRate {
  id: string;
  title: string;
  count: number;
  words: number;
  perThousand: number;
  /** How many of its scenes use the word, and how many scenes it has. */
  scenesUsing: number;
  scenes: number;
}

/** A chapter-level roll-up of `sceneRates`, in the order the chapters were given. */
export function rollUpGroups(groups: readonly BreakdownGroup[], rates: readonly SceneRate[]) {
  return groups.map((group): GroupRate => {
    let count = 0;
    let words = 0;
    let scenesUsing = 0;
    let scenes = 0;
    for (const rate of rates) {
      if (rate.groupId !== group.id) continue;
      scenes += 1;
      count += rate.count;
      words += rate.words;
      if (rate.count > 0) scenesUsing += 1;
    }
    return {
      id: group.id,
      title: group.title,
      count,
      words,
      perThousand: ratePerThousand(count, words),
      scenesUsing,
      scenes,
    };
  });
}

/** The scenes that use a word most, by how often and then by how densely. */
export function busiestScenes(rates: readonly SceneRate[], limit: number): SceneRate[] {
  return rates
    .filter((rate) => rate.count > 0)
    .sort((a, b) => b.count - a.count || b.perThousand - a.perThousand)
    .slice(0, limit);
}

/** The words to mark in an editor while writing one scene. */
export interface WordHighlights {
  /** What the counts were taken over: the scene's book, or the whole manuscript. */
  scope: { id: string | null; title: string; label: string; words: number };
  terms: FlaggedTerm[];
}
