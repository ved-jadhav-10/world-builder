import { describe, expect, it } from 'vitest';
import { MAX_RTF_CHARS, MAX_RTF_DEPTH, rtfToDoc } from './rtf-import';

type Fs = {
  readdirSync(path: string): string[];
  statSync(path: string): { isDirectory(): boolean };
  readFileSync(path: string, encoding: 'latin1'): string;
};
const load = <T>(name: string) => import(name) as Promise<T>;
const { readdirSync, statSync, readFileSync } = await load<Fs>('node:fs');
const { fileURLToPath } = await load<{ fileURLToPath(url: string): string }>('node:url');
const root = fileURLToPath(
  (import.meta as unknown as { url: string }).url.replace(/[^/]*$/, '__fixtures__/scrivener'),
);
const join = (...parts: string[]) => parts.join('/').replace(/\/+/g, '/');

const rtf = (body: string, head = '\\ansi\\ansicpg1252\\deff0') => `{\\rtf1${head} ${body}}`;

type Node = {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: { href?: string } }[];
  content?: Node[];
};
const blocks = (source: string, options = {}) =>
  (rtfToDoc(source, options).doc?.content ?? []) as Node[];
const runs = (block: Node | undefined) =>
  (block?.content ?? []).map((node) =>
    node.type === 'text'
      ? [node.text, ...(node.marks ?? []).map((mark) => mark.type)].join('|')
      : node.type,
  );
const textOf = (source: string, options = {}) => rtfToDoc(source, options).text;

describe('rtfToDoc: text and paragraphs', () => {
  it('makes a paragraph for each \\par, and for a backslash at the end of a line', () => {
    const result = rtfToDoc(rtf('One\\par Two\\\nThree\\par'));
    expect(result.text).toBe('One\nTwo\nThree');
    expect(result.doc?.content).toHaveLength(3);
    expect(result.doc?.content?.[0]).toEqual({
      type: 'paragraph',
      content: [{ type: 'text', text: 'One' }],
    });
  });

  it('ignores the line breaks that only wrap the file, and keeps a real \\line', () => {
    const result = rtfToDoc(rtf('Wrapped\nacross\r\nlines\\line second line\\par'));
    expect(result.text).toBe('Wrappedacrosslines second line');
    expect(blocks(rtf('a\\line b'))[0]?.content?.map((node) => node.type)).toEqual([
      'text',
      'hardBreak',
      'text',
    ]);
  });

  it('drops empty paragraphs and trims the space around each one', () => {
    expect(blocks(rtf('\\par\\par   Hello  \\par \\par\\tab World\\par'))).toHaveLength(2);
    expect(textOf(rtf('\\par\\par   Hello  \\par \\par\\tab World\\par'))).toBe('Hello\nWorld');
  });

  it('reads the named symbols and escaped characters', () => {
    expect(
      textOf(rtf('a\\emdash b\\endash c\\bullet d\\lquote e\\rquote \\ldblquote f\\rdblquote')),
    ).toBe('a\u2014b\u2013c\u2022d\u2018e\u2019\u201cf\u201d');
    expect(textOf(rtf('\\{braces\\} and \\\\ and\\~nbsp and snap\\_hyphen'))).toBe(
      '{braces} and \\ and\u00a0nbsp and snap-hyphen',
    );
  });

  it('returns null for an empty document', () => {
    expect(rtfToDoc(rtf('')).doc).toBeNull();
    expect(rtfToDoc('').doc).toBeNull();
    expect(rtfToDoc(rtf('\\par\\par')).doc).toBeNull();
  });

  it('reads plain text that is not RTF, one paragraph per line', () => {
    const result = rtfToDoc('First line\r\nSecond line\n\nThird');
    expect(result.text).toBe('First line\nSecond line\nThird');
    expect(result.doc?.content).toHaveLength(3);
  });

  it('ignores a byte order mark', () => {
    expect(textOf('\ufeff' + rtf('Hello'))).toBe('Hello');
  });
});

