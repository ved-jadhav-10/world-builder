import { describe, expect, it } from 'vitest';
import { analyzeWords } from './word-check';
import {
  buildHighlighter,
  busiestScenes,
  countTerms,
  findTerm,
  flaggedFromAvoid,
  flaggedFromCheck,
  mergeFlagged,
  parseAvoidList,
  ratePerThousand,
  rollUpGroups,
  sceneRates,
  type BreakdownScene,
  type FlaggedTerm,
} from './word-highlights';

const flag = (
  term: string,
  category: FlaggedTerm['categories'][number] = 'watched',
  extra: Partial<FlaggedTerm> = {},
): FlaggedTerm => ({ term, categories: [category], count: 3, perThousand: 1.5, ...extra });

const marked = (text: string, terms: FlaggedTerm[], rest = {}) =>
  buildHighlighter({ terms, ...rest })
    .find(text)
    .map((m) => [text.slice(m.start, m.end), m.category]);

describe('the matcher', () => {
  it('matches whole words only, whatever the case', () => {
    expect(marked('Just so. Justice is JUST, and adjust.', [flag('just')])).toEqual([
      ['Just', 'watched'],
      ['JUST', 'watched'],
    ]);
  });

  it('keeps apostrophes inside a word, straight or curly', () => {
    const terms = [flag("don't")];
    expect(marked("I don’t know. Do not. Don't go.", terms)).toEqual([
      ['don’t', 'watched'],
      ["Don't", 'watched'],
    ]);
  });

  it('reads letters of any language as word characters', () => {
    expect(marked('Ça va? Über alles, naïve café — über.', [flag('über'), flag('café')])).toEqual([
      ['Über', 'watched'],
      ['café', 'watched'],
      ['über', 'watched'],
    ]);
  });

  it('treats the parts of a hyphenated word as words, as the Word check does', () => {
    expect(marked('A well-known, ever-present sun.', [flag('known'), flag('sun')])).toEqual([
      ['known', 'watched'],
      ['sun', 'watched'],
    ]);
  });

  it('matches phrases, across spaces and hyphens but not across punctuation', () => {
    const terms = [flag('all of a sudden', 'avoid'), flag('well known', 'avoid')];
    const text = 'All of a sudden, a well-known face. All of. A sudden; well, known.';
    expect(marked(text, terms)).toEqual([
      ['All of a sudden', 'avoid'],
      ['well-known', 'avoid'],
    ]);
  });

  it('prefers the longer phrase and does not mark the words inside it twice', () => {
    const terms = [
      flag('very', 'crutch'),
      flag('very much', 'avoid'),
      flag('very much so', 'avoid'),
    ];
    expect(marked('Very much so. Very good. Very much.', terms)).toEqual([
      ['Very much so', 'avoid'],
      ['Very', 'crutch'],
      ['Very much', 'avoid'],
    ]);
  });

  it('gives a word flagged for several reasons the strongest one', () => {
    const merged = mergeFlagged([flag('felt', 'overused')], [flag('felt', 'crutch')]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.categories).toEqual(['crutch', 'overused']);
    expect(marked('She felt it.', merged)).toEqual([['felt', 'crutch']]);
  });

  it('marks -ly adverbs by their shape when asked, but not words like family', () => {
    expect(marked('She ran quickly to her family early.', [], { adverbs: true })).toEqual([
      ['quickly', 'adverb'],
    ]);
    expect(marked('She ran quickly.', [])).toEqual([]);
  });

  it('marks a word again within 15 words, but not names, small words or distant uses', () => {
    const near = 'The lantern swung and the lantern died.';
    expect(marked(near, [], { closeRepeats: true })).toEqual([['lantern', 'repeat']]);
    expect(marked(near, [], { closeRepeats: true, ignore: new Set(['lantern']) })).toEqual([]);
    expect(marked('and then and then and', [], { closeRepeats: true })).toEqual([]);
    const far = `lantern ${'x '.repeat(20)}lantern`;
    expect(marked(far, [], { closeRepeats: true })).toEqual([]);
  });

  it('lets a flagged word keep its own reason instead of becoming a repeat', () => {
    expect(
      marked('suddenly suddenly', [flag('suddenly', 'crutch')], { closeRepeats: true }),
    ).toEqual([
      ['suddenly', 'crutch'],
      ['suddenly', 'crutch'],
    ]);
  });

  it('reports offsets that cut the text exactly', () => {
    const text = 'Line one\nthe moon, the MOON.';
    const found = buildHighlighter({ terms: [flag('moon')] }).find(text);
    expect(found.map((m) => [m.start, m.end])).toEqual([
      [13, 17],
      [23, 27],
    ]);
  });

  it('does nothing with nothing to look for', () => {
    expect(buildHighlighter({ terms: [] }).isEmpty).toBe(true);
    expect(buildHighlighter({ terms: [], adverbs: true }).isEmpty).toBe(false);
    expect(buildHighlighter({ terms: [flag('!!!')] }).find('anything')).toEqual([]);
  });

  it('stays fast on a 10,000-word chapter', () => {
    const sentence =
      'She just walked quickly across the harbour, and suddenly the lantern swung. ' +
      'All of a sudden the old tower, well known to every sailor, stood very still. ';
    const text = sentence
      .repeat(Math.ceil(10_000 / 26))
      .split('\n')
      .join('\n');
    const paragraphs = text.match(/.{1,600}(\s|$)/g) ?? [];
    const highlighter = buildHighlighter({
      terms: [
        flag('just', 'crutch'),
        flag('suddenly', 'avoid'),
        flag('all of a sudden', 'avoid'),
        flag('lantern', 'overused'),
        flag('harbour', 'overused'),
        ...Array.from({ length: 60 }, (_, i) => flag(`filler${i}`, 'watched')),
      ],
      adverbs: true,
      closeRepeats: true,
    });
    const start = Date.now();
    let found = 0;
    for (const paragraph of paragraphs) found += highlighter.find(paragraph).length;
    const wholeChapter = highlighter.find(text).length;
    const ms = Date.now() - start;
    expect(found).toBeGreaterThan(2_000);
    expect(wholeChapter).toBeGreaterThan(2_000);
    // Both passes together, with plenty of room for a slow machine.
    expect(ms).toBeLessThan(500);
  });
});

