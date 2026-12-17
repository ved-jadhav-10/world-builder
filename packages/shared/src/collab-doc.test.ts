import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import {
  COLLAB_FIELD,
  bumpGeneration,
  claimedGeneration,
  generationToken,
  mayJoinGeneration,
  normalizeRichText,
  readGeneration,
  readRichText,
  replaceRichText,
  writeRichText,
} from './collab-doc';
import type { RichTextDoc } from './schemas/entity';

const doc = (...content: unknown[]) => ({ type: 'doc', content }) as RichTextDoc;
const p = (...content: unknown[]) => ({ type: 'paragraph', content });
const t = (text: string, ...marks: unknown[]) => ({
  type: 'text',
  text,
  ...(marks.length ? { marks } : {}),
});

/** Every kind of node and mark the editors can produce. */
const everything = doc(
  { type: 'heading', attrs: { level: 2 }, content: [t('A heading')] },
  p(
    t('Plain, '),
    t('bold', { type: 'bold' }),
    t(' and '),
    t('bold italic', { type: 'bold' }, { type: 'italic' }),
    t(', '),
    t('struck', { type: 'strike' }),
    t(' '),
    t('code', { type: 'code' }),
    t(' '),
    t('underlined', { type: 'underline' }),
    t(' and a '),
    t('link', {
      type: 'link',
      attrs: { href: 'https://example.com/a?b=c', target: '_blank', rel: 'noopener', class: null },
    }),
    t('.'),
  ),
  p(t('line one'), { type: 'hardBreak' }, t('line two')),
  { type: 'blockquote', content: [p(t('A quote'))] },
  {
    type: 'bulletList',
    content: [
      { type: 'listItem', content: [p(t('one'))] },
      {
        type: 'listItem',
        content: [
          p(t('two')),
          {
            type: 'orderedList',
            attrs: { start: 3, type: null },
            content: [{ type: 'listItem', content: [p(t('nested'))] }],
          },
        ],
      },
    ],
  },
  { type: 'codeBlock', attrs: { language: 'js' }, content: [t('const a = 1;')] },
  { type: 'horizontalRule' },
  {
    type: 'secretBlock',
    content: [p(t('Only the GM sees this ')), p(t('second', { type: 'italic' }))],
  },
  {
    type: 'spoilerBlock',
    attrs: { chapterId: '11111111-1111-4111-8111-111111111111' },
    content: [p(t('Held back until a chapter'))],
  },
  {
    type: 'spoilerBlock',
    attrs: { chapterId: '', revealDay: 450 },
    content: [p(t('Held back until an in-world date'))],
  },
  { type: 'mapEmbed', attrs: { mapId: '22222222-2222-4222-8222-222222222222' } },
  { type: 'tableRoll', attrs: { tableId: '33333333-3333-4333-8333-333333333333' } },
  { type: 'timelineEmbed', attrs: { typeId: '' } },
  p(t('Ünïcödé, 日本語 and an emoji 🙂 end.')),
  { type: 'paragraph' },
);

const fresh = () => {
  const ydoc = new Y.Doc();
  return { ydoc, fragment: ydoc.getXmlFragment(COLLAB_FIELD) };
};

describe('writeRichText and readRichText', () => {
  it('round-trips a document with every node and mark', () => {
    const { fragment } = fresh();
    writeRichText(fragment, everything);
    expect(normalizeRichText(readRichText(fragment))).toEqual(normalizeRichText(everything));
  });

  it('keeps the attributes of marks and nodes', () => {
    const { fragment } = fresh();
    writeRichText(fragment, everything);
    const read = readRichText(fragment)!;
    const link = JSON.stringify(read).match(/"type":"link","attrs":(\{[^}]*\})/)?.[1];
    expect(JSON.parse(link!)).toMatchObject({
      href: 'https://example.com/a?b=c',
      target: '_blank',
    });
    expect(JSON.stringify(read)).toContain('"chapterId":"11111111-1111-4111-8111-111111111111"');
    expect(JSON.stringify(read)).toContain('"revealDay":450');
    expect(JSON.stringify(read)).toContain('"level":2');
  });

  it('reads an empty fragment, and one empty paragraph, as null', () => {
    const empty = fresh();
    expect(readRichText(empty.fragment)).toBeNull();
    writeRichText(empty.fragment, doc({ type: 'paragraph' }));
    expect(readRichText(empty.fragment)).toBeNull();
    const blank = fresh();
    writeRichText(blank.fragment, null);
    expect(readRichText(blank.fragment)).toBeNull();
  });

  it('survives going through an update, as it does between two servers or a client', () => {
    const a = fresh();
    writeRichText(a.fragment, everything);
    const b = fresh();
    Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc));
    expect(normalizeRichText(readRichText(b.fragment))).toEqual(normalizeRichText(everything));
  });

  it('replaces the content as one change that reaches another copy', () => {
    const a = fresh();
    const b = fresh();
    writeRichText(a.fragment, doc(p(t('before'))));
    Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc));
    b.ydoc.on('update', (update: Uint8Array) => Y.applyUpdate(a.ydoc, update));
    a.ydoc.on('update', (update: Uint8Array) => Y.applyUpdate(b.ydoc, update));
    const updates: number[] = [];
    b.ydoc.on('update', () => updates.push(1));
    replaceRichText(a.fragment, doc(p(t('after'), { type: 'hardBreak' }, t('more'))));
    expect(updates).toHaveLength(1);
    expect(normalizeRichText(readRichText(b.fragment))).toEqual(
      normalizeRichText(doc(p(t('after'), { type: 'hardBreak' }, t('more')))),
    );
    replaceRichText(a.fragment, null);
    expect(readRichText(b.fragment)).toBeNull();
  });

  it('ignores text outside a block, empty text and unknown junk', () => {
    const { fragment } = fresh();
    writeRichText(fragment, {
      type: 'doc',
      content: [t('stray'), 5, null, p(t(''), t('kept'))],
    } as unknown as RichTextDoc);
    expect(readRichText(fragment)).toEqual(doc(p(t('kept'))));
  });
});

