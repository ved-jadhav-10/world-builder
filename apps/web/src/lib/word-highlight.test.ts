import { describe, expect, it } from 'vitest';
import { Schema } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';
import type { DecorationSet } from '@tiptap/pm/view';
import { buildHighlighter, type FlaggedTerm } from '@atlas/shared';
import { allDecorations, updateDecorations } from './word-highlight';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*', toDOM: () => ['p', 0] },
    text: { group: 'inline' },
    hardBreak: { group: 'inline', inline: true, selectable: false, toDOM: () => ['br'] },
  },
});

const term = (word: string, category: FlaggedTerm['categories'][number]): FlaggedTerm => ({
  term: word,
  categories: [category],
  count: 3,
  perThousand: 1,
});

const highlighter = buildHighlighter({
  terms: [term('just', 'crutch'), term('all of a sudden', 'avoid'), term('harbour', 'overused')],
  adverbs: true,
  closeRepeats: true,
});

const para = (text: string) => schema.node('paragraph', null, text ? [schema.text(text)] : []);
const docOf = (...texts: string[]) => schema.node('doc', null, texts.map(para));

/** Where the marks are and what they say, in a form two sets can be compared in. */
const shape = (set: DecorationSet, doc: ReturnType<typeof docOf>) =>
  set
    .find(0, doc.content.size)
    .map((d) => `${d.from}-${d.to}:${(d.spec as { term: string; category: string }).category}`)
    .sort();

describe('word highlight decorations', () => {
  it('marks words inside paragraphs, at the right positions', () => {
    const doc = docOf('She just ran.', 'Quietly, the harbour.');
    const set = allDecorations(doc, highlighter);
    const marked = set.find(0, doc.content.size).map((d) => doc.textBetween(d.from, d.to));
    expect(marked.sort()).toEqual(['Quietly', 'harbour', 'just']);
  });

  it('puts nothing in the document: marks are decorations, not content', () => {
    const doc = docOf('She just ran.');
    allDecorations(doc, highlighter);
    expect(doc.toJSON()).toEqual(docOf('She just ran.').toJSON());
    expect(JSON.stringify(doc.toJSON())).not.toContain('wc-hl');
  });

  it('reads a line break as one character so later words keep their place', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.text('one'),
        schema.node('hardBreak'),
        schema.text('just so'),
      ]),
    ]);
    const [mark] = allDecorations(doc, highlighter).find(0, doc.content.size);
    expect(doc.textBetween(mark!.from, mark!.to)).toBe('just');
  });

  it('matches a full rebuild after typing, deleting, splitting and joining', () => {
    let state = EditorState.create({
      doc: docOf(
        'She just ran quickly.',
        'All of a sudden the harbour.',
        'Nothing to see.',
        'The door and the door.',
      ),
    });
    let decorations = allDecorations(state.doc, highlighter);
    const steps: ((s: EditorState) => ReturnType<EditorState['tr']['insertText']>)[] = [
      (s) => s.tr.insertText(' just', 9),
      (s) => s.tr.insertText('ju', 3),
      (s) => s.tr.delete(2, 12),
      (s) => s.tr.split(8),
      (s) => s.tr.insertText('harbour harbour ', s.doc.content.size - 5),
      (s) => s.tr.join(s.doc.firstChild!.nodeSize),
      (s) =>
        s.tr.replaceWith(0, s.doc.content.size, docOf('Suddenly, just all of a sudden.').content),
      (s) => s.tr.insertText('x', 1).insertText('y', 5),
    ];
    for (const step of steps) {
      const tr = step(state);
      decorations = updateDecorations(decorations, tr, highlighter);
      state = state.apply(tr);
      expect(shape(decorations, state.doc)).toEqual(
        shape(allDecorations(state.doc, highlighter), state.doc),
      );
    }
  });

  it('only looks again at the paragraphs a change touched', () => {
    const base = docOf('She just ran.', 'The harbour.', 'Just so.');
    const state = EditorState.create({ doc: base });
    const decorations = allDecorations(state.doc, highlighter);
    let calls = 0;
    const counting = { ...highlighter, find: (text: string) => (calls++, highlighter.find(text)) };
    const tr = state.tr.insertText('!', 2);
    updateDecorations(decorations, tr, counting);
    expect(calls).toBe(1);
  });

  it('stays quick when a 10,000-word chapter is edited', () => {
    const paragraph =
      'She just walked quickly across the harbour, and all of a sudden the tower stood very still. ' +
      'The lantern swung over the water while the old sailors waited for the morning tide to turn.';
    const doc = docOf(...Array.from({ length: 330 }, () => paragraph));
    const first = performance.now();
    let decorations = allDecorations(doc, highlighter);
    const buildMs = performance.now() - first;
    let state = EditorState.create({ doc });
    const start = performance.now();
    for (let i = 0; i < 50; i += 1) {
      const tr = state.tr.insertText('x', 5 + i);
      decorations = updateDecorations(decorations, tr, highlighter);
      state = state.apply(tr);
    }
    const perKey = (performance.now() - start) / 50;
    expect(buildMs).toBeLessThan(1_000);
    expect(perKey).toBeLessThan(20);
  });
});
