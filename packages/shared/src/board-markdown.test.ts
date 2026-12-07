import { describe, expect, it } from 'vitest';
import { boardOutline, type BoardOutlineContext } from './board-markdown';
import type { BoardDoc } from './schemas/boards';

type BoardDocInput = { items: object[]; links?: object[] };

const names: Record<string, string> = { e1: 'Captain Orlo', e2: 'The Gilded Eel' };
const context = (over: Partial<BoardOutlineContext> = {}): BoardOutlineContext => ({
  entryPath: (id) => (names[id] ? `Codex/Entry/${names[id]}` : undefined),
  entryName: (id) => names[id],
  entryType: (id) => (names[id] ? 'Character' : undefined),
  imageEmbed: (id) => (id === 'img1' ? 'Gallery/img1.webp' : id === 'img2' ? null : undefined),
  markGmOnly: true,
  ...over,
});

const at = (x: number, y: number, w = 100, h = 60) => ({ x, y, w, h });
const outline = (doc: BoardDocInput, over: Partial<BoardOutlineContext> = {}) =>
  boardOutline(
    {
      items: doc.items.map((item) => ({ gmOnly: false, ...item })),
      links: (doc.links ?? []).map((link) => ({ label: '', ...link })),
    } as BoardDoc,
    context(over),
  );

describe('boardOutline', () => {
  it('writes frames as headings with their cards, notes, colours, links and pictures as bullets', () => {
    const text = outline({
      items: [
        { id: 'f', type: 'frame', title: 'Suspects', ...at(0, 0, 600, 400) },
        { id: 'c1', type: 'entry', entityId: 'e1', ...at(20, 40) },
        { id: 'n1', type: 'note', text: 'Seen at the docks\nafter dark', ...at(20, 140) },
        { id: 's1', type: 'swatch', color: '#aa3322', label: 'Blood', ...at(300, 40, 60, 60) },
        {
          id: 'l1',
          type: 'embed',
          url: 'https://example.com/clip',
          title: 'The [clip]',
          ...at(300, 140),
        },
        { id: 'i1', type: 'image', imageId: 'img1', caption: 'The quay', ...at(300, 240) },
        { id: 'i2', type: 'image', imageId: 'img2', ...at(450, 240) },
        { id: 'loose', type: 'note', text: 'Outside', ...at(900, 0) },
      ],
    });
    expect(text).toBe(
      [
        '- Outside',
        '## Suspects',
        [
          '- [[Codex/Entry/Captain Orlo|Captain Orlo]] (Character)',
          '- Colour #aa3322 (Blood)',
          '- Seen at the docks\n  after dark',
          '- [The  clip](https://example.com/clip)',
          '- ![[Gallery/img1.webp]] *The quay*',
          '- (picture)',
        ].join('\n'),
      ].join('\n\n'),
    );
  });

  it('nests a smaller frame under the one around it and caps heading depth', () => {
    const text = outline({
      items: [
        { id: 'a', type: 'frame', title: 'Act one', ...at(0, 0, 800, 600) },
        { id: 'b', type: 'frame', title: 'The inn', ...at(50, 50, 400, 300) },
        { id: 'c', type: 'note', text: 'In the inn', ...at(100, 100) },
        { id: 'd', type: 'note', text: 'In act one only', ...at(600, 450) },
        { id: 'e', type: 'frame', title: '', ...at(1000, 0, 200, 200) },
      ],
    });
    expect(text).toBe(
      [
        '## Act one',
        '- In act one only',
        '### The inn',
        '- In the inn',
        '## Untitled frame',
        '*Empty.*',
      ].join('\n\n'),
    );
  });

  it('writes arrows as "A → B (label)" and drops arrows to things that are left out', () => {
    const text = outline({
      items: [
        { id: 'c1', type: 'entry', entityId: 'e1', ...at(0, 0) },
        { id: 'c2', type: 'entry', entityId: 'e2', ...at(300, 0) },
        { id: 'gone', type: 'entry', entityId: 'hidden', ...at(0, 300) },
        {
          id: 'n',
          type: 'note',
          text: 'A long note about the harbour and everything in it, truly',
          ...at(300, 300),
        },
      ],
      links: [
        { id: 'x1', from: 'c1', to: 'c2', label: 'drinks at' },
        { id: 'x2', from: 'c1', to: 'gone', label: 'secretly' },
        { id: 'x3', from: 'n', to: 'c1' },
      ],
    });
    expect(text).toContain(
      '## Arrows\n\n- [[Codex/Entry/Captain Orlo|Captain Orlo]] → [[Codex/Entry/The Gilded Eel|The Gilded Eel]] (drinks at)',
    );
    expect(text).toContain('- "A long note about the harbour and everything in i…" → [[Codex');
    expect(text).not.toContain('secretly');
    expect(text).not.toContain('hidden');
    expect(text.match(/→/g)).toHaveLength(2);
  });

  it('counts freehand drawings where they lie and skips empty notes', () => {
    const stroke = (id: string, x: number, y: number) => ({
      id,
      type: 'drawing' as const,
      points: [[0, 0]] as [number, number][],
      ...at(x, y, 40, 40),
    });
    const text = outline({
      items: [
        { id: 'f', type: 'frame', title: 'Map sketch', ...at(0, 0, 500, 500) },
        stroke('d1', 20, 20),
        stroke('d2', 100, 100),
        stroke('d3', 800, 800),
        { id: 'n', type: 'note', text: '   ', ...at(200, 200) },
      ],
    });
    expect(text).toBe(
      ['(1 freehand drawing)', '## Map sketch', '(2 freehand drawings)'].join('\n\n'),
    );
  });

  it('marks what the GM keeps back only in the GM copy', () => {
    const doc: BoardDocInput = {
      items: [
        { id: 'n', type: 'note', text: 'The duke lies', gmOnly: true, ...at(0, 0) },
        { id: 'f', type: 'frame', title: 'Truth', gmOnly: true, ...at(0, 200, 300, 300) },
      ],
    };
    expect(outline(doc)).toContain('- The duke lies *(GM only)*');
    expect(outline(doc)).toContain('## Truth *(GM only)*');
    expect(outline(doc, { markGmOnly: false })).not.toContain('GM only');
  });

  it('says so when a board is empty', () => {
    expect(outline({ items: [] })).toBe('*Nothing on this board yet.*');
  });
});
