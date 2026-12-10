/*
 * Reading a Homebrewery brew (homebrewery.naturalcrit.com) into Markdown notes the Markdown
 * importer already understands. A brew is one long Markdown text in Homebrewery's V3 dialect;
 * what you get from "Download" is that text (a .txt), sometimes with a ```metadata block at the
 * top. The dialect, from github.com/naturalcrit/homebrewery (MIT; its tests/markdown files and
 * `themes/V3/5ePHB/snippets`), adds:
 *
 *   \page                    a page break          \column     a column break
 *   :  ::  :::               blank spacer lines    :- -: :-:   paragraph justification
 *   Term :: Definition       a definition list, as in `**Armor Class** :: 15`
 *   {{tags text}}            a span;  {{tags\n...\n}} a block, nested blocks allowed; the tags are
 *                            classes, #ids, css:properties and attr="values", comma separated
 *   *x*{big}  }}{...}        "injectors": styling in braces after an element
 *   ![alt](url){...}         pictures, always an address on some other site
 *   | tables |               and raw HTML such as <div> and <style>
 *
 * What comes out is plain Markdown, the part the importer reads: headings, paragraphs, bold and
 * italic, lists, quotes and code. A {{note}} or {{descriptive}} box becomes a quote; a monster
 * block keeps all its lines (its `Term :: value` lines become `**Term** value`); tables become
 * monospace text, because the editor has no tables; layout-only blocks (a table of contents,
 * page numbers, footnote text) are dropped. Pictures are never fetched or linked: they are left
 * out and listed. No HTML survives. Nothing here fetches a page, and nothing is run.
 */

export type BrewSplit = 'page' | 'heading' | 'both' | 'none';

export interface BrewEntry {
  title: string;
  /** Markdown for the entry, without front-matter. */
  markdown: string;
}

export interface BrewImage {
  /** The entry the picture was in. */
  entry: string;
  url: string;
  alt: string;
}

export interface BrewRead {
  title: string;
  /** The number of `\page`-separated pages the brew had. */
  pages: number;
  entries: BrewEntry[];
  images: BrewImage[];
  /** Pages or sections that held only pictures or layout, and were left out. */
  leftOut: number;
  warnings: string[];
}

export const MAX_BREW_CHARS = 3_000_000;
export const MAX_BREW_ENTRIES = 1000;
const MAX_ENTRY_CHARS = 190_000;

const ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  mdash: '—',
  ndash: '–',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    const lower = code.toLowerCase();
    if (lower.startsWith('#')) {
      const point = lower.startsWith('#x')
        ? parseInt(lower.slice(2), 16)
        : parseInt(lower.slice(1), 10);
      return point > 31 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
        ? String.fromCodePoint(point)
        : ' ';
    }
    return ENTITIES[lower] ?? whole;
  });
}

/** Cuts every `<open ...>` to `</close>` pair out (case-insensitive), however long the middle. */
function cutBetween(text: string, open: string, close: string): string {
  const lower = text.toLowerCase();
  let out = '';
  let at = 0;
  for (;;) {
    const start = lower.indexOf(open, at);
    if (start < 0) break;
    out += text.slice(at, start);
    const end = lower.indexOf(close, start + open.length);
    if (end < 0) {
      at = text.length;
      break;
    }
    at = end + close.length;
  }
  return out + text.slice(at);
}

/** Where a picture was, until the entry it falls in is known; this character is never in a brew. */
const marker = (index: number) => `\u0001${index}\u0001`;
// eslint-disable-next-line no-control-regex
const MARKERS = /\u0001(\d+)\u0001/g;

