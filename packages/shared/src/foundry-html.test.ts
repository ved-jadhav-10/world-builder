import { describe, expect, it } from 'vitest';
import {
  contentLink,
  foundryFormula,
  foundryTableRanges,
  plainTextToHtml,
  richTextToFoundryHtml,
  tableRowToFoundryText,
} from './foundry-html';
import { buildMentionMatcher } from './mentions';

const text = (value: string, marks?: { type: string; attrs?: Record<string, unknown> }[]) => ({
  type: 'text',
  text: value,
  ...(marks ? { marks } : {}),
});
const p = (...content: object[]) => ({ type: 'paragraph', content });
const doc = (...content: object[]) => ({ type: 'doc' as const, content });
const target = (id: string, name: string) => ({
  uuid: `Compendium.m.journal.JournalEntry.${id}`,
  name,
});

describe('richTextToFoundryHtml', () => {
  it('writes paragraphs, headings, lists, quotes, code and rules', () => {
    const html = richTextToFoundryHtml(
      doc(
        { type: 'heading', attrs: { level: 2 }, content: [text('Title')] },
        p(text('One'), { type: 'hardBreak' }, text('two')),
        {
          type: 'bulletList',
          content: [{ type: 'listItem', content: [p(text('a'))] }],
        },
        {
          type: 'orderedList',
          attrs: { start: 3 },
          content: [{ type: 'listItem', content: [p(text('b'))] }],
        },
        { type: 'blockquote', content: [p(text('Said'))] },
        { type: 'codeBlock', content: [text('x < y')] },
        { type: 'horizontalRule' },
      ),
    );
    expect(html).toBe(
      '<h2>Title</h2><p>One<br>two</p><ul><li><p>a</p></li></ul><ol start="3"><li><p>b</p></li></ol>' +
        '<blockquote><p>Said</p></blockquote><pre><code>x &lt; y</code></pre><hr>',
    );
  });

  it('applies every mark and only keeps safe links', () => {
    const html = richTextToFoundryHtml(
      doc(
        p(
          text('b', [{ type: 'bold' }]),
          text('i', [{ type: 'italic' }]),
          text('u', [{ type: 'underline' }]),
          text('s', [{ type: 'strike' }]),
          text('c', [{ type: 'code' }]),
          text('ok', [{ type: 'link', attrs: { href: 'https://example.com/?a=1&b="2"' } }]),
          text('bad', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]),
        ),
      ),
    );
    expect(html).toBe(
      '<p><strong>b</strong><em>i</em><u>u</u><s>s</s><code>c</code>' +
        '<a href="https://example.com/?a=1&amp;b=&quot;2&quot;">ok</a>bad</p>',
    );
  });

  it('escapes text so it cannot become markup', () => {
    expect(richTextToFoundryHtml(doc(p(text('<script>alert(1)</script> & more'))))).toBe(
      '<p>&lt;script&gt;alert(1)&lt;/script&gt; &amp; more</p>',
    );
  });

  it('turns secret blocks into Foundry secret sections and unwraps spoiler blocks', () => {
    const html = richTextToFoundryHtml(
      doc(
        { type: 'secretBlock', content: [p(text('Hidden'))] },
        { type: 'spoilerBlock', attrs: { chapterId: 'c-1' }, content: [p(text('Later'))] },
      ),
    );
    expect(html).toBe('<section class="secret"><p>Hidden</p></section><p>Later</p>');
    expect(html).not.toContain('c-1');
  });

  it('labels a conditional block with its condition in the GM copy', () => {
    const html = richTextToFoundryHtml(
      doc({
        type: 'conditionalBlock',
        attrs: { condition: 'war_started and year > 3' },
        content: [p(text('The war is on'))],
      }),
    );
    expect(html).toBe(
      '<p><em>Shown only when war_started and year &gt; 3</em></p><p>The war is on</p>',
    );
  });

  it('links embedded maps and tables when they are in the module, and drops them when not', () => {
    const source = doc(
      { type: 'mapEmbed', attrs: { mapId: 'm1' } },
      { type: 'tableRoll', attrs: { tableId: 't1' } },
      { type: 'mapEmbed', attrs: { mapId: 'secret-map' } },
      { type: 'tableRoll', attrs: { tableId: 'secret-table' } },
      { type: 'timelineEmbed', attrs: { typeId: '' } },
    );
    const html = richTextToFoundryHtml(source, {
      map: (id) => (id === 'm1' ? { uuid: 'Compendium.m.scenes.Scene.AAA', name: 'Aerth' } : null),
      table: (id) =>
        id === 't1' ? { uuid: 'Compendium.m.tables.RollTable.BBB', name: 'Weather' } : null,
    });
    expect(html).toBe(
      '<p>@UUID[Compendium.m.scenes.Scene.AAA]{Aerth}</p>' +
        '<p>@UUID[Compendium.m.tables.RollTable.BBB]{Weather}</p>' +
        '<p><em>[An embedded timeline]</em></p>',
    );
    expect(html).not.toContain('secret');
  });

  it('links the names of other exported entries, once each, never itself or inside links', () => {
    const matcher = buildMentionMatcher([
      { id: 'mira', name: 'Mira Vey', aliases: ['Mira'] },
      { id: 'eel', name: 'The Eel', aliases: [] },
      { id: 'hidden', name: 'Secret Duke', aliases: [] },
    ]);
    const entries: Record<string, ReturnType<typeof target>> = {
      mira: target('MIRA', 'Mira Vey'),
      eel: target('EEL', 'The Eel'),
    };
    const html = richTextToFoundryHtml(
      doc(
        p(text('Mira drinks at the '), text('Eel', [{ type: 'bold' }]), text(' with Mira Vey.')),
        p(text('The Eel again, and the Secret Duke.')),
        p(text('The Eel', [{ type: 'link', attrs: { href: 'https://example.com' } }])),
      ),
      { mentions: matcher, entry: (id) => entries[id] ?? null, selfId: 'eel' },
    );
    expect(html).toBe(
      '<p>@UUID[Compendium.m.journal.JournalEntry.MIRA]{Mira} drinks at the <strong>Eel</strong> with Mira Vey.</p>' +
        '<p>The Eel again, and the Secret Duke.</p>' +
        '<p><a href="https://example.com">The Eel</a></p>',
    );
  });

  it('keeps the words of nodes it does not know', () => {
    expect(richTextToFoundryHtml(doc({ type: 'callout', content: [text('Careful')] }))).toBe(
      '<p>Careful</p>',
    );
    expect(richTextToFoundryHtml(null)).toBe('');
  });
});

