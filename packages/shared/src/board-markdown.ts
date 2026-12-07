import { itemsInFrame } from './boards';
import type { BoardDoc, BoardItem } from './schemas/boards';

/*
 * A board as a readable Markdown outline for the Markdown export: frames become headings, what is
 * inside them bullets, arrows a list at the end. The board's picture (where things lie) is lost,
 * but what is on it, what it is grouped under and what is joined to what is kept.
 */

type Item = BoardItem;
type Located<T extends Item['type']> = Extract<Item, { type: T }>;

export interface BoardOutlineContext {
  /** The entry's note, as a vault-relative path without ".md"; undefined when it is not in the export. */
  entryPath: (entityId: string) => string | undefined;
  /** The entry's name, or undefined when it is not in the export (its card is then left out). */
  entryName: (entityId: string) => string | undefined;
  entryType: (entityId: string) => string | undefined;
  /** A gallery picture's path inside the export; null when the picture is not in the world at all. */
  imageEmbed: (imageId: string) => string | null | undefined;
  /** Mark what the GM keeps from players. Off for copies made for players. */
  markGmOnly: boolean;
}

const oneLine = (text: string) =>
  text
    .split(/\s*\r?\n\s*/)
    .join(' ')
    .trim();
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const shorten = (text: string, max = 50) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** Reading order: top to bottom, then left to right. */
const reading = (a: Item, b: Item) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : 1);
const area = (item: Item) => item.w * item.h;

/**
 * The outline of one board's items and arrows (without its title or front-matter). The caller
 * has already taken out what the audience may not see; cards for entries that are not in the export
 * (and arrows to them) are left out here too, so nothing points at a note that is not there.
 */
export function boardOutline(doc: BoardDoc, context: BoardOutlineContext): string {
  const link = (entityId: string) => {
    const name = context.entryName(entityId) ?? 'Unknown';
    const path = context.entryPath(entityId);
    return path ? `[[${path}|${name.replace(/[\]|]/g, ' ')}]]` : name;
  };

  // What is left to show: no card for a missing entry, no picture that is not in the world.
  const items = doc.items.filter((item) => {
    if (item.type === 'entry') return context.entryName(item.entityId) !== undefined;
    if (item.type === 'image') return context.imageEmbed(item.imageId) !== undefined;
    return true;
  });
  const frames = items.filter((item): item is Located<'frame'> => item.type === 'frame');

  // Each item belongs to the smallest frame around it; a frame to the smallest bigger frame.
  const parent = new Map<string, string>();
  for (const frame of [...frames].sort((a, b) => area(b) - area(a))) {
    for (const id of itemsInFrame(frame, items)) parent.set(id, frame.id);
  }
  const children = (frameId: string | null) =>
    items.filter((item) => (parent.get(item.id) ?? null) === frameId);

  const gmMark = (item: Item) => (context.markGmOnly && item.gmOnly ? ' *(GM only)*' : '');
  const indentRest = (text: string) => text.replace(/\r?\n/g, '\n  ');

  const bullet = (item: Item): string | null => {
    switch (item.type) {
      case 'entry': {
        const type = context.entryType(item.entityId);
        return `- ${link(item.entityId)}${type ? ` (${type})` : ''}${gmMark(item)}`;
      }
      case 'note': {
        const text = item.text.trim();
        return text ? `- ${indentRest(text)}${gmMark(item)}` : null;
      }
      case 'image': {
        const embed = context.imageEmbed(item.imageId);
        const caption = item.caption ? oneLine(item.caption) : '';
        if (embed) return `- ![[${embed}]]${caption ? ` *${caption}*` : ''}${gmMark(item)}`;
        return `- (picture${caption ? `: ${caption}` : ''})${gmMark(item)}`;
      }
      case 'swatch':
        return `- Colour ${item.color}${item.label ? ` (${oneLine(item.label)})` : ''}${gmMark(item)}`;
      case 'embed': {
        const title = oneLine(item.title).replace(/[[\]]/g, ' ').trim();
        return `- ${title ? `[${title}](${item.url})` : `<${item.url}>`}${gmMark(item)}`;
      }
      default:
        return null;
    }
  };

  const section = (frameId: string | null, depth: number): string[] => {
    const here = children(frameId).sort(reading);
    const blocks: string[] = [];
    const lines = here
      .filter((item) => item.type !== 'frame' && item.type !== 'drawing')
      .map(bullet)
      .filter((line): line is string => line !== null);
    const drawings = here.filter((item) => item.type === 'drawing').length;
    if (drawings > 0) lines.push(`(${plural(drawings, 'freehand drawing', 'freehand drawings')})`);
    if (lines.length > 0) blocks.push(lines.join('\n'));
    for (const frame of here.filter((item): item is Located<'frame'> => item.type === 'frame')) {
      const title = oneLine(frame.title) || 'Untitled frame';
      const inside = section(frame.id, depth + 1);
      blocks.push(
        `${'#'.repeat(Math.min(6, depth + 2))} ${title}${gmMark(frame)}`,
        ...(inside.length > 0 ? inside : ['*Empty.*']),
      );
    }
    return blocks;
  };

  const label = (item: Item): string => {
    switch (item.type) {
      case 'entry':
        return link(item.entityId);
      case 'note':
        return `"${shorten(oneLine(item.text) || 'note')}"`;
      case 'image':
        return item.caption ? `picture "${shorten(oneLine(item.caption))}"` : 'a picture';
      case 'frame':
        return `frame "${shorten(oneLine(item.title) || 'Untitled frame')}"`;
      case 'swatch':
        return `colour ${item.color}${item.label ? ` (${shorten(oneLine(item.label))})` : ''}`;
      case 'embed':
        return item.title ? `link "${shorten(oneLine(item.title))}"` : `link ${shorten(item.url)}`;
      default:
        return 'a drawing';
    }
  };
  const byId = new Map(items.map((item) => [item.id, item]));
  const arrows = doc.links.flatMap((arrow) => {
    const from = byId.get(arrow.from);
    const to = byId.get(arrow.to);
    if (!from || !to) return [];
    return [`- ${label(from)} → ${label(to)}${arrow.label ? ` (${oneLine(arrow.label)})` : ''}`];
  });

  const blocks = section(null, 0);
  if (arrows.length > 0) blocks.push('## Arrows', arrows.join('\n'));
  return blocks.length > 0 ? blocks.join('\n\n') : '*Nothing on this board yet.*';
}
