import { IndexeddbPersistence } from 'y-indexeddb';
import * as Y from 'yjs';
import { COLLAB_FIELD, readGeneration, readRichText, type RichTextDoc } from '@atlas/shared';
import { kvDelete, kvGet, kvKeys, kvSet } from '@/lib/offline-kv';
import {
  baseKey,
  copyKey,
  copyKeyPrefix,
  parseCopyKey,
  ROOM_DB_PREFIX,
  roomKey,
  roomListKey,
} from '@/lib/offline-keys';
import { hasOfflineEdits } from '@/lib/offline-merge';

/*
 * A live document's copy on this device. Every shared document the person opens is kept in
 * IndexedDB (one database per person and document) as they type, so text written with no
 * connection survives closing the tab or the machine, and is there again when the page is opened.
 *
 * Next to it is `base`, the text the server last agreed on, which says whether the copy holds
 * anything the server has not seen. A copy with nothing new is not worth keeping when there is a
 * connection to start from afresh, so it is dropped at the next open; one with edits is kept until
 * the server has them (or the writer has been told where they went).
 */

/** What the device remembers of a document: its text as the server last had it. */
export interface StoredBase {
  body: RichTextDoc | null;
}

/** Text set aside because it could not be merged, kept for the writer to look at. */
export interface KeptCopy {
  text: RichTextDoc | null;
  /** When it was set aside, in milliseconds. */
  at: number;
}

const OPEN_TIMEOUT_MS = 3000;

export interface OpenedRoom {
  ydoc: Y.Doc;
  /** Null when the device could not be used: the document then lives in memory only. */
  persistence: IndexeddbPersistence | null;
  /** The text the server last agreed on, if this device has seen it. */
  base: StoredBase | undefined;
  /** The document was filled from the device (it has edits, or there is no connection to use). */
  restored: boolean;
}

async function persist(ydoc: Y.Doc, room: string): Promise<IndexeddbPersistence | null> {
  if (typeof indexedDB === 'undefined') return null;
  try {
    const persistence = new IndexeddbPersistence(room, ydoc);
    const loaded = await Promise.race([
      persistence.whenSynced.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), OPEN_TIMEOUT_MS)),
    ]);
    if (loaded) return persistence;
    await persistence.destroy().catch(() => undefined);
  } catch {
    // Fall through: no persistence.
  }
  return null;
}

/** Removes one document's database from the device. */
export function deleteRoomDb(room: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return Promise.resolve();
  return new Promise((resolve) => {
    try {
      const request = indexedDB.deleteDatabase(room);
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Opens a document's copy for `room`. `keepSaved` says the saved copy is wanted even with no
 * edits in it (there is no connection to build a new one from, so it is all there is to show).
 * `cancelled` is asked before anything is thrown away, for a page that went away meanwhile.
 */
export async function openRoom(
  room: string,
  keepSaved: boolean,
  cancelled: () => boolean = () => false,
): Promise<OpenedRoom> {
  const base = await kvGet<StoredBase>(baseKey(room));
  let ydoc = new Y.Doc();
  let persistence = await persist(ydoc, room);
  // A copy the server never built (no generation) is not something to merge or show.
  const stored = persistence !== null && readGeneration(ydoc) !== null;
  const text = stored ? readRichText(ydoc.getXmlFragment(COLLAB_FIELD)) : null;
  const edits = stored && base !== undefined && hasOfflineEdits(text, base.body);
  if (stored && base !== undefined && (edits || keepSaved)) {
    void kvSet(roomListKey(room), 1);
    return { ydoc, persistence, base, restored: true };
  }
  if (stored && !cancelled()) {
    await persistence!.clearData();
    await deleteRoomDb(room);
    ydoc = new Y.Doc();
    persistence = await persist(ydoc, room);
  }
  if (persistence) void kvSet(roomListKey(room), 1);
  return { ydoc, persistence, base, restored: false };
}

/** Drops a document's copy and what goes with it (the text it is based on stays unless asked). */
export async function dropRoom(
  room: string,
  persistence: IndexeddbPersistence | null,
  forgetBase = false,
): Promise<void> {
  await persistence?.destroy().catch(() => undefined);
  await deleteRoomDb(room);
  await kvDelete(roomListKey(room));
  if (forgetBase) await kvDelete(baseKey(room));
}

export const saveBase = (room: string, body: RichTextDoc | null) =>
  kvSet(baseKey(room), { body } satisfies StoredBase);

export const readKeptCopy = (room: string) => kvGet<KeptCopy>(copyKey(room));
export const saveKeptCopy = (room: string, text: RichTextDoc | null) =>
  kvSet(copyKey(room), { text, at: Date.now() } satisfies KeptCopy);
export const forgetKeptCopy = (room: string) => kvDelete(copyKey(room));

/** A copy set aside on this device, with the document it was written for. */
export interface KeptCopyListing extends KeptCopy {
  docName: string;
  kind: 'entity' | 'scene' | 'other';
  id: string;
}

/** Every copy kept on this device for one person, newest first. */
export async function listKeptCopies(userId: string): Promise<KeptCopyListing[]> {
  const out: KeptCopyListing[] = [];
  for (const key of await kvKeys(copyKeyPrefix(userId))) {
    const parsed = parseCopyKey(key, userId);
    const copy = parsed ? await kvGet<KeptCopy>(key) : undefined;
    if (parsed && copy) out.push({ ...copy, ...parsed });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** Forgets one person's kept copy of a document by its name (`entity:<id>`, `scene:<id>`). */
export const forgetKeptCopyOf = (userId: string, docName: string) =>
  forgetKeptCopy(roomKey(userId, docName));

/** Every live document's database this device holds, for clearing them all. */
export async function allRoomDbs(): Promise<string[]> {
  const names = new Set((await kvKeys('room:')).map((key) => key.slice('room:'.length)));
  try {
    for (const db of (await indexedDB.databases?.()) ?? []) {
      if (db.name?.startsWith(ROOM_DB_PREFIX)) names.add(db.name);
    }
  } catch {
    // Not every browser can list databases; the list kept above is then what there is.
  }
  return [...names];
}
