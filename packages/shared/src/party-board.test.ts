import { describe, expect, it } from 'vitest';
import {
  boardEntryIds,
  boardEntryToken,
  boardPlainText,
  displayToBoardBody,
  boardSnippet,
  HIDDEN_ENTRY_TEXT,
  normalizeBoardBody,
  splitBoardBody,
  tidyBoardText,
  tokensToBoardDisplay,
} from './party-board';

const E1 = '11111111-1111-4111-8111-111111111111';
const E2 = '22222222-2222-4222-8222-222222222222';

describe('normalizeBoardBody', () => {
  it('keeps mentions of listed people and turns others into plain words', () => {
    const body = 'Hi @[Ann](user:u1) and @[Bob](user:u2)';
    const out = normalizeBoardBody(body, {
      people: new Map([['u1', 'Ann Lee']]),
      entries: new Set(),
    });
    expect(out.body).toBe('Hi @[Ann Lee](user:u1) and @Bob');
    expect(out.mentioned).toEqual(['u1']);
  });

  it('keeps links to entries the writer may see and drops the rest', () => {
    const body = `See ${boardEntryToken(E1)} and ${boardEntryToken(E2)}.`;
    const out = normalizeBoardBody(body, { people: new Map(), entries: new Set([E1]) });
    expect(out.body).toBe(`See ${boardEntryToken(E1)} and an entry.`);
    expect(out.linked).toEqual([E1]);
  });

  it('tidies line endings and long runs of blank lines', () => {
    expect(tidyBoardText('a\r\n\r\n\r\n\r\nb')).toBe('a\n\nb');
  });
});

describe('splitBoardBody', () => {
  it('splits paragraphs and keeps single line breaks', () => {
    const paragraphs = splitBoardBody('One\ntwo\n\nThree');
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0]).toEqual([
      { type: 'text', text: 'One' },
      { type: 'break' },
      { type: 'text', text: 'two' },
    ]);
  });

  it('finds mentions and entry links in order', () => {
    const [paragraph] = splitBoardBody(`Ask @[Ann](user:u1) about ${boardEntryToken(E1)} soon`);
    expect(paragraph).toEqual([
      { type: 'text', text: 'Ask ' },
      { type: 'mention', id: 'u1', name: 'Ann' },
      { type: 'text', text: ' about ' },
      { type: 'entry', id: E1 },
      { type: 'text', text: ' soon' },
    ]);
  });

  it('never makes markup of angle brackets: they stay text', () => {
    expect(splitBoardBody('<script>x</script>')).toEqual([
      [{ type: 'text', text: '<script>x</script>' }],
    ]);
  });

  it('gives nothing for an empty body', () => {
    expect(splitBoardBody('  \n\n ')).toEqual([]);
  });
});

describe('plain text and ids', () => {
  it('names an entry only when told to, and hides it otherwise', () => {
    const body = `Go to ${boardEntryToken(E1)} @[Ann](user:u1)`;
    expect(boardPlainText(body, (id) => (id === E1 ? 'Aldermoor' : null))).toBe(
      'Go to Aldermoor @Ann',
    );
    expect(boardPlainText(body)).toBe(`Go to ${HIDDEN_ENTRY_TEXT} @Ann`);
    expect(boardEntryIds(`${boardEntryToken(E1)} ${boardEntryToken(E1)}`)).toEqual([E1]);
  });
});

describe('typed text and back', () => {
  it('round-trips a post through the box', () => {
    const stored = `Meet @[Ann](user:u1) at ${boardEntryToken(E1)}`;
    const shown = tokensToBoardDisplay(stored, { [E1]: 'The Salt Gate' });
    expect(shown.text).toBe('Meet @Ann at [[The Salt Gate]]');
    expect(displayToBoardBody(shown.text, shown.people, shown.entries)).toBe(stored);
  });

  it('does not read an @ inside an entry name as a mention', () => {
    const body = displayToBoardBody(
      'See [[@Ann Hall]] and @Ann',
      [{ id: 'u1', name: 'Ann' }],
      [{ id: E1, name: '@Ann Hall' }],
    );
    expect(body).toBe(`See ${boardEntryToken(E1)} and @[Ann](user:u1)`);
  });

  it('leaves the token of a link the reader cannot name', () => {
    const stored = `Look at ${boardEntryToken(E2)}`;
    expect(tokensToBoardDisplay(stored, {}).text).toBe(stored);
  });

  it('turns a picked name with brackets into a safe label', () => {
    const shown = tokensToBoardDisplay(boardEntryToken(E1), { [E1]: 'A [odd] name' });
    expect(shown.text).toBe('[[A odd name]]');
  });
});

describe('boardSnippet', () => {
  it('returns short text whole', () => {
    expect(boardSnippet('  A short  line ', ['line'])).toBe('A short line');
  });

  it('centres a long text on the first match and marks what was left out', () => {
    const text = `${'alpha '.repeat(40)}the wyvern nests here ${'omega '.repeat(40)}`;
    const snippet = boardSnippet(text, ['wyvern'], 100);
    expect(snippet).toContain('wyvern');
    expect(snippet.startsWith('…')).toBe(true);
    expect(snippet.endsWith('…')).toBe(true);
    expect(snippet.length).toBeLessThanOrEqual(104);
  });

  it('matches the start of a word, and starts at the top when nothing matches', () => {
    const text = `Opening words. ${'filler '.repeat(60)}A lighthouse stands.`;
    expect(boardSnippet(text, ['lighth'], 80)).toContain('lighthouse');
    const none = boardSnippet(text, ['dragon'], 80);
    expect(none.startsWith('Opening words.')).toBe(true);
    expect(none.endsWith('…')).toBe(true);
  });
});
