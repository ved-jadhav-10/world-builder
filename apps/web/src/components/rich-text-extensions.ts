import { mergeAttributes, Node, ReactNodeViewRenderer } from '@tiptap/react';
import { CONDITIONAL_BLOCK_NODE, SECRET_BLOCK_NODE, SPOILER_BLOCK_NODE } from '@atlas/shared';
import {
  ConditionalBlockView,
  MapEmbedView,
  SpoilerBlockView,
  TableRollEmbedView,
  TimelineEmbedView,
} from '@/components/rich-text-embed-views';

/** A part of an article only the GM sees. Everyone else is sent the article without it. */
export const SecretBlock = Node.create({
  name: SECRET_BLOCK_NODE,
  group: 'block',
  content: 'block+',
  defining: true,
  parseHTML: () => [{ tag: 'div[data-secret-block]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'div',
    mergeAttributes(HTMLAttributes, { 'data-secret-block': 'true', class: 'secret-block' }),
    0,
  ],
});

/**
 * A part of an article the reader wiki holds back until the reader has read a chapter. Inside the
 * app it is ordinary content; the wiki's server resolves it and never sends the chapter.
 */
export const SpoilerBlock = Node.create({
  name: SPOILER_BLOCK_NODE,
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes: () => ({
    chapterId: {
      default: '',
      parseHTML: (element) => element.getAttribute('data-chapter-id') ?? '',
      renderHTML: (attributes) => ({ 'data-chapter-id': String(attributes.chapterId ?? '') }),
    },
  }),
  parseHTML: () => [{ tag: 'div[data-spoiler-block]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'div',
    mergeAttributes(HTMLAttributes, { 'data-spoiler-block': 'true', class: 'spoiler-block' }),
    0,
  ],
  addNodeView: () => ReactNodeViewRenderer(SpoilerBlockView),
});

/**
 * A part of an article shown only while a condition over the world's variables holds. The GM sees
 * the block with its condition; everyone else is sent the article with the block already decided
 * by the server (gone, or just its content), so neither the condition nor the variables reach them.
 */
export const ConditionalBlock = Node.create({
  name: CONDITIONAL_BLOCK_NODE,
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes: () => ({
    condition: {
      default: '',
      parseHTML: (element) => element.getAttribute('data-condition') ?? '',
      renderHTML: (attributes) => ({ 'data-condition': String(attributes.condition ?? '') }),
    },
  }),
  parseHTML: () => [{ tag: 'div[data-conditional-block]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'div',
    mergeAttributes(HTMLAttributes, {
      'data-conditional-block': 'true',
      class: 'conditional-block',
    }),
    0,
  ],
  addNodeView: () => ReactNodeViewRenderer(ConditionalBlockView),
});

/** A map shown inside an article as a picture that opens the map. */
export const MapEmbed = Node.create({
  name: 'mapEmbed',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes: () => ({ mapId: { default: '' } }),
  parseHTML: () => [{ tag: 'div[data-map-embed]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'div',
    mergeAttributes({ 'data-map-embed': 'true', 'data-map-id': HTMLAttributes.mapId }),
  ],
  addNodeView: () => ReactNodeViewRenderer(MapEmbedView),
});

/**
 * A rollable table the GM can roll from inside the article. Only the table's id is stored; the
 * name and the results are fetched (and rolled) when viewed, so nothing about the table is
 * written into the article or its exports.
 */
export const TableRollEmbed = Node.create({
  name: 'tableRoll',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes: () => ({ tableId: { default: '' } }),
  parseHTML: () => [{ tag: 'div[data-table-roll]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'div',
    mergeAttributes({ 'data-table-roll': 'true', 'data-table-id': HTMLAttributes.tableId }),
  ],
  addNodeView: () => ReactNodeViewRenderer(TableRollEmbedView),
});

/** A short list of dated entries (all, or one type) shown inside an article. */
export const TimelineEmbed = Node.create({
  name: 'timelineEmbed',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes: () => ({ typeId: { default: '' } }),
  parseHTML: () => [{ tag: 'div[data-timeline-embed]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'div',
    mergeAttributes({ 'data-timeline-embed': 'true', 'data-type-id': HTMLAttributes.typeId }),
  ],
  addNodeView: () => ReactNodeViewRenderer(TimelineEmbedView),
});
