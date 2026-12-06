import { mergeAttributes, Node, ReactNodeViewRenderer } from '@tiptap/react';
import { SECRET_BLOCK_NODE, SPOILER_BLOCK_NODE } from '@atlas/shared';
import {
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
