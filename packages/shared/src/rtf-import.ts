import type { RichTextDoc } from './schemas/entity';

/*
 * Reading RTF (Rich Text Format) into the editor's document, for the Scrivener importer. A
 * Scrivener project keeps every document, synopsis note and notes page as an .rtf file, so this
 * is the one converter it needs. It is a small, forgiving reader, not a full RTF engine:
 *
 *  - It walks the text once, with an explicit stack of groups (never recursion), so a hostile or
 *    broken file cannot overflow the call stack or make the work grow faster than the input. The
 *    input is cut at MAX_RTF_INPUT characters, the text it makes at MAX_RTF_CHARS, and groups
 *    nested deeper than MAX_RTF_DEPTH are skipped.
 *  - Kept: paragraphs, line breaks, bold, italic, underline, strike, web and mail links, simple
 *    bulleted and numbered lists, and headings. `\uN` is read with its fallback characters
 *    (`\ucN`), `\'hh` with the code page from `\ansicpg` (cp1252 built in; the Windows, Mac and
 *    East Asian code pages through the platform's TextDecoder).
 *  - Dropped, with their content: font, colour and style tables, `\info`, pictures, headers and
 *    footers, and every group marked as an ignorable destination (`{\*\...}`) that is not read
 *    here. A table's cells come out as one paragraph each.
 *  - Scrivener's own marks, which it writes as literal text inside the RTF: inline annotations
 *    (`{\Scrv_annot ... \text=...\end_Scrv_annot}`) and inline footnotes (`{\Scrv_fn=...}`) are
 *    taken out of the text and handed back in `annotations` and `footnotes`; "preserve
 *    formatting" markers and linked-image markers are removed; the style markers Scrivener 3
 *    writes (`<$Scr_Ps::N>`, `<$Scr_H::N>`, `<$ScrKeepWithNext>`) are removed, and a paragraph
 *    style named "Heading n", "Title" or "Block Quote" becomes a heading or a quote.
 *  - Headings: Scrivener 3 marks them with a paragraph style (resolved by the caller through
 *    `paragraphStyles`) or `<$Scr_H::N>`; other writers use `\outlinelevelN`. The editor has two
 *    heading levels, so levels 1 and 2 become the larger and 3 and below the smaller.
 *
 * The syntax of the Scrivener marks was read from open-source readers of the format (see
 * `__fixtures__/scrivener/README.md`); nothing here runs a document's content.
 */

/** The longest input read; the rest is left unread and the result says so. */
export const MAX_RTF_INPUT = 12_000_000;
/** The most text one document may make. */
export const MAX_RTF_CHARS = 2_000_000;
/** Groups nested deeper than this are skipped, whatever they hold. */
export const MAX_RTF_DEPTH = 64;

export interface RtfOptions {
  /**
   * The names of the paragraph styles of a Scrivener 3 document, by the index its
   * `<$Scr_Ps::N>` markers use (its content.styles file, looked up in styles.xml).
   */
  paragraphStyles?: readonly string[];
}

export interface RtfResult {
  /** The text as an editor document; null when there was none. */
  doc: RichTextDoc | null;
  /** The same text, one paragraph per line. */
  text: string;
  /** Inline annotations (Scrivener's margin notes typed into the text), taken out of the text. */
  annotations: string[];
  /** Inline footnotes, taken out of the text. */
  footnotes: string[];
  /** Plain-language notes about what could not be read. */
  warnings: string[];
}

interface Fmt {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  href?: string | undefined;
}

type Dest = 'listtext' | 'fldinst' | 'footnote' | null;

interface Frame {
  fmt: Fmt;
  skip: boolean;
  /** How many characters follow a \uN as its fallback. */
  uc: number;
  dest: Dest;
  field: { inst: string } | null;
}

interface ParaMeta {
  list?: 'bullet' | 'ordered' | undefined;
  outline?: number | undefined;
}

type Seg =
  { kind: 'text'; text: string; fmt: Fmt } | { kind: 'br' } | { kind: 'par'; meta: ParaMeta };

