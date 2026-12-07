import { yearLength } from './calendar';
import type { CalendarDef } from './schemas/calendar';
import { cardsInCell } from './plot-board';
import type { PlotBoard } from './types';

/*
 * The plot board's timeline view: a lane per storyline, with each card placed along a shared
 * in-world time axis by the day of its linked scene. This file is only arithmetic, so the page
 * just draws what it returns. Long empty stretches are squeezed to a fixed width with a break
 * marker, so a story that spans centuries still fits on a screen, and cards that fall on the
 * same day stack. Cards whose scene has no day (or that have no scene) go in a tray per lane.
 */

type Card = PlotBoard['cards'][number];

/** Sizes in drawing units (the page scales them with zoom). */
export const TIMELINE_SIZE = {
  cardW: 172,
  cardH: 64,
  rowGap: 8,
  /** The least distance between two day columns, so neighbouring cards never touch. */
  columnMin: 204,
  /** The widest a stretch of empty time is drawn; anything longer is squeezed to this. */
  maxGap: 420,
  /** Drawing units per in-world day while a gap is still drawn to scale. */
  pxPerDay: 4,
  left: 24,
  right: 48,
  axisH: 52,
  laneLabelH: 44,
  lanePad: 12,
  trayW: 196,
  trayGap: 36,
};

export type UndatedReason = 'no-scene' | 'no-day';

/** Why a card has no place on the time axis, or null when it has one. */
export function undatedReason(card: Card): UndatedReason | null {
  if (!card.sceneId || !card.scene) return 'no-scene';
  return card.scene.day === null ? 'no-day' : null;
}

/** The day a card sits on, or null when it is undated. */
export const cardDay = (card: Card): number | null =>
  undatedReason(card) === null ? card.scene!.day : null;

/** Cards of one storyline in story order: by beat, then by their place in the cell. */
export function storyOrder(board: PlotBoard, threadId: string): Card[] {
  return board.beats.flatMap((beat) => cardsInCell(board, beat.id, threadId));
}

export interface TimelineLane {
  threadId: string;
  /** Dated cards, earliest first; cards on one day keep their story order. */
  dated: Card[];
  /** Cards with no day, in story order, each with the reason. */
  undated: { card: Card; reason: UndatedReason }[];
}

/** Every storyline's cards in time order, which is also the order of the "as a list" view. */
export function timelineLanes(board: PlotBoard): TimelineLane[] {
  return board.threads.map((thread) => {
    const story = storyOrder(board, thread.id);
    const dated: Card[] = [];
    const undated: TimelineLane['undated'] = [];
    for (const card of story) {
      const reason = undatedReason(card);
      if (reason) undated.push({ card, reason });
      else dated.push(card);
    }
    // Array.sort is stable, so equal days stay in story order.
    dated.sort((a, b) => cardDay(a)! - cardDay(b)!);
    return { threadId: thread.id, dated, undated };
  });
}

export interface PlacedCard {
  id: string;
  laneIndex: number;
  /** Null for a card in the undated tray. */
  day: number | null;
  /** Top-left corner and size. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** One-based place in the lane's story order, counting every card of the lane. */
  storyIndex: number;
}

export interface TimelineColumn {
  day: number;
  /** Centre of the column. */
  x: number;
}

export interface TimelineGap {
  fromDay: number;
  toDay: number;
  days: number;
  /** True when the stretch is squeezed rather than drawn to scale. */
  compressed: boolean;
  /** Where the stretch starts and ends on the axis, and the middle where a break is drawn. */
  x1: number;
  x2: number;
  mid: number;
}

