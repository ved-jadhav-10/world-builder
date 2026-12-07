import type { Editor } from '@tiptap/react';
import { useEffect, useMemo } from 'react';
import { useComments, type CommentSubject } from '@/api/comment-queries';
import { commentAnchorsKey, type ThreadAnchor } from '@/lib/comment-anchors';
import { useWorld } from '@/lib/world-context';

/**
 * Keeps the editor's passage highlights in step with the page's open threads. The comments come
 * from the same query the comments dialog uses, so a new thread shows up at once. Resolved
 * threads are not highlighted. Does nothing when no subject is given (a viewer who cannot comment).
 */
export function useCommentAnchors(editor: Editor, subject: CommentSubject | undefined) {
  const { world } = useWorld();
  const { data } = useComments(
    world.id,
    subject ?? { kind: 'entity', id: '' },
    subject !== undefined,
  );
  const anchors = useMemo<ThreadAnchor[]>(
    () =>
      (data ?? []).flatMap((c) =>
        c.parentId === null && c.anchor && c.anchor.quote && c.resolvedAt === null
          ? [{ threadId: c.id, anchor: c.anchor }]
          : [],
      ),
    [data],
  );

  useEffect(() => {
    if (!subject) return;
    const apply = () => {
      if (!editor.isDestroyed)
        editor.view.dispatch(editor.state.tr.setMeta(commentAnchorsKey, anchors));
    };
    if (editor.isInitialized) apply();
    editor.on('create', apply);
    return () => {
      editor.off('create', apply);
    };
  }, [editor, anchors, subject]);
}
