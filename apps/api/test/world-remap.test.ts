import { describe, expect, it } from 'vitest';
import { IdMap, NO_ID, remapDoc, remapJson } from '../src/modules/worlds/remap';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const STAYS = '33333333-3333-4333-8333-333333333333';
const STRANGER = '44444444-4444-4444-8444-444444444444';

function ids() {
  const map = new IdMap();
  map.know(STAYS);
  return { map, a: map.assign(A), b: map.assign(B) };
}

describe('moving ids into a copy', () => {
  it('replaces copied ids, drops pointers to what stayed behind, leaves other text alone', () => {
    const { map, a, b } = ids();
    const out = remapJson(
      {
        entityId: A,
        gone: STAYS,
        list: [A, STAYS, B],
        nested: { deep: [{ id: B }, { id: STAYS }] },
        [A]: 'keyed by an id',
        [STAYS]: 'dropped',
        name: 'Mira',
        count: 3,
        flag: null,
        stranger: STRANGER,
      },
      map,
    );
    expect(out).toEqual({
      entityId: a,
      list: [a, b],
      nested: { deep: [{ id: b }, {}] },
      [a]: 'keyed by an id',
      name: 'Mira',
      count: 3,
      flag: null,
      stranger: STRANGER,
    });
  });

  it('rewrites ids inside longer text, and blanks the ones that stayed behind', () => {
    const { map, a } = ids();
    expect(remapJson(`see /entities/${A}/x and /entities/${STAYS}`, map)).toBe(
      `see /entities/${a}/x and /entities/${NO_ID}`,
    );
  });

  it('moves a pasted link to a page of the old world onto the copy', () => {
    const { map, a } = ids();
    map.moveSlug('old-world', 'new-world');
    expect(remapJson(`http://x.test/w/old-world/e/${A}`, map)).toBe(
      `http://x.test/w/new-world/e/${a}`,
    );
    expect(remapJson('/w/old-world', map)).toBe('/w/new-world');
    expect(remapJson('/w/old-world-2/e/1 and /w/old-world?x=1', map)).toBe(
      '/w/old-world-2/e/1 and /w/new-world?x=1',
    );
  });

  it('points embeds at the copies and removes those whose target was not copied', () => {
    const { map, a, b } = ids();
    const doc = {
      type: 'doc' as const,
      content: [
        { type: 'mapEmbed', attrs: { mapId: A } },
        { type: 'mapEmbed', attrs: { mapId: STAYS } },
        { type: 'tableRoll', attrs: { tableId: STAYS } },
        { type: 'spoilerBlock', attrs: { chapterId: STAYS }, content: [{ type: 'paragraph' }] },
        { type: 'spoilerBlock', attrs: { chapterId: B }, content: [{ type: 'paragraph' }] },
        { type: 'secretBlock', content: [{ type: 'tableRoll', attrs: { tableId: STAYS } }] },
      ],
    };
    expect(remapDoc(doc, map)).toEqual({
      type: 'doc',
      content: [
        { type: 'mapEmbed', attrs: { mapId: a } },
        // Hidden until a chapter is chosen, which keeps it hidden from readers.
        { type: 'spoilerBlock', attrs: {}, content: [{ type: 'paragraph' }] },
        { type: 'spoilerBlock', attrs: { chapterId: b }, content: [{ type: 'paragraph' }] },
        { type: 'secretBlock', content: [] },
      ],
    });
    expect(remapDoc(null, map)).toBeNull();
  });
});
