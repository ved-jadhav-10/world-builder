import { describe, expect, it } from 'vitest';
import { brewToNotes, readBrew } from './homebrewery-import';
import { parseMarkdownNote } from './markdown-import';
import { richTextToMarkdown } from './markdown';

/*
 * The samples follow the V3 dialect as the Homebrewery repository's own snippets and tests write
 * it (themes/V3/5ePHB/snippets.js, monsterblock.gen.js, tests/markdown/*): a monster block with
 * `Term :: value` lines, a note and a descriptive box, spacers, \page and \column, tables.
 */

const monster = `{{monster,frame
## Gibbering Duck
*Small beast, chaotic gossipy*
___
**Armor Class** :: 14 (chain mail, shield)
**Hit Points**  :: 22 (1d4 + 5)
**Speed**       :: 30 ft.
___
|  STR  |  DEX  |  CON  |  INT  |  WIS  |  CHA  |
|:-----:|:-----:|:-----:|:-----:|:-----:|:-----:|
|10 (+0)|12 (+1)|9 (-1)|3 (-4)|11 (+0)|5 (-3)|
___
**Challenge**            :: 1 (200 XP) {{bonus **Proficiency Bonus** +2}}
___
***Pack Tactics.*** These guys work together like peanut butter and jelly.
:
***Fowl Appearance.*** While motionless, it is indistinguishable from a chicken.
### Actions
***Bill Rake.*** *Melee Weapon Attack:* +4 to hit, reach 5 ft., one target. *Hit:* 5 (1d6 + 2)
}}
`;

const brew = `\`\`\`metadata
title: The Salt Road Handbook
description: A short guide
renderer: V3
\`\`\`

# The Salt Road

Welcome, *traveller*, to **the road**.
::
:

{{note
##### Time to Drop Knowledge
Use notes to point out some interesting information.

**Tables and lists** both work within a note.
- one
- two
}}

\\page

# Folk of Vesh

{{descriptive
Read this aloud: the harbour wakes.
}}{color:red}

![Harbour](https://i.imgur.com/hMna6G0.png){position:absolute,bottom:20px}

${monster}
\\column

Some text after the column with a {{pen,#author,color:orange text}} span and *emphasis*{big} and \`code\`{background:gray}.

\\page

<div class='page'><style>.page { color: red }</style>
<img src="https://example.com/a.png" alt="A">
Raw <b>HTML</b> with <a href="https://example.com/x">a link</a> and <a href="javascript:alert(1)">bad</a>.
<script>alert('x')</script></div>

\\page

{{toc,wide
# Contents
- [Folk](#p2)
}}

{{pageNumber 3}}
{{footnote THE SALT ROAD}}
`;

describe('readBrew: splitting', () => {
  it('splits at every \\page, naming each entry from its first heading', () => {
    const read = readBrew(brew, 'page');
    expect(read.pages).toBe(4);
    expect(read.title).toBe('The Salt Road Handbook');
    expect(read.entries.map((entry) => entry.title)).toEqual([
      'The Salt Road',
      'Folk of Vesh',
      'Page 3',
    ]);
    // The fourth page held only a table of contents and layout.
    expect(read.leftOut).toBe(1);
  });

  it('splits at top-level headings, across pages', () => {
    const read = readBrew(brew, 'heading');
    expect(read.entries.map((entry) => entry.title)).toEqual(['The Salt Road', 'Folk of Vesh']);
    expect(read.entries[1]!.markdown).toContain('Raw HTML');
  });

  it('splits by page, then by heading inside a page', () => {
    const text = '# One\nA\n\n# Two\nB\n\\page\n# Three\nC\n\n# Four\nD';
    expect(readBrew(text, 'both').entries.map((entry) => entry.title)).toEqual([
      'One',
      'Two',
      'Three',
      'Four',
    ]);
    expect(readBrew(text, 'page').entries.map((entry) => entry.title)).toEqual(['One', 'Three']);
    expect(readBrew(text, 'heading').entries).toHaveLength(4);
  });

  it('falls back to second-level headings when there are no top-level ones, and says so', () => {
    const read = readBrew('Intro text.\n\n## Alpha\nA\n\n## Beta\nB', 'heading');
    expect(read.entries.map((entry) => entry.title)).toEqual(['Section 1', 'Alpha', 'Beta']);
    expect(read.warnings.join(' ')).toContain('second-level');
  });

  it('keeps the whole brew as one entry when asked', () => {
    const read = readBrew(brew, 'none');
    expect(read.entries).toHaveLength(1);
    expect(read.entries[0]!.title).toBe('The Salt Road Handbook');
    expect(read.entries[0]!.markdown).toContain('Folk of Vesh');
  });

  it('makes names different when two sections share one', () => {
    const read = readBrew('# Same\nA\n\\page\n# Same\nB', 'page');
    expect(read.entries.map((entry) => entry.title)).toEqual(['Same', 'Same (2)']);
  });

  it('does not split on \\page or headings inside a code block', () => {
    const read = readBrew('# Real\n```\n\\page\n# not a heading\n```\ntext', 'both');
    expect(read.entries).toHaveLength(1);
    expect(read.pages).toBe(1);
  });
});