/** The text of an HTML-ish line with the tags off; pictures are noted and links kept as Markdown. */
function stripHtml(line: string, images: { url: string; alt: string }[]): string {
  if (!line.includes('<') && !line.includes('&')) return line;
  let out = line.replace(/<img\b[^<>]*>/gi, (tag) => {
    const src = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    const alt = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    if (!src) return '';
    images.push({ url: (src[1] ?? src[2] ?? '').slice(0, 300), alt: alt?.[1] ?? alt?.[2] ?? '' });
    return marker(images.length - 1);
  });
  out = out.replace(
    /<a\b[^<>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^<>]*>([^<>]*)<\/a>/gi,
    (_, a, b, label) => {
      const href = (a ?? b ?? '') as string;
      return /^https?:\/\//i.test(href) && !/[\s()]/.test(href)
        ? `[${label}](${href})`
        : (label as string);
    },
  );
  out = out.replace(/<br\s*\/?>/gi, ' ').replace(/<\/?[A-Za-z][^<>]*>/g, '');
  return decodeEntities(out);
}

const INJECTOR_TOKEN =
  /^(#[\w-]+|[\w-]+|[\w-]+:\s*"[^"]*"|[\w-]+:[^,\s"]+|[\w-]+="[^"]*"|[\w-]+=[^\s,"]+|--[\w-]+:\s*"[^"]*")$/;

/** Is the inside of `{...}` an injector (styling for the element before it) and not just braces? */
function looksLikeInjector(inner: string): boolean {
  if (!inner.trim() || inner.length > 200) return false;
  const tokens: string[] = [];
  let current = '';
  let quoted = false;
  for (const ch of inner) {
    if (ch === '"') quoted = !quoted;
    if (ch === ',' && !quoted) {
      tokens.push(current.trim());
      current = '';
    } else current += ch;
  }
  tokens.push(current.trim());
  return !quoted && tokens.every((token) => token === '' || INJECTOR_TOKEN.test(token));
}

/** The tags at the start of a span or block: up to the first space outside quotes. */
function splitTags(text: string): { tags: string; rest: string } {
  if (text.startsWith(' ')) return { tags: '', rest: text.trim() };
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') quoted = !quoted;
    else if (!quoted && /\s/.test(ch))
      return { tags: text.slice(0, i), rest: text.slice(i + 1).trim() };
  }
  return { tags: text, rest: '' };
}

const classesOf = (tags: string) =>
  tags
    .split(',')
    .map((tag) => tag.trim())
    .filter((tag) => /^[A-Za-z][\w-]*$/.test(tag))
    .map((tag) => tag.toLowerCase());

const QUOTE_CLASSES = new Set(['note', 'descriptive']);
const LAYOUT_CLASSES = new Set(['toc', 'pagenumber', 'footnote', 'decoration', 'watermark']);

function spanText(inner: string): string {
  const { tags, rest } = splitTags(inner);
  if (classesOf(tags).some((tag) => LAYOUT_CLASSES.has(tag))) return '';
  return rest;
}

const count = (text: string, part: string) => text.split(part).length - 1;

const plainOf = (text: string) =>
  text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

interface Line {
  text: string;
  quote: boolean;
}

