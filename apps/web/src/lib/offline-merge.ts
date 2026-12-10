import type { RichTextDoc } from '@atlas/shared';
import { bodyKey } from '@/lib/scene-remote';

/*
 * What to do with text written without a connection, when the connection is back. Pure, so the
 * rules can be tested without a browser or a server.
 *
 * The browser keeps, besides its copy of the text, `base`: the text it last knew the server had.
 * An offline copy has edits when it differs from that. When the server's document is the one the
 * copy came from (same generation, see collab-doc.ts) the two merge as live editing always does,
 * and none of this applies. When it is not (the server built the document again, or replaced its
 * content), the copy cannot be merged, and:
 *
 *  - nothing: there is nothing to keep (no edits, or the server already has the same text).
 *  - apply: the server's text is still the text the edits were made on, so putting the offline
 *    text in its place loses nothing and nobody else's work.
 *  - keep-separate: the server's text moved on (a restore, an import, someone else's edits). The
 *    offline text is not merged and not thrown away: it is kept on the device, apart, for the
 *    writer to look at, copy or put back.
 */

export type OfflineVerdict = 'nothing' | 'apply' | 'keep-separate';

const same = (a: RichTextDoc | null, b: RichTextDoc | null) => bodyKey(a) === bodyKey(b);

/** True when the offline text is not what the server last agreed on. */
export const hasOfflineEdits = (
  offline: RichTextDoc | null,
  base: RichTextDoc | null | undefined,
) => base !== undefined && !same(offline, base);

export function decideOffline(input: {
  offline: RichTextDoc | null;
  /** The text the server last agreed on; undefined when the browser never had it. */
  base: RichTextDoc | null | undefined;
  /** The text the server has now. */
  server: RichTextDoc | null;
}): OfflineVerdict {
  const { offline, base, server } = input;
  if (!hasOfflineEdits(offline, base)) return 'nothing';
  if (same(server, offline)) return 'nothing';
  return same(server, base ?? null) ? 'apply' : 'keep-separate';
}

/**
 * Whether a failed call looks like the network (or the server being away) rather than an answer:
 * a request that never got a response, or a gateway that has none to give. A person who is
 * offline always counts.
 */
export function isOfflineFailure(error: unknown, online: boolean): boolean {
  if (!online) return true;
  if (error instanceof TypeError) return true;
  const status = (error as { status?: unknown } | null)?.status;
  return status === 0 || status === 502 || status === 503 || status === 504;
}
