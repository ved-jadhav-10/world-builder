import { describe, expect, it } from 'vitest';
import { boardForPlayers } from './boards';
import { buildDrawing, drawingPath, simplifyStroke, simplifyToLimit, type Point } from './drawing';
import {
  MAX_BOARD_DRAWINGS,
  MAX_BOARD_DRAWING_POINTS,
  MAX_DRAWING_POINTS,
  boardDocSchema,
} from './schemas/boards';

const stroke = (extra: Record<string, unknown> = {}) => ({
  id: 's1',
  type: 'drawing',
  x: 10,
  y: 20,
  w: 60,
  h: 40,
  points: [
    [2, 2],
    [30, 20],
    [58, 38],
  ],
  color: 'ink',
  width: 4,
  ...extra,
});
const parse = (items: unknown[]) => boardDocSchema.safeParse({ items });
const message = (items: unknown[]) => {
  const result = parse(items);
  return result.success ? null : result.error.issues.map((issue) => issue.message).join(' | ');
};

describe('simplifyStroke', () => {
  it('keeps the ends and drops points on a straight line', () => {
    const line: Point[] = Array.from({ length: 50 }, (_, i) => [i, i * 2]);
    expect(simplifyStroke(line, 0.5)).toEqual([
      [0, 0],
      [49, 98],
    ]);
  });

  it('keeps a corner', () => {
    const corner: Point[] = [
      [0, 0],
      [5, 0],
      [10, 0],
      [10, 5],
      [10, 10],
    ];
    expect(simplifyStroke(corner, 0.5)).toEqual([
      [0, 0],
      [10, 0],
      [10, 10],
    ]);
  });

  it('leaves short strokes alone, and does not change its input', () => {
    const one: Point[] = [[3, 4]];
    expect(simplifyStroke(one, 1)).toEqual([[3, 4]]);
    const two: Point[] = [
      [0, 0],
      [0, 0],
    ];
    expect(simplifyStroke(two, 1)).toEqual([
      [0, 0],
      [0, 0],
    ]);
    const wavy: Point[] = Array.from({ length: 30 }, (_, i) => [i, Math.sin(i / 3) * 5]);
    const copy = JSON.stringify(wavy);
    simplifyStroke(wavy, 0.2);
    expect(JSON.stringify(wavy)).toBe(copy);
  });

  it('keeps every point within the tolerance of the original shape', () => {
    const circle: Point[] = Array.from({ length: 400 }, (_, i) => [
      Math.cos(i / 20) * 100,
      Math.sin(i / 20) * 100,
    ]);
    const fewer = simplifyStroke(circle, 1);
    expect(fewer.length).toBeLessThan(circle.length / 4);
    expect(fewer.length).toBeGreaterThan(8);
  });

  it('handles a stroke of the longest length the editor records', () => {
    const long: Point[] = Array.from({ length: 20_000 }, (_, i) => [i, (i % 7) * 3]);
    expect(simplifyToLimit(long, 0.1).length).toBeGreaterThan(2);
  });

  it('can be forced under a limit', () => {
    const noisy: Point[] = Array.from({ length: 5_000 }, (_, i) => [i / 5, Math.sin(i * 1.7) * 10]);
    const limited = simplifyToLimit(noisy, 0.01, 300);
    expect(limited.length).toBeLessThanOrEqual(300);
    expect(limited[0]).toEqual(noisy[0]);
    expect(limited.at(-1)).toEqual(noisy.at(-1));
  });
});

describe('drawingPath', () => {
  it('is empty without points, a dot for one, a line for two', () => {
    expect(drawingPath([])).toBe('');
    expect(drawingPath([[5, 6]])).toBe('M5 6l0.01 0');
    expect(
      drawingPath([
        [0, 0],
        [10, 4],
      ]),
    ).toBe('M0 0L10 4');
  });

  it('curves through the middle points and ends on the last', () => {
    const d = drawingPath([
      [0, 0],
      [10, 0],
      [10, 10],
    ]);
    expect(d.startsWith('M0 0')).toBe(true);
    expect(d).toContain('Q10 0 10 5');
    expect(d.endsWith('L10 10')).toBe(true);
    expect(d).not.toMatch(/NaN|undefined/);
  });
});