/** Groups that are never text: dropped with everything inside. */
const SKIPPED = new Set([
  'fonttbl',
  'colortbl',
  'expandedcolortbl',
  'stylesheet',
  'info',
  'pict',
  'shppict',
  'nonshppict',
  'header',
  'headerl',
  'headerr',
  'headerf',
  'footer',
  'footerl',
  'footerr',
  'footerf',
  'listtable',
  'listoverridetable',
  'rsidtbl',
  'generator',
  'filetbl',
  'revtbl',
  'object',
  'objdata',
  'themedata',
  'colorschememapping',
  'datastore',
  'latentstyles',
  'xmlnstbl',
  'userprops',
  'pnseclvl',
  'private',
  'comment',
  'tc',
  'txe',
  'xe',
  'bkmkstart',
  'bkmkend',
  'fldtype',
  'wgrffmtfilter',
  'fchars',
  'lchars',
]);

/** Destinations that are read, but into somewhere other than the text. */
const CAPTURED: Record<string, Dest> = {
  listtext: 'listtext',
  pntext: 'listtext',
  fldinst: 'fldinst',
};

const SYMBOLS: Record<string, string> = {
  emdash: '—',
  endash: '–',
  emspace: ' ',
  enspace: ' ',
  qmspace: ' ',
  bullet: '•',
  lquote: '‘',
  rquote: '’',
  ldblquote: '“',
  rdblquote: '”',
  tab: ' ',
};

/** cp1252's 0x80-0x9F, which is where it differs from Latin-1. */
const CP1252 = [
  0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039,
  0x0152, 0x8d, 0x017d, 0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc,
  0x2122, 0x0161, 0x203a, 0x0153, 0x9d, 0x017e, 0x0178,
];

/** The TextDecoder labels of the code pages RTF files name. */
const CODE_PAGES: Record<number, string> = {
  874: 'windows-874',
  932: 'shift_jis',
  936: 'gbk',
  949: 'euc-kr',
  950: 'big5',
  1250: 'windows-1250',
  1251: 'windows-1251',
  1252: 'windows-1252',
  1253: 'windows-1253',
  1254: 'windows-1254',
  1255: 'windows-1255',
  1256: 'windows-1256',
  1257: 'windows-1257',
  1258: 'windows-1258',
  10000: 'macintosh',
  65001: 'utf-8',
};

function decodeBytes(bytes: readonly number[], codePage: number): string {
  if (codePage === 1252 || !CODE_PAGES[codePage]) return decodeCp1252(bytes);
  try {
    return new TextDecoder(CODE_PAGES[codePage]).decode(Uint8Array.from(bytes));
  } catch {
    return decodeCp1252(bytes);
  }
}

function decodeCp1252(bytes: readonly number[]): string {
  let out = '';
  for (const byte of bytes) {
    out += String.fromCharCode(byte >= 0x80 && byte <= 0x9f ? CP1252[byte - 0x80]! : byte);
  }
  return out;
}

/** The platform's TextDecoder (Node and every browser have one); the lib setting here has none. */
declare const TextDecoder: new (label?: string) => { decode(input: Uint8Array): string };

const MAX_NOTE_CHARS = 20_000;

/** The address of a `HYPERLINK "..."` field instruction, when it is one the editor may link to. */
function hrefOf(instruction: string): string | undefined {
  const match = /HYPERLINK\s+"([^"]+)"/i.exec(instruction);
  const href = match?.[1]?.trim();
  return href && /^(https?:|mailto:)/i.test(href) ? href : undefined;
}

function classifyList(marker: string): 'bullet' | 'ordered' | undefined {
  const text = marker.trim();
  if (!text) return undefined;
  if (/^\(?(\d+|[ivxlcdm]+|[a-z])[.)]$/i.test(text)) return 'ordered';
  return 'bullet';
}

const sameFmt = (a: Fmt, b: Fmt) =>
  a.bold === b.bold &&
  a.italic === b.italic &&
  a.underline === b.underline &&
  a.strike === b.strike &&
  a.href === b.href;

