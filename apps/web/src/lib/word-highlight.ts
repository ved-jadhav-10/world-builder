import { Extension } from '@tiptap/react';
import type { Node as PmNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { HighlightCategory, Highlighter } from '@atlas/shared';

/**
 * Marks the words the Word check flags while someone writes. Everything here is a decoration, so
 * nothing is ever written into the document, saved, exported or shown to anyone else.
 */

interface WordHighlightState {
  highlighter: Highlighter | null;
  decorations: DecorationSet;
}

/** Dispatch `tr.setMeta(wordHighlightKey, { highlighter })` to start, change or stop marking. */
export const wordHighlightKey = new PluginKey<WordHighlightState>('wordHighlight');

/** What a decoration remembers about the word it marks, for the note that explains it. */
export interface WordHighlightSpec {
  term: string;
  category: HighlightCategory;
}

/** The marks for one paragraph (any block that holds text), at document position `pos`. */
export function blockDecorations(node: PmNode, pos: number, highlighter: Highlighter) {
  // Leaf nodes such as hard breaks read as one character, so offsets line up with positions.
  const text = node.textBetween(0, node.content.size, undefined, ' ');
  const spec = (term: string, category: HighlightCategory): WordHighlightSpec => ({
    term,
    category,
  });
  return highlighter.find(text).map((match) =>
    Decoration.inline(
      pos + 1 + match.start,
      pos + 1 + match.end,
      {
        class: `wc-hl wc-hl-${match.category}`,
        'data-wc-term': match.term,
        'data-wc-category': match.category,
      },
      spec(match.term, match.category),
    ),
  );
}

/** Marks for the whole document. */
export function allDecorations(doc: PmNode, highlighter: Highlighter): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    decorations.push(...blockDecorations(node, pos, highlighter));
    return false;
  });
  return DecorationSet.create(doc, decorations);
}

/**
 * Brings marks up to date after a change by looking again only at the paragraphs it touched; the
 * rest are carried over (moved along with the text). Typing in a long chapter stays cheap.
 */
export function updateDecorations(
  previous: DecorationSet,
  tr: Transaction,
  highlighter: Highlighter,
): DecorationSet {
  const doc = tr.doc;
  let set = previous.map(tr.mapping, doc);

  const touched = new Map<number, PmNode>();
  tr.mapping.maps.forEach((map, i) => {
    const after = tr.mapping.slice(i + 1);
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      const from = Math.max(0, after.map(newStart, -1) - 1);
      const to = Math.min(doc.content.size, after.map(newEnd, 1) + 1);
      doc.nodesBetween(from, to, (node, pos) => {
        if (!node.isTextblock) return true;
        touched.set(pos, node);
        return false;
      });
    });
  });

  const fresh: Decoration[] = [];
  for (const [pos, node] of touched) {
    set = set.remove(set.find(pos, pos + node.nodeSize));
    fresh.push(...blockDecorations(node, pos, highlighter));
  }
  return fresh.length > 0 ? set.add(doc, fresh) : set;
}

export const WordHighlight = Extension.create({
  name: 'wordHighlight',

  addProseMirrorPlugins() {
    return [
      new Plugin<WordHighlightState>({
        key: wordHighlightKey,
        state: {
          init: () => ({ highlighter: null, decorations: DecorationSet.empty }),
          apply: (tr, previous, _oldState, newState) => {
            const meta = tr.getMeta(wordHighlightKey) as
              { highlighter: Highlighter | null } | undefined;
            if (meta) {
              return {
                highlighter: meta.highlighter,
                decorations: meta.highlighter
                  ? allDecorations(newState.doc, meta.highlighter)
                  : DecorationSet.empty,
              };
            }
            if (!tr.docChanged || !previous.highlighter) return previous;
            return {
              highlighter: previous.highlighter,
              decorations: updateDecorations(previous.decorations, tr, previous.highlighter),
            };
          },
        },
        props: {
          decorations: (state) => wordHighlightKey.getState(state)?.decorations,
        },
      }),
    ];
  },
});