describe('rtfToDoc: formatting', () => {
  it('marks bold, italic, underline and strike, and turns them off again', () => {
    const [block] = blocks(
      rtf('plain \\b bold\\b0  \\i italic\\i0  \\ul under\\ulnone  \\strike gone\\strike0  end'),
    );
    expect(runs(block)).toEqual([
      'plain ',
      'bold|bold',
      ' ',
      'italic|italic',
      ' ',
      'under|underline',
      ' ',
      'gone|strike',
      ' end',
    ]);
  });

  it('keeps formatting inside its group and restores it after', () => {
    const [block] = blocks(rtf('a {\\b bold {\\i both} still bold} after'));
    expect(runs(block)).toEqual([
      'a ',
      'bold |bold',
      'both|bold|italic',
      ' still bold|bold',
      ' after',
    ]);
  });

  it('puts several marks on one run, and merges neighbours that look the same', () => {
    const [block] = blocks(rtf('{\\b\\i both}{\\b\\i  more} end'));
    expect(runs(block)).toEqual(['both more|bold|italic', ' end']);
  });

  it('lets \\plain clear character formatting', () => {
    expect(runs(blocks(rtf('\\b\\i bi\\plain  plain'))[0])).toEqual(['bi|bold|italic', ' plain']);
  });

  it('treats \\b0 and \\i0 with a parameter as off, and other parameters as on', () => {
    expect(runs(blocks(rtf('\\b1 on\\b0  off'))[0])).toEqual(['on|bold', ' off']);
    expect(runs(blocks(rtf('\\ulw word\\ul0  after'))[0])).toEqual(['word|underline', ' after']);
  });

  it('reads Cocoa italics, set with a font and \\i, as in a real Mac project', () => {
    const source =
      '{\\rtf1\\ansi\\ansicpg1252\\cocoartf2509\n{\\fonttbl\\f0\\froman\\fcharset0 Times;\\f1\\froman\\fcharset0 Times-Italic;}\n\\f0\\fs24 \\cf0 He said it was \n\\f1\\i Great\n\\f0\\i0 . Then we left.}';
    expect(runs(blocks(source)[0])).toEqual(['He said it was ', 'Great|italic', '. Then we left.']);
  });

  it('reads the Windows form, with \\plain and a group for each run', () => {
    const source = rtf(
      '\\par\\plain {\\f0\\fs24\\b0\\i0 Plain}{\\f0\\fs24\\b1\\i0  bold}{\\f0\\fs24\\b0\\i1  italic}',
    );
    expect(runs(blocks(source)[0])).toEqual(['Plain', ' bold|bold', ' italic|italic']);
  });

  it('drops bold inside a heading, which is already set apart', () => {
    const source = rtf('\\outlinelevel0 \\b Chapter One\\par Text\\par');
    expect(blocks(source)[0]).toEqual({
      type: 'heading',
      attrs: { level: 2 },
      content: [{ type: 'text', text: 'Chapter One' }],
    });
  });
});

describe('rtfToDoc: characters', () => {
  it('reads \\uN with its one-character fallback', () => {
    expect(textOf(rtf('caf\\u233? \\u8212? done'))).toBe('café — done');
  });

  it('skips the \\ucN characters that follow, however many there are', () => {
    expect(textOf(rtf('\\uc0\\u8217 s'))).toBe('’s');
    expect(textOf(rtf('\\uc2\\u8364??x'))).toBe('€x');
    expect(textOf(rtf("\\uc1\\u233\\'e9tude"))).toBe('étude');
    // The fallback may be a hex escape, as Windows writes it.
    expect(textOf(rtf("Here\\loch\\af0\\hich\\af0\\dbch\\af0\\uc1\\u8217\\'92s a note"))).toBe(
      'Here’s a note',
    );
  });

  it('scopes \\uc to its group', () => {
    expect(textOf(rtf('{\\uc0\\u233 }\\u233?x'))).toBe('éé' + 'x');
  });

  it('reads negative \\u values and surrogate pairs', () => {
    expect(textOf(rtf('\\u-3913?'))).toBe(String.fromCharCode(-3913 + 65536));
    expect(textOf(rtf('\\u-10179?\\u-8704?'))).toBe('\u{1F600}');
  });

  it("reads \\'hh with cp1252 by default", () => {
    expect(textOf(rtf("Zo\\'eb \\'93quoted\\'94 \\'80 \\'85 \\'97"))).toBe('Zoë “quoted” € … —');
    expect(textOf("{\\rtf1 \\'e9}")).toBe('é');
  });

  it("reads \\'hh with the code page from \\ansicpg", () => {
    const cyrillic = "{\\rtf1\\ansi\\ansicpg1251 \\'cf\\'f0\\'e8\\'e2\\'e5\\'f2}";
    expect(textOf(cyrillic)).toBe('Привет');
    const japanese = "{\\rtf1\\ansi\\ansicpg932 \\'93\\'fa}";
    expect(textOf(japanese)).toBe('日');
    // An unknown code page falls back to cp1252 instead of failing.
    expect(textOf("{\\rtf1\\ansi\\ansicpg99999 \\'e9}")).toBe('é');
  });

  it('puts the bytes of one character together even when other words come between', () => {
    expect(textOf("{\\rtf1\\ansicpg932 \\'93\\'fa\\'96\\'7b}")).toBe('日本');
  });

  it('ignores a bad hex escape', () => {
    expect(textOf(rtf("a\\'zzb"))).toBe('ab');
  });
});

