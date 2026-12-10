import { describe, expect, it } from 'vitest';
import { buildMentionMatcher, countMentions, countWords, richTextBlocks } from './mentions';

const sources = [
  { id: 'mira', name: 'Mira Vey', aliases: ['Mira', 'The Barkeep'] },
  { id: 'eel', name: 'The Gilded Eel', aliases: [] },
  { id: 'a', name: 'Ash', aliases: ['Rowan'] },
  { id: 'b', name: 'Rowan', aliases: [] },
];

describe('buildMentionMatcher', () => {
  const matcher = buildMentionMatcher(sources);

  it('finds names and aliases, case-insensitively, longest first', () => {
    const text = 'Mira Vey poured. Later, mira laughed at the barkeep, The Barkeep.';
    expect(matcher.find(text).map((m) => [m.entityId, text.slice(m.start, m.end)])).toEqual([
      ['mira', 'Mira Vey'],
      ['mira', 'mira'],
      ['mira', 'the barkeep'],
      ['mira', 'The Barkeep'],
    ]);
  });

  it('only matches whole words', () => {
    expect(matcher.find('Miranda and the Gilded Eels')).toEqual([]);
  });

  it('handles flexible whitespace and punctuation edges', () => {
    const text = 'At "The  Gilded Eel", Mira—';
    expect(matcher.find(text).map((m) => m.entityId)).toEqual(['eel', 'mira']);
  });

  it('ignores ambiguous terms shared by two entities', () => {
    expect(matcher.find('Rowan arrived.')).toEqual([]);
    expect(matcher.find('Ash arrived.').map((m) => m.entityId)).toEqual(['a']);
  });

  it('copes with regex characters and empty input', () => {
    const odd = buildMentionMatcher([{ id: 'x', name: 'C++ (Old)', aliases: [] }]);
    // Whole-word boundaries sit after the final ")", so the term is found.
    expect(odd.find('C++ (Old) rules').map((m) => m.entityId)).toEqual(['x']);
    expect(buildMentionMatcher([]).find('anything')).toEqual([]);
  });
});

/** The earlier matcher, one big pattern of every name: kept as the reference the fast one must equal. */
function regexMatcher(list: typeof sources) {
  const owners = new Map<string, string | null>();
  for (const source of list) {
    for (const raw of [source.name, ...source.aliases]) {
      const term = raw.trim().replace(/\s+/g, ' ').toLowerCase();
      if (term.length < 2) continue;
      const owner = owners.get(term);
      owners.set(term, owner === undefined || owner === source.id ? source.id : null);
    }
  }
  const terms = [...owners].filter(([, owner]) => owner !== null).map(([term]) => term);
  terms.sort((a, b) => b.length - a.length);
  const pattern = terms
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+'))
    .join('|');
  const regex = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${pattern})(?![\\p{L}\\p{N}_])`, 'giu');
  return (text: string) =>
    [...text.matchAll(regex)].map((m) => ({
      entityId: owners.get(m[0].toLowerCase().replace(/\s+/g, ' '))!,
      start: m.index,
      end: m.index + m[0].length,
    }));
}

describe('the fast matcher agrees with the pattern matcher', () => {
  const names = [
    'Mira Vey',
    'Mira',
    'The Gilded Eel',
    'Eel',
    'Odo Karr',
    'Saint-Jean',
    "O'Brien",
    'C++ (Old)',
    '(Old) Quarter',
    '"Quoted" One',
    'Ünïcode Straße',
    'Red Fort',
    'Red',
    'Red Fort Road',
    'ab',
    ...Array.from({ length: 30 }, (_, n) => `The Gilded Thing ${n % 7} of Place${n}`),
    'The Gilded',
    "The Gilded's Own",
    'The (Old) Gate',
  ];
  const pieces = [
    ...names,
    ...names.map((n) => n.toUpperCase()),
    'the',
    'and',
    'Miranda',
    'Eels',
    'Karr-',
    ' ',
    '  ',
    '\n',
    ',',
    '.',
    '(',
    ')',
    '—',
    '_',
    '9',
    'Red-Fort',
    'foo',
    'ünïcode straße',
    'The',
    'The Gilded Thing 3 of Place3',
    'the  gilded\nthing 2 of place16',
  ];

  it('finds the same matches in a lot of mixed text', () => {
    const list = names.map((name, i) => ({ id: `e${i % 12}`, name, aliases: [] as string[] }));
    const fast = buildMentionMatcher(list);
    const slow = regexMatcher(list);
    let seed = 7;
    const next = (max: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 8) % max;
    };
    for (let round = 0; round < 600; round++) {
      const text = Array.from({ length: 4 + next(20) }, () => pieces[next(pieces.length)]!).join(
        next(3) === 0 ? '' : ' ',
      );
      expect(fast.find(text), JSON.stringify(text)).toEqual(slow(text));
    }
  });
});

describe('helpers', () => {
  it('counts mentions per entity', () => {
    const matcher = buildMentionMatcher(sources);
    const counts = countMentions(matcher, ['Mira, Mira!', 'The Gilded Eel']);
    expect(counts.get('mira')).toBe(2);
    expect(counts.get('eel')).toBe(1);
  });

  it('counts words', () => {
    expect(countWords("It's a well-known fact, isn't it?")).toBe(6);
    expect(countWords('')).toBe(0);
  });

  it('splits a document into text blocks', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'One' }] },
        { type: 'paragraph' },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Two' }] }],
            },
          ],
        },
      ],
    };
    expect(richTextBlocks(doc)).toEqual(['One', 'Two']);
  });
});
