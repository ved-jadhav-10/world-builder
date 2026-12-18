/*
 * Handing a wiki page from the server's markup to the app without a blank moment.
 *
 * The server answers a public wiki page with the page's own text already inside #root (for search
 * engines and for the first paint). React replaces whatever is in its container the moment it
 * renders, and the wiki then shows a spinner until its data arrives, so the page used to go blank
 * for a beat. Instead the app is built in a hidden stage next to #root while the server's page
 * stays on screen; when the first wiki page has its content, the old #root is removed and the
 * stage becomes #root. Only one of them is ever on the page after that, and any other page (which
 * has nothing inside #root) is mounted exactly as before.
 */

/** The little the hand-off needs from an element, so it can be tried without a browser. */
export interface HandoffElement {
  id: string;
  style: { cssText: string };
  firstChild: unknown;
  remove(): void;
}

export interface HandoffHost<E extends HandoffElement> {
  root: E;
  /** Makes the stage, in the page, right after the root. */
  makeStage(root: E): E;
  /** Starts the wait timer; returns how to cancel it. */
  later(run: () => void, ms: number): () => void;
}

/** How long the server's page is kept at most, if the app never says its page is ready. */
export const HANDOFF_LIMIT_MS = 5000;

/** Hidden but laid out at full width, so anything that measures itself while waiting is right. */
const HIDDEN = 'position:absolute;top:0;left:0;right:0;visibility:hidden;pointer-events:none';

let finish: (() => void) | null = null;

/**
 * Where React should mount. With server markup inside the root this is a hidden stage (the
 * server's page stays visible until `wikiPageReady`); otherwise it is the root itself.
 */
export function mountPoint<E extends HandoffElement>(host: HandoffHost<E>): E {
  const { root } = host;
  if (!root.firstChild) return root;
  const stage = host.makeStage(root);
  stage.style.cssText = HIDDEN;
  let done = false;
  let cancel: () => void = () => {};
  const swap = () => {
    if (done) return;
    done = true;
    cancel();
    finish = null;
    root.remove();
    stage.style.cssText = '';
    stage.id = root.id;
  };
  cancel = host.later(swap, HANDOFF_LIMIT_MS);
  finish = swap;
  return stage;
}

/** The first wiki page has its content (or has failed): the server's page can go. */
export function wikiPageReady() {
  finish?.();
}
