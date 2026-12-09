import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import { COLLAB_FIELD } from '@atlas/shared';
import type { LiveSession } from '@/lib/use-live-editing';

/**
 * What binds an editor to a shared document: the text itself, and a coloured caret with a name
 * for each other person. The editor's own undo is switched off where this is used (StarterKit's
 * `undoRedo: false`), because the shared document keeps one undo history per person, so Undo
 * takes back your own typing and never someone else's. The text must not be given to the editor
 * as `content`: it arrives from the shared document.
 *
 * The name and colour shown to others are set by the server; these are only the first guess.
 */
export function liveExtensions(session: LiveSession, userName: string) {
  return [
    Collaboration.configure({ document: session.ydoc, field: COLLAB_FIELD }),
    CollaborationCaret.configure({
      provider: session.provider,
      user: { name: userName, color: '#888888' },
    }),
  ];
}