describe('explanations', () => {
  const terms = [
    flag('suddenly', 'avoid', { source: 'House style', suggestion: 'at once', count: 0 }),
    flag('harbour', 'overused', { count: 14, perThousand: 4.2 }),
    flag('just', 'crutch', { count: 1, perThousand: 0.3 }),
    flag('moon', 'watched', { count: 0 }),
  ];
  const h = buildHighlighter({ terms, scopeLabel: 'this book', adverbs: true });
  const say = (term: string, category: FlaggedTerm['categories'][number]) =>
    h.explain({ term, category });

  it('says how often a word is used in the book', () => {
    expect(say('harbour', 'overused')).toEqual([
      'Used 14 times in this book (4.2 per 1,000 words).',
    ]);
    expect(say('just', 'crutch')[0]).toContain('used once in this book');
  });

  it('quotes the Style Guide and its suggestion', () => {
    expect(say('suddenly', 'avoid')).toEqual([
      'Style Guide "House style": avoid "suddenly". Try "at once".',
    ]);
  });

  it('gives a line for each reason, and plain lines for the rule-based ones', () => {
    expect(say('moon', 'watched')).toEqual(['On your watch list.']);
    expect(h.explain({ term: 'slowly', category: 'adverb' })[0]).toContain('-ly adverb');
    expect(h.explain({ term: 'door', category: 'repeat' })[0]).toContain('within a few words');
    const both = buildHighlighter({
      terms: mergeFlagged([flag('felt', 'overused')], [flag('felt', 'crutch')]),
    });
    expect(both.explain({ term: 'felt', category: 'crutch' })).toHaveLength(1);
  });

  it('says how often a word is used only once when it is flagged for several reasons', () => {
    const several = buildHighlighter({
      terms: mergeFlagged(
        [flag('felt', 'overused', { count: 14, perThousand: 4.2 })],
        [flag('felt', 'crutch', { count: 14, perThousand: 4.2 })],
        [flag('felt', 'watched', { count: 14, perThousand: 4.2 })],
        [flag('felt', 'avoid', { source: 'House style', count: 14, perThousand: 4.2 })],
      ),
      scopeLabel: 'this book',
    });
    const lines = several.explain({ term: 'felt', category: 'avoid' });
    expect(lines.filter((line) => line.includes('14 times'))).toHaveLength(1);
    expect(lines.some((line) => line.startsWith('Style Guide'))).toBe(true);
    // The pair becomes one line, not "A crutch word" and "Used 14 times" separately.
    expect(lines.filter((line) => /crutch word/.test(line))).toHaveLength(1);
    expect(lines.some((line) => line.startsWith('Used '))).toBe(false);
  });

  it('merges a crutch word that is also overused into one line with the count', () => {
    const both = buildHighlighter({
      terms: mergeFlagged(
        [flag('felt', 'overused', { count: 14, perThousand: 4.2 })],
        [flag('felt', 'crutch', { count: 14, perThousand: 4.2 })],
      ),
      scopeLabel: 'this book',
    });
    expect(both.explain({ term: 'felt', category: 'crutch' })).toEqual([
      'A crutch word, and one of the most used: used 14 times in this book (4.2 per 1,000 words). It often pads or softens a sentence.',
    ]);
  });

  it('keeps the count on the first line when a watched word is also overused', () => {
    const watched = buildHighlighter({
      terms: mergeFlagged(
        [flag('moon', 'overused', { count: 9, perThousand: 2.5 })],
        [flag('moon', 'watched', { count: 9, perThousand: 2.5 })],
      ),
      scopeLabel: 'this book',
    });
    expect(watched.explain({ term: 'moon', category: 'watched' })).toEqual([
      'On your watch list. Used 9 times in this book (2.5 per 1,000 words).',
      'One of the most used words.',
    ]);
  });
});

