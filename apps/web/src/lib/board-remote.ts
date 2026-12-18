/**
 * What an open board should do when the server's version of it is read again after a live hint
 * (a restore from history in another tab, or a save from another person):
 *
 * - `none`: the server's version is the one this page already holds (or older: our own save
 *   reached the server a moment before the answer came back), or a save is on its way, or the page
 *   has already stopped saving. Nothing to do.
 * - `reload`: another editor changed it and nothing is waiting to be saved here, so the page
 *   loads the new board.
 * - `conflict`: another editor changed it and this page has unsaved changes. They are never
 *   replaced silently; the page shows "Changed elsewhere" with a Reload button, and stops saving
 *   over what was restored.
 */
export type BoardRemoteChange = 'none' | 'reload' | 'conflict';

export function boardRemoteChange(input: {
  /** The version the server reports now. */
  serverVersion: number;
  /** The version this page last loaded or saved. */
  knownVersion: number;
  /** A save is in flight. */
  saving: boolean;
  /** Saving has stopped (a conflict was already shown, or a restore is under way). */
  stopped: boolean;
  /** The arrangement on screen differs from the last saved one. */
  unsaved: boolean;
}): BoardRemoteChange {
  if (input.stopped || input.saving || input.serverVersion <= input.knownVersion) return 'none';
  return input.unsaved ? 'conflict' : 'reload';
}
