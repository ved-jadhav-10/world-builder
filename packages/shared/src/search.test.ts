import { describe, expect, it } from 'vitest';
import { deriveGmSearchText, deriveSearchText, richTextToPlainText } from './search';
import { slugify } from './slug';

describe('richTextToPlainText', () => {
  it('collects text from nested nodes', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Mira keeps' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'the Gilded Eel.' }] },
      ],
    };
    expect(richTextToPlainText(doc)).toBe('Mira keeps the Gilded Eel.');
  });

  it('handles empty documents', () => {
    expect(richTextToPlainText(null)).toBe('');
  });
});

describe('deriveSearchText', () => {
  it('joins name, aliases, summary, body and text fields', () => {
    const text = deriveSearchText({
      name: 'Mira',
      aliases: ['The Barkeep'],
      summary: 'Owner of a tavern',
      body: { type: 'doc', content: [{ type: 'text', text: 'Former smuggler' }] },
      fields: { status: 'alive', traits: ['sly'], age: 31 },
    });
    expect(text).toBe('Mira The Barkeep Owner of a tavern Former smuggler alive sly');
  });
});

describe('slugify', () => {
  it('makes URL-safe slugs', () => {
    expect(slugify('The Gilded Eel!')).toBe('the-gilded-eel');
    expect(slugify('Ébène  Court')).toBe('ebene-court');
    expect(slugify('Lore Article', '_')).toBe('lore_article');
    expect(slugify('!!!')).toBe('');
  });
});

describe('deriveGmSearchText', () => {
  const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const entity = {
    fields: { role: 'Chancellor', secret: 'Zarathustra', plan: ['Mandragora'] },
    body: {
      type: 'doc',
      content: [
        p('Plain words.'),
        { type: 'secretBlock', content: [p('Secretblock words.')] },
        { type: 'spoilerBlock', attrs: { chapterId: 'c1' }, content: [p('Chapter words.')] },
        { type: 'spoilerBlock', attrs: { revealDay: 7 }, content: [p('Dated words.')] },
        { type: 'spoilerBlock', attrs: { byDate: true, revealDay: null }, content: [p('Unset.')] },
      ],
    },
  };

  it('holds only what the shared text leaves out', () => {
    const gm = deriveGmSearchText(entity, ['secret', 'plan']);
    expect(gm).toContain('Zarathustra');
    expect(gm).toContain('Mandragora');
    expect(gm).toContain('Dated words.');
    expect(gm).toContain('Unset.');
    for (const shared of ['Chancellor', 'Plain words', 'Chapter words', 'Secretblock']) {
      expect(gm).not.toContain(shared);
    }
    const everyone = deriveSearchText({ name: 'X', aliases: [], summary: '', ...entity }, [
      'secret',
      'plan',
    ]);
    for (const hidden of ['Zarathustra', 'Mandragora', 'Dated words', 'Unset', 'Secretblock']) {
      expect(everyone).not.toContain(hidden);
    }
  });

  it('is empty when nothing is held back', () => {
    expect(deriveGmSearchText({ fields: { role: 'x' }, body: null }, [])).toBe('');
  });
});
