import { MAX_IMPORT_NOTES } from '@atlas/shared';

/** A request stays well under the server's size limit. */
const BATCH_BYTES = 1_200_000;

/** Notes cut into requests that are each small enough, and few enough, for the server to take. */
export function noteBatches<T extends { path: string; content: string }>(notes: T[]): T[][] {
  const out: T[][] = [];
  let current: T[] = [];
  let size = 0;
  for (const note of notes) {
    const bytes = note.content.length * 2 + note.path.length + 40;
    if (current.length && (size + bytes > BATCH_BYTES || current.length >= MAX_IMPORT_NOTES)) {
      out.push(current);
      current = [];
      size = 0;
    }
    current.push(note);
    size += bytes;
  }
  if (current.length) out.push(current);
  return out;
}