describe('rtfToDoc: groups that are not text', () => {
  const head =
    '{\\fonttbl{\\f0\\fswiss Helvetica;}}{\\colortbl;\\red255\\green0\\blue0;}{\\stylesheet{\\s1 Normal;}}{\\info{\\title Secret title}{\\author Someone}}';

  it('drops font, colour and style tables and the document info', () => {
    expect(textOf(rtf(`${head}Visible text`, ''))).toBe('Visible text');
  });

  it('drops pictures and their data', () => {
    const picture = '{\\pict\\pngblip\\picw10\\pich10 89504e470d0a1a0a0000000d49484452}';
    expect(textOf(rtf(`Before ${picture} after`))).toBe('Before  after');
    expect(textOf(rtf(`{\\*\\shppict ${picture}}A`))).toBe('A');
  });

  it('drops headers, footers, list tables and unknown ignorable destinations', () => {
    expect(
      textOf(
        rtf(
          '{\\header Page header}{\\footer Page footer}{\\*\\listtable{\\list list text}}{\\*\\mystery{\\nested secret} leaked?}Body',
        ),
      ),
    ).toBe('Body');
  });

  it('reads Cocoa preambles with their \\* groups', () => {
    const source =
      '{\\rtf1\\ansi\\ansicpg1252\\cocoartf2509\n\\cocoatextscaling0\\cocoaplatform0{\\fonttbl\\f0\\froman\\fcharset0 TimesNewRomanPSMT;}\n{\\colortbl;\\red255\\green255\\blue255;}\n{\\*\\expandedcolortbl;;}\n\\pard\\tx360\\tx720\\fi360\\sl480\\slmult1\\pardirnatural\\partightenfactor0\n\n\\f0\\fs24 \\cf0 When he was a boy.\\\nSecond paragraph.}';
    expect(textOf(source)).toBe('When he was a boy.\nSecond paragraph.');
  });

  it('skips binary data given with \\binN', () => {
    expect(textOf(rtf('A{\\pict\\bin5 }}{x}B'))).toBeDefined();
    expect(textOf('{\\rtf1 Before\\bin4 {}}After}')).toContain('Before');
  });

  it('turns table cells into paragraphs, with no leftover markup', () => {
    const source = rtf(
      '\\trowd\\cellx4320\\cellx8640\\pard\\intbl Name\\cell Role\\cell\\row\\pard\\intbl Mira\\cell Owner\\cell\\row',
    );
    expect(textOf(source)).toBe('Name\nRole\nMira\nOwner');
  });

  it('keeps the words of a link field, and links only web and mail addresses', () => {
    const field = (target: string, words: string) =>
      `{\\field{\\*\\fldinst{HYPERLINK "${target}"}}{\\fldrslt ${words}}}`;
    const [block] = blocks(
      rtf(
        `See ${field('https://example.com/a', 'the page')} and ${field('scrivlnk://ABC', 'a note')} and ${field('mailto:a@b.co', 'mail')}.`,
      ),
    );
    expect(block?.content?.map((node) => [node.text, node.marks?.[0]?.attrs?.href])).toEqual([
      ['See ', undefined],
      ['the page', 'https://example.com/a'],
      [' and a note and ', undefined],
      ['mail', 'mailto:a@b.co'],
      ['.', undefined],
    ]);
  });

  it('does not make a link of a javascript address', () => {
    const [block] = blocks(
      rtf('{\\field{\\*\\fldinst{HYPERLINK "javascript:alert(1)"}}{\\fldrslt click}}'),
    );
    expect(JSON.stringify(block)).not.toContain('javascript');
    expect(runs(block)).toEqual(['click']);
  });

  it('reads RTF footnotes into footnotes, not the text', () => {
    const result = rtfToDoc(rtf('Word{\\footnote \\pard Source: a book.\\par}more'));
    expect(result.text).toBe('Wordmore');
    expect(result.footnotes).toEqual(['Source: a book.']);
  });
});

