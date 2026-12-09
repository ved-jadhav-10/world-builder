import type { RichTextDoc } from './schemas/entity';
import type { ResultPart, TableRollResult } from './tables';

/**
 * Turning a roll into a new entry: a suggested name, a summary and a body, where an entry the roll
 * picked stays a real link (a link to the entry's page, written the way pasted links are).
 */

export const ENTRY_SUMMARY_LIMIT = 2000;

/** The result in pieces, for rolls made before pieces were kept. */
export const resultParts = (result: Pick<TableRollResult, 'result' | 'parts'>): ResultPart[] =>
  result.parts ?? [{ text: result.result }];

/** The first generated name of the roll, or else the first line of the result, cut short. */
export function suggestEntryName(result: TableRollResult): string {
  for (const inline of result.inline) {
    if (inline.kind === 'name') return inline.name;
  }
  const first =
    result.result
      .split('\n')
      .map((line) => line.trim())
      .find(Boolean) ?? result.tableName;
  return first.length > 80 ? `${first.slice(0, 79).trimEnd()}…` : first;
}

interface TextNode {
  type: 'text';
  text: string;
  marks?: { type: 'link'; attrs: { href: string } }[];
}

/**
 * The summary is the first line of the result as plain words. The body holds the whole result
 * when it is more than the summary says (several lines, a cut summary, or entries to link to);
 * otherwise it is left empty.
 */
export function rollEntryContent(
  result: TableRollResult,
  entryHref: (entryId: string) => string,
): { summary: string; body: RichTextDoc | null } {
  const parts = resultParts(result);
  const lines: ResultPart[][] = [[]];
  for (const part of parts) {
    if ('entry' in part) {
      lines.at(-1)!.push(part);
      continue;
    }
    const pieces = part.text.split('\n');
    pieces.forEach((piece, index) => {
      if (index > 0) lines.push([]);
      if (piece) lines.at(-1)!.push({ text: piece });
    });
  }
  const nonEmpty = lines.filter((line) => line.length > 0);
  const plainLine = (line: ResultPart[]) =>
    line
      .map((part) => ('text' in part ? part.text : part.entry.name))
      .join('')
      .trim();
  const firstLine = nonEmpty[0] ? plainLine(nonEmpty[0]) : '';
  const summary =
    firstLine.length > ENTRY_SUMMARY_LIMIT
      ? firstLine.slice(0, ENTRY_SUMMARY_LIMIT - 1).trimEnd() + '…'
      : firstLine;

  const hasLinks = parts.some((part) => 'entry' in part);
  const needsBody = hasLinks || nonEmpty.length > 1 || summary !== firstLine;
  if (!needsBody) return { summary, body: null };
  const content = nonEmpty.map((line) => ({
    type: 'paragraph',
    content: line.map((part): TextNode =>
      'text' in part
        ? { type: 'text', text: part.text }
        : {
            type: 'text',
            text: part.entry.name,
            marks: [{ type: 'link', attrs: { href: entryHref(part.entry.id) } }],
          },
    ),
  }));
  return { summary, body: { type: 'doc', content } };
}