/** What the reader makes of the RTF itself, before Scrivener's marks are looked at. */
function scan(
  rtf: string,
  warnings: string[],
): { segs: Seg[]; footnotes: string[]; finalMeta: ParaMeta } {
  const segs: Seg[] = [];
  const footnotes: string[] = [];
  const stack: Frame[] = [
    {
      fmt: { bold: false, italic: false, underline: false, strike: false },
      skip: false,
      uc: 1,
      dest: null,
      field: null,
    },
  ];
  let overflow = 0;
  let codePage = 1252;
  let meta: ParaMeta = {};
  let listText = '';
  let noteText = '';
  let bytes: number[] = [];
  let skipChars = 0;
  let starPending = false;
  let groupStart = false;
  let emitted = 0;
  let truncated = false;
  let sawDepthLimit = false;

  const top = () => stack[stack.length - 1]!;
  const live = () => overflow === 0 && !top().skip;

  const push = (seg: Seg) => {
    if (seg.kind === 'text') {
      const last = segs[segs.length - 1];
      if (last && last.kind === 'text' && sameFmt(last.fmt, seg.fmt)) last.text += seg.text;
      else segs.push(seg);
    } else segs.push(seg);
  };

  const emit = (text: string) => {
    if (!text || overflow > 0) return;
    const frame = top();
    if (frame.skip) return;
    if (frame.dest === 'listtext') {
      listText += text;
    } else if (frame.dest === 'fldinst') {
      if (frame.field && frame.field.inst.length < 2000) frame.field.inst += text;
    } else if (frame.dest === 'footnote') {
      if (noteText.length < MAX_NOTE_CHARS) noteText += text;
    } else {
      if (emitted + text.length > MAX_RTF_CHARS) {
        text = text.slice(0, Math.max(0, MAX_RTF_CHARS - emitted));
        truncated = true;
      }
      emitted += text.length;
      if (text) push({ kind: 'text', text, fmt: { ...frame.fmt } });
    }
  };

  const flushBytes = () => {
    if (bytes.length === 0) return;
    const text = decodeBytes(bytes, codePage);
    bytes = [];
    emit(text);
  };

  const endParagraph = () => {
    if (!live()) return;
    const frame = top();
    if (frame.dest === 'footnote') {
      noteText += ' ';
      return;
    }
    if (frame.dest) return;
    push({ kind: 'par', meta });
    meta = { outline: meta.outline };
  };

  const popGroup = () => {
    if (overflow > 0) {
      overflow--;
      return;
    }
    if (stack.length === 1) return;
    const frame = stack.pop()!;
    if (frame.skip) return;
    if (frame.dest === 'listtext') {
      meta = { ...meta, list: classifyList(listText) ?? meta.list };
      listText = '';
    } else if (frame.dest === 'footnote') {
      const note = noteText.replace(/\s+/g, ' ').trim();
      if (note) footnotes.push(note);
      noteText = '';
    }
  };

  const n = rtf.length;
  let i = 0;
  while (i < n && !truncated) {
    const c = rtf.charCodeAt(i);

    if (skipChars > 0 && c !== 0x5c && c !== 0x7b && c !== 0x7d) {
      // The fallback for a \uN: raw line breaks in the file are not characters.
      if (c !== 0x0a && c !== 0x0d) skipChars--;
      i++;
      continue;
    }

    if (c === 0x7b) {
      // {
      flushBytes();
      skipChars = 0;
      if (overflow > 0 || stack.length >= MAX_RTF_DEPTH) {
        overflow++;
        sawDepthLimit = true;
      } else {
        const parent = top();
        stack.push({ ...parent, fmt: { ...parent.fmt } });
        groupStart = true;
      }
      starPending = false;
      i++;
      continue;
    }
    if (c === 0x7d) {
      // }
      flushBytes();
      skipChars = 0;
      popGroup();
      groupStart = false;
      starPending = false;
      i++;
      continue;
    }
    if (c === 0x0a || c === 0x0d) {
      i++;
      continue;
    }
    if (c !== 0x5c) {
      // A run of plain text.
      let j = i + 1;
      while (j < n) {
        const d = rtf.charCodeAt(j);
        if (d === 0x5c || d === 0x7b || d === 0x7d || d === 0x0a || d === 0x0d) break;
        j++;
      }
      flushBytes();
      emit(rtf.slice(i, j));
      groupStart = false;
      i = j;
      continue;
    }

    // A backslash: a control word or symbol.
    const next = rtf[i + 1];
    if (next === undefined) break;
    if (next === "'") {
      const hex = rtf.slice(i + 2, i + 4);
      i += 4;
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        if (skipChars > 0) skipChars--;
        else if (live()) bytes.push(parseInt(hex, 16));
      }
      groupStart = false;
      continue;
    }
    skipChars = 0;
    if (/[a-zA-Z]/.test(next)) {
      let j = i + 1;
      while (j < n && /[a-zA-Z]/.test(rtf[j]!)) j++;
      const word = rtf.slice(i + 1, j);
      let param: number | null = null;
      const numberStart = j;
      if (rtf[j] === '-') j++;
      const digitsStart = j;
      while (j < n && j - digitsStart < 10 && rtf.charCodeAt(j) >= 48 && rtf.charCodeAt(j) <= 57) {
        j++;
      }
      if (j > digitsStart) param = parseInt(rtf.slice(numberStart, j), 10);
      else j = numberStart;
      if (rtf[j] === ' ') j++;
      i = j;
      flushBytes();
      handleWord(word, param);
      groupStart = false;
      starPending = false;
      continue;
    }

    // A control symbol.
    i += 2;
    flushBytes();
    switch (next) {
      case '*':
        starPending = true;
        continue; // groupStart stays, so the next word names the destination.
      case '\\':
      case '{':
      case '}':
        emit(next);
        break;
      case '~':
        emit(' ');
        break;
      case '_':
        emit('-');
        break;
      case '\n':
      case '\r':
        // A backslash at the end of a line is a paragraph break (what Mac writers use).
        if (next === '\r' && rtf[i] === '\n') i++;
        endParagraph();
        break;
      default:
        break;
    }
    groupStart = false;
    starPending = false;
  }
  flushBytes();
  if (truncated) warnings.push('A very long document was cut short.');
  if (sawDepthLimit) warnings.push('Some deeply nested formatting was left out.');
  return { segs, footnotes, finalMeta: meta };

  function handleWord(word: string, param: number | null) {
    const frame = top();

    // The first word of a group may name what the group is.
    if (groupStart) {
      const captured = CAPTURED[word];
      if (captured) {
        frame.dest = captured;
        return;
      }
      if (word === 'footnote') {
        frame.dest = 'footnote';
        noteText = '';
        return;
      }
      if (SKIPPED.has(word) || starPending) {
        frame.skip = true;
        return;
      }
    }
    if (!live()) return;

    switch (word) {
      case 'par':
      case 'sect':
      case 'page':
      case 'cell':
      case 'nestcell':
      case 'row':
      case 'nestrow':
        endParagraph();
        return;
      case 'line':
        if (!frame.dest) push({ kind: 'br' });
        return;
      case 'pard':
        meta = {};
        return;
      case 'plain':
        frame.fmt = { ...frame.fmt, bold: false, italic: false, underline: false, strike: false };
        return;
      case 'b':
        frame.fmt.bold = param !== 0;
        return;
      case 'i':
        frame.fmt.italic = param !== 0;
        return;
      case 'strike':
      case 'striked':
        frame.fmt.strike = param !== 0;
        return;
      case 'ul':
      case 'ulw':
      case 'uld':
      case 'uldb':
      case 'ulth':
      case 'ulwave':
      case 'uldash':
      case 'uldashd':
      case 'uldashdd':
      case 'ulhwave':
      case 'ulldash':
      case 'ulthd':
        frame.fmt.underline = param !== 0;
        return;
      case 'ulnone':
        frame.fmt.underline = false;
        return;
      case 'outlinelevel':
        if (param !== null && param >= 0 && param < 9) meta = { ...meta, outline: param + 1 };
        return;
      case 'ansicpg':
        if (param) codePage = param;
        return;
      case 'mac':
        codePage = 10000;
        return;
      case 'uc':
        if (param !== null && param >= 0 && param <= 8) frame.uc = param;
        return;
      case 'u': {
        if (param === null) return;
        const unit = param < 0 ? param + 65536 : param;
        emit(String.fromCharCode(unit & 0xffff));
        skipChars = frame.uc;
        return;
      }
      case 'field':
        frame.field = { inst: '' };
        return;
      case 'fldrslt':
        frame.fmt = { ...frame.fmt, href: hrefOf(frame.field?.inst ?? '') };
        return;
      case 'bin': {
        // Raw binary data follows; it is never text.
        if (param !== null && param > 0) i = Math.min(n, i + param);
        return;
      }
      default:
        if (SYMBOLS[word] !== undefined && !frame.dest) emit(SYMBOLS[word]);
    }
  }
}

