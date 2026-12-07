import { describe, expect, it } from 'vitest';
import {
  applyDocHunks,
  blockText,
  canonicalJson,
  countDocHunks,
  docHunks,
  docSegments,
  entityPartChanges,
  entityPartPatch,
  scenePartChanges,
  scenePartPatch,
  topLevelBlocks,
  type EntityParts,
} from './revision-merge';
import type { RichTextDoc } from './schemas/entity';

const text = (value: string, marks?: { type: string }[]) => ({
  type: 'text',
  text: value,
  ...(marks ? { marks } : {}),
});
const p = (value: string, marks?: { type: string }[]) => ({
  type: 'paragraph',
  content: [text(value, marks)],
});
const h = (value: string, level = 2) => ({
  type: 'heading',
  attrs: { level },
  content: [text(value)],
});
const li = (...children: unknown[]) => ({ type: 'listItem', content: children });
const ul = (...items: unknown[]) => ({ type: 'bulletList', content: items });
const secret = (...children: unknown[]) => ({ type: 'secretBlock', content: children });
const spoiler = (chapterId: string, ...children: unknown[]) => ({
  type: 'spoilerBlock',
  attrs: { chapterId },
  content: children,
});
const doc = (...content: unknown[]): RichTextDoc => ({ type: 'doc', content });
const texts = (d: RichTextDoc | null) => topLevelBlocks(d).map(blockText);

describe('docHunks', () => {
  it('finds nothing between equal documents, and for two empty ones', () => {
    expect(docHunks([p('a'), p('b')], [p('a'), p('b')])).toEqual([]);
    expect(docHunks([], [])).toEqual([]);
  });

  it('numbers the runs that differ, from the top', () => {
    const hunks = docHunks(
      [p('one'), p('two'), p('three'), p('four'), p('five')],
      [p('one'), p('TWO'), p('three'), p('four'), p('FIVE'), p('six')],
    );
    expect(hunks).toEqual([
      { index: 0, currentFrom: 1, currentTo: 2, oldFrom: 1, oldTo: 2 },
      { index: 1, currentFrom: 4, currentTo: 5, oldFrom: 4, oldTo: 6 },
    ]);
  });

  it('joins blocks that differ side by side into one change', () => {
    const hunks = docHunks([p('a'), p('x1'), p('x2'), p('b')], [p('a'), p('y1'), p('b')]);
    expect(hunks).toEqual([{ index: 0, currentFrom: 1, currentTo: 3, oldFrom: 1, oldTo: 2 }]);
  });

  it('does not depend on the order of keys', () => {
    const a = { type: 'paragraph', attrs: { x: 1, y: 2 }, content: [text('hi')] };
    const b = { content: [{ text: 'hi', type: 'text' }], attrs: { y: 2, x: 1 }, type: 'paragraph' };
    expect(docHunks([a], [b])).toEqual([]);
    expect(canonicalJson(a)).toBe(canonicalJson(b));
  });

  it('counts a change of formatting as a change', () => {
    expect(countDocHunks(doc(p('same')), doc(p('same', [{ type: 'bold' }])))).toBe(1);
    expect(countDocHunks(doc(h('same', 2)), doc(h('same', 3)))).toBe(1);
  });

  it('never has two changes next to each other', () => {
    const cur = [p('a'), p('x1'), p('b'), p('x2'), p('c')];
    const old = [p('a'), p('y1'), p('b'), p('y2'), p('c')];
    const hunks = docHunks(cur, old);
    expect(hunks).toHaveLength(2);
    expect(hunks[1]!.currentFrom).toBeGreaterThan(hunks[0]!.currentTo);
  });
});

