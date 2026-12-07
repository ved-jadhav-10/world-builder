import { useEffect, useEffectEvent } from 'react';
import type { CommentAnchor } from '@atlas/shared';

/*
 * How the editor and the comments dialog talk without being wired together: the editor asks to
 * open a thread (a click on a highlighted passage) or to start one about the selected words, and
 * whichever comments dialog is on the page answers. Nothing is stored; if no dialog is listening
 * (a viewer who cannot comment) the request simply goes nowhere.
 */

export type CommentRequest =
  { type: 'open'; threadId: string } | { type: 'compose'; anchor: CommentAnchor };

const EVENT = 'atlas:comments';

export function requestComments(request: CommentRequest) {
  window.dispatchEvent(new CustomEvent<CommentRequest>(EVENT, { detail: request }));
}

export function useCommentRequests(handler: (request: CommentRequest) => void) {
  const onRequest = useEffectEvent(handler);
  useEffect(() => {
    const listener = (event: Event) => onRequest((event as CustomEvent<CommentRequest>).detail);
    window.addEventListener(EVENT, listener);
    return () => window.removeEventListener(EVENT, listener);
  }, []);
}