describe('rtfToDoc: lists and headings', () => {
  it('makes bulleted and numbered lists of consecutive list paragraphs', () => {
    const source = rtf(
      '{\\listtext\\f0 \\u8226 \\tab}One\\par {\\listtext\\f0 \\u8226 \\tab}Two\\par Between\\par {\\listtext\\f0 1.\\tab}First\\par {\\listtext\\f0 2.\\tab}Second\\par',
    );
    const out = blocks(source);
    expect(out.map((block) => block.type)).toEqual(['bulletList', 'paragraph', 'orderedList']);
    expect(out[0]!.content).toHaveLength(2);
    expect(out[0]!.content![0]).toEqual({
      type: 'listItem',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'One' }] }],
    });
    expect(out[2]!.content).toHaveLength(2);
  });

  it('turns \\outlinelevel paragraphs into headings, until \\pard', () => {
    const source = rtf('\\pard\\outlinelevel2 Section\\par\\pard Body text\\par');
    expect(blocks(source).map((block) => [block.type, block.attrs?.level])).toEqual([
      ['heading', 3],
      ['paragraph', undefined],
    ]);
  });

  it('uses Scrivener 3 paragraph styles by name, through the list the caller gives', () => {
    const source = rtf(
      '<$Scr_Ps::0>Big title\\par <!$Scr_Ps::0>Plain\\par <$Scr_Ps::1>Section\\par <!$Scr_Ps::1><$Scr_Ps::2>A wise saying\\par <!$Scr_Ps::2>',
    );
    const out = blocks(source, {
      paragraphStyles: ['Title', 'Heading 3', 'Block Quote'],
    });
    expect(out.map((block) => [block.type, block.attrs?.level])).toEqual([
      ['heading', 2],
      ['paragraph', undefined],
      ['heading', 3],
      ['blockquote', undefined],
    ]);
    expect(JSON.stringify(out)).not.toContain('Scr_');
  });

  it('applies a style to every paragraph between its markers', () => {
    const source = rtf('<$Scr_Ps::0>One\\par Two\\par <!$Scr_Ps::0>Three\\par');
    expect(blocks(source, { paragraphStyles: ['Block Quote'] }).map((block) => block.type)).toEqual(
      ['blockquote', 'blockquote', 'paragraph'],
    );
  });

  it('ignores a style it does not know, and an index with no name', () => {
    const source = rtf('<$Scr_Ps::5>Plain\\par <!$Scr_Ps::5><$Scr_Ps::0>Verse\\par <!$Scr_Ps::0>');
    expect(blocks(source, { paragraphStyles: ['Verse'] }).map((block) => block.type)).toEqual([
      'paragraph',
      'paragraph',
    ]);
  });

  it('reads <$Scr_H::N> as a heading of that level', () => {
    const source = rtf(
      '<$Scr_H::1>Chapter\\par <!$Scr_H::1>Text\\par <$Scr_H::4>Small\\par <!$Scr_H::4>',
    );
    expect(blocks(source).map((block) => [block.type, block.attrs?.level])).toEqual([
      ['heading', 2],
      ['paragraph', undefined],
      ['heading', 3],
    ]);
  });

  it('keeps a paragraph that was only set in a big font from becoming a heading', () => {
    const long = 'word '.repeat(80);
    expect(blocks(rtf(`\\outlinelevel0 ${long}\\par`))[0]?.type).toBe('paragraph');
  });
});

