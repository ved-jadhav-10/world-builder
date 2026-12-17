import { describe, expect, it } from 'vitest';
import { deriveSearchText } from './search';
import {
  hasSecretBlocks,
  hasSpoilerBlocks,
  resolveSpoilerBlocks,
  spoilerChapterId,
  spoilerDateUnset,
  stripSecretBlocks,
  unwrapSpoilerBlocks,
} from './secret-blocks';

const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const secret = (...content: object[]) => ({ type: 'secretBlock', content });
const doc = (...content: object[]) => ({ type: 'doc', content });

describe('secret blocks', () => {
  it('finds them at any depth', () => {
    expect(hasSecretBlocks(doc(p('plain')))).toBe(false);
    expect(hasSecretBlocks(doc(p('a'), secret(p('b'))))).toBe(true);
    expect(hasSecretBlocks(doc({ type: 'blockquote', content: [secret(p('deep'))] }))).toBe(true);
    expect(hasSecretBlocks(null)).toBe(false);
  });

  it('removes them and keeps everything else in order', () => {
    const original = doc(p('Open'), secret(p('The king is a fraud.')), p('Also open'));
    const stripped = stripSecretBlocks(original) as { content: { content: { text: string }[] }[] };
    expect(stripped.content.map((n) => n.content[0]!.text)).toEqual(['Open', 'Also open']);
    // The original is untouched.
    expect(original.content).toHaveLength(3);
  });

  it('removes nested ones, and returns the same document when there are none', () => {
    const nested = doc({ type: 'blockquote', content: [p('quote'), secret(p('hidden'))] });
    expect(JSON.stringify(stripSecretBlocks(nested))).not.toContain('hidden');
    expect(JSON.stringify(stripSecretBlocks(nested))).toContain('quote');
    const plain = doc(p('x'));
    expect(stripSecretBlocks(plain)).toBe(plain);
    expect(stripSecretBlocks(null)).toBeNull();
  });

  it('turns an article that was all secret into nothing', () => {
    expect(stripSecretBlocks(doc(secret(p('all of it'))))).toBeNull();
  });

  it('keeps secret words out of the search text', () => {
    const text = deriveSearchText({
      name: 'Throne',
      aliases: [],
      summary: '',
      fields: {},
      body: doc(p('A seat of oak'), secret(p('hides a trapdoor'))),
    });
    expect(text).toContain('oak');
    expect(text).not.toContain('trapdoor');
  });
});

const spoiler = (chapterId: string, ...content: object[]) => ({
  type: 'spoilerBlock',
  attrs: { chapterId },
  content,
});
const json = (value: unknown) => JSON.stringify(value);