export interface TimelineConnector {
  fromId: string;
  toId: string;
  laneIndex: number;
  /** True when the next card in the story happens earlier: a flashback. */
  backwards: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface TimelineLaneBox {
  threadId: string;
  y: number;
  height: number;
  /** Where the lane's cards start, under its name. */
  cardsTop: number;
}

export interface TimelineLayout {
  width: number;
  height: number;
  lanes: TimelineLaneBox[];
  cards: PlacedCard[];
  columns: TimelineColumn[];
  gaps: TimelineGap[];
  connectors: TimelineConnector[];
  /** Where the undated trays are, or null when no card is undated. */
  tray: { x: number; width: number } | null;
  datedCount: number;
  undatedCount: number;
}

/** Lays the board out. Pure and deterministic: the same board always gives the same picture. */
export function layoutTimeline(
  board: PlotBoard,
  size: typeof TIMELINE_SIZE = TIMELINE_SIZE,
): TimelineLayout {
  const lanes = timelineLanes(board);
  const undatedCount = lanes.reduce((sum, lane) => sum + lane.undated.length, 0);
  const datedCount = lanes.reduce((sum, lane) => sum + lane.dated.length, 0);

  // One shared axis: every day any card sits on, once, earliest first.
  const days = [...new Set(lanes.flatMap((lane) => lane.dated.map((card) => cardDay(card)!)))].sort(
    (a, b) => a - b,
  );
  const tray = undatedCount > 0 ? { x: size.left, width: size.trayW } : null;
  const axisStart = tray ? size.left + size.trayW + size.trayGap : size.left;

  const columns: TimelineColumn[] = [];
  const gaps: TimelineGap[] = [];
  let x = axisStart + size.cardW / 2;
  for (const [index, day] of days.entries()) {
    if (index > 0) {
      const previous = days[index - 1]!;
      const span = day - previous;
      const natural = span * size.pxPerDay;
      const compressed = natural > size.maxGap;
      const step = compressed ? size.maxGap : Math.max(size.columnMin, natural);
      const from = x + size.cardW / 2;
      x += step;
      const to = x - size.cardW / 2;
      gaps.push({
        fromDay: previous,
        toDay: day,
        days: span,
        compressed,
        x1: from,
        x2: to,
        mid: (from + to) / 2,
      });
    }
    columns.push({ day, x });
  }
  const columnX = new Map(columns.map((column) => [column.day, column.x]));

  const cards: PlacedCard[] = [];
  const boxes: TimelineLaneBox[] = [];
  const connectors: TimelineConnector[] = [];
  let y = size.axisH;
  for (const [laneIndex, lane] of lanes.entries()) {
    const story = storyOrder(board, lane.threadId);
    const storyIndex = new Map(story.map((card, index) => [card.id, index + 1]));
    const stackOf = new Map<number, number>();
    let rows = 1;
    const cardsTop = y + size.laneLabelH;
    const placed = new Map<string, PlacedCard>();
    for (const card of lane.dated) {
      const day = cardDay(card)!;
      const row = stackOf.get(day) ?? 0;
      stackOf.set(day, row + 1);
      rows = Math.max(rows, row + 1);
      const item: PlacedCard = {
        id: card.id,
        laneIndex,
        day,
        x: columnX.get(day)! - size.cardW / 2,
        y: cardsTop + row * (size.cardH + size.rowGap),
        w: size.cardW,
        h: size.cardH,
        storyIndex: storyIndex.get(card.id)!,
      };
      placed.set(card.id, item);
      cards.push(item);
    }
    for (const [row, { card }] of lane.undated.entries()) {
      rows = Math.max(rows, row + 1);
      cards.push({
        id: card.id,
        laneIndex,
        day: null,
        x: size.left,
        y: cardsTop + row * (size.cardH + size.rowGap),
        w: size.cardW,
        h: size.cardH,
        storyIndex: storyIndex.get(card.id)!,
      });
    }

    // Lines from one dated card to the next in story order, within the lane.
    const inStory = story.map((card) => placed.get(card.id)).filter((p): p is PlacedCard => !!p);
    for (let i = 1; i < inStory.length; i++) {
      const a = inStory[i - 1]!;
      const b = inStory[i]!;
      const backwards = b.day! < a.day!;
      let line: Pick<TimelineConnector, 'x1' | 'y1' | 'x2' | 'y2'>;
      if (a.x === b.x) {
        // The same day: down or up the stack.
        line =
          b.y >= a.y
            ? { x1: a.x + a.w / 2, y1: a.y + a.h, x2: b.x + b.w / 2, y2: b.y }
            : { x1: a.x + a.w / 2, y1: a.y, x2: b.x + b.w / 2, y2: b.y + b.h };
      } else if (b.x > a.x) {
        line = { x1: a.x + a.w, y1: a.y + a.h / 2, x2: b.x, y2: b.y + b.h / 2 };
      } else {
        line = { x1: a.x, y1: a.y + a.h / 2, x2: b.x + b.w, y2: b.y + b.h / 2 };
      }
      connectors.push({ fromId: a.id, toId: b.id, laneIndex, backwards, ...line });
    }

    const height = size.laneLabelH + rows * (size.cardH + size.rowGap) + size.lanePad;
    boxes.push({ threadId: lane.threadId, y, height, cardsTop });
    y += height;
  }

  const lastX = columns.length ? columns[columns.length - 1]!.x + size.cardW / 2 : axisStart;
  const emptyAxis = columns.length === 0 ? 4 * size.columnMin : 0;
  return {
    width: Math.max(lastX, axisStart + emptyAxis) + size.right,
    height: Math.max(y, size.axisH + size.laneLabelH + size.cardH),
    lanes: boxes,
    cards,
    columns,
    gaps,
    connectors,
    tray,
    datedCount,
    undatedCount,
  };
}

/** "5 days", "about 3 months" or "about 340 years": how long a squeezed stretch really is. */
export function describeSpan(calendar: CalendarDef, days: number): string {
  const length = Math.abs(days);
  const yearDays = Math.max(1, yearLength(calendar, 0));
  const monthDays = yearDays / Math.max(1, calendar.months.length);
  if (length >= 2 * yearDays)
    return `about ${Math.round(length / yearDays).toLocaleString('en-US')} years`;
  if (length >= 2 * monthDays) return `about ${Math.round(length / monthDays)} months`;
  return `${length} ${length === 1 ? 'day' : 'days'}`;
}