/** One page's text as clean Markdown, its pictures noted in `images`. */
function convertPage(raw: string, images: { url: string; alt: string }[]): string {
  const lines = raw.split('\n');
  const blocks: { quote: boolean; drop: boolean }[] = [];
  const out: Line[] = [];
  let fence = false;
  const inQuote = () => blocks.some((block) => block.quote);
  const dropping = () => blocks.some((block) => block.drop);

  const push = (text: string) => {
    if (!dropping()) out.push({ text, quote: inQuote() });
  };

  const content = (line: string) => {
    let text = stripHtml(line, images);
    const trimmed = text.trim();
    if (/^:+$/.test(trimmed)) return push('');
    if (/^_{3,}$/.test(trimmed)) return inQuote() ? push('') : (push(''), push('---'), push(''));
    if (/^\\column\s*$/.test(trimmed)) return push('');
    text = text.replace(/^(\s*)(:-:|:-|-:)\s+/, '$1');
    // Pictures are never kept; their addresses are listed.
    text = text.replace(
      /!\[([^\]]*)\]\(([^)\s]*)[^)]*\)(?:\s*\{[^{}\n]*\})?/g,
      (_, alt: string, url: string) => {
        if (!url) return '';
        images.push({ url: url.slice(0, 300), alt });
        return marker(images.length - 1);
      },
    );
    // Styling in braces after a block, a span or an element.
    text = text.replace(/\}\}\{([^{}\n]*)\}/g, (whole, inner: string) =>
      looksLikeInjector(inner) ? '}}' : whole,
    );
    text = text.replace(/([*_`)\]])\{([^{}\n]*)\}/g, (whole, mark: string, inner: string) =>
      looksLikeInjector(inner) ? mark : whole,
    );
    if (/^\{[^{}\n]*\}$/.test(text.trim()) && looksLikeInjector(text.trim().slice(1, -1))) return;
    for (let pass = 0; pass < 8 && text.includes('{{'); pass++) {
      text = text.replace(/\{\{([^{}]*)\}\}/g, (_, inner: string) => spanText(inner));
    }
    text = text.replace(/\{\{|\}\}/g, '');
    // Definition lists: `**Armor Class** :: 15` and `Term :: meaning`.
    const bold = /^(\s*\*\*[^*]+\*\*)\s*::\s*(.*)$/.exec(text);
    const term = /^(\s*)([^:|\n]{1,60}?)\s*::\s*(.+)$/.exec(text);
    // Each `Term :: value` line keeps its own line, as in a stat block: a trailing backslash is a
    // hard break (trailing spaces would be trimmed below).
    if (bold) return push(`${`${bold[1]} ${bold[2]}`.trimEnd()}\\`);
    if (term && !text.trimStart().startsWith('|')) {
      return push(`${term[1]}**${term[2]!.trim()}:** ${term[3]!.trimEnd()}\\`);
    }
    if (/^\s*::\s*/.test(text)) text = text.replace(/^\s*::\s*/, '');
    push(text.trimEnd());
  };

  for (const original of lines) {
    // Styling written after a block's closing braces is not part of the block.
    const line = original.replace(/\}\}\{([^{}\n]*)\}\s*$/, (whole, inner: string) =>
      looksLikeInjector(inner) ? '}}' : whole,
    );
    const trimmed = line.trim();
    if (/^```/.test(trimmed)) {
      fence = !fence;
      if (!dropping()) out.push({ text: line, quote: false });
      continue;
    }
    if (fence) {
      if (!dropping()) out.push({ text: line, quote: false });
      continue;
    }
    const net = count(trimmed, '{{') - count(trimmed, '}}');
    if (trimmed.startsWith('{{') && net > 0) {
      const { tags, rest } = splitTags(trimmed.slice(2));
      const classes = classesOf(tags);
      blocks.push({
        quote: classes.some((name) => QUOTE_CLASSES.has(name)),
        drop: classes.some((name) => LAYOUT_CLASSES.has(name)),
      });
      if (rest) content(rest);
      continue;
    }
    if (blocks.length > 0 && net < 0 && trimmed.endsWith('}}')) {
      const before = trimmed.slice(0, -2).trim();
      if (before) content(before);
      blocks.pop();
      push('');
      continue;
    }
    content(line);
  }
  return render(out);
}

