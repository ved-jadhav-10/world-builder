import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { prosemirrorToYXmlFragment, yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { describe, expect, it, vi } from 'vitest';
import {
  COLLAB_FIELD,
  normalizeRichText,
  readRichText,
  replaceRichText,
  writeRichText,
  type RichTextDoc,
} from '@atlas/shared';
import {
  ConditionalBlock,
  MapEmbed,
  SecretBlock,
  SpoilerBlock,
  TableRollEmbed,
  TimelineEmbed,
} from '@/components/rich-text-extensions';

// The node views are React and need a browser; the schema only needs the nodes themselves.
vi.mock('@/components/rich-text-embed-views', () => ({
  ConditionalBlockView: () => null,
  MapEmbedView: () => null,
  SpoilerBlockView: () => null,
  TableRollEmbedView: () => null,
  TimelineEmbedView: () => null,
}));

/*
 * The server builds the shared document from the saved JSON without the editor's schema (see
 * collab-doc.ts in the shared package). These tests hold that converter to what the editor's own
 * binding reads and writes, using the real editor schema: the same extensions the scene page and
 * the article editor load.
 */
const schema = getSchema([
  StarterKit.configure({ heading: { levels: [2, 3] }, link: { openOnClick: false } }),
  SecretBlock,
  SpoilerBlock,
  ConditionalBlock,
  MapEmbed,
  TimelineEmbed,
  TableRollEmbed,
]);

const doc = (...content: unknown[]) => ({ type: 'doc', content }) as RichTextDoc;
const p = (...content: unknown[]) => ({ type: 'paragraph', content });
const t = (text: string, ...marks: unknown[]) => ({
  type: 'text',
  text,
  ...(marks.length ? { marks } : {}),
});

const everything = doc(
  { type: 'heading', attrs: { level: 2 }, content: [t('A heading')] },
  { type: 'heading', attrs: { level: 3 }, content: [t('A subheading')] },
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
            attrs: { start: 3 },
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
  {
    type: 'conditionalBlock',
    attrs: { condition: 'war_started and year >= 1200' },
    content: [p(t('Only while the war is on'))],
  },
  { type: 'mapEmbed', attrs: { mapId: '22222222-2222-4222-8222-222222222222' } },
  { type: 'tableRoll', attrs: { tableId: '33333333-3333-4333-8333-333333333333' } },
  { type: 'timelineEmbed', attrs: { typeId: '' } },
  p(t('Ünïcödé, 日本語 and an emoji 🙂 end.')),
  p(),
);

/** What the editor itself would hold and save for a body: loaded into the schema and written out. */
const throughEditor = (body: RichTextDoc) =>
  normalizeRichText(schema.nodeFromJSON(body).toJSON() as RichTextDoc);

describe('the converter against the editor binding', () => {
  it('uses a schema that really knows every node of the fixture', () => {
    const kept = JSON.stringify(throughEditor(everything));
    for (const name of [
      'secretBlock',
      'spoilerBlock',
      'conditionalBlock',
      'mapEmbed',
      'tableRoll',
      'timelineEmbed',
    ]) {
      expect(kept).toContain(name);
    }
    for (const mark of ['bold', 'italic', 'strike', 'code', 'underline', 'link']) {
      expect(kept).toContain(`"type":"${mark}"`);
    }
  });

  it('shows in the editor the content the server put in the shared document', () => {
    const ydoc = new Y.Doc();
    const fragment = ydoc.getXmlFragment(COLLAB_FIELD);
    writeRichText(fragment, everything);
    const shown = yXmlFragmentToProseMirrorRootNode(fragment, schema);
    expect(normalizeRichText(shown.toJSON() as RichTextDoc)).toEqual(throughEditor(everything));
    // And the editor found nothing it had to throw away.
    expect(fragment.length).toBe(everything.content!.length);
  });

  it('reads on the server what the editor wrote into the shared document', () => {
    const ydoc = new Y.Doc();
    const fragment = ydoc.getXmlFragment(COLLAB_FIELD);
    prosemirrorToYXmlFragment(schema.nodeFromJSON(everything), fragment);
    expect(normalizeRichText(readRichText(fragment))).toEqual(throughEditor(everything));
  });

  it('still agrees after the editor changes a document the server built', () => {
    const ydoc = new Y.Doc();
    const fragment = ydoc.getXmlFragment(COLLAB_FIELD);
    writeRichText(fragment, everything);
    // The editor edits its own copy and writes the new state back over the same fragment.
    const edited = schema.nodeFromJSON(
      doc(...(everything.content as unknown[]), p(t('Typed by someone', { type: 'bold' }))),
    );
    prosemirrorToYXmlFragment(edited, fragment);
    expect(normalizeRichText(readRichText(fragment))).toEqual(
      normalizeRichText(edited.toJSON() as RichTextDoc),
    );
  });

  it('shows a replacement made on the server, and an emptied document', () => {
    const ydoc = new Y.Doc();
    const fragment = ydoc.getXmlFragment(COLLAB_FIELD);
    writeRichText(fragment, doc(p(t('before'))));
    const after = doc(
      { type: 'secretBlock', content: [p(t('replaced'))] },
      p(t('and '), t('more', { type: 'bold' })),
    );
    replaceRichText(fragment, after);
    expect(
      normalizeRichText(
        yXmlFragmentToProseMirrorRootNode(fragment, schema).toJSON() as RichTextDoc,
      ),
    ).toEqual(throughEditor(after));
    replaceRichText(fragment, null);
    expect(fragment.length).toBe(0);
  });

  it('reads an empty editor as no body, which is what the editor saves', () => {
    const ydoc = new Y.Doc();
    const fragment = ydoc.getXmlFragment(COLLAB_FIELD);
    prosemirrorToYXmlFragment(schema.nodeFromJSON(doc(p())), fragment);
    expect(readRichText(fragment)).toBeNull();
  });
});