describe("rtfToDoc: Scrivener's own marks", () => {
  // The syntax is the one Scrivener writes: the braces and backslashes are literal text, so in
  // the RTF they are escaped. See __fixtures__/scrivener/README.md for where it was read.
  const annotation = (text: string) =>
    `\\{\\\\Scrv_annot \\\\color=\\{\\\\R=1.000000\\\\G=0.000000\\\\B=0.000000\\} \\\\text=${text}\\\\end_Scrv_annot\\}`;

  it('takes inline annotations out of the text and hands them back', () => {
    const result = rtfToDoc(rtf(`She left.${annotation(' check this date')} He stayed.`));
    expect(result.text).toBe('She left. He stayed.');
    expect(result.annotations).toEqual(['check this date']);
  });

  it('finds an annotation whose parts sit in different groups and fonts, as Windows writes it', () => {
    const source = rtf(
      "chicken breasts{\\f1\\fs24 \\{\\\\Scrv_annot \\\\color=\\{\\\\R=1.000000\\\\G=0.000000\\\\B=0.000000\\} \\\\text=}{\\f0\\fs26  really, no reason you couldn\\'92t keep the skin}{\\f1\\fs24 \\\\end_Scrv_annot\\}}\\par herbs\\par",
    );
    const result = rtfToDoc(source);
    expect(result.text).toBe('chicken breasts\nherbs');
    expect(result.annotations).toEqual(['really, no reason you couldn’t keep the skin']);
  });

  it('takes an annotation that runs over several paragraphs, paragraphs and all', () => {
    const result = rtfToDoc(
      rtf(`Before\\par ${annotation('first line\\par second line')}\\par After\\par`),
    );
    expect(result.text).toBe('Before\nAfter');
    expect(result.annotations).toEqual(['first line second line']);
  });

  it('takes several annotations, in order', () => {
    const result = rtfToDoc(rtf(`A${annotation('one')} B${annotation('two')} C`));
    expect(result.text).toBe('A B C');
    expect(result.annotations).toEqual(['one', 'two']);
  });

  it('leaves an annotation that never closes as the text it is, without hanging', () => {
    const open = '\\{\\\\Scrv_annot \\\\color=\\{\\\\R=1\\} \\\\text=never closed';
    const result = rtfToDoc(rtf(`Start ${open} end`));
    expect(result.annotations).toEqual([]);
    expect(result.text).toContain('Scrv_annot');
  });

  it('takes inline footnotes out of the text too', () => {
    const result = rtfToDoc(
      rtf('Fact\\{\\\\Scrv_fn=Source: the archive\\\\end_Scrv_fn\\} stated.'),
    );
    expect(result.text).toBe('Fact stated.');
    expect(result.footnotes).toEqual(['Source: the archive']);
  });

  it('keeps the text of preserved-formatting passages and drops only their markers', () => {
    const result = rtfToDoc(rtf('See \\{\\\\Scrv_ps=literal   spacing\\\\end_Scrv_ps\\} here.'));
    expect(result.text).toBe('See literal   spacing here.');
  });

  it('drops linked-image markers and style markers, and leaves other placeholders alone', () => {
    const result = rtfToDoc(
      rtf(
        'A \\{$SCRImageLink[w:10;h:10]=$PROJECT://ABC.png\\} B <$ScrKeepWithNext>C <$wc100> words <$title>',
      ),
    );
    expect(result.text).toBe('A  B C <$wc100> words <$title>');
  });

  it('copes with many unclosed notes without taking quadratic time', () => {
    const body = '\\{\\\\Scrv_annot \\\\text=x '.repeat(20_000);
    const start = Date.now();
    rtfToDoc(rtf(body));
    expect(Date.now() - start).toBeLessThan(3000);
  });
});