describe('reading the Style Guide', () => {
  it('splits on commas, semicolons and lines, and drops bullets and quotes', () => {
    const list = parseAvoidList('suddenly, "very"; - really\n• “all of a sudden”\n\n', 'Guide');
    expect(list.map((e) => e.term)).toEqual(['suddenly', 'very', 'really', 'all of a sudden']);
    expect(list.every((e) => e.source === 'Guide' && !e.suggestion)).toBe(true);
  });

  it('reads suggestions after an arrow or in a note', () => {
    const list = parseAvoidList(
      'suddenly -> at once\nbegan to → started to, then\nsmirk (use: grin)',
      'G',
    );
    expect(list).toEqual([
      { term: 'suddenly', source: 'G', suggestion: 'at once' },
      { term: 'began to', source: 'G', suggestion: 'started to, then' },
      { term: 'smirk', source: 'G', suggestion: 'grin' },
    ]);
  });

  it('ignores empty items, repeats and phrases that are too long', () => {
    expect(parseAvoidList(',, ,\n--\nA, a, A', 'G').map((e) => e.term)).toEqual(['a']);
    expect(parseAvoidList('one two three four five six seven', 'G')).toEqual([]);
    expect(parseAvoidList('', 'G')).toEqual([]);
  });

  it('keeps hyphenated and curly-apostrophe items as the checker reads them', () => {
    expect(parseAvoidList('well-known, don’t', 'G').map((e) => e.term)).toEqual([
      'well known',
      "don't",
    ]);
  });
});

describe('flagged words from a word check', () => {
  const check = analyzeWords(
    'She just walked slowly. The harbour was cold, the harbour was grey, the harbour was empty. ' +
      'Slowly, slowly, slowly she went.',
    { watch: ['grey', 'moon'] },
  );

  it('merges the lists, keeping the strongest reason first', () => {
    const list = flaggedFromCheck(check);
    const byTerm = new Map(list.map((t) => [t.term, t]));
    expect(byTerm.get('harbour')).toMatchObject({ categories: ['overused'], count: 3 });
    expect(byTerm.get('just')?.categories).toEqual(['crutch']);
    expect(byTerm.get('slowly')?.categories).toEqual(['overused', 'adverb']);
    expect(byTerm.get('grey')?.categories).toEqual(['watched']);
    expect(byTerm.get('moon')).toMatchObject({ categories: ['watched'], count: 0 });
  });

  it('counts the Style Guide terms in the same text', () => {
    const entries = parseAvoidList('slowly, the harbour, wasn’t', 'G');
    const counts = countTerms('Slowly, the harbour. The Harbour was slowly cold.', [
      'slowly',
      'the harbour',
    ]);
    const list = flaggedFromAvoid(entries, counts, 8);
    expect(list.map((t) => [t.term, t.count, t.perThousand])).toEqual([
      ['slowly', 2, 250],
      ['the harbour', 2, 250],
      ["wasn't", 0, 0],
    ]);
  });
});

