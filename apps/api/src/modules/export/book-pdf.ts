import { readFile } from 'node:fs/promises';
import PDFDocument from 'pdfkit';
import {
  DEFAULT_CALENDAR,
  describeFieldValue,
  formatDate,
  legalNotices,
  licencesWithPacks,
  anyStatBlockParts,
  readAnyStatBlock,
  richTextToBlocks,
  safeName,
  toWinAnsi,
  type BookSettings,
  type ManuscriptBlock,
  type TextRun as Run,
  type WorldExport,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { badRequest } from '../../errors';
import sharp from '../../lib/sharp';
import { fullPath } from '../gallery/files';
import { collect, fontFor } from './pdf';
import { worldLicenceFacts } from '../system-pack/service';
import { exportWorld } from './service';

/*
 * "Publish as a book": the chosen entries as a printable book. It reuses the story bible's
 * tooling (pdfkit with the standard fonts, so text is run through `toWinAnsi`) and adds a small
 * layout of its own, because a rulebook flows text in columns and boxes details like a stat block.
 *
 * The audience is settled before anything is drawn: the entries come from `exportWorld`, which
 * for players is the same redaction as every other export (secret blocks gone, conditional blocks
 * judged by the variables, GM-only fields and hidden entries absent). Nothing is drawn from
 * anything but that copy, so a hidden entry that was asked for is simply not in the book.
 *
 * Layout: every block is drawn by a function `(doc, x, y, width) => height`. To know whether a
 * block fits, it is first drawn on a tall scratch page (nothing there is kept), then drawn for
 * real in the next free place of the current column.
 */

const PAPER = { a4: [595.28, 841.89], letter: [612, 792] } as const;

interface Look {
  columns: number;
  gap: number;
  margin: { top: number; bottom: number; left: number; right: number };
  body: number;
  lineGap: number;
  paragraphGap: number;
  headFont: 'Times-Bold' | 'Helvetica-Bold';
  chapterSize: number;
  entrySize: number;
  ink: string;
  accent: string;
  muted: string;
  /** The fill behind the details of an entry; none for the plain style. */
  tint: string | null;
  rule: string;
}

const LOOKS: Record<BookSettings['style'], Look> = {
  rulebook: {
    columns: 2,
    gap: 20,
    margin: { top: 62, bottom: 62, left: 48, right: 48 },
    body: 9.5,
    lineGap: 1.4,
    paragraphGap: 4.5,
    headFont: 'Times-Bold',
    chapterSize: 28,
    entrySize: 15,
    ink: '#1f1a14',
    accent: '#7a200d',
    muted: '#6b5f50',
    tint: '#f6ecd9',
    rule: '#c9b99a',
  },
  plain: {
    columns: 1,
    gap: 0,
    margin: { top: 72, bottom: 72, left: 72, right: 72 },
    body: 11,
    lineGap: 2.2,
    paragraphGap: 6,
    headFont: 'Helvetica-Bold',
    chapterSize: 24,
    entrySize: 15,
    ink: '#111827',
    accent: '#111827',
    muted: '#6b7280',
    tint: null,
    rule: '#d1d5db',
  },
};

type Doc = InstanceType<typeof PDFDocument>;
/** Draws at (x, y) in a column this wide and says how tall it was. */
type Draw = (doc: Doc, x: number, y: number, width: number) => number;

const win = (text: string) => toWinAnsi(text);

// ---- Text ---------------------------------------------------------------------------------

/** One paragraph of styled runs; returns the height it took. */
function drawRuns(
  doc: Doc,
  runs: Run[],
  x: number,
  y: number,
  width: number,
  size: number,
  lineGap: number,
  color: string,
  family: 'Times' | 'Helvetica' = 'Times',
): number {
  const pieces = runs.filter((run) => run.lineBreak || run.text !== '');
  if (pieces.length === 0) return 0;
  doc.fontSize(size).fillColor(color);
  pieces.forEach((run, index) => {
    doc.font(fontFor(run, family));
    const text = run.lineBreak ? '\n' : win(run.text);
    const options = {
      width,
      lineGap,
      continued: index < pieces.length - 1,
      underline: run.underline,
      strike: run.strike,
      link: run.link,
    };
    if (index === 0) doc.text(text, x, y, options);
    else doc.text(text, options);
  });
  return doc.y - y;
}

const plainOf = (runs: Run[]) => runs.map((run) => (run.lineBreak ? '\n' : run.text)).join('');

/** Splits a paragraph into pieces of about the same length, at spaces, keeping each run's style. */
function splitRuns(runs: Run[], parts: number): Run[][] {
  const total = plainOf(runs).length;
  const target = Math.ceil(total / parts);
  const out: Run[][] = [[]];
  let used = 0;
  for (const run of runs) {
    let rest = run.text;
    while (rest.length > 0) {
      const room = target - used;
      if (rest.length <= room || out.length >= parts) {
        out.at(-1)!.push({ ...run, text: rest });
        used += rest.length;
        break;
      }
      const cut = rest.lastIndexOf(' ', Math.max(1, room));
      const at = cut > 0 ? cut + 1 : Math.max(1, room);
      out.at(-1)!.push({ ...run, text: rest.slice(0, at) });
      rest = rest.slice(at);
      out.push([]);
      used = 0;
    }
    if (run.lineBreak) out.at(-1)!.push(run);
  }
  return out.filter((piece) => piece.length > 0);
}

// ---- Blocks -------------------------------------------------------------------------------

/** The drawing function for each block of an article, and how big a part of a column to keep whole. */
function blockDraws(blocks: ManuscriptBlock[], look: Look): Draw[] {
  const family = look.headFont === 'Times-Bold' ? 'Times' : 'Helvetica';
  const draws: Draw[] = [];
  for (const block of blocks) {
    switch (block.kind) {
      case 'paragraph':
        draws.push((doc, x, y, w) => {
          const h = drawRuns(doc, block.runs, x, y, w, look.body, look.lineGap, look.ink);
          return h + look.paragraphGap;
        });
        break;
      case 'heading':
        draws.push((doc, x, y, w) => {
          const size = block.level === 3 ? look.body + 1 : look.body + 3;
          const runs = block.runs.map((run) => ({ ...run, bold: true }));
          const h = drawRuns(doc, runs, x, y, w, size, 1, look.accent, family);
          return h + 3 + (block.level === 3 ? 0 : 1);
        });
        break;
      case 'quote':
        draws.push((doc, x, y, w) => {
          const h = drawRuns(
            doc,
            block.runs,
            x + 12,
            y,
            w - 12,
            look.body,
            look.lineGap,
            look.muted,
          );
          doc
            .moveTo(x + 4, y + 1)
            .lineTo(x + 4, y + h - 1)
            .lineWidth(1.2)
            .strokeColor(look.rule)
            .stroke();
          return h + look.paragraphGap;
        });
        break;
      case 'list':
        draws.push((doc, x, y, w) => {
          const indent = 10 + block.depth * 10;
          drawRuns(
            doc,
            [{ text: block.ordered ? '-' : '•' }],
            x + indent - 8,
            y,
            10,
            look.body,
            look.lineGap,
            look.ink,
          );
          const h = drawRuns(
            doc,
            block.runs,
            x + indent + 4,
            y,
            w - indent - 4,
            look.body,
            look.lineGap,
            look.ink,
          );
          return h + 1.5;
        });
        break;
      case 'code':
        draws.push((doc, x, y, w) => {
          doc
            .font('Courier')
            .fontSize(look.body - 1.5)
            .fillColor(look.ink);
          doc.text(win(block.text), x, y, { width: w });
          return doc.y - y + look.paragraphGap;
        });
        break;
      case 'rule':
        draws.push((doc, x, y, w) => {
          doc
            .moveTo(x, y + 3)
            .lineTo(x + w, y + 3)
            .lineWidth(0.5)
            .strokeColor(look.rule)
            .stroke();
          return 8;
        });
        break;
    }
  }
  return draws;
}

/** The label-and-value rows of an entry, boxed like a stat block (tinted with rules) or plainly ruled. */
function detailsDraw(rows: { label: string; value: string }[], look: Look): Draw {
  return (doc, x, y, w) => {
    const pad = 6;
    const labelWidth = Math.min(86, w * 0.32);
    const valueWidth = w - pad * 2 - labelWidth;
    const heights = rows.map((row) => {
      doc.font('Times-Roman').fontSize(look.body);
      const value = doc.heightOfString(win(row.value), { width: valueWidth, lineGap: 1 });
      doc.font('Helvetica-Bold').fontSize(look.body - 1);
      const label = doc.heightOfString(win(row.label), { width: labelWidth - 4, lineGap: 1 });
      return Math.max(value, label) + 4;
    });
    const total = heights.reduce((sum, h) => sum + h, 0) + 4;
    if (look.tint) doc.rect(x, y, w, total).fill(look.tint);
    // The thick rules above and below are what make it read as a stat block.
    doc.lineWidth(look.tint ? 1.6 : 0.8).strokeColor(look.accent);
    doc
      .moveTo(x, y)
      .lineTo(x + w, y)
      .stroke();
    doc
      .moveTo(x, y + total)
      .lineTo(x + w, y + total)
      .stroke();
    let at = y + 4;
    rows.forEach((row, index) => {
      if (index > 0) {
        doc.lineWidth(0.4).strokeColor(look.rule);
        doc
          .moveTo(x + pad, at - 1)
          .lineTo(x + w - pad, at - 1)
          .stroke();
      }
      doc
        .font('Helvetica-Bold')
        .fontSize(look.body - 1)
        .fillColor(look.accent);
      doc.text(win(row.label), x + pad, at + 1, { width: labelWidth - 4, lineGap: 1 });
      doc.font('Times-Roman').fontSize(look.body).fillColor(look.ink);
      doc.text(win(row.value), x + pad + labelWidth, at, { width: valueWidth, lineGap: 1 });
      at += heights[index]!;
    });
    return total + look.paragraphGap + 2;
  };
}

// ---- The flow of columns and pages -------------------------------------------------------

class Flow {
  col = 0;
  y: number;
  /** Where the first column starts on the page, lower on a chapter's first page. */
  top: number;
  readonly colWidth: number;

  constructor(
    readonly doc: Doc,
    private readonly scratch: Doc,
    readonly look: Look,
  ) {
    const usable = doc.page.width - look.margin.left - look.margin.right;
    this.colWidth = (usable - look.gap * (look.columns - 1)) / look.columns;
    this.top = look.margin.top;
    this.y = this.top;
  }

  private get limit() {
    return this.doc.page.height - this.look.margin.bottom;
  }

  get x() {
    return this.look.margin.left + this.col * (this.colWidth + this.look.gap);
  }

  get columnHeight() {
    return this.limit - this.look.margin.top;
  }

  /** The number of the page being written (1 is the title page). */
  get pageNumber() {
    return this.doc.bufferedPageRange().count;
  }

  newPage() {
    this.doc.addPage();
    this.col = 0;
    this.top = this.look.margin.top;
    this.y = this.top;
  }

  private nextColumn() {
    if (this.col + 1 < this.look.columns) {
      this.col += 1;
      this.y = this.top;
    } else {
      this.newPage();
    }
  }

  measure(draw: Draw, width = this.colWidth): number {
    this.scratch.x = 0;
    this.scratch.y = 0;
    return draw(this.scratch, 0, 0, width);
  }

  /** Moves on to the next column or page if less than `height` is left (and something is already here). */
  ensure(height: number) {
    const atTop = this.y <= this.top + 0.5;
    if (this.y + height > this.limit && !atTop) this.nextColumn();
  }

  /** Draws a block in the next free place, and returns its height. */
  place(draw: Draw): number {
    const height = this.measure(draw);
    this.ensure(height);
    draw(this.doc, this.x, this.y, this.colWidth);
    this.y += height;
    return height;
  }

  /** Draws the blocks of an article; a paragraph taller than a column is cut into pieces. */
  placeAll(blocks: ManuscriptBlock[]) {
    for (const block of blocks) {
      const draws = blockDraws([block], this.look);
      const height = this.measure(draws[0]!);
      if (block.kind === 'paragraph' && height > this.columnHeight * 0.85) {
        const parts = Math.ceil(height / (this.columnHeight * 0.6));
        for (const runs of splitRuns(block.runs, parts)) {
          this.place(blockDraws([{ kind: 'paragraph', runs }], this.look)[0]!);
        }
      } else {
        this.place(draws[0]!);
      }
    }
  }
}

// ---- The book ----------------------------------------------------------------------------

interface Chapter {
  title: string;
  entries: WorldExport['entities'];
}

interface Located {
  title: string;
  page: number;
  level: 0 | 1;
}

/** The cover picture as a JPEG the PDF can hold, or null when it cannot be read. */
async function loadCover(worldId: string, imageId: string | null, data: WorldExport) {
  if (!imageId) return null;
  // Only a picture this copy of the world holds: one players cannot see is not on a players' cover.
  if (!data.gallery.some((image) => image.id === imageId)) return null;
  try {
    const file = await readFile(fullPath(worldId, imageId));
    return await sharp(file)
      .rotate()
      .resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch {
    return null;
  }
}

/**
 * The chosen entries as a PDF book: a title page, contents, the entries in the given order
 * (grouped into a chapter per type, if asked), and a Legal page when licences were ticked or a
 * copyright line was written. Entries that are not in the chosen audience's copy are skipped and
 * counted.
 */
export async function buildBookPdf(
  db: DbOrTx,
  worldId: string,
  requested: BookSettings,
): Promise<{ filename: string; data: Buffer; skipped: number; entries: number }> {
  // A world with creatures from the SRD always carries the SRD 5.2.1 attribution on the Legal page,
  // and a Pathfinder 2e world the ORC Notice and its attribution.
  const settings: BookSettings = {
    ...requested,
    licences: licencesWithPacks(requested.licences, await worldLicenceFacts(db, worldId)),
  };
  const data = await exportWorld(db, worldId, settings.audience);
  const byId = new Map(data.entities.map((entry) => [entry.id, entry]));
  const chosen = [...new Set(settings.entryIds)].flatMap((id) => {
    const entry = byId.get(id);
    return entry ? [entry] : [];
  });
  const skipped = new Set(settings.entryIds).size - chosen.length;
  if (chosen.length === 0) {
    throw badRequest(
      settings.audience === 'player'
        ? 'None of the chosen entries can be shown to players.'
        : 'None of the chosen entries exist any more.',
    );
  }

  const look = LOOKS[settings.style];
  const typeById = new Map(data.entityTypes.map((type) => [type.id, type]));
  const calendar = data.calendar?.definition ?? DEFAULT_CALENDAR;
  const cover = await loadCover(worldId, settings.coverImageId, data);

  // Chapters: one per kind of entry, in order of first appearance; or one for everything.
  const chapters: Chapter[] = [];
  if (settings.groupByType) {
    for (const entry of chosen) {
      let chapter = chapters.find((c) => c.entries[0]?.typeId === entry.typeId);
      if (!chapter) {
        chapter = { title: typeById.get(entry.typeId)?.name ?? 'Entries', entries: [] };
        chapters.push(chapter);
      }
      chapter.entries.push(entry);
    }
  } else {
    chapters.push({ title: '', entries: chosen });
  }

  const size = PAPER[settings.paper];
  const doc = new PDFDocument({
    size: [size[0], size[1]],
    margins: look.margin,
    bufferPages: true,
    info: {
      Title: win(settings.title),
      ...(settings.author ? { Author: win(settings.author) } : {}),
    },
  });
  const done = collect(doc);
  // A very tall page to measure on: nothing there is ever kept.
  const scratch = new PDFDocument({
    size: [size[0], 200_000],
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
  });
  scratch.on('data', () => undefined);

  const flow = new Flow(doc, scratch, look);
  const pageWidth = doc.page.width;
  const contentWidth = pageWidth - look.margin.left - look.margin.right;

  // ---- Title page
  let titleY = doc.page.height * 0.3;
  if (cover) {
    const box = { w: contentWidth, h: doc.page.height * 0.42 };
    doc.image(cover, look.margin.left, look.margin.top, {
      fit: [box.w, box.h],
      align: 'center',
    });
    titleY = look.margin.top + box.h + 36;
  }
  doc.font(look.headFont).fontSize(32).fillColor(look.accent);
  doc.text(win(settings.title), look.margin.left, titleY, { width: contentWidth, align: 'center' });
  if (settings.subtitle) {
    doc.moveDown(0.5).font('Times-Italic').fontSize(16).fillColor(look.muted);
    doc.text(win(settings.subtitle), look.margin.left, doc.y, {
      width: contentWidth,
      align: 'center',
    });
  }
  if (settings.author) {
    doc.font('Times-Roman').fontSize(14).fillColor(look.ink);
    doc.text(win(settings.author), look.margin.left, doc.page.height - look.margin.bottom - 30, {
      width: contentWidth,
      align: 'center',
    });
  }

  // ---- Contents (filled in at the end, once the pages are known)
  const rowHeight = 14.5;
  const hasLegal = legalNotices(settings.licences).length > 0;
  const rows = chapters.filter((c) => c.title).length + chosen.length + (hasLegal ? 1 : 0);
  const tocRowsPerPage = Math.floor(
    (doc.page.height - look.margin.top - look.margin.bottom - 40) / rowHeight,
  );
  const tocPages = Math.max(1, Math.ceil(rows / tocRowsPerPage));
  const tocFirst = flow.pageNumber + 1;
  for (let i = 0; i < tocPages; i++) doc.addPage();

  // ---- The entries
  const located: Located[] = [];
  const pageChapter = new Map<number, string>();
  const chapterStarts = new Set<number>();
  for (const chapter of chapters) {
    flow.newPage();
    let bookmark = doc.outline;
    if (chapter.title) {
      chapterStarts.add(flow.pageNumber);
      located.push({ title: chapter.title, page: flow.pageNumber, level: 0 });
      bookmark = doc.outline.addItem(win(chapter.title));
      doc.font(look.headFont).fontSize(look.chapterSize).fillColor(look.accent);
      doc.text(win(chapter.title), look.margin.left, look.margin.top, { width: contentWidth });
      const ruleY = doc.y + 4;
      doc
        .moveTo(look.margin.left, ruleY)
        .lineTo(look.margin.left + contentWidth, ruleY)
        .lineWidth(2)
        .strokeColor(look.accent)
        .stroke();
      flow.top = ruleY + 16;
      flow.y = flow.top;
    }
    for (const entry of chapter.entries) {
      const type = typeById.get(entry.typeId);
      const title: Draw = (d, x, y, w) => {
        d.font(look.headFont).fontSize(look.entrySize).fillColor(look.accent);
        d.text(win(entry.name), x, y, { width: w });
        const ruleY = d.y + 1;
        d.moveTo(x, ruleY)
          .lineTo(x + w, ruleY)
          .lineWidth(0.8)
          .strokeColor(look.accent)
          .stroke();
        return ruleY - y + 6;
      };
      const intro: Draw = (d, x, y, w) => {
        let h = 0;
        if (entry.aliases.length > 0) {
          h += drawRuns(
            d,
            [{ text: `Also known as ${entry.aliases.join(', ')}`, italic: true }],
            x,
            y + h,
            w,
            look.body,
            look.lineGap,
            look.muted,
          );
          h += 2;
        }
        if (entry.summary) {
          h += drawRuns(
            d,
            [{ text: entry.summary, italic: true }],
            x,
            y + h,
            w,
            look.body + 0.5,
            look.lineGap,
            look.ink,
          );
          h += look.paragraphGap;
        }
        return h;
      };
      const details: { label: string; value: string }[] = [];
      const statBlockBoxes: Draw[] = [];
      if (type) {
        if (entry.startDay !== null) {
          details.push({ label: type.startLabel, value: formatDate(calendar, entry.startDay) });
        }
        if (entry.endDay !== null) {
          details.push({ label: type.endLabel, value: formatDate(calendar, entry.endDay) });
        }
        for (const field of type.fieldSchema) {
          if (field.type === 'statBlock') {
            // A stat block is printed in full, in boxes of its own after the details.
            const block = readAnyStatBlock(entry.fields[field.key]);
            if (block) {
              const parts = anyStatBlockParts(block);
              statBlockBoxes.push(
                detailsDraw(
                  parts.sections.map((row) => ({ label: row.label, value: row.text })),
                  look,
                ),
                ...parts.features.map((section) =>
                  detailsDraw([{ label: section.label, value: section.text }], look),
                ),
              );
            }
            continue;
          }
          const value = describeFieldValue(entry.fields[field.key]);
          if (value) details.push({ label: field.label, value });
        }
      }
      // Keep the name with what follows it.
      flow.ensure(flow.measure(title) + flow.measure(intro) + 60);
      const first = flow.pageNumber;
      located.push({ title: entry.name, page: first, level: 1 });
      bookmark.addItem(win(entry.name));
      if (chapter.title) pageChapter.set(first, chapter.title);
      flow.place(title);
      if (entry.aliases.length > 0 || entry.summary) flow.place(intro);
      if (details.length > 0) flow.place(detailsDraw(details, look));
      for (const box of statBlockBoxes) flow.place(box);
      flow.placeAll(richTextToBlocks(entry.body));
      flow.y += 8;
      // A running header names the chapter on every page of it.
      for (let page = first; page <= flow.pageNumber; page++) {
        if (chapter.title) pageChapter.set(page, chapter.title);
      }
    }
  }

  // ---- The legal page
  const notices = legalNotices(settings.licences);
  if (notices.length > 0) {
    flow.newPage();
    doc.outline.addItem('Legal');
    const legalPage = flow.pageNumber;
    chapterStarts.add(legalPage);
    located.push({ title: 'Legal', page: legalPage, level: 0 });
    doc
      .font(look.headFont)
      .fontSize(look.chapterSize - 6)
      .fillColor(look.accent);
    doc.text('Legal', look.margin.left, look.margin.top, { width: contentWidth });
    doc.moveDown(0.8);
    for (const notice of notices) {
      doc
        .font(look.headFont)
        .fontSize(look.body + 1)
        .fillColor(look.accent);
      doc.text(win(notice.heading), look.margin.left, doc.y, {
        width: contentWidth,
        paragraphGap: 2,
      });
      doc.font('Times-Roman').fontSize(look.body).fillColor(look.ink);
      doc.text(win(notice.text), look.margin.left, doc.y, {
        width: contentWidth,
        lineGap: look.lineGap,
        paragraphGap: 10,
      });
    }
  }

  // ---- Fill in the contents
  doc.switchToPage(tocFirst - 1);
  let rowIndex = 0;
  const heading = (page: number) => {
    doc.switchToPage(page);
    doc
      .font(look.headFont)
      .fontSize(look.chapterSize - 6)
      .fillColor(look.accent);
    doc.text('Contents', look.margin.left, look.margin.top, { width: contentWidth });
  };
  heading(tocFirst - 1);
  for (const item of located) {
    const page = tocFirst - 1 + Math.floor(rowIndex / tocRowsPerPage);
    const slot = rowIndex % tocRowsPerPage;
    if (slot === 0 && page !== tocFirst - 1) heading(page);
    doc.switchToPage(page);
    const y = look.margin.top + 40 + slot * rowHeight;
    const indent = item.level === 1 && settings.groupByType ? 14 : 0;
    const label = win(item.title);
    const font = item.level === 0 && settings.groupByType ? look.headFont : 'Times-Roman';
    doc
      .font(font)
      .fontSize(look.body + 1)
      .fillColor(look.ink);
    const number = String(item.page);
    const numberWidth = doc.widthOfString(number);
    const maxLabel = contentWidth - indent - numberWidth - 14;
    let shown = label;
    while (shown.length > 1 && doc.widthOfString(shown) > maxLabel) shown = shown.slice(0, -1);
    if (shown !== label) shown = `${shown.trimEnd()}...`;
    doc.text(shown, look.margin.left + indent, y, { lineBreak: false });
    const labelEnd = look.margin.left + indent + doc.widthOfString(shown) + 4;
    const numberStart = look.margin.left + contentWidth - numberWidth;
    doc.dash(1, { space: 2 });
    doc
      .moveTo(labelEnd, y + 9)
      .lineTo(numberStart - 4, y + 9)
      .lineWidth(0.4)
      .strokeColor(look.rule)
      .stroke();
    doc.undash();
    doc.fillColor(look.ink).text(number, numberStart, y, { lineBreak: false });
    rowIndex += 1;
  }

  // ---- Running headers and page numbers (not on the title page or a chapter's first page header)
  const range = doc.bufferedPageRange();
  for (let i = 1; i < range.count; i++) {
    doc.switchToPage(i);
    // The number sits in the bottom margin, where pdfkit would otherwise start a new page.
    doc.page.margins.bottom = 0;
    doc.page.margins.top = 0;
    const page = i + 1;
    const right = page % 2 === 1;
    doc.font('Helvetica').fontSize(8.5).fillColor(look.muted);
    doc.text(String(page), look.margin.left, doc.page.height - look.margin.bottom / 2 - 4, {
      width: contentWidth,
      align: look.columns === 1 ? 'center' : right ? 'right' : 'left',
      lineBreak: false,
    });
    const header = right ? (pageChapter.get(page) ?? '') : settings.title;
    if (header && !chapterStarts.has(page) && page >= tocFirst + tocPages) {
      doc.font('Times-Italic').fontSize(9).fillColor(look.muted);
      doc.text(win(header), look.margin.left, look.margin.top / 2 - 4, {
        width: contentWidth,
        align: right ? 'right' : 'left',
        lineBreak: false,
      });
    }
  }
  doc.flushPages();
  doc.end();
  scratch.end();
  return {
    filename: `${safeName(settings.title, 'book')}.pdf`,
    data: await done,
    skipped,
    entries: chosen.length,
  };
}
