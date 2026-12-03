import { describe, expect, it } from 'vitest';
import { emptyRaster, sampleHeight, type Brush } from '@atlas/shared';
import { brushRadius, HeightEditor, HISTORY_LIMIT, StrokeWalker } from './height-editor';

const SEA = 0.2;
const raise = (x: number, y: number): Brush => ({
  kind: 'raise',
  x,
  y,
  radius: 0.1,
  strength: 1,
});

function paint(editor: HeightEditor, x = 0.5, y = 0.5) {
  editor.beginStroke();
  editor.stamp(raise(x, y), SEA);
  return editor.endStroke();
}

describe('HeightEditor', () => {
  it('undoes and redoes a stroke exactly', () => {
    const editor = new HeightEditor(emptyRaster({ width: 64, height: 48 }, SEA), null);
    const original = editor.raster.data.slice();
    expect(paint(editor)).toBe(true);
    const painted = editor.raster.data.slice();
    expect(painted).not.toEqual(original);
    expect(editor.dirty).toBe(true);

    editor.undo();
    expect(editor.raster.data).toEqual(original);
    expect(editor.canRedo).toBe(true);
    editor.redo();
    expect(editor.raster.data).toEqual(painted);
  });

  it('files many stamps as one step', () => {
    const editor = new HeightEditor(emptyRaster({ width: 64, height: 48 }, SEA), null);
    const original = editor.raster.data.slice();
    editor.beginStroke();
    for (const x of [0.2, 0.3, 0.4, 0.5]) editor.stamp(raise(x, 0.5), SEA);
    editor.endStroke();
    editor.undo();
    expect(editor.raster.data).toEqual(original);
    expect(editor.canUndo).toBe(false);
  });

  it('forgets the redo history after a new stroke', () => {
    const editor = new HeightEditor(emptyRaster({ width: 64, height: 48 }, SEA), null);
    paint(editor);
    editor.undo();
    expect(editor.canRedo).toBe(true);
    paint(editor, 0.2, 0.2);
    expect(editor.canRedo).toBe(false);
  });

  it('keeps only the last 50 strokes', () => {
    const editor = new HeightEditor(emptyRaster({ width: 32, height: 32 }, SEA), null);
    for (let i = 0; i < HISTORY_LIMIT + 10; i++) paint(editor);
    let steps = 0;
    while (editor.undo()) steps++;
    expect(steps).toBe(HISTORY_LIMIT);
  });

  it('ignores a stroke that changes nothing', () => {
    const editor = new HeightEditor(emptyRaster({ width: 32, height: 32 }, SEA), null);
    editor.beginStroke();
    editor.stamp({ kind: 'sea', x: 0.5, y: 0.5, radius: 0.1, strength: 1 }, SEA);
    expect(editor.endStroke()).toBe(false);
    expect(editor.dirty).toBe(false);
    expect(editor.touched).toBe(false);
  });

  it('saves from a copy, so painting can carry on', () => {
    const editor = new HeightEditor(emptyRaster({ width: 32, height: 32 }, SEA), null);
    paint(editor);
    const copy = editor.beginSave();
    expect(editor.dirty).toBe(false);
    expect(sampleHeight(copy, [0.5, 0.5])).toBe(sampleHeight(editor.raster, [0.5, 0.5]));
    editor.raster.data[0] = 1234;
    expect(copy.data[0]).not.toBe(1234);
    editor.saved(3);
    expect(editor.baseVersion).toBe(3);
    editor.saveFailed();
    expect(editor.dirty).toBe(true);
  });
});

describe('StrokeWalker', () => {
  it('spaces steps evenly along a line, however it is sampled', () => {
    const size = { width: 1000, height: 1000 };
    const whole = new StrokeWalker(size, 0.1);
    const pieces = new StrokeWalker(size, 0.1);
    const a = [...whole.start([0, 0.5]), ...whole.moveTo([0.55, 0.5])];
    const b = [...pieces.start([0, 0.5])];
    for (let x = 0.01; x <= 0.55 + 1e-9; x += 0.01) b.push(...pieces.moveTo([x, 0.5]));
    expect(a.length).toBe(6);
    expect(b.length).toBe(6);
    a.forEach(([x], i) => expect(x).toBeCloseTo(i * 0.1, 5));
    b.forEach(([x], i) => expect(x).toBeCloseTo(i * 0.1, 3));
  });

  it('measures distance in map pixels, not fractions', () => {
    // A wide map: moving 0.1 across is far further than moving 0.1 down.
    const walker = new StrokeWalker({ width: 1000, height: 100 }, 0.05);
    walker.start([0.5, 0.5]);
    expect(walker.moveTo([0.5, 0.6])).toHaveLength(0);
    expect(walker.moveTo([0.7, 0.6]).length).toBeGreaterThan(2);
  });

  it('does not step while the pointer stays put', () => {
    const walker = new StrokeWalker({ width: 100, height: 100 }, 0.1);
    walker.start([0.3, 0.3]);
    expect(walker.moveTo([0.3, 0.3])).toEqual([]);
  });
});

describe('brushRadius', () => {
  it('grows with the slider within the allowed range', () => {
    expect(brushRadius(1)).toBeCloseTo(0.004, 6);
    expect(brushRadius(100)).toBeCloseTo(0.15, 6);
    expect(brushRadius(50)).toBeGreaterThan(brushRadius(20));
  });
});