describe('readBrew: the V3 dialect', () => {
  const first = readBrew(brew, 'page');

  it('removes the metadata block and keeps the title', () => {
    expect(first.entries[0]!.markdown).not.toContain('metadata');
    expect(first.entries[0]!.markdown).not.toContain('renderer');
  });

  it('drops spacers and keeps emphasis', () => {
    const md = first.entries[0]!.markdown;
    expect(md).toContain('Welcome, *traveller*, to **the road**.');
    expect(md).not.toMatch(/^:+$/m);
  });

  it('turns a note box into quotes, a title becoming bold, a list into bullets', () => {
    const md = first.entries[0]!.markdown;
    expect(md).toContain(
      '> **Time to Drop Knowledge** Use notes to point out some interesting information.',
    );
    expect(md).toContain('> **Tables and lists** both work within a note. • one • two');
    expect(md).not.toContain('{{');
    expect(md).not.toContain('#####');
  });

  it('turns a descriptive box into a quote and drops the injector after it', () => {
    const md = first.entries[1]!.markdown;
    expect(md).toContain('> Read this aloud: the harbour wakes.');
    expect(md).not.toContain('color:red');
  });

  it('keeps every line of a monster block, with `Term :: value` as `**Term** value`', () => {
    const md = first.entries[1]!.markdown;
    expect(md).toContain('## Gibbering Duck');
    expect(md).toContain('*Small beast, chaotic gossipy*');
    expect(md).toContain('**Armor Class** 14 (chain mail, shield)');
    expect(md).toContain('**Hit Points** 22 (1d4 + 5)');
    expect(md).toContain('**Challenge** 1 (200 XP) **Proficiency Bonus** +2');
    expect(md).toContain('***Pack Tactics.*** These guys work together');
    expect(md).toContain('### Actions');
    expect(md).not.toContain('::');
    expect(md).not.toContain('monster');
  });

  it('writes a table as aligned monospace text, since the editor has no tables', () => {
    const md = first.entries[1]!.markdown;
    expect(md).toContain(
      '```\nSTR     | DEX     | CON    | INT    | WIS     | CHA\n10 (+0) | 12 (+1) | 9 (-1) | 3 (-4) | 11 (+0) | 5 (-3)\n```',
    );
  });

  it('turns \\column into a break and unwraps spans and injectors', () => {
    const md = first.entries[1]!.markdown;
    expect(md).toContain('Some text after the column with a text span and *emphasis* and `code`.');
    expect(md).not.toContain('\\column');
    expect(md).not.toContain('{big}');
  });

  it('handles definition lists that are not in a monster block', () => {
    const md = readBrew('Term one :: its meaning\nTerm two::another', 'none').entries[0]!.markdown;
    // Each term keeps its own line: a trailing backslash is a Markdown hard break.
    expect(md).toBe('**Term one:** its meaning\\\n**Term two:** another\\');
  });

  it('handles justification marks', () => {
    expect(readBrew(':-: Centred line\n-: Right line', 'none').entries[0]!.markdown).toBe(
      'Centred line\nRight line',
    );
  });

  it('drops layout-only blocks and spans: contents, page numbers, footnotes', () => {
    const read = readBrew(
      'Text\n\n{{toc,wide\n# Contents\n- a\n}}\n{{pageNumber 3}}\n{{footnote FOOT}}\nMore',
      'none',
    );
    expect(read.entries[0]!.markdown).toBe('Text\n\nMore');
  });

  it('handles nested blocks and a block closed on a text line', () => {
    const md = readBrew(
      '{{wide\n{{note\nInner note.\n}}\nOuter text.\n}}\nAfter {{a b}} end.',
      'none',
    ).entries[0]!.markdown;
    expect(md).toContain('> Inner note.');
    expect(md).toContain('Outer text.');
    expect(md).toContain('After b end.');
    expect(readBrew('{{note\nText ends here}}\nNext', 'none').entries[0]!.markdown).toContain(
      '> Text ends here',
    );
  });

  it('leaves braces that are not Homebrewery alone', () => {
    expect(readBrew('A set {1, 2, 3} and f(x){return x}.', 'none').entries[0]!.markdown).toContain(
      '{1, 2, 3}',
    );
  });
});