/** The scrivener markers, as ranges to cut from the text and facts to remember. */
interface Cut {
  start: number;
  end: number;
}

/** Cuts the ranges (sorted, not overlapping) out of the segments. */
function cutRanges(segs: Seg[], cuts: readonly Cut[]): Seg[] {
  if (cuts.length === 0) return segs;
  const out: Seg[] = [];
  let offset = 0;
  let ci = 0;
  for (const seg of segs) {
    const length = seg.kind === 'text' ? seg.text.length : 1;
    const start = offset;
    const end = offset + length;
    offset = end;
    while (ci < cuts.length && cuts[ci]!.end <= start) ci++;
    if (seg.kind !== 'text') {
      const hit = ci < cuts.length && cuts[ci]!.start <= start && cuts[ci]!.end > start;
      if (!hit) out.push(seg);
      continue;
    }
    let text = '';
    let at = start;
    for (let k = ci; k < cuts.length && cuts[k]!.start < end; k++) {
      const cut = cuts[k]!;
      if (cut.start > at) text += seg.text.slice(at - start, cut.start - start);
      at = Math.max(at, Math.min(cut.end, end));
    }
    if (at < end) text += seg.text.slice(at - start);
    if (text) out.push({ kind: 'text', text, fmt: seg.fmt });
  }
  return out;
}