describe('spoiler blocks', () => {
  it('finds them at any depth and reads their chapter', () => {
    expect(hasSpoilerBlocks(doc(p('plain')))).toBe(false);
    expect(hasSpoilerBlocks(doc({ type: 'blockquote', content: [spoiler('c1', p('x'))] }))).toBe(
      true,
    );
    expect(hasSpoilerBlocks(null)).toBe(false);
    expect(spoilerChapterId(spoiler('c1'))).toBe('c1');
    expect(spoilerChapterId({ type: 'spoilerBlock' })).toBe('');
  });

  it('unwraps the ones that are revealed and removes the rest, in order', () => {
    const original = doc(
      p('Open'),
      spoiler('c1', p('Known by chapter 1')),
      spoiler('c2', p('Only by chapter 2')),
      p('Closing'),
    );
    const out = resolveSpoilerBlocks(original, (id) => id === 'c1') as {
      content: { type: string; content: { text: string }[] }[];
    };
    expect(out.content.map((n) => n.type)).toEqual(['paragraph', 'paragraph', 'paragraph']);
    expect(out.content.map((n) => n.content[0]!.text)).toEqual([
      'Open',
      'Known by chapter 1',
      'Closing',
    ]);
    // No trace of the node or its chapter is left, and the original is untouched.
    expect(json(out)).not.toContain('spoilerBlock');
    expect(json(out)).not.toContain('chapterId');
    expect(original.content).toHaveLength(4);
  });

  it('unwraps every block for players and exports, keeping the words but not the chapter', () => {
    const out = json(unwrapSpoilerBlocks(doc(p('Open'), spoiler('c1', p('Later'))), null));
    expect(out).toContain('Later');
    expect(out).not.toContain('spoilerBlock');
    expect(out).not.toContain('c1');
  });

  it('judges nested blocks one by one, whatever the outer one decides', () => {
    const nested = doc(spoiler('c1', p('outer'), spoiler('c2', p('inner'))));
    expect(json(resolveSpoilerBlocks(nested, (id) => id === 'c1'))).toContain('outer');
    expect(json(resolveSpoilerBlocks(nested, (id) => id === 'c1'))).not.toContain('inner');
    // An inner block that would be revealed stays hidden with an outer one that is not.
    expect(resolveSpoilerBlocks(nested, (id) => id === 'c2')).toBeNull();
    const both = json(resolveSpoilerBlocks(nested, () => true));
    expect(both).toContain('inner');
    expect(both).not.toContain('spoilerBlock');
  });

  it('works inside other nodes, and leaves a plain article as it is', () => {
    const quoted = doc({ type: 'blockquote', content: [p('q'), spoiler('c1', p('hidden'))] });
    const out = resolveSpoilerBlocks(quoted, () => false);
    expect(json(out)).toContain('"q"');
    expect(json(out)).not.toContain('hidden');
    const plain = doc(p('x'));
    expect(resolveSpoilerBlocks(plain, () => false)).toBe(plain);
    expect(resolveSpoilerBlocks(null, () => false)).toBeNull();
  });

  it('turns an article that was only hidden spoilers into nothing', () => {
    expect(resolveSpoilerBlocks(doc(spoiler('c9', p('later'))), () => false)).toBeNull();
  });

  it('is plain content to secret-block removal', () => {
    const mixed = doc(spoiler('c1', p('shown'), secret(p('gm only'))));
    const stripped = stripSecretBlocks(mixed);
    expect(hasSpoilerBlocks(stripped)).toBe(true);
    expect(json(stripped)).toContain('shown');
    expect(json(stripped)).not.toContain('gm only');
  });
});

describe('a date block with no date picked yet', () => {
  const unset = (...content: object[]) => ({
    type: 'spoilerBlock',
    attrs: { chapterId: '', byDate: true, revealDay: null },
    content,
  });
  const picked = (day: number, ...content: object[]) => ({
    type: 'spoilerBlock',
    attrs: { chapterId: '', byDate: true, revealDay: day },
    content,
  });

  it('stays shut for players however far today is, and with no today', () => {
    const article = doc(p('Open'), unset(p('Not yet chosen')));
    for (const today of [null, 0, 50, 1_000_000]) {
      const out = json(unwrapSpoilerBlocks(article, today));
      expect(out).toContain('Open');
      expect(out).not.toContain('Not yet chosen');
    }
  });

  it('is held back from the wiki by chapter too, and out of the stored search text', () => {
    const article = doc(p('Open'), unset(p('Not yet chosen')));
    const wiki = resolveSpoilerBlocks(article, (_id, day) => day === null);
    expect(json(wiki)).not.toContain('Not yet chosen');
    expect(
      deriveSearchText({ name: 'X', aliases: [], summary: '', body: article, fields: {} }),
    ).not.toContain('chosen');
  });

  it('opens like any date block once a day is picked', () => {
    const article = doc(picked(10, p('Later')));
    expect(json(unwrapSpoilerBlocks(article, 9))).not.toContain('Later');
    expect(json(unwrapSpoilerBlocks(article, 10))).toContain('Later');
    expect(spoilerDateUnset(article.content[0])).toBe(false);
    expect(spoilerDateUnset(unset())).toBe(true);
  });

  it('does not change a chapter block, even one with no chapter chosen', () => {
    expect(json(unwrapSpoilerBlocks(doc(spoiler('', p('Plain'))), null))).toContain('Plain');
  });
});