describe('contentLink and plain text', () => {
  it('cleans a label so the link cannot end early or inject markup', () => {
    expect(contentLink(target('A', 'Name'), 'Odd } ] <b>')).toBe(
      '@UUID[Compendium.m.journal.JournalEntry.A]{Odd &lt;b&gt;}',
    );
  });

  it('writes plain handout text as paragraphs and breaks', () => {
    expect(plainTextToHtml('Dear Mira,\nCome soon.\n\nYours <3')).toBe(
      '<p>Dear Mira,<br>Come soon.</p><p>Yours &lt;3</p>',
    );
    expect(plainTextToHtml('   ')).toBe('');
  });
});

describe('table rows', () => {
  it('turns weights into a formula and ranges that match the roll positions', () => {
    expect(foundryTableRanges([{ weight: 3 }, { weight: 3 }, { weight: 4 }])).toEqual({
      formula: '1d10',
      ranges: [
        [1, 3],
        [4, 6],
        [7, 10],
      ],
    });
    expect(foundryTableRanges([{ weight: 1 }]).formula).toBe('1d1');
  });

  it('writes dice in Foundry syntax where it rolls the same', () => {
    expect(foundryFormula('2d6+3')).toBe('2d6+3');
    expect(foundryFormula(' d20 ')).toBe('1d20');
    expect(foundryFormula('d%')).toBe('1d100');
    expect(foundryFormula('4d6kh3')).toBe('4d6kh3');
    expect(foundryFormula('2D20KL')).toBe('2d20kl1');
    expect(foundryFormula('1d8 + 1d4 - 1')).toBe('1d8+1d4-1');
    expect(foundryFormula('-1d4+5')).toBe('-1d4+5');
    // Exploding dice stop at different points in the two systems, and nonsense is not a roll.
    expect(foundryFormula('3d6!')).toBeNull();
    expect(foundryFormula('banana')).toBeNull();
  });

  it('keeps inline dice rollable, links chained tables, and escapes the rest', () => {
    const find = (name: string) =>
      name.toLowerCase() === 'treasure'
        ? { uuid: 'Compendium.m.tables.RollTable.TTT', name: 'Treasure' }
        : undefined;
    expect(tableRowToFoundryText('[[2d6]] goblins carry {{Treasure}} & <junk>', find)).toBe(
      '[[/r 2d6]] goblins carry @UUID[Compendium.m.tables.RollTable.TTT]{Treasure} &amp; &lt;junk&gt;',
    );
    // A table that is not in the module, an exploding roll and a broken roll stay as plain words.
    expect(tableRowToFoundryText('{{Hidden table}} then [[3d6!]] then [[nope]]', find)).toBe(
      'Hidden table then 3d6! then nope',
    );
  });
});
