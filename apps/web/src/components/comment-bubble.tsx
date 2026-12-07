import type { Editor } from '@tiptap/react';
import { MessageSquarePlus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CommentAnchor } from '@atlas/shared';
import { anchorForRange } from '@/lib/comment-anchors';
import { requestComments } from '@/lib/comment-events';

/** The anchor for what is selected in the editor, or null when it cannot be worked out. */
function anchorOfSelection(editor: Editor, selection: Selection): CommentAnchor | null {
  try {
    const from = editor.view.posAtDOM(selection.anchorNode!, selection.anchorOffset);
    const to = editor.view.posAtDOM(selection.focusNode!, selection.focusOffset);
    return anchorForRange(editor.state.doc, from, to);
  } catch {
    return null;
  }
}

/**
 * A small "Comment" button that floats under the words you select in the editor, whether you
 * can edit the text or only read it. It starts a comment about that passage in the comments
 * dialog. It reads the browser's own selection, so it works in a read-only editor too.
 */
export function CommentBubble({ editor }: { editor: Editor }) {
  const [shown, setShown] = useState<{ anchor: CommentAnchor; top: number; left: number } | null>(
    null,
  );
  const pointerDown = useRef(false);

  useEffect(() => {
    const update = () => {
      if (editor.isDestroyed) return;
      const dom = editor.view.dom;
      const selection = window.getSelection();
      const { anchorNode, focusNode } = selection ?? {};
      if (
        !selection ||
        selection.isCollapsed ||
        selection.rangeCount === 0 ||
        !anchorNode ||
        !focusNode ||
        !dom.contains(anchorNode) ||
        !dom.contains(focusNode)
      ) {
        setShown(null);
        return;
      }
      const anchor = anchorOfSelection(editor, selection);
      if (!anchor) {
        setShown(null);
        return;
      }
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      setShown({
        anchor,
        top: rect.bottom + 6,
        left: Math.max(8, Math.min(rect.left, window.innerWidth - 140)),
      });
    };
    // Not while the mouse is still dragging out the selection.
    const onSelection = () => {
      if (!pointerDown.current) update();
    };
    const onDown = () => {
      pointerDown.current = true;
    };
    const onUp = () => {
      pointerDown.current = false;
      window.setTimeout(update, 0);
    };
    document.addEventListener('selectionchange', onSelection);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointerup', onUp, true);
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      document.removeEventListener('selectionchange', onSelection);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [editor]);

  if (!shown) return null;
  return createPortal(
    <button
      type="button"
      title="Comment on the selected words"
      aria-label="Comment on the selected words"
      // Keep the selection while the button is pressed.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => requestComments({ type: 'compose', anchor: shown.anchor })}
      style={{ position: 'fixed', top: shown.top, left: shown.left }}
      className="z-40 inline-flex items-center gap-1.5 rounded-md border bg-card px-2.5 py-1 text-sm shadow-md hover:bg-muted"
    >
      <MessageSquarePlus className="size-4" /> Comment
    </button>,
    document.body,
  );
}