/** The segments as one string (a paragraph break is "\n", a line break "\u000b"). */
function joined(segs: readonly Seg[]): string {
  let text = '';
  for (const seg of segs) {
    text += seg.kind === 'text' ? seg.text : seg.kind === 'par' ? '\n' : '\u000b';
  }
  return text;
}

/** Takes Scrivener's inline notes out of the text. */
function takeNotes(segs: Seg[]): { segs: Seg[]; annotations: string[]; footnotes: string[] } {
  const text = joined(segs);
  const cuts: Cut[] = [];
  const annotations: string[] = [];
  const footnotes: string[] = [];

  const take = (open: string, textMarker: string, close: string, into: string[]) => {
    let from = 0;
    for (;;) {
      const start = text.indexOf(open, from);
      if (start < 0) return;
      const at = textMarker ? text.slice(start, start + 600).indexOf(textMarker) : 0;
      const bodyStart = textMarker
        ? at < 0
          ? -1
          : start + at + textMarker.length
        : start + open.length;
      const end = bodyStart < 0 ? -1 : text.indexOf(close, bodyStart);
      // No closing mark anywhere after this one means none after the next one either.
      if (bodyStart >= 0 && end < 0) return;
      if (bodyStart < 0) {
        from = start + open.length; // Not a whole note: it stays as it was written.
        continue;
      }
      const content = text
        .slice(bodyStart, end)
        // eslint-disable-next-line no-control-regex
        .replace(/[\n\u000b]+/g, ' ')
        .trim();
      if (content) into.push(content.slice(0, MAX_NOTE_CHARS));
      cuts.push({ start, end: end + close.length });
      from = end + close.length;
    }
  };
  take('{\\Scrv_annot', '\\text=', '\\end_Scrv_annot}', annotations);
  take('{\\Scrv_fn=', '', '\\end_Scrv_fn}', footnotes);

  // "Preserve formatting" passages keep their text; only the markers go.
  for (const marker of ['{\\Scrv_ps=', '\\end_Scrv_ps}']) {
    for (let at = text.indexOf(marker); at >= 0; at = text.indexOf(marker, at + marker.length)) {
      cuts.push({ start: at, end: at + marker.length });
    }
  }
  // A picture the text links to is not text.
  for (
    let at = text.indexOf('{$SCRImageLink');
    at >= 0;
    at = text.indexOf('{$SCRImageLink', at + 1)
  ) {
    const close = text.slice(at, at + 600).indexOf('}');
    if (close > 0) cuts.push({ start: at, end: at + close + 1 });
  }
  cuts.sort((a, b) => a.start - b.start);
  // Overlaps (a marker inside a note) are folded together.
  const merged: Cut[] = [];
  for (const cut of cuts) {
    const last = merged[merged.length - 1];
    if (last && cut.start <= last.end) last.end = Math.max(last.end, cut.end);
    else merged.push({ ...cut });
  }
  return { segs: cutRanges(segs, merged), annotations, footnotes };
}

const MAX_STYLE_SPAN = 200;
const MAX_STYLE_SPANS = 50_000;
const STYLE_MARKER = /<(!?)\$(Scr[A-Za-z_]*)(?:::(\d+))?>/g;

interface StyleSpan {
  kind: 'style' | 'heading';
  /** The paragraph style's index, or the heading's level. */
  value: number;
  first: number;
  last: number;
}