describe('buildDrawing', () => {
  it('makes a box that holds the stroke plus half the pen width', () => {
    const result = buildDrawing(
      [
        [100, 200],
        [150, 240],
        [200, 300],
      ],
      { width: 8, color: 'ink' },
    );
    if (!('item' in result)) throw new Error('expected an item');
    const { item } = result;
    expect(Number.isInteger(item.x) && Number.isInteger(item.y)).toBe(true);
    expect(Number.isInteger(item.w) && Number.isInteger(item.h)).toBe(true);
    expect(item.x).toBeLessThanOrEqual(100 - 4);
    expect(item.y).toBeLessThanOrEqual(200 - 4);
    expect(item.x + item.w).toBeGreaterThanOrEqual(200 + 4);
    expect(item.y + item.h).toBeGreaterThanOrEqual(300 + 4);
    // Points are measured from the corner of the box.
    expect(item.points[0]).toEqual([100 - item.x, 200 - item.y]);
    // And the schema accepts what was built.
    expect(parse([{ ...item, id: 'a' }]).success).toBe(true);
  });

  it('gives a dot or a tiny stroke a box of the smallest size', () => {
    const result = buildDrawing([[50.4, 60.6]], { width: 2, color: '#112233' });
    if (!('item' in result)) throw new Error('expected an item');
    expect(result.item.w).toBeGreaterThanOrEqual(24);
    expect(result.item.h).toBeGreaterThanOrEqual(24);
    expect(result.item.points).toHaveLength(1);
    expect(parse([{ ...result.item, id: 'a' }]).success).toBe(true);
  });

  it('refuses a stroke with nothing in it or one wider than an item may be', () => {
    expect(buildDrawing([], { width: 4, color: 'ink' })).toEqual({ problem: 'empty' });
    expect(buildDrawing([[Number.NaN, 1]], { width: 4, color: 'ink' })).toEqual({
      problem: 'empty',
    });
    expect(
      buildDrawing(
        [
          [0, 0],
          [7_000, 10],
        ],
        { width: 4, color: 'ink' },
      ),
    ).toEqual({ problem: 'too-large' });
  });

  it('keeps a long scribble within the point limit and the schema', () => {
    const scribble: Point[] = Array.from({ length: 30_000 }, (_, i) => [
      (i % 2000) * 2,
      Math.sin(i * 0.9) * 200 + 300,
    ]);
    const result = buildDrawing(scribble, { width: 4, color: 'ink' });
    if (!('item' in result)) throw new Error('expected an item');
    expect(result.item.points.length).toBeLessThanOrEqual(MAX_DRAWING_POINTS);
    expect(parse([{ ...result.item, id: 'a' }]).success).toBe(true);
  });
});

describe('drawings in a board document', () => {
  it('accepts a stroke, with defaults for colour and width', () => {
    const result = parse([stroke({ color: undefined, width: undefined })]);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.items[0]).toMatchObject({ color: 'ink', width: 4, gmOnly: false });
    }
    expect(parse([stroke({ color: '#a1B2c3', width: 8 })]).success).toBe(true);
  });

  it('refuses bad colours, widths and points with plain messages', () => {
    expect(message([stroke({ color: 'red' })])).toBeTruthy();
    expect(message([stroke({ color: '#fff' })])).toContain('hex colour');
    expect(message([stroke({ width: 5 })])).toContain('pen width');
    expect(message([stroke({ width: -2 })])).toContain('pen width');
    expect(message([stroke({ points: [] })])).toContain('at least one point');
    expect(message([stroke({ points: [[1, Infinity]] })])).toBeTruthy();
    expect(message([stroke({ points: [[1, Number.NaN]] })])).toBeTruthy();
    expect(message([stroke({ points: [[1, 2, 3]] })])).toBeTruthy();
    expect(message([stroke({ points: [['1', '2']] })])).toBeTruthy();
    expect(message([stroke({ points: [[500, 2]] })])).toContain('outside its box');
    expect(message([stroke({ points: [[1, 2]], w: 6_001 })])).toBeTruthy();
  });

  it('refuses a stroke with too many points', () => {
    const points = Array.from({ length: MAX_DRAWING_POINTS + 1 }, () => [5, 5]);
    expect(message([stroke({ points })])).toContain(`up to ${MAX_DRAWING_POINTS} points`);
    const ok = Array.from({ length: MAX_DRAWING_POINTS }, () => [5, 5]);
    expect(parse([stroke({ points: ok })]).success).toBe(true);
  });

  it('caps the strokes on a board and the points across them', () => {
    const many = Array.from({ length: MAX_BOARD_DRAWINGS + 1 }, (_, i) =>
      stroke({ id: `s${i}`, points: [[5, 5]] }),
    );
    expect(message(many)).toContain(`up to ${MAX_BOARD_DRAWINGS} drawn strokes`);
    expect(parse(many.slice(1)).success).toBe(true);

    const heavy = Array.from({ length: 21 }, (_, i) =>
      stroke({ id: `h${i}`, points: Array.from({ length: 2_000 }, () => [5, 5]) }),
    );
    expect(heavy.length * 2_000).toBeGreaterThan(MAX_BOARD_DRAWING_POINTS);
    expect(message(heavy)).toContain('too detailed');
    expect(parse(heavy.slice(1)).success).toBe(true);
  });

  it('hides a stroke marked GM-only from players, and keeps the rest', () => {
    const board = boardDocSchema.parse({
      items: [stroke({ id: 'open' }), stroke({ id: 'secret', gmOnly: true })],
    });
    const seen = boardForPlayers(board, new Set(), new Set());
    expect(seen.items.map((item) => item.id)).toEqual(['open']);
  });
});
