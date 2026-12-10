export interface MentionSource {
  id: string;
  name: string;
  aliases: readonly string[];
}

export interface MentionMatch {
  entityId: string;
  /** Offsets into the searched text. */
  start: number;
  end: number;
}

export interface MentionMatcher {
  find(text: string): MentionMatch[];
}

const MIN_TERM_LENGTH = 2;

const WORD_CHAR = /[\p{L}\p{N}_]/u;
const SPACE_CHAR = /\s/;
const isSpaceAt = (text: string, index: number) => {
  const code = text.charCodeAt(index);
  return code === 32 || (code < 128 ? code >= 9 && code <= 13 : SPACE_CHAR.test(text[index]!));
};

/** Names sharing a first word; `split` (for a big group) files them again by the second word. */
interface Bucket {
  all: Term[];
  split?: Map<string, Term[]>;
  /** In a split bucket: names with no second word of the usual kind, tried for every second word. */
  rest?: Term[];
}

/** A first word shared by more names than this is split by the second word as well. */
const SPLIT_AT = 12;

/** Is this code unit (or, for a surrogate pair, this code point) a letter, digit or underscore? */
const isWordCode = (code: number): boolean =>
  code < 128
    ? (code >= 97 && code <= 122) ||
      (code >= 65 && code <= 90) ||
      (code >= 48 && code <= 57) ||
      code === 95
    : WORD_CHAR.test(String.fromCodePoint(code));

const isWordAt = (text: string, index: number): boolean => {
  const code = text.charCodeAt(index);
  return code < 128 ? isWordCode(code) : isWordCode(text.codePointAt(index)!);
};

/** Is the character before `index` part of a word? (A pair of surrogates counts as one.) */
const isWordBefore = (text: string, index: number): boolean => {
  if (index <= 0) return false;
  const code = text.charCodeAt(index - 1);
  if (code >= 0xdc00 && code <= 0xdfff && index >= 2)
    return isWordCode(text.codePointAt(index - 2)!);
  return isWordCode(code);
};

const charLength = (text: string, index: number) => (text.codePointAt(index)! > 0xffff ? 2 : 1);

interface Term {
  /** Lower-cased, with single spaces between words. */
  text: string;
  entityId: string;
}

/** Where `term` matches `text` from `start` (a space stands for any run of white space), or -1. */
function matchTermAt(text: string, start: number, term: string): number {
  let at = start;
  for (let i = 0; i < term.length; i++) {
    if (at >= text.length) return -1;
    if (term[i] === ' ') {
      if (!isSpaceAt(text, at)) return -1;
      while (at < text.length && isSpaceAt(text, at)) at++;
    } else {
      const code = text.charCodeAt(at);
      if (code !== term.charCodeAt(i) && text[at]!.toLowerCase() !== term[i]) return -1;
      at++;
    }
  }
  return at;
}

/**
 * Matches entity names and aliases in prose: case-insensitive, whole words only, longest
 * term first ("Mira Vey" beats "Mira"). A term shared by several entities is ambiguous and
 * is ignored rather than guessed at.
 *
 * Terms are filed by their first word, so each word of the text is looked up once instead of
 * being tried against every name: a world with ten thousand names reads a scene about as fast
 * as one with ten.
 */
