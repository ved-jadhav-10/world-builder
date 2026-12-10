import 'fake-indexeddb/auto';
import type * as Y from 'yjs';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  COLLAB_FIELD,
  bumpGeneration,
  readGeneration,
  readRichText,
  writeRichText,
  type RichTextDoc,
} from '@atlas/shared';
import { kvClear, kvDelete, kvGet, kvKeys, kvSet } from './offline-kv';
import {
  allRoomDbs,
  dropRoom,
  forgetKeptCopy,
  openRoom,
  readKeptCopy,
  saveBase,
  saveKeptCopy,
} from './offline-room';

const doc = (...paragraphs: string[]) =>
  ({
    type: 'doc',
    content: paragraphs.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
  }) as RichTextDoc;
const text = (ydoc: Y.Doc) => readRichText(ydoc.getXmlFragment(COLLAB_FIELD));

/** A copy of a document as the server built it and a browser synced it, stored on the device. */
async function storeSynced(room: string, body: RichTextDoc | null, typed?: RichTextDoc | null) {
  const opened = await openRoom(room, false);
  opened.ydoc.transact(() => {
    writeRichText(opened.ydoc.getXmlFragment(COLLAB_FIELD), body);
    bumpGeneration(opened.ydoc);
  });
  await saveBase(room, body);
  if (typed !== undefined) {
    opened.ydoc.transact(() => {
      const fragment = opened.ydoc.getXmlFragment(COLLAB_FIELD);
      fragment.delete(0, fragment.length);
      writeRichText(fragment, typed);
    });
  }
  // Let the device finish writing, then close the page.
  await new Promise((resolve) => setTimeout(resolve, 50));
  await opened.persistence?.destroy();
  opened.ydoc.destroy();
}

beforeEach(async () => {
  for (const room of await allRoomDbs()) await dropRoom(room, null, true);
  await kvClear();
});

describe('the key-value store', () => {
  it('keeps, lists and removes values', async () => {
    expect(await kvGet('a')).toBeUndefined();
    expect(await kvSet('a', { n: 1 })).toBe(true);
    await kvSet('b:1', 'x');
    expect(await kvGet('a')).toEqual({ n: 1 });
    expect(await kvKeys('b:')).toEqual(['b:1']);
    await kvDelete('a');
    expect(await kvGet('a')).toBeUndefined();
    await kvClear();
    expect(await kvKeys()).toEqual([]);
  });
});

describe('a live document kept on the device', () => {
  const room = 'atlas-live:u1:scene:s1';

  it('starts empty the first time', async () => {
    const opened = await openRoom(room, false);
    expect(opened.restored).toBe(false);
    expect(opened.base).toBeUndefined();
    expect(readGeneration(opened.ydoc)).toBeNull();
    await opened.persistence?.destroy();
  });

  it('brings back text typed offline, with the generation it was made on', async () => {
    await storeSynced(room, doc('Rain fell.'), doc('Rain fell.', 'Typed on the train.'));
    const opened = await openRoom(room, false);
    expect(opened.restored).toBe(true);
    expect(text(opened.ydoc)).toEqual(doc('Rain fell.', 'Typed on the train.'));
    expect(readGeneration(opened.ydoc)).toBeTruthy();
    expect(opened.base?.body).toEqual(doc('Rain fell.'));
    await opened.persistence?.destroy();
  });

  it('keeps an offline deletion of everything', async () => {
    await storeSynced(room, doc('Rain fell.'), null);
    const opened = await openRoom(room, false);
    expect(opened.restored).toBe(true);
    expect(text(opened.ydoc)).toBeNull();
    await opened.persistence?.destroy();
  });

  it('drops a copy with nothing new in it when there is a connection to start from', async () => {
    await storeSynced(room, doc('Rain fell.'));
    const opened = await openRoom(room, false);
    expect(opened.restored).toBe(false);
    expect(text(opened.ydoc)).toBeNull();
    expect(readGeneration(opened.ydoc)).toBeNull();
    await opened.persistence?.destroy();
    // And it is gone for the next time.
    const again = await openRoom(room, true);
    expect(again.restored).toBe(false);
    await again.persistence?.destroy();
  });

  it('keeps a copy with nothing new in it when there is no connection, to read and write on', async () => {
    await storeSynced(room, doc('Rain fell.'));
    const opened = await openRoom(room, true);
    expect(opened.restored).toBe(true);
    expect(text(opened.ydoc)).toEqual(doc('Rain fell.'));
    await opened.persistence?.destroy();
  });

  it('does not throw away a copy for a page that has gone away', async () => {
    await storeSynced(room, doc('Rain fell.'));
    const opened = await openRoom(room, false, () => true);
    await opened.persistence?.destroy();
    const later = await openRoom(room, true);
    expect(later.restored).toBe(true);
    await later.persistence?.destroy();
  });

  it('ignores a copy the server never built, or whose base it lost', async () => {
    // Typed with no generation (never synced): nothing to merge into anything.
    const first = await openRoom(room, false);
    first.ydoc.transact(() => writeRichText(first.ydoc.getXmlFragment(COLLAB_FIELD), doc('x')));
    await saveBase(room, null);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await first.persistence?.destroy();
    const second = await openRoom(room, false);
    expect(second.restored).toBe(false);
    await second.persistence?.destroy();
  });

  it('keeps each person’s copy apart', async () => {
    await storeSynced('atlas-live:u1:scene:s1', doc('One.'), doc('One.', 'Mine.'));
    const other = await openRoom('atlas-live:u2:scene:s1', false);
    expect(other.restored).toBe(false);
    expect(text(other.ydoc)).toBeNull();
    await other.persistence?.destroy();
  });

  it('can be dropped, with or without what it was based on', async () => {
    await storeSynced(room, doc('One.'), doc('One.', 'More.'));
    await dropRoom(room, null);
    expect((await openRoom(room, false)).restored).toBe(false);
    await storeSynced(room, doc('One.'), doc('One.', 'More.'));
    await dropRoom(room, null, true);
    expect((await openRoom(room, false)).base).toBeUndefined();
  });

  it('lists every copy on the device, to clear them all', async () => {
    await storeSynced('atlas-live:u1:scene:a', doc('A'), doc('A', 'x'));
    await storeSynced('atlas-live:u1:entity:b', doc('B'), doc('B', 'y'));
    expect((await allRoomDbs()).sort()).toEqual([
      'atlas-live:u1:entity:b',
      'atlas-live:u1:scene:a',
    ]);
  });
});

describe('text set aside', () => {
  it('is kept until it is let go', async () => {
    const room = 'atlas-live:u1:scene:s1';
    expect(await readKeptCopy(room)).toBeUndefined();
    await saveKeptCopy(room, doc('Written on the train.'));
    const kept = await readKeptCopy(room);
    expect(kept?.text).toEqual(doc('Written on the train.'));
    expect(kept?.at).toBeGreaterThan(0);
    await forgetKeptCopy(room);
    expect(await readKeptCopy(room)).toBeUndefined();
  });
});