const isRule = (text: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(text);
const isRow = (text: string) => text.trim().startsWith('|') && text.trim().length > 1;

function rowCells(text: string): string[] {
  let body = text.trim();
  if (body.startsWith('|')) body = body.slice(1);
  if (body.endsWith('|')) body = body.slice(0, -1);
  return body.split('|').map((cell) => plainOf(cell));
}

/** Pipe tables as aligned text, quote lines as quotes, and the rest as it is. */
function render(lines: Line[]): string {
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    // A table: a row, then a rule row, then more rows.
    if (
      isRow(line.text) &&
      lines[i + 1] &&
      isRule(lines[i + 1]!.text) &&
      lines[i + 1]!.text.includes('-')
    ) {
      const rows: string[][] = [rowCells(line.text)];
      let j = i + 2;
      while (j < lines.length && isRow(lines[j]!.text) && !isRule(lines[j]!.text)) {
        rows.push(rowCells(lines[j]!.text));
        j++;
      }
      const widths: number[] = [];
      for (const row of rows)
        row.forEach((cell, k) => (widths[k] = Math.max(widths[k] ?? 0, cell.length)));
      const text = rows.map((row) =>
        row
          .map((cell, k) => cell.padEnd(widths[k] ?? 0))
          .join(' | ')
          .trimEnd(),
      );
      if (line.quote) {
        for (const row of text) out.push(`> ${row}`, '>');
      } else {
        out.push('', '```', ...text, '```', '');
      }
      i = j;
      continue;
    }
    if (line.quote) {
      // Each paragraph of a box is a quote of its own, so paragraphs stay apart.
      const group: string[] = [];
      let current: string[] = [];
      while (i < lines.length && lines[i]!.quote) {
        const text = lines[i]!.text;
        if (text.trim() === '') {
          if (current.length) group.push(current.join(' '));
          current = [];
        } else {
          current.push(
            text
              .trim()
              .replace(/^#{1,6}\s+(.*)$/, '**$1**')
              .replace(/^[-*+]\s+/, '• '),
          );
        }
        i++;
      }
      if (current.length) group.push(current.join(' '));
      out.push('');
      for (const paragraph of group) out.push(`> ${paragraph}`, '');
      continue;
    }
    out.push(line.text);
    i++;
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Metadata Homebrewery writes at the top of a downloaded brew, and what is left after it. */
function takeMetadata(text: string): { text: string; title: string } {
  let title = '';
  let rest = text;
  if (rest.startsWith('```metadata')) {
    const end = rest.indexOf('\n```', 11);
    if (end > 0) {
      const block = rest.slice(11, end);
      const match = /^title:\s*(.+)$/m.exec(block);
      if (match) title = match[1]!.trim().replace(/^(['"])(.*)\1$/, '$2');
      rest = rest.slice(end + 4).replace(/^\s*\n/, '');
    }
  }
  if (rest.startsWith('```css')) {
    const end = rest.indexOf('\n```', 6);
    if (end > 0) rest = rest.slice(end + 4).replace(/^\s*\n/, '');
  }
  return { text: rest, title: title.slice(0, 200) };
}

const headingTitle = (markdown: string) => {
  let fence = false;
  for (const line of markdown.split('\n')) {
    if (/^```/.test(line.trim())) fence = !fence;
    if (fence) continue;
    const match = /^#{1,6}\s+(.+)$/.exec(line);
    if (match) return plainOf(match[1]!).slice(0, 200);
  }
  return '';
};

/** Splits Markdown into sections at headings of `level`; text before the first is its own. */
function splitAtHeadings(markdown: string, level: 1 | 2): string[] {
  const marker = new RegExp(`^#{${level}}\\s`);
  const sections: string[][] = [[]];
  let fence = false;
  for (const line of markdown.split('\n')) {
    if (/^```/.test(line.trim())) fence = !fence;
    if (!fence && marker.test(line) && sections[sections.length - 1]!.some((l) => l.trim())) {
      sections.push([]);
    }
    sections[sections.length - 1]!.push(line);
  }
  return sections.map((lines) => lines.join('\n').trim()).filter(Boolean);
}

const hasText = (markdown: string) => /[\p{L}\p{N}]/u.test(markdown.replace(/^#{1,6}.*$/gm, ''));

/** A brew's text, read into the entries the chosen split makes. */
export function readBrew(input: string, split: BrewSplit): BrewRead {
  const warnings: string[] = [];
  let text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  if (text.length > MAX_BREW_CHARS) {
    text = text.slice(0, MAX_BREW_CHARS);
    warnings.push('The brew is very long, so only its first part was read.');
  }
  text = text.replace(/\r\n?/g, '\n');
  const meta = takeMetadata(text);
  text = cutBetween(
    cutBetween(cutBetween(meta.text, '<style', '</style>'), '<script', '</script>'),
    '<!--',
    '-->',
  );

  // Pages: lines that are just \page, outside code.
  const pageTexts: string[] = [];
  let current: string[] = [];
  let fence = false;
  for (const line of text.split('\n')) {
    if (/^```/.test(line.trim())) fence = !fence;
    if (!fence && /^\\page\s*$/.test(line.trim())) {
      pageTexts.push(current.join('\n'));
      current = [];
    } else current.push(line);
  }
  pageTexts.push(current.join('\n'));

  const pictures: { url: string; alt: string }[] = [];
  const pages = pageTexts.map((raw) => convertPage(raw, pictures));

  const everything = pages.join('\n\n');
  const brewTitle =
    meta.title || headingTitle(everything.replace(MARKERS, '')) || 'Homebrewery brew';
  const sections: { markdown: string; page: number }[] = [];
  const headingLevel: 1 | 2 =
    split === 'page' || split === 'none' || /^#\s/m.test(everything) ? 1 : 2;
  if (
    (split === 'heading' || split === 'both') &&
    headingLevel === 2 &&
    /^##\s/m.test(everything)
  ) {
    warnings.push(
      'The brew has no top-level headings, so it was split at its second-level headings.',
    );
  }
  if (split === 'none') sections.push({ markdown: pages.filter(Boolean).join('\n\n'), page: 0 });
  else if (split === 'page') pages.forEach((markdown, page) => sections.push({ markdown, page }));
  else if (split === 'heading') {
    for (const markdown of splitAtHeadings(everything, headingLevel)) {
      sections.push({ markdown, page: -1 });
    }
  } else {
    pages.forEach((markdown, page) => {
      for (const part of splitAtHeadings(markdown, headingLevel))
        sections.push({ markdown: part, page });
    });
  }

  const entries: BrewEntry[] = [];
  const images: BrewImage[] = [];
  const used = new Set<string>();
  let leftOut = 0;
  for (const [index, section] of sections.entries()) {
    if (entries.length >= MAX_BREW_ENTRIES) {
      warnings.push(`Only the first ${MAX_BREW_ENTRIES} sections were kept.`);
      break;
    }
    // The pictures that were in this section, then the section without their markers.
    const here = [...section.markdown.matchAll(MARKERS)].map((m) => pictures[Number(m[1])]!);
    const markdown = section.markdown
      .replace(MARKERS, '')
      .replace(/[ \t]+$/gm, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    const place = section.page >= 0 ? `Page ${section.page + 1}` : `Section ${index + 1}`;
    if (!hasText(markdown)) {
      leftOut++;
      for (const image of here) images.push({ entry: place, url: image.url, alt: image.alt });
      continue;
    }
    let title = headingTitle(markdown) || (split === 'none' ? brewTitle : place);
    if (split === 'none' && meta.title) title = meta.title;
    const base = title;
    for (let n = 2; used.has(title.toLowerCase()); n++) title = `${base} (${n})`;
    used.add(title.toLowerCase());
    let fitted = markdown;
    if (fitted.length > MAX_ENTRY_CHARS) {
      fitted = fitted.slice(0, MAX_ENTRY_CHARS);
      warnings.push(`"${title}" was very long and was cut short.`);
    }
    entries.push({ title, markdown: fitted });
    for (const image of here) images.push({ entry: title, url: image.url, alt: image.alt });
  }
  return {
    title: brewTitle,
    pages: pageTexts.length,
    entries,
    images: dedupeImages(images),
    leftOut,
    warnings,
  };
}

function dedupeImages(images: BrewImage[]): BrewImage[] {
  const seen = new Set<string>();
  return images.filter((image) => {
    const key = `${image.entry}\n${image.url}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Notes for the Markdown importer, one per entry, all of the type `typeKey`. */
export function brewToNotes(read: BrewRead, typeKey: string): { path: string; content: string }[] {
  const folder = typeKey.replace(/[\\/]+/g, '-') || 'lore_article';
  return read.entries.map((entry) => ({
    path: `${folder}/${entry.title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Untitled'}.md`,
    content: `---\ntype: ${typeKey}\ntitle: ${entry.title.replace(/[\r\n]+/g, ' ')}\n---\n\n${entry.markdown}`,
  }));
}