export function buildMentionMatcher(sources: readonly MentionSource[]): MentionMatcher {
  const owners = new Map<string, string | null>();
  for (const source of sources) {
    for (const raw of [source.name, ...source.aliases]) {
      const term = raw.trim().replace(/\s+/g, ' ').toLowerCase();
      if (term.length < MIN_TERM_LENGTH) continue;
      const owner = owners.get(term);
      owners.set(term, owner === undefined || owner === source.id ? source.id : null);
    }
  }
  const terms: Term[] = [...owners]
    .filter((entry): entry is [string, string] => entry[1] !== null)
    .map(([text, entityId]) => ({ text, entityId }));
  if (terms.length === 0) return { find: () => [] };

  // Longest first, so "mira vey" is tried before "mira".
  terms.sort((a, b) => b.text.length - a.text.length);
  // A term starting with a letter or digit is filed under its first word; one starting with
  // punctuation, under that character.
  const byFirstWord = new Map<string, Bucket>();
  const byFirstSymbol = new Map<string, Term[]>();
  for (const term of terms) {
    const word = term.text.match(/^[\p{L}\p{N}_]+/u)?.[0];
    if (!word) {
      const symbol = String.fromCodePoint(term.text.codePointAt(0)!);
      byFirstSymbol.set(symbol, [...(byFirstSymbol.get(symbol) ?? []), term]);
      continue;
    }
    const bucket = byFirstWord.get(word);
    if (bucket) bucket.all.push(term);
    else byFirstWord.set(word, { all: [term] });
  }
  // A first word shared by many names ("The …", "Port …") is split again by the second word: the
  // one a term has when a single space follows its first word.
  const secondWord = (term: Term) =>
    /^[\p{L}\p{N}_]+ ([\p{L}\p{N}_]+)/u.exec(term.text)?.[1] ?? null;
  for (const bucket of byFirstWord.values()) {
    if (bucket.all.length <= SPLIT_AT) continue;
    const rank = new Map(bucket.all.map((term, i) => [term, i]));
    const keyed = new Map<string, Term[]>();
    const rest: Term[] = [];
    for (const term of bucket.all) {
      const key = secondWord(term);
      if (key === null) rest.push(term);
      else keyed.set(key, [...(keyed.get(key) ?? []), term]);
    }
    bucket.rest = rest;
    // Each second word's names plus the ones that fit any second word, in the original order.
    bucket.split = new Map(
      [...keyed].map(([key, list]) => [
        key,
        rest.length ? [...list, ...rest].sort((x, y) => rank.get(x)! - rank.get(y)!) : list,
      ]),
    );
  }

  /** The names that could start where a word of the text starts, given the word after it. */
  const candidatesAt = (text: string, wordEnd: number, bucket: Bucket | undefined) => {
    if (!bucket) return undefined;
    if (!bucket.split) return bucket.all;
    let next = wordEnd;
    while (next < text.length && isSpaceAt(text, next)) next++;
    if (next === wordEnd || next >= text.length || !isWordAt(text, next)) return bucket.rest;
    let nextEnd = next + charLength(text, next);
    while (nextEnd < text.length && isWordAt(text, nextEnd)) nextEnd += charLength(text, nextEnd);
    return bucket.split.get(text.slice(next, nextEnd).toLowerCase()) ?? bucket.rest;
  };

  const firstFit = (text: string, start: number, candidates: Term[] | undefined) => {
    for (const term of candidates ?? []) {
      const end = matchTermAt(text, start, term.text);
      if (end >= 0 && (end >= text.length || !isWordAt(text, end))) {
        return { entityId: term.entityId, end };
      }
    }
    return null;
  };

  return {
    find(text) {
      const matches: MentionMatch[] = [];
      let i = 0;
      while (i < text.length) {
        const width = charLength(text, i);
        let hit: { entityId: string; end: number } | null = null;
        if (isWordAt(text, i)) {
          // Only the start of a word can start a match, so the rest of it is skipped.
          let end = i + width;
          while (end < text.length && isWordAt(text, end)) end += charLength(text, end);
          hit = firstFit(
            text,
            i,
            candidatesAt(text, end, byFirstWord.get(text.slice(i, end).toLowerCase())),
          );
          if (!hit) {
            i = end;
            continue;
          }
        } else if (byFirstSymbol.size > 0 && !isWordBefore(text, i)) {
          hit = firstFit(text, i, byFirstSymbol.get(text.slice(i, i + width).toLowerCase()));
        }
        if (hit) {
          matches.push({ entityId: hit.entityId, start: i, end: hit.end });
          i = hit.end;
        } else {
          i += width;
        }
      }
      return matches;
    },
  };
}

/** Number of mentions per entity across the given texts. */
export function countMentions(
  matcher: MentionMatcher,
  texts: Iterable<string>,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const text of texts) {
    for (const match of matcher.find(text)) {
      counts.set(match.entityId, (counts.get(match.entityId) ?? 0) + 1);
    }
  }
  return counts;
}

export function countWords(text: string): number {
  return text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0;
}

/** Plain text of each text block (paragraph, heading, list item…) of a TipTap document. */
export function richTextBlocks(doc: unknown): string[] {
  const blocks: string[] = [];
  const isInline = (n: unknown) => {
    const node = n as { type?: string; content?: unknown };
    return node?.type === 'text' || node?.type === 'hardBreak' || !Array.isArray(node?.content);
  };
  const walk = (node: unknown) => {
    const { content } = (node ?? {}) as { content?: unknown[] };
    if (!Array.isArray(content) || content.length === 0) return;
    if (content.every(isInline)) {
      blocks.push(
        content
          .map((c) => {
            const { type, text } = c as { type?: string; text?: string };
            return type === 'hardBreak' ? ' ' : (text ?? '');
          })
          .join(''),
      );
    } else {
      content.forEach(walk);
    }
  };
  walk(doc);
  return blocks;
}
