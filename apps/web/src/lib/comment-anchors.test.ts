import { Schema } from '@tiptap/pm/model';
import { describe, expect, it } from 'vitest';
import { anchorForRange, highlightRanges } from './comment-anchors';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*' },
    text: { group: 'inline' },
    hardBreak: { group: 'inline', inline: true },
  },
});

const doc = (...paragraphs: string[]) =>
  schema.node(
    'doc',
    null,
    paragraphs.map((text) => schema.node('paragraph', null, text ? [schema.text(text)] : [])),
  );

/** Positions: the first paragraph's text starts at 1; each block adds 2 for its own tags. */
const startOf = (paragraphs: string[], index: number) =>
  1 + paragraphs.slice(0, index).reduce((n, text) => n + text.length + 2, 0);

describe('anchorForRange', () => {
  const paragraphs = ['The queen rode north.', 'The king stayed home.'];
  const d = doc(...paragraphs);

  it('makes an anchor from a selection inside one block', () => {
    const from = startOf(paragraphs, 0) + 4;
    const anchor = anchorForRange(d, from, from + 5);
    expect(anchor).toMatchObject({ quote: 'queen', before: 'The ', offset: 4 });
    expect(anchor?.after.startsWith(' rode north.')).toBe(true);
  });

  it('works whichever way the selection was dragged', () => {
    const from = startOf(paragraphs, 0) + 4;
    expect(anchorForRange(d, from + 5, from)?.quote).toBe('queen');
  });

  it('spans blocks with a line break between them', () => {
    const from = startOf(paragraphs, 0) + 15;
    const to = startOf(paragraphs, 1) + 8;
    expect(anchorForRange(d, from, to)?.quote).toBe('north.\nThe king');
  });

  it('leaves out spaces at the edges and refuses an empty selection', () => {
    const from = startOf(paragraphs, 0) + 3;
    expect(anchorForRange(d, from, from + 7)?.quote).toBe('queen');
    expect(anchorForRange(d, from, from)).toBeNull();
    expect(anchorForRange(d, from, from + 1)).toBeNull();
  });

  it('pulls a selection that starts between blocks to the nearest words', () => {
    const between = startOf(paragraphs, 0) + paragraphs[0]!.length + 1;
    const to = startOf(paragraphs, 1) + 3;
    expect(anchorForRange(d, between, to)?.quote).toBe('The');
  });

  it('skips empty blocks, as the server does', () => {
    const withGap = doc('First', '', 'Second');
    const from = startOf(['First', '', ''], 2);
    expect(anchorForRange(withGap, from, from + 6)).toMatchObject({ quote: 'Second', offset: 6 });
  });
});

describe('highlightRanges', () => {
  it('finds the words again where they are now, and drops threads whose words are gone', () => {
    const before = doc('A line about the queen.');
    const anchor = anchorForRange(before, 1 + 17, 1 + 22)!;
    expect(anchor.quote).toBe('queen');

    const after = doc('A new first line.', 'A line about the queen.');
    const [range] = highlightRanges(after, [{ threadId: 't1', anchor }]);
    const start = startOf(['A new first line.', ''], 1) + 17;
    expect(range).toEqual({ threadId: 't1', from: start, to: start + 5 });

    const gone = doc('Nothing here.');
    expect(highlightRanges(gone, [{ threadId: 't1', anchor }])).toEqual([]);
  });

  it('ignores a thread whose words are hidden from this viewer', () => {
    const d = doc('Some text.');
    const hidden = { quote: '', before: '', after: '', offset: 0 };
    expect(highlightRanges(d, [{ threadId: 't2', anchor: hidden }])).toEqual([]);
  });

  it('highlights words that run across two blocks', () => {
    const d = doc('First half', 'second half');
    const anchor = { quote: 'half\nsecond', before: '', after: '', offset: 6 };
    const [range] = highlightRanges(d, [{ threadId: 't3', anchor }]);
    expect(range).toEqual({ threadId: 't3', from: 7, to: 7 + 'half'.length + 2 + 6 });
  });
});