describe('applyDocHunks', () => {
  const current = doc(p('Intro'), p('Middle now'), p('Shared'), p('Ending now'), p('Added later'));
  const old = doc(p('Intro'), p('Middle then'), p('Shared'), p('Ending then'));

  it('with nothing chosen returns the current document itself', () => {
    expect(applyDocHunks(current, old, [])).toBe(current);
  });

  it('brings back only the chosen change and leaves everything else as it is', () => {
    const result = applyDocHunks(current, old, [0]);
    expect(texts(result)).toEqual(['Intro', 'Middle then', 'Shared', 'Ending now', 'Added later']);
  });

  it('brings back a later change without touching the earlier one', () => {
    // The last change covers both the edited ending and the paragraph added since.
    const result = applyDocHunks(current, old, [1]);
    expect(texts(result)).toEqual(['Intro', 'Middle now', 'Shared', 'Ending then']);
  });

  it('with every change chosen gives the old document', () => {
    const result = applyDocHunks(current, old, [0, 1]);
    expect(texts(result)).toEqual(texts(old));
  });

  it('does not depend on the order the changes are named in', () => {
    expect(applyDocHunks(current, old, [1, 0])).toEqual(applyDocHunks(current, old, [0, 1]));
  });

  it('refuses a change that does not exist', () => {
    expect(() => applyDocHunks(current, old, [2])).toThrow(RangeError);
    expect(() => applyDocHunks(current, old, [-1])).toThrow(RangeError);
    expect(() => applyDocHunks(current, old, [0.5])).toThrow(RangeError);
  });

  it('takes the start of the document', () => {
    const result = applyDocHunks(
      doc(p('New first'), p('Rest')),
      doc(p('Old first'), p('Rest')),
      [0],
    );
    expect(texts(result)).toEqual(['Old first', 'Rest']);
  });

  it('takes the end of the document', () => {
    const result = applyDocHunks(doc(p('Rest'), p('New last')), doc(p('Rest'), p('Old last')), [0]);
    expect(texts(result)).toEqual(['Rest', 'Old last']);
  });

  it('brings back a paragraph that was cut, in the place it was', () => {
    const result = applyDocHunks(doc(p('a'), p('c')), doc(p('a'), p('b'), p('c')), [0]);
    expect(texts(result)).toEqual(['a', 'b', 'c']);
  });

  it('removes a paragraph added since, when that change is chosen', () => {
    const result = applyDocHunks(doc(p('a'), p('new'), p('c')), doc(p('a'), p('c')), [0]);
    expect(texts(result)).toEqual(['a', 'c']);
  });

  it('keeps what was added at the end when only an earlier change is chosen', () => {
    const result = applyDocHunks(
      doc(p('first now'), p('keep'), p('tail now')),
      doc(p('first then'), p('keep')),
      [0],
    );
    expect(texts(result)).toEqual(['first then', 'keep', 'tail now']);
  });

  it('handles two changes with a single shared block between them', () => {
    const cur = doc(p('a1'), p('same'), p('b1'));
    const prev = doc(p('a0'), p('same'), p('b0'));
    expect(texts(applyDocHunks(cur, prev, [0]))).toEqual(['a0', 'same', 'b1']);
    expect(texts(applyDocHunks(cur, prev, [1]))).toEqual(['a1', 'same', 'b0']);
    expect(texts(applyDocHunks(cur, prev, [0, 1]))).toEqual(['a0', 'same', 'b0']);
  });

  it('works from an empty current text, and gives the old text back whole', () => {
    expect(texts(applyDocHunks(null, doc(p('a'), p('b')), [0]))).toEqual(['a', 'b']);
    expect(applyDocHunks(null, doc(p('a')), [0])).toMatchObject({ type: 'doc' });
  });

  it('gives null when nothing is left', () => {
    expect(applyDocHunks(doc(p('a')), null, [0])).toBeNull();
    expect(applyDocHunks(doc(p('a')), doc(), [0])).toBeNull();
  });

  it('keeps the other properties of the current document', () => {
    const current = { ...doc(p('a')), attrs: { note: 1 } } as RichTextDoc;
    const result = applyDocHunks(current, doc(p('b')), [0]);
    expect(result).toMatchObject({ type: 'doc', attrs: { note: 1 } });
  });

  it('does not change either input', () => {
    const cur = doc(p('a'), p('x'));
    const prev = doc(p('a'), p('y'));
    const before = JSON.stringify([cur, prev]);
    applyDocHunks(cur, prev, [0]);
    expect(JSON.stringify([cur, prev])).toBe(before);
  });

  it('moves a block whole, marks and all', () => {
    const bold = [{ type: 'bold' }];
    const result = applyDocHunks(doc(p('plain')), doc(p('plain', bold)), [0]);
    expect(result).toEqual(doc(p('plain', bold)));
  });

  it('keeps marks on the blocks it does not touch', () => {
    const marks = [{ type: 'italic' }];
    const result = applyDocHunks(
      doc(p('kept', marks), p('now')),
      doc(p('kept', marks), p('then')),
      [0],
    );
    expect(topLevelBlocks(result)[0]).toEqual(p('kept', marks));
    expect(texts(result)).toEqual(['kept', 'then']);
  });

  describe('nested lists', () => {
    const nested = (leaf: string) =>
      ul(li(p('top'), ul(li(p('inner one')), li(p(leaf)))), li(p('second')));

    it('brings a whole list back, nested items included, never half of it', () => {
      const result = applyDocHunks(doc(p('x'), nested('now')), doc(p('x'), nested('then')), [0]);
      expect(topLevelBlocks(result)[1]).toEqual(nested('then'));
    });

    it('leaves a list alone when the change chosen is elsewhere', () => {
      const result = applyDocHunks(
        doc(p('intro now'), p('between'), nested('now')),
        doc(p('intro then'), p('between'), nested('then')),
        [0],
      );
      expect(texts(result)[0]).toBe('intro then');
      expect(topLevelBlocks(result)[2]).toEqual(nested('now'));
    });

    it('reads a list as the text of all its items', () => {
      expect(blockText(nested('deep'))).toBe('top\ninner one\ndeep\nsecond');
    });
  });

  describe('secret blocks and reveal blocks', () => {
    it('keeps a secret block the current text has, when the change chosen is elsewhere', () => {
      const cur = doc(
        p('open now'),
        p('s1'),
        secret(p('the king is dead')),
        p('s2'),
        p('close now'),
      );
      const prev = doc(
        p('open then'),
        p('s1'),
        secret(p('the king lives')),
        p('s2'),
        p('close then'),
      );
      // Three changes: the opening, the secret block, the closing.
      expect(countDocHunks(cur, prev)).toBe(3);
      const result = applyDocHunks(cur, prev, [2]);
      expect(topLevelBlocks(result)[0]).toEqual(p('open now'));
      expect(topLevelBlocks(result)[2]).toEqual(secret(p('the king is dead')));
      expect(texts(result)[4]).toBe('close then');
    });

    it('brings a secret block back whole when its change is chosen', () => {
      const cur = doc(p('a'), secret(p('now'), p('more now')), p('b'));
      const prev = doc(p('a'), secret(p('then')), p('b'));
      const result = applyDocHunks(cur, prev, [0]);
      expect(result).toEqual(prev);
    });

    it('brings back a secret block that was removed, and does not open one that stays', () => {
      const cur = doc(p('a'), secret(p('keep me secret')));
      const prev = doc(p('a'), p('public then'), secret(p('keep me secret')));
      const result = applyDocHunks(cur, prev, [0]);
      expect(topLevelBlocks(result).map((b) => (b as { type: string }).type)).toEqual([
        'paragraph',
        'paragraph',
        'secretBlock',
      ]);
    });

    it('keeps a reveal block and its chapter whole', () => {
      const cur = doc(p('a now'), spoiler('ch-1', p('twist now')));
      const prev = doc(p('a then'), spoiler('ch-2', p('twist then')));
      expect(applyDocHunks(cur, prev, [0])).toEqual(prev);
      const apart = applyDocHunks(doc(p('a'), spoiler('ch-1', p('twist now'))), prev, []);
      expect(topLevelBlocks(apart)[1]).toEqual(spoiler('ch-1', p('twist now')));
    });

    it('treats a change of chapter on a reveal block as a change', () => {
      expect(countDocHunks(doc(spoiler('ch-1', p('x'))), doc(spoiler('ch-2', p('x'))))).toBe(1);
    });

    it('keeps a secret block nested inside another block with its parent', () => {
      const quote = (inner: string) => ({
        type: 'blockquote',
        content: [p('quoted'), secret(p(inner))],
      });
      const result = applyDocHunks(doc(quote('now')), doc(quote('then')), [0]);
      expect(result).toEqual(doc(quote('then')));
    });
  });
});