/** Scrivener 3's style markers: removed from the text, and the paragraph styles they name kept. */
function takeStyles(segs: Seg[]): { segs: Seg[]; spans: StyleSpan[] } {
  const text = joined(segs);
  const cuts: Cut[] = [];
  const spans: StyleSpan[] = [];
  const open = new Map<string, { paragraph: number }>();
  let paragraph = 0;
  let scanned = 0;
  let paragraphStart = 0;
  for (const match of text.matchAll(STYLE_MARKER)) {
    for (let k = scanned; k < match.index; k++) {
      if (text.charCodeAt(k) === 10) {
        paragraph++;
        paragraphStart = k + 1;
      }
    }
    scanned = match.index;
    cuts.push({ start: match.index, end: match.index + match[0].length });
    const closing = match[1] === '!';
    const name = match[2]!;
    const value = match[3] === undefined ? NaN : Number(match[3]);
    if (name !== 'Scr_Ps' && name !== 'Scr_H') continue;
    const key = `${name}:${value}`;
    if (!closing) {
      open.set(key, { paragraph });
      continue;
    }
    const opened = open.get(key);
    if (!opened) continue;
    open.delete(key);
    // A close marker right at the start of the next paragraph belongs to the one before.
    const before = text.slice(paragraphStart, match.index).replace(STYLE_MARKER, '').trim();
    const last = before === '' && paragraph > opened.paragraph ? paragraph - 1 : paragraph;
    // A style covers a paragraph or a few; a span far longer than that is not one.
    if (last - opened.paragraph > MAX_STYLE_SPAN || spans.length >= MAX_STYLE_SPANS) continue;
    spans.push({
      kind: name === 'Scr_Ps' ? 'style' : 'heading',
      value,
      first: opened.paragraph,
      last,
    });
  }
  return { segs: cutRanges(segs, cuts), spans };
}

interface Paragraph {
  content: unknown[];
  plain: string;
  meta: ParaMeta;
  style: 'paragraph' | { heading: 2 | 3 } | 'quote';
}

const marksOf = (fmt: Fmt, heading: boolean) => {
  const marks: { type: string; attrs?: { href: string } }[] = [];
  if (fmt.bold && !heading) marks.push({ type: 'bold' });
  if (fmt.italic) marks.push({ type: 'italic' });
  if (fmt.underline) marks.push({ type: 'underline' });
  if (fmt.strike) marks.push({ type: 'strike' });
  if (fmt.href) marks.push({ type: 'link', attrs: { href: fmt.href } });
  return marks;
};

const headingLevel = (level: number): 2 | 3 => (level <= 2 ? 2 : 3);

/** The kind of paragraph a Scrivener paragraph style name stands for. */
function styleKind(name: string | undefined): Paragraph['style'] {
  if (!name) return 'paragraph';
  const heading = /^heading\s*(\d)/i.exec(name.trim());
  if (heading) return { heading: headingLevel(Number(heading[1])) };
  if (/^title$/i.test(name.trim())) return { heading: 2 };
  if (/^(block\s*)?quote$/i.test(name.trim())) return 'quote';
  return 'paragraph';
}

/** Collects the paragraphs, with their inline content, from the segments. */
function paragraphsOf(
  segs: readonly Seg[],
  finalMeta: ParaMeta,
): { raw: Seg[][]; metas: ParaMeta[] } {
  const raw: Seg[][] = [[]];
  const metas: ParaMeta[] = [];
  for (const seg of segs) {
    if (seg.kind === 'par') {
      metas.push(seg.meta);
      raw.push([]);
    } else raw[raw.length - 1]!.push(seg);
  }
  metas.push(finalMeta);
  return { raw, metas };
}

function inlineContent(
  segs: readonly Seg[],
  heading: boolean,
): { content: unknown[]; plain: string } {
  const content: unknown[] = [];
  let plain = '';
  // Spaces at either end of the paragraph are not part of the text.
  let first = true;
  const pending: Seg[] = [...segs];
  while (pending.length && pending[pending.length - 1]!.kind === 'br') pending.pop();
  for (let k = 0; k < pending.length; k++) {
    const seg = pending[k]!;
    if (seg.kind === 'br') {
      if (first) continue;
      content.push({ type: 'hardBreak' });
      plain += ' ';
      continue;
    }
    if (seg.kind !== 'text') continue;
    // eslint-disable-next-line no-control-regex
    let text = seg.text.replace(/[\t\u000b]/g, ' ');
    if (first) text = text.replace(/^\s+/, '');
    if (!text) continue;
    first = false;
    const marks = marksOf(seg.fmt, heading);
    content.push(marks.length ? { type: 'text', text, marks } : { type: 'text', text });
    plain += text;
  }
  // Trim the end: the last text node's trailing spaces.
  for (let k = content.length - 1; k >= 0; k--) {
    const node = content[k] as { type: string; text?: string };
    if (node.type !== 'text') break;
    const trimmed = node.text!.replace(/\s+$/, '');
    if (trimmed) {
      node.text = trimmed;
      break;
    }
    content.pop();
  }
  return { content, plain: plain.replace(/\s+$/, '') };
}