describe('rtfToDoc: broken and hostile input', () => {
  it('survives unbalanced braces in both directions', () => {
    expect(textOf('{\\rtf1 Hello}}}} world}')).toContain('Hello');
    expect(textOf('{\\rtf1 {{{{ Hello')).toBe('Hello');
  });

  it('survives input that stops in the middle of a token', () => {
    for (const tail of ['\\', '\\par', '\\u', '\\u82', "\\'", "\\'e", '{', '{\\*', '\\uc']) {
      expect(() => rtfToDoc(`{\\rtf1 Text ${tail}`)).not.toThrow();
    }
    expect(textOf("{\\rtf1 Text \\'e")).toBe('Text');
  });

  it('survives control words with huge or odd parameters', () => {
    expect(() =>
      rtfToDoc(rtf('\\u99999999999999 \\bin99999999999 text \\uc999999999999 x')),
    ).not.toThrow();
    expect(() => rtfToDoc(rtf('\\b-- \\i--5 x'))).not.toThrow();
  });

  it('skips groups nested deeper than the limit instead of overflowing', () => {
    const deep = '{'.repeat(100_000) + 'buried' + '}'.repeat(100_000);
    const result = rtfToDoc(rtf(`Top ${deep} bottom`));
    expect(result.text).toBe('Top  bottom');
    expect(result.warnings.join(' ')).toContain('nested');
  });

  it('reads text nested right up to the depth limit', () => {
    const depth = MAX_RTF_DEPTH - 3;
    const result = rtfToDoc(rtf('{'.repeat(depth) + 'found' + '}'.repeat(depth)));
    expect(result.text).toBe('found');
    expect(result.warnings).toEqual([]);
  });

  it('keeps nested formatting groups linear: a deep tower of bold groups is quick', () => {
    const source = rtf('{\\b '.repeat(60) + 'text' + '}'.repeat(60));
    const start = Date.now();
    expect(runs(blocks(source)[0])).toEqual(['text|bold']);
    expect(Date.now() - start).toBeLessThan(500);
  });

  it('cuts a very long document at the text limit and says so', () => {
    const body = ('word '.repeat(100) + '\\par ').repeat(6000); // about 3 million characters
    const result = rtfToDoc(rtf(body));
    expect(result.text.length).toBeLessThanOrEqual(MAX_RTF_CHARS);
    expect(result.warnings.join(' ')).toContain('cut short');
  });

  it('does a million-character document in well under a few seconds', () => {
    const body =
      "He said \\b hello\\b0  to the \\i world\\i0 , wasn\\'92t that nice? \\u8212? \\par ".repeat(
        20_000,
      );
    const start = Date.now();
    const result = rtfToDoc(rtf(body));
    expect(Date.now() - start).toBeLessThan(4000);
    expect(result.doc?.content).toHaveLength(20_000);
  });

  it('makes plain text of binary garbage without throwing', () => {
    const garbage = Array.from({ length: 5000 }, (_, i) =>
      String.fromCharCode((i * 37) % 256),
    ).join('');
    expect(() => rtfToDoc(garbage)).not.toThrow();
    expect(() => rtfToDoc('{\\rtf1' + garbage)).not.toThrow();
  });

  it('never puts markup characters of RTF itself into the text of a normal file', () => {
    const result = rtfToDoc(
      rtf('\\pard\\tx560\\li360 {\\*\\unknown x}Clean \\b text\\b0 .\\par\\pard\\qc Centred\\par'),
    );
    expect(result.text).toBe('Clean text.\nCentred');
  });
});

describe('rtfToDoc: real Scrivener files', () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.rtf$/i.test(name)) files.push(path);
    }
  };
  walk(root);

  it('has real files to read', () => {
    expect(files.length).toBeGreaterThan(30);
  });

  it('reads every one without error, with no RTF or Scrivener markup left in the text', () => {
    for (const file of files) {
      const result = rtfToDoc(readFileSync(file, 'latin1'));
      expect(result.text, file).not.toMatch(/\\(par|pard|fs\d+|f\d+|cf\d+|ansi)\b/);
      expect(result.text, file).not.toMatch(/<[!]?\$Scr/);
      expect(result.text, file).not.toContain('\u000b');
      expect(result.warnings, file).toEqual([]);
    }
  });

  it('reads a Mac Scrivener 3 scene with its curly quotes and superscript', () => {
    const file = join(
      root,
      'Corn.scriv/Files/Data/4AD97715-FDC3-4465-BC0C-DB17C3778FEE/content.rtf',
    );
    const result = rtfToDoc(readFileSync(file, 'latin1'));
    expect(result.doc?.content).toHaveLength(4);
    expect(result.text).toContain('Corn Henks');
    expect(result.text).toContain('60th birthday');
  });

  it('reads accented letters and italics in a Mac scene', () => {
    const file = join(
      root,
      'Zoe 2.scriv/Files/Data/FBF8D55A-B9E7-4538-86B7-D9849B73CAA6/content.rtf',
    );
    const result = rtfToDoc(readFileSync(file, 'latin1'));
    expect(result.text).toContain('Zoë died');
    expect(JSON.stringify(result.doc)).toContain('"marks":[{"type":"italic"}]');
  });

  it("reads Windows Scrivener files, with their \\u and \\'hh pairs", () => {
    const file = join(root, 'paperStarter.scriv/Files/Docs/41.rtf');
    const result = rtfToDoc(readFileSync(file, 'latin1'));
    expect(result.text).toContain('Here’s a footnote reference');
  });
});
