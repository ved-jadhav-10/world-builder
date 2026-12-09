import type { RichTextDoc } from '@atlas/shared';
import { bodyKey } from '@/lib/scene-remote';

/*
 * What a page does with its text when live editing is given up. The shared document starts empty
 * and fills when the server sends the text, so if that never happened (a proxy that does not
 * pass websockets, a refusal before the first sync) the empty document is not what the writer
 * wrote and must never be saved. Pure, so the rules can be tested without a socket.
 */

/** What the connection was left with (see LivePausedInfo in use-live-editing.ts). */
export interface LiveLeftover {
  /** The text this tab has now. */
  draft: RichTextDoc | null;
  /** The text the server last agreed on; undefined when the text never arrived. */
  base: RichTextDoc | null | undefined;
}

/**
 * True when the leftover is the writer's own text: the text arrived once, so what is in the shared
 * document (even when it is now empty because they deleted everything) came from this session.
 */
export const hasLiveDraft = (left: LiveLeftover | null | undefined): left is LiveLeftover =>
  left != null && left.base !== undefined;

/**
 * The text to start the old way of saving from, and the text it is compared with to tell what was
 * changed (`known`). With no real draft, or a draft that is exactly what the server has, nothing
 * is unsaved and nothing can conflict, so both are the server's text.
 */
export function restStart(
  left: LiveLeftover | null | undefined,
  serverBody: RichTextDoc | null,
): { body: RichTextDoc | null; known: RichTextDoc | null } {
  if (!hasLiveDraft(left) || bodyKey(left.draft) === bodyKey(serverBody)) {
    return { body: serverBody, known: serverBody };
  }
  return { body: left.draft, known: left.base ?? null };
}
