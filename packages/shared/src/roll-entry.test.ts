import { describe, expect, it } from 'vitest';
import { rollEntryContent, suggestEntryName } from './roll-entry';
import type { TableRollResult } from './tables';

const result = (extra: Partial<TableRollResult>): TableRollResult => ({
  tableId: 't',
  tableName: 'Encounter',
  roll: 1,
  total: 1,
  rowIndex: 0,
  range: { from: 1, to: 1 },
  text: '',
  result: '',
  inline: [],
  ...extra,
});

const href = (id: string) => `/w/aerth/e/${id}`;

describe('suggestEntryName', () => {
  it('prefers the first generated name', () => {
    expect(
      suggestEntryName(
        result({
          result: 'Marta runs it',
          inline: [
            { kind: 'dice', source: '[[1d4]]', dice: { expression: '1d4', terms: [], total: 2 } },
            { kind: 'name', source: '{{name: A}}', name: 'Marta' },
          ],
        }),
      ),
    ).toBe('Marta');
  });
  it('falls back to the first line, cut short', () => {
    expect(suggestEntryName(result({ result: '\nA quiet inn\nwith a cat' }))).toBe('A quiet inn');
    expect(suggestEntryName(result({ result: 'x'.repeat(200) }))).toHaveLength(80);
    expect(suggestEntryName(result({ result: '' }))).toBe('Encounter');
  });
});

describe('rollEntryContent', () => {
  it('keeps a short plain result as the summary alone', () => {
    expect(rollEntryContent(result({ result: 'Rain' }), href)).toEqual({
      summary: 'Rain',
      body: null,
    });
  });

  it('puts entries in the body as links and the first line in the summary', () => {
    const content = rollEntryContent(
      result({
        result: '3 Wolf in the dark',
        parts: [{ text: '3 ' }, { entry: { id: 'c1', name: 'Wolf' } }, { text: ' in the dark' }],
      }),
      href,
    );
    expect(content.summary).toBe('3 Wolf in the dark');
    expect(content.body).toEqual({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '3 ' },
            {
              type: 'text',
              text: 'Wolf',
              marks: [{ type: 'link', attrs: { href: '/w/aerth/e/c1' } }],
            },
            { type: 'text', text: ' in the dark' },
          ],
        },
      ],
    });
  });

  it('makes a paragraph for each line, with no empty text nodes', () => {
    const content = rollEntryContent(result({ result: 'One\n\nTwo' }), href);
    expect(content.summary).toBe('One');
    expect(content.body?.content).toEqual([
      { type: 'paragraph', content: [{ type: 'text', text: 'One' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Two' }] },
    ]);
  });

  it('cuts a very long first line for the summary but keeps it whole in the body', () => {
    const content = rollEntryContent(result({ result: 'y'.repeat(2500) }), href);
    expect(content.summary).toHaveLength(2000);
    expect(content.body).not.toBeNull();
  });
});