describe('docSegments', () => {
  it('lays the text out as unchanged runs and numbered changes', () => {
    const segments = docSegments(
      doc(p('a'), p('b now'), p('c')),
      doc(p('a'), p('b then'), p('c'), p('d')),
    );
    expect(segments.map((s) => s.kind)).toEqual(['same', 'hunk', 'same', 'hunk']);
    const first = segments[1]!;
    expect(first).toMatchObject({ kind: 'hunk', index: 0, formatOnly: false });
    expect(segments[0]).toEqual({ kind: 'same', texts: ['a'] });
    expect(segments[2]).toEqual({ kind: 'same', texts: ['c'] });
  });

  it('numbers its changes as applyDocHunks does', () => {
    const cur = doc(p('a'), p('x'), p('b'), p('y'));
    const prev = doc(p('a'), p('X'), p('b'), p('Y'));
    const numbers = docSegments(cur, prev).flatMap((s) => (s.kind === 'hunk' ? [s.index] : []));
    expect(numbers).toEqual([0, 1]);
    expect(texts(applyDocHunks(cur, prev, numbers))).toEqual(texts(prev));
  });

  it('says so when only the formatting changed', () => {
    const segments = docSegments(doc(p('same')), doc(p('same', [{ type: 'bold' }])));
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ kind: 'hunk', formatOnly: true });
  });

  it('is empty for two empty texts, and one run when nothing differs', () => {
    expect(docSegments(null, null)).toEqual([]);
    expect(docSegments(doc(p('a'), p('b')), doc(p('a'), p('b')))).toEqual([
      { kind: 'same', texts: ['a', 'b'] },
    ]);
  });

  it('names blocks that have no words', () => {
    expect(blockText({ type: 'horizontalRule' })).toBe('(a divider)');
    expect(blockText({ type: 'paragraph' })).toBe('(an empty block)');
  });
});