describe('counting terms and finding them', () => {
  it('counts every term on its own, so words inside a phrase still count', () => {
    const counts = countTerms('Very much so. very good. VERY MUCH.', ['very', 'very much']);
    expect(counts.get('very')).toBe(3);
    expect(counts.get('very much')).toBe(2);
  });

  it('agrees with the Word check about single words', () => {
    const text = 'The lantern, the Lantern; a lantern’s glow. Lanterns. Well-lit lantern!';
    const check = analyzeWords(text, { watch: ['lantern', "lantern's"] });
    const counts = countTerms(text, ['lantern', "lantern's"]);
    for (const w of check.watched) expect(counts.get(w.word) ?? 0).toBe(w.count);
  });

  it('finds where a word or phrase is first used', () => {
    const text = 'Nothing here. Then, all of a sudden, a hush. Suddenly.';
    expect(findTerm(text, 'all of a sudden')).toEqual([{ start: 20, end: 35 }]);
    expect(findTerm(text, 'suddenly')).toEqual([{ start: 45, end: 53 }]);
    expect(findTerm(text, 'absent')).toEqual([]);
    expect(findTerm(text, '??')).toEqual([]);
  });
});

describe('the breakdown by scene', () => {
  const scenes: BreakdownScene[] = [
    { id: 's1', title: 'Arrival', groupId: 'c1', words: 1000, counts: { just: 5 } },
    { id: 's2', title: 'Quiet', groupId: 'c1', words: 500, counts: {} },
    { id: 's3', title: 'Storm', groupId: 'c2', words: 2000, counts: { just: 12, very: 1 } },
    { id: 's4', title: 'Empty', groupId: 'c2', words: 0, counts: { just: 1 } },
  ];
  const groups = [
    { id: 'c1', title: 'Chapter 1' },
    { id: 'c2', title: 'Chapter 2' },
    { id: 'c3', title: 'Chapter 3' },
  ];

  it('rounds rates to one decimal and copes with no words', () => {
    expect(ratePerThousand(1, 3)).toBe(333.3);
    expect(ratePerThousand(5, 1000)).toBe(5);
    expect(ratePerThousand(3, 0)).toBe(0);
  });

  it('gives each scene a count and a rate, in the order given', () => {
    expect(sceneRates(scenes, 'just').map((r) => [r.id, r.count, r.perThousand])).toEqual([
      ['s1', 5, 5],
      ['s2', 0, 0],
      ['s3', 12, 6],
      ['s4', 1, 0],
    ]);
    expect(sceneRates(scenes, 'nothing').every((r) => r.count === 0)).toBe(true);
  });

  it('rolls scenes up into their chapters, empty chapters included', () => {
    const rolled = rollUpGroups(groups, sceneRates(scenes, 'just'));
    expect(rolled.map((g) => [g.id, g.count, g.words, g.perThousand])).toEqual([
      ['c1', 5, 1500, 3.3],
      ['c2', 13, 2000, 6.5],
      ['c3', 0, 0, 0],
    ]);
    expect(rolled[0]).toMatchObject({ scenesUsing: 1, scenes: 2 });
    expect(rolled[2]).toMatchObject({ scenesUsing: 0, scenes: 0 });
  });

  it('adds up to the same total as the scenes, however they are grouped', () => {
    const rates = sceneRates(scenes, 'just');
    const total = rates.reduce((sum, r) => sum + r.count, 0);
    expect(rollUpGroups(groups, rates).reduce((sum, g) => sum + g.count, 0)).toBe(total);
  });

  it('picks the busiest scenes by uses, then by density, leaving out scenes without the word', () => {
    expect(busiestScenes(sceneRates(scenes, 'just'), 2).map((r) => r.id)).toEqual(['s3', 's1']);
    expect(busiestScenes(sceneRates(scenes, 'just'), 10).map((r) => r.id)).toEqual([
      's3',
      's1',
      's4',
    ]);
    expect(busiestScenes(sceneRates(scenes, 'zzz'), 5)).toEqual([]);
  });
});