describe('readBrew: pictures and HTML', () => {
  it('lists pictures and never keeps them or their addresses in the text', () => {
    const read = readBrew(brew, 'page');
    expect(read.images).toEqual([
      { entry: 'Folk of Vesh', url: 'https://i.imgur.com/hMna6G0.png', alt: 'Harbour' },
      { entry: 'Page 3', url: 'https://example.com/a.png', alt: 'A' },
    ]);
    for (const entry of read.entries) {
      expect(entry.markdown).not.toContain('imgur');
      expect(entry.markdown).not.toContain('![');
      expect(entry.markdown).not.toContain('\u0001');
    }
  });

  it('lists the pictures of a page that held nothing else', () => {
    const read = readBrew('# Text\nWords\n\\page\n![Cover](https://x.test/c.png)', 'page');
    expect(read.entries).toHaveLength(1);
    expect(read.leftOut).toBe(1);
    expect(read.images).toEqual([{ entry: 'Page 2', url: 'https://x.test/c.png', alt: 'Cover' }]);
  });

  it('strips all HTML, drops styles and scripts with their content, and keeps only web links', () => {
    const md = readBrew(brew, 'page').entries[2]!.markdown;
    expect(md).toBe('Raw HTML with [a link](https://example.com/x) and bad.');
    expect(md).not.toMatch(/<|alert|color: red/);
  });

  it('leaves no raw HTML in the entries the importer makes', () => {
    const hostile =
      '# T\n<div onclick="x()">a</div><iframe src="//evil"></iframe><svg onload=x><a href="javascript:1">j</a><img src=x onerror=alert(1)>\n<style>body{}</style><!-- hidden -->visible <script>1</script>';
    const [note] = brewToNotes(readBrew(hostile, 'none'), 'lore_article');
    const body = JSON.stringify(parseMarkdownNote(note!.path, note!.content).body);
    expect(body).not.toMatch(/<div|<iframe|<svg|<img|<script|<style|onerror|onclick/);
    expect(body).toContain('visible');
  });
});

describe('brewToNotes', () => {
  it('makes notes whose front-matter gives the type and the exact title', () => {
    const notes = brewToNotes(readBrew(brew, 'page'), 'handbook');
    expect(notes.map((note) => note.path)).toEqual([
      'handbook/The Salt Road.md',
      'handbook/Folk of Vesh.md',
      'handbook/Page 3.md',
    ]);
    const parsed = parseMarkdownNote(notes[1]!.path, notes[1]!.content);
    expect(parsed.name).toBe('Folk of Vesh');
    expect(parsed.typeHint).toBe('handbook');
    // The quote, the code block and the monster’s lines come through the Markdown importer.
    const markdown = richTextToMarkdown(parsed.body);
    expect(markdown).toContain('> Read this aloud: the harbour wakes.');
    expect(markdown).toContain('**Armor Class** 14 (chain mail, shield)');
    // Each stat line stays on its own line, and `***Name.***` is bold italic, not stray stars.
    expect(markdown).toMatch(
      /\*\*Armor Class\*\* 14 \(chain mail, shield\) {2}\n\*\*Hit Points\*\*/,
    );
    expect(markdown).toContain('***Pack Tactics.***');
    expect(markdown).toContain('STR     | DEX');
  });
});

describe('readBrew: broken and large input', () => {
  it('reads empty and odd input without throwing', () => {
    expect(readBrew('', 'page').entries).toEqual([]);
    expect(readBrew('\\page\n\\page\n\\page', 'page').entries).toEqual([]);
    for (const text of [
      '{{',
      '}}',
      '{{{{{{',
      '<',
      '<div',
      '<style>',
      '![',
      '![](',
      '|',
      '|\n|---|',
      '\u0000',
    ]) {
      expect(() => readBrew(text, 'both')).not.toThrow();
    }
  });

  it('survives unbalanced blocks, and the block text that follows is still read', () => {
    const read = readBrew('{{note\nNever closed\n\n# After\ntext', 'none');
    expect(read.entries[0]!.markdown).toContain('Never closed');
  });

  it('copes with a hostile brew of many blocks and spans in good time', () => {
    const text = ('{{a\n'.repeat(5000) + 'x {{b {{c}} }}\n' + '}}\n'.repeat(5000)).repeat(4);
    const start = Date.now();
    readBrew(text, 'both');
    expect(Date.now() - start).toBeLessThan(3000);
  });

  it('cuts a huge brew and says so', () => {
    const read = readBrew('word '.repeat(700_000), 'none');
    expect(read.warnings.join(' ')).toContain('very long');
  });

  it('keeps at most a thousand sections', () => {
    const text = Array.from({ length: 1100 }, (_, i) => `# H${i}\ntext`).join('\n');
    const read = readBrew(text, 'heading');
    expect(read.entries).toHaveLength(1000);
    expect(read.warnings.join(' ')).toContain('1000');
  });
});