describe('normalizeRichText', () => {
  it('counts missing and null attributes the same', () => {
    const a = doc({ type: 'heading', attrs: { level: 2, id: null }, content: [t('x')] });
    const b = doc({ type: 'heading', attrs: { level: 2 }, content: [t('x')] });
    expect(normalizeRichText(a)).toEqual(normalizeRichText(b));
  });

  it('ignores the order of marks and splits of equal text', () => {
    const a = doc(p(t('ab', { type: 'bold' }, { type: 'italic' })));
    const b = doc(
      p(t('a', { type: 'italic' }, { type: 'bold' }), t('b', { type: 'bold' }, { type: 'italic' })),
    );
    expect(normalizeRichText(a)).toEqual(normalizeRichText(b));
  });

  it('tells different text and different marks apart', () => {
    expect(normalizeRichText(doc(p(t('a'))))).not.toEqual(normalizeRichText(doc(p(t('b')))));
    expect(normalizeRichText(doc(p(t('a'))))).not.toEqual(
      normalizeRichText(doc(p(t('a', { type: 'bold' })))),
    );
  });

  it('treats no body, a body with no content and one empty paragraph as empty', () => {
    expect(normalizeRichText(null)).toBeNull();
    expect(normalizeRichText({ type: 'doc' })).toBeNull();
    expect(normalizeRichText(doc())).toBeNull();
    expect(normalizeRichText(doc({ type: 'paragraph' }))).toBeNull();
    expect(normalizeRichText(doc({ type: 'paragraph' }, p(t('x'))))).not.toBeNull();
  });
});

describe('generations', () => {
  it('starts with none, and a bump gives a new one each time', () => {
    const shared = new Y.Doc();
    expect(readGeneration(shared)).toBeNull();
    const first = bumpGeneration(shared);
    expect(readGeneration(shared)).toBe(first);
    const second = bumpGeneration(shared);
    expect(second).not.toBe(first);
    expect(readGeneration(shared)).toBe(second);
  });

  it('travels with the document to another copy', () => {
    const server = new Y.Doc();
    const generation = bumpGeneration(server);
    const browser = new Y.Doc();
    Y.applyUpdate(browser, Y.encodeStateAsUpdate(server));
    expect(readGeneration(browser)).toBe(generation);
  });

  it('is changed together with the text by one transaction', () => {
    const server = new Y.Doc();
    const seen: string[] = [];
    server.on('update', () => seen.push('update'));
    server.transact(() => {
      replaceRichText(server.getXmlFragment(COLLAB_FIELD), doc({ type: 'paragraph' }));
      bumpGeneration(server);
    });
    expect(seen).toHaveLength(1);
  });

  it('reads what a browser claims, and nothing odd', () => {
    expect(claimedGeneration(generationToken('abc'))).toBe('abc');
    expect(claimedGeneration(generationToken(null))).toBeNull();
    expect(claimedGeneration('session')).toBeNull();
    expect(claimedGeneration('{not json')).toBeNull();
    expect(claimedGeneration('{"generation":5}')).toBeNull();
    expect(claimedGeneration('{"generation":""}')).toBeNull();
    expect(claimedGeneration(undefined)).toBeNull();
  });

  it('lets a copy join only the generation it is from', () => {
    expect(mayJoinGeneration(null, 'a')).toBe(true);
    expect(mayJoinGeneration(null, null)).toBe(true);
    expect(mayJoinGeneration('a', 'a')).toBe(true);
    expect(mayJoinGeneration('a', 'b')).toBe(false);
    // The server has dropped the document from memory: it will be built again.
    expect(mayJoinGeneration('a', null)).toBe(false);
  });
});
