import { canonicalJson, normalizeRichText, type RichTextDoc } from '@atlas/shared';

/**
 * What an open scene editor should do when the scene it holds is fetched again and reads
 * differently from what this tab loaded or last saved (a restore from history in another tab,
 * say):
 *
 * - `same`: nothing changed (our own save coming back, or a refetch of the same text).
 * - `reload`: the text changed elsewhere and nothing is unsaved here, so start again from it.
 * - `ask`: the text changed elsewhere and this tab has unsaved or unsent edits. Never overwrite
 *   them silently, and never save over the other version silently either: the writer chooses.
 *
 * While a save is in flight, `known` is already the text being sent, and a read of the scene can
 * still return the text that save is replacing. `superseded` holds those older texts (pass it only
 * while saving): a read of one of them is our own save catching up, not a change elsewhere.
 *
 * Bodies are compared as canonical JSON of their normal form, so the order of keys the database
 * hands back, an attribute that is null or missing, and a document that holds one empty paragraph
 * instead of nothing do not count as a change.
 */
export type RemoteChange = 'same' | 'reload' | 'ask';

export function remoteChange(
  known: string,
  incoming: RichTextDoc | null,
  hasLocalEdits: boolean,
  superseded?: ReadonlySet<string>,
): RemoteChange {
  const key = bodyKey(incoming);
  if (key === known || superseded?.has(key)) return 'same';
  return hasLocalEdits ? 'ask' : 'reload';
}

/** The form `remoteChange` compares against: what this tab loaded or last saved. */
export const bodyKey = (body: RichTextDoc | null): string => canonicalJson(normalizeRichText(body));
