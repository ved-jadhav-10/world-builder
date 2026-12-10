import { ApiError } from '@/api/client';

/**
 * Whether a page's main query means the thing is not there (deleted, or no access), rather than
 * that the network failed while the last-seen copy is still on hand: offline, a page opened from
 * what was kept shows that copy instead of "not found".
 */
export function queryGone(query: { isError: boolean; error: unknown; data: unknown }): boolean {
  return query.isError && (query.data === undefined || query.error instanceof ApiError);
}
