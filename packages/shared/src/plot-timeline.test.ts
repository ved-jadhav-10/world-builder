import { describe, expect, it } from 'vitest';
import { dateToDay, formatDate, GREGORIAN_CALENDAR } from './calendar';
import {
  cardDay,
  describeSpan,
  layoutTimeline,
  storyOrder,
  TIMELINE_SIZE as S,
  timelineLanes,
  undatedReason,
} from './plot-timeline';
import type { PlotBoard } from './types';

type Card = PlotBoard['cards'][number];

/** A card in a cell; `day` undefined means no scene, null means a scene with no day. */
const card = (
  id: string,
  beatId: string,
  threadId: string,
  day?: number | null,
  extra: Partial<Card> = {},
): Card => ({
  id,
  beatId,
  threadId,
  title: id,
  text: '',
  color: null,
  sceneId: day === undefined ? null : `scene-${id}`,
  scene: day === undefined ? null : { title: `Scene ${id}`, day, dateNote: '' },
  ...extra,
});

const board = (cards: Card[]): PlotBoard => ({
  id: 'b',
  name: 'Book',
  templateKey: 'blank',
  updatedAt: '',
  beats: [
    { id: 'b1', title: 'One', description: '' },
    { id: 'b2', title: 'Two', description: '' },
    { id: 'b3', title: 'Three', description: '' },
  ],
  threads: [
    { id: 't1', name: 'Main', color: '#000000' },
    { id: 't2', name: 'Side', color: '#111111' },
  ],
  cards,
});

const placed = (layout: ReturnType<typeof layoutTimeline>, id: string) =>
  layout.cards.find((c) => c.id === id)!;

describe('what dates a card', () => {
  it('uses the scene day, and says why a card has none', () => {
    expect(undatedReason(card('a', 'b1', 't1', 10))).toBeNull();
    expect(cardDay(card('a', 'b1', 't1', 10))).toBe(10);
    expect(undatedReason(card('a', 'b1', 't1'))).toBe('no-scene');
    expect(undatedReason(card('a', 'b1', 't1', null))).toBe('no-day');
    expect(cardDay(card('a', 'b1', 't1', null))).toBeNull();
    // A day of zero (the first day of year 0) is a real date, not "none".
    expect(cardDay(card('a', 'b1', 't1', 0))).toBe(0);
  });

  it('keeps negative days, from before the calendar began', () => {
    const layout = layoutTimeline(
      board([card('old', 'b1', 't1', -40_000), card('new', 'b2', 't1', 5)]),
    );
    expect(layout.columns.map((c) => c.day)).toEqual([-40_000, 5]);
    expect(placed(layout, 'old').x).toBeLessThan(placed(layout, 'new').x);
  });
});

describe('story order and the lists', () => {
  it('orders a storyline by beat, then by place in the cell', () => {
    const b = board([
      card('late', 'b3', 't1', 1),
      card('second', 'b1', 't1', 2),
      card('first', 'b1', 't1', 3),
      card('other', 'b1', 't2', 4),
    ]);
    expect(storyOrder(b, 't1').map((c) => c.id)).toEqual(['second', 'first', 'late']);
  });

  it('lists a lane in time order with its undated cards apart, each with a reason', () => {
    const b = board([
      card('a', 'b1', 't1', 300),
      card('b', 'b2', 't1', 100),
      card('c', 'b3', 't1', 100),
      card('d', 'b1', 't1'),
      card('e', 'b2', 't1', null),
    ]);
    const [lane] = timelineLanes(b);
    expect(lane!.dated.map((c) => c.id)).toEqual(['b', 'c', 'a']);
    expect(lane!.undated.map((u) => [u.card.id, u.reason])).toEqual([
      ['d', 'no-scene'],
      ['e', 'no-day'],
    ]);
    expect(timelineLanes(b)[1]!.dated).toEqual([]);
  });
});

