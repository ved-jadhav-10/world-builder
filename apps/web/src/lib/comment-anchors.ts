import { Extension } from '@tiptap/react';
import type { Node as PmNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { useSyncExternalStore } from 'react';
import { makeAnchor, resolveAnchor, type CommentAnchor } from '@atlas/shared';
import { requestComments } from './comment-events';

/*
 * Comments on a passage, in the editor. Nothing is written into the document: each open thread
 * that has an anchor (the quoted words and a little around them, kept on the comment) is looked
 * for in the text and the words found get a highlight, drawn as a decoration. So the saved
 * article, its history and every export are untouched, and the highlight follows the words as
 * the text changes or disappears when they are deleted.
 */

export interface ThreadAnchor {
  threadId: string;
  anchor: CommentAnchor;
}

interface State {
  anchors: readonly ThreadAnchor[];
  found: ReadonlySet<string>;
  decorations: DecorationSet;
}

/** Dispatch `tr.setMeta(commentAnchorsKey, anchors)` to highlight a new set of threads. */
export const commentAnchorsKey = new PluginKey<State>('commentAnchors');

// ---- Text and positions ----------------------------------------------------------

interface Layout {
  text: string;
  blocks: { start: number; offset: number; length: number }[];
}

/**
 * The document's text as anchors measure it: each text block on its own line (empty ones skipped,
 * as the server does), with where each block begins in the document and in that text.
 */
function layoutOf(doc: PmNode): Layout {
  const parts: string[] = [];
  const blocks: Layout['blocks'] = [];
  let offset = 0;
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const text = node.textBetween(0, node.content.size, undefined, ' ');
    if (text.length > 0) {
      blocks.push({ start: pos + 1, offset, length: text.length });
      parts.push(text);
      offset += text.length + 1;
    }
    return false;
  });
  return { text: parts.join('\n'), blocks };
}

function offsetToPos(layout: Layout, offset: number, isEnd: boolean): number | null {
  for (const block of layout.blocks) {
    const last = block.offset + block.length;
    if (offset >= block.offset && (isEnd ? offset <= last : offset < last)) {
      return block.start + (offset - block.offset);
    }
  }
  return null;
}

/** A document position as a text offset, pulled to the nearest text when it is between blocks. */
function posToOffset(layout: Layout, pos: number, isEnd: boolean): number | null {
  let found: number | null = null;
  for (const block of layout.blocks) {
    const last = block.start + block.length;
    if (pos >= block.start && pos <= last) return block.offset + (pos - block.start);
    if (isEnd && last < pos) found = block.offset + block.length;
    if (!isEnd && block.start > pos && found === null) found = block.offset;
  }
  return found;
}

/** The anchor for the words between two document positions, or null when no words are selected. */
export function anchorForRange(doc: PmNode, from: number, to: number): CommentAnchor | null {
  const layout = layoutOf(doc);
  let start = posToOffset(layout, Math.min(from, to), false);
  let end = posToOffset(layout, Math.max(from, to), true);
  if (start === null || end === null) return null;
  while (start < end && /\s/.test(layout.text[start]!)) start++;
  while (end > start && /\s/.test(layout.text[end - 1]!)) end--;
  return end > start ? makeAnchor(layout.text, start, end) : null;
}

/** Where each thread's words are in the document now; a thread whose words are gone is left out. */
export function highlightRanges(
  doc: PmNode,
  anchors: readonly ThreadAnchor[],
): { threadId: string; from: number; to: number }[] {
  const layout = layoutOf(doc);
  const ranges: { threadId: string; from: number; to: number }[] = [];
  for (const { threadId, anchor } of anchors) {
    const range = resolveAnchor(layout.text, anchor);
    if (!range) continue;
    const from = offsetToPos(layout, range.start, false);
    const to = offsetToPos(layout, range.end, true);
    if (from !== null && to !== null && to > from) ranges.push({ threadId, from, to });
  }
  return ranges;
}

function build(doc: PmNode, anchors: readonly ThreadAnchor[]) {
  const ranges = highlightRanges(doc, anchors);
  return {
    found: new Set(ranges.map((range) => range.threadId)),
    decorations: DecorationSet.create(
      doc,
      ranges.map((range) =>
        Decoration.inline(range.from, range.to, {
          class: 'comment-anchor',
          'data-comment-thread': range.threadId,
        }),
      ),
    ),
  };
}

// ---- Which threads are still found (for "passage removed") -------------------------------

let foundNow: ReadonlySet<string> | null = null;
const listeners = new Set<() => void>();
const setFound = (next: ReadonlySet<string> | null) => {
  foundNow = next;
  listeners.forEach((listener) => listener());
};

/**
 * Whether a thread's passage is in the text on this page: true or false while an editor is
 * showing the text, null when there is none to ask (so nothing is claimed either way).
 */
export function usePassageFound(threadId: string): boolean | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => (foundNow === null ? null : foundNow.has(threadId)),
    () => null,
  );
}

// ---- The extension --------------------------------------------------------------------

export const CommentAnchors = Extension.create({
  name: 'commentAnchors',

  // The keyboard way to "Comment" on the selected words (the floating button is for the mouse).
  addKeyboardShortcuts() {
    return {
      'Mod-Alt-m': () => {
        const { doc, selection } = this.editor.state;
        const anchor = anchorForRange(doc, selection.from, selection.to);
        if (!anchor) return false;
        requestComments({ type: 'compose', anchor });
        return true;
      },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<State>({
        key: commentAnchorsKey,
        state: {
          init: () => ({ anchors: [], found: new Set(), decorations: DecorationSet.empty }),
          apply: (tr, previous, _old, next) => {
            const meta = tr.getMeta(commentAnchorsKey) as readonly ThreadAnchor[] | undefined;
            if (!meta && !tr.docChanged) return previous;
            const anchors = meta ?? previous.anchors;
            return { anchors, ...build(next.doc, anchors) };
          },
        },
        props: {
          decorations: (state) => commentAnchorsKey.getState(state)?.decorations,
          handleDOMEvents: {
            // Works in a read-only editor too, which is how commenters see the article.
            click: (_view, event) => {
              const target = event.target instanceof Element ? event.target : null;
              const id = target
                ?.closest('[data-comment-thread]')
                ?.getAttribute('data-comment-thread');
              if (id) requestComments({ type: 'open', threadId: id });
              return false;
            },
          },
        },
        view: () => ({
          update: (view, previous) => {
            const state = commentAnchorsKey.getState(view.state);
            if (state && state !== commentAnchorsKey.getState(previous)) setFound(state.found);
          },
          destroy: () => setFound(null),
        }),
      }),
    ];
  },
});