/** One RTF document, as an editor document. Never throws: broken input gives what could be read. */
export function rtfToDoc(input: string, options: RtfOptions = {}): RtfResult {
  const warnings: string[] = [];
  let source = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  if (source.length > MAX_RTF_INPUT) {
    source = source.slice(0, MAX_RTF_INPUT);
    warnings.push('A very long document was cut short.');
  }

  let segs: Seg[];
  let footnotes: string[] = [];
  let finalMeta: ParaMeta = {};
  if (/^\s*\{\\rtf/.test(source.slice(0, 64))) {
    const scanned = scan(source, warnings);
    segs = scanned.segs;
    footnotes = scanned.footnotes;
    finalMeta = scanned.finalMeta;
  } else {
    // Not RTF: it is plain text, one paragraph per line.
    segs = [];
    for (const line of source.slice(0, MAX_RTF_CHARS).split(/\r\n|\r|\n/)) {
      if (segs.length) segs.push({ kind: 'par', meta: {} });
      if (line) {
        segs.push({
          kind: 'text',
          text: line,
          fmt: { bold: false, italic: false, underline: false, strike: false },
        });
      }
    }
  }

  const notes = takeNotes(segs);
  footnotes = [...notes.footnotes, ...footnotes];
  const styled = takeStyles(notes.segs);
  segs = styled.segs;

  const { raw, metas } = paragraphsOf(segs, finalMeta);
  const kinds: Paragraph['style'][] = raw.map((_, index) => {
    const outline = metas[index]?.outline;
    let kind: Paragraph['style'] = outline ? { heading: headingLevel(outline) } : 'paragraph';
    for (const span of styled.spans) {
      if (index < span.first || index > span.last) continue;
      if (span.kind === 'heading') kind = { heading: headingLevel(span.value) };
      else {
        const named = styleKind(options.paragraphStyles?.[span.value]);
        if (named !== 'paragraph') kind = named;
      }
    }
    return kind;
  });

  const paragraphs: Paragraph[] = [];
  raw.forEach((parts, index) => {
    const style = kinds[index]!;
    const heading = typeof style === 'object';
    const { content, plain } = inlineContent(parts, heading);
    if (!plain) return;
    paragraphs.push({
      content,
      plain,
      meta: metas[index] ?? {},
      // A long "heading" is really a paragraph that was set in a big font.
      style: heading && plain.length > 300 ? 'paragraph' : style,
    });
  });

  const blocks: unknown[] = [];
  let list: { type: 'bulletList' | 'orderedList'; content: unknown[] } | null = null;
  for (const paragraph of paragraphs) {
    const listKind = paragraph.meta.list;
    if (listKind && paragraph.style === 'paragraph') {
      const type = listKind === 'bullet' ? 'bulletList' : 'orderedList';
      if (!list || list.type !== type) {
        list = { type, content: [] };
        blocks.push(list);
      }
      list.content.push({
        type: 'listItem',
        content: [{ type: 'paragraph', content: paragraph.content }],
      });
      continue;
    }
    list = null;
    if (paragraph.style === 'quote') {
      blocks.push({
        type: 'blockquote',
        content: [{ type: 'paragraph', content: paragraph.content }],
      });
    } else if (typeof paragraph.style === 'object') {
      blocks.push({
        type: 'heading',
        attrs: { level: paragraph.style.heading },
        content: paragraph.content,
      });
    } else {
      blocks.push({ type: 'paragraph', content: paragraph.content });
    }
  }

  return {
    doc: blocks.length ? ({ type: 'doc', content: blocks } as RichTextDoc) : null,
    text: paragraphs.map((paragraph) => paragraph.plain).join('\n'),
    annotations: notes.annotations,
    footnotes,
    warnings,
  };
}