describe('layoutTimeline', () => {
  it('puts cards on a shared axis, earliest to the left, in lane order', () => {
    const layout = layoutTimeline(
      board([card('a', 'b1', 't1', 10), card('b', 'b2', 't1', 20), card('c', 'b1', 't2', 10)]),
    );
    expect(layout.columns.map((c) => c.day)).toEqual([10, 20]);
    // The same day lines up across lanes.
    expect(placed(layout, 'a').x).toBe(placed(layout, 'c').x);
    expect(placed(layout, 'b').x).toBeGreaterThan(placed(layout, 'a').x);
    expect(placed(layout, 'c').y).toBeGreaterThan(placed(layout, 'a').y);
    expect(layout.lanes.map((l) => l.threadId)).toEqual(['t1', 't2']);
    expect(layout.tray).toBeNull();
    expect(layout.datedCount).toBe(3);
  });

  it('keeps columns apart and draws short gaps to scale', () => {
    const near = layoutTimeline(board([card('a', 'b1', 't1', 0), card('b', 'b2', 't1', 1)]));
    // One day apart is far too close to draw to scale, so the minimum applies.
    expect(placed(near, 'b').x - placed(near, 'a').x).toBe(S.columnMin);
    const mid = layoutTimeline(board([card('a', 'b1', 't1', 0), card('b', 'b2', 't1', 80)]));
    expect(placed(mid, 'b').x - placed(mid, 'a').x).toBe(80 * S.pxPerDay);
    expect(mid.gaps[0]).toMatchObject({ days: 80, compressed: false });
  });

  it('squeezes long gaps to a fixed width and marks them', () => {
    const centuries = layoutTimeline(
      board([
        card('a', 'b1', 't1', 0),
        card('b', 'b2', 't1', 365 * 300),
        card('c', 'b3', 't1', 365 * 900),
      ]),
    );
    expect(placed(centuries, 'b').x - placed(centuries, 'a').x).toBe(S.maxGap);
    expect(placed(centuries, 'c').x - placed(centuries, 'b').x).toBe(S.maxGap);
    expect(centuries.gaps.map((g) => g.compressed)).toEqual([true, true]);
    expect(centuries.gaps[0]!.days).toBe(365 * 300);
    // The marker sits between the two cards.
    expect(centuries.gaps[0]!.mid).toBeGreaterThan(centuries.gaps[0]!.x1);
    expect(centuries.gaps[0]!.mid).toBeLessThan(centuries.gaps[0]!.x2);
    // So a story of 900 years still fits in a few thousand units, not 1.3 million.
    expect(centuries.width).toBeLessThan(2000);
  });

  it('stacks cards of one lane that share a day, in story order', () => {
    const layout = layoutTimeline(
      board([
        card('x', 'b2', 't1', 7),
        card('y', 'b1', 't1', 7),
        card('z', 'b3', 't1', 7),
        card('lone', 'b1', 't2', 7),
      ]),
    );
    const [y, x, z] = ['y', 'x', 'z'].map((id) => placed(layout, id));
    expect(x!.x).toBe(y!.x);
    expect(y!.y).toBeLessThan(x!.y);
    expect(x!.y).toBeLessThan(z!.y);
    expect(x!.y - y!.y).toBe(S.cardH + S.rowGap);
    // The lane grows to hold the stack, and the next lane starts below it.
    const [lane1, lane2] = layout.lanes;
    expect(lane1!.height).toBeGreaterThan(lane2!.height);
    expect(lane2!.y).toBe(lane1!.y + lane1!.height);
    expect(placed(layout, 'lone').y).toBeGreaterThanOrEqual(lane2!.cardsTop);
  });

  it('puts undated cards in a tray at the left, never dropping any', () => {
    const b = board([
      card('dated', 'b1', 't1', 50),
      card('none', 'b1', 't1'),
      card('nodate', 'b2', 't1', null),
      card('side', 'b1', 't2'),
    ]);
    const layout = layoutTimeline(b);
    expect(layout.cards).toHaveLength(4);
    expect(layout.undatedCount).toBe(3);
    expect(layout.tray).not.toBeNull();
    const [none, nodate, side] = ['none', 'nodate', 'side'].map((id) => placed(layout, id));
    expect(none!.day).toBeNull();
    expect(none!.x).toBe(nodate!.x);
    expect(nodate!.y).toBeGreaterThan(none!.y);
    // The tray is left of the dated area, and each lane has its own.
    expect(placed(layout, 'dated').x).toBeGreaterThan(none!.x + none!.w);
    expect(side!.y).toBeGreaterThanOrEqual(layout.lanes[1]!.cardsTop);
    // Two undated cards make the first lane at least two rows tall.
    expect(layout.lanes[0]!.height).toBeGreaterThanOrEqual(S.laneLabelH + 2 * (S.cardH + S.rowGap));
  });

  it('survives a board with nothing dated, and an empty board', () => {
    const none = layoutTimeline(board([card('a', 'b1', 't1'), card('b', 'b1', 't2', null)]));
    expect(none.columns).toEqual([]);
    expect(none.gaps).toEqual([]);
    expect(none.cards).toHaveLength(2);
    expect(none.width).toBeGreaterThan(0);
    const empty = layoutTimeline(board([]));
    expect(empty.cards).toEqual([]);
    expect(empty.tray).toBeNull();
    expect(empty.lanes).toHaveLength(2);
    expect(empty.height).toBeGreaterThan(0);
  });

  it('numbers cards by their place in the whole story, undated ones included', () => {
    const layout = layoutTimeline(
      board([card('a', 'b1', 't1'), card('b', 'b2', 't1', 9), card('c', 'b3', 't1', 3)]),
    );
    expect(['a', 'b', 'c'].map((id) => placed(layout, id).storyIndex)).toEqual([1, 2, 3]);
  });

  it('is deterministic', () => {
    const b = board([card('a', 'b1', 't1', 4), card('b', 'b2', 't2', 2), card('c', 'b2', 't1')]);
    expect(layoutTimeline(b)).toEqual(layoutTimeline(b));
  });
});

