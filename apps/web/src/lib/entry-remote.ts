import { canonicalJson, normalizeRichText, type RichTextDoc } from '@atlas/shared';

/**
 * What an open entry page should do when the entry is fetched again and reads differently from
 * what the form last took (a change made in another browser or by another person, announced by a
 * live hint, or the fresh copy arriving after the page opened on an older kept one):
 *
 * - `same`: nothing the form holds changed (our own save coming back, a live edit of the article
 *   that the shared document already carries, or only the timestamp moving).
 * - `reload`: it changed elsewhere and nothing is unsaved here, so the form takes it.
 * - `ask`: it changed elsewhere and the form has unsaved edits. They are never replaced silently;
 *   the person chooses between loading the new version and keeping their edits.
 *
 * `ignoreBody` is set while the article is edited in the shared live document: its text is not
 * the form's to hold then, so a different article text is not a difference here.
 *
 * Fields are compared as canonical JSON (key order and an empty document versus none do not
 * count as changes).
 */
export type EntryRemoteChange = 'same' | 'reload' | 'ask';

export interface EntryValues {
  name: string;
  aliases: string[];
  summary: string;
  visibility: string;
  scopeBookIds: string[];
  fields: Record<string, unknown>;
  body: RichTextDoc | null;
  startDay: number | null;
  endDay: number | null;
  revealNodeId: string | null;
  /** The in-world day players are shown the entry from, and the GM-only fields shown to them. */
  revealDay: number | null;
  revealedFields: string[];
}

export const entryKey = (values: EntryValues, ignoreBody: boolean): string =>
  canonicalJson({ ...values, body: ignoreBody ? null : normalizeRichText(values.body) });

export function entryRemoteChange(
  known: EntryValues,
  incoming: EntryValues,
  hasLocalEdits: boolean,
  ignoreBody: boolean,
): EntryRemoteChange {
  if (entryKey(known, ignoreBody) === entryKey(incoming, ignoreBody)) return 'same';
  return hasLocalEdits ? 'ask' : 'reload';
}