describe('entry values', () => {
  const entry = (extra: Partial<EntityParts> = {}): EntityParts => ({
    typeId: 't1',
    name: 'Mira',
    aliases: ['Fisher'],
    summary: 'A fisher.',
    fields: { rank: 'Captain', age: 30 },
    startDay: 10,
    endDay: null,
    ...extra,
  });

  it('lists only the values that differ', () => {
    const changes = entityPartChanges(
      entry({ name: 'Mira Vey', fields: { rank: 'Admiral', age: 30 } }),
      entry(),
    );
    expect(changes.map((c) => c.key)).toEqual(['name', 'field:rank']);
    expect(changes[1]).toEqual({ key: 'field:rank', current: 'Admiral', old: 'Captain' });
  });

  it('lists a field that only one side has, with null for the other', () => {
    const changes = entityPartChanges(
      entry({ fields: { rank: 'Captain' } }),
      entry({ fields: { rank: 'Captain', age: 30 } }),
    );
    expect(changes).toEqual([{ key: 'field:age', current: null, old: 30 }]);
  });

  it('leaves fields out for a version of another type', () => {
    const changes = entityPartChanges(
      entry({ typeId: 't2', name: 'Mira Vey', fields: { other: 1 } }),
      entry(),
    );
    expect(changes.map((c) => c.key)).toEqual(['name']);
  });

  it('treats a version from before types were recorded as the same type', () => {
    const changes = entityPartChanges(
      entry({ fields: { rank: 'Admiral' } }),
      entry({ typeId: undefined, fields: { rank: 'Captain' } }),
    );
    expect(changes.map((c) => c.key)).toEqual(['field:rank']);
  });

  it('builds a patch of just the chosen values', () => {
    const current = entry({
      name: 'Mira Vey',
      summary: 'Now',
      fields: { rank: 'Admiral', age: 31 },
    });
    expect(entityPartPatch(current, entry(), ['name'])).toEqual({ name: 'Mira' });
    expect(entityPartPatch(current, entry(), ['field:rank'])).toEqual({
      fields: { rank: 'Captain', age: 31 },
    });
    expect(entityPartPatch(current, entry(), ['summary', 'startDay'])).toEqual({
      summary: 'A fisher.',
      startDay: 10,
    });
  });

  it('removes a field the old version did not have', () => {
    const current = entry({ fields: { rank: 'Captain', extra: 'x' } });
    const old = entry({ fields: { rank: 'Captain' } });
    expect(entityPartPatch(current, old, ['field:extra'])).toEqual({ fields: { rank: 'Captain' } });
  });

  it('refuses unknown keys and fields of another type', () => {
    expect(() => entityPartPatch(entry(), entry(), ['visibility'])).toThrow(RangeError);
    expect(() => entityPartPatch(entry(), entry(), ['field:'])).toThrow(RangeError);
    expect(() => entityPartPatch(entry({ typeId: 't2' }), entry(), ['field:rank'])).toThrow(
      RangeError,
    );
  });
});

describe('scene and chapter values', () => {
  it('lists the title and summary that differ and builds a patch', () => {
    const now = { title: 'New', summary: 'Same' };
    const then = { title: 'Old', summary: 'Same' };
    expect(scenePartChanges(now, then)).toEqual([{ key: 'title', current: 'New', old: 'Old' }]);
    expect(scenePartPatch(then, ['title'])).toEqual({ title: 'Old' });
    expect(() => scenePartPatch(then, ['body'])).toThrow(RangeError);
  });
});

describe('applyDocHunks on many generated documents', () => {
  // A small seeded generator, so a failure can be reproduced.
  const rng = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const words = ['a', 'b', 'c', 'd', 'e', 'f'];
  const randomDoc = (next: () => number): RichTextDoc => {
    const count = Math.floor(next() * 9);
    return doc(
      ...Array.from({ length: count }, () => p(words[Math.floor(next() * words.length)]!)),
    );
  };

  it('keeps everything outside the chosen changes, and nothing else', () => {
    const next = rng(42);
    for (let round = 0; round < 300; round++) {
      const current = randomDoc(next);
      const old = randomDoc(next);
      const cur = topLevelBlocks(current);
      const prev = topLevelBlocks(old);
      const hunks = docHunks(cur, prev);
      const all = hunks.map((hunk) => hunk.index);

      expect(topLevelBlocks(applyDocHunks(current, old, all))).toEqual(prev);
      expect(applyDocHunks(current, old, [])).toBe(current);

      // Choosing one change alone changes only its own stretch.
      for (const hunk of hunks) {
        const result = topLevelBlocks(applyDocHunks(current, old, [hunk.index]));
        expect(result).toEqual([
          ...cur.slice(0, hunk.currentFrom),
          ...prev.slice(hunk.oldFrom, hunk.oldTo),
          ...cur.slice(hunk.currentTo),
        ]);
      }
    }
  });
});