describe('story-order connectors', () => {
  it('joins consecutive dated cards of a lane, and marks a step back in time', () => {
    const layout = layoutTimeline(
      board([
        card('a', 'b1', 't1', 100),
        card('b', 'b2', 't1', 300),
        card('flash', 'b3', 't1', 20),
        card('other', 'b1', 't2', 5),
      ]),
    );
    expect(layout.connectors.map((c) => [c.fromId, c.toId, c.backwards])).toEqual([
      ['a', 'b', false],
      ['b', 'flash', true],
    ]);
    const [forward, back] = layout.connectors;
    // Forward lines leave a card's right edge and arrive at the next one's left edge.
    expect(forward!.x1).toBe(placed(layout, 'a').x + S.cardW);
    expect(forward!.x2).toBe(placed(layout, 'b').x);
    // A step back leaves the left edge and arrives at the right edge of the earlier card.
    expect(back!.x1).toBe(placed(layout, 'b').x);
    expect(back!.x2).toBe(placed(layout, 'flash').x + S.cardW);
    // Lines never cross lanes.
    expect(layout.connectors.every((c) => c.laneIndex === 0)).toBe(true);
  });

  it('skips undated cards and joins the dated ones around them', () => {
    const layout = layoutTimeline(
      board([card('a', 'b1', 't1', 1), card('gap', 'b2', 't1'), card('b', 'b3', 't1', 2)]),
    );
    expect(layout.connectors.map((c) => [c.fromId, c.toId])).toEqual([['a', 'b']]);
  });

  it('runs down the stack for cards on the same day', () => {
    const layout = layoutTimeline(board([card('a', 'b1', 't1', 4), card('b', 'b2', 't1', 4)]));
    const [line] = layout.connectors;
    expect(line).toMatchObject({ backwards: false });
    expect(line!.x1).toBe(line!.x2);
    expect(line!.y2).toBeGreaterThan(line!.y1);
  });

  it('draws nothing for a lane with fewer than two dated cards', () => {
    expect(layoutTimeline(board([card('a', 'b1', 't1', 4)])).connectors).toEqual([]);
  });
});

describe('describeSpan', () => {
  const c = GREGORIAN_CALENDAR;
  it('says days, months or years, whichever reads best', () => {
    expect(describeSpan(c, 1)).toBe('1 day');
    expect(describeSpan(c, 45)).toBe('45 days');
    expect(describeSpan(c, 90)).toBe('about 3 months');
    expect(describeSpan(c, 366 * 5)).toBe('about 5 years');
    expect(describeSpan(c, 366 * 340)).toBe('about 340 years');
    expect(describeSpan(c, -366 * 340)).toBe('about 340 years');
  });
});

describe('dates before the calendar began', () => {
  it('formats a negative day with the calendar', () => {
    const day = dateToDay(GREGORIAN_CALENDAR, { year: -50, month: 2, day: 5 });
    expect(day).toBeLessThan(0);
    expect(formatDate(GREGORIAN_CALENDAR, day)).toContain('-50');
  });
});
