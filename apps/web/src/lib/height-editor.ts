import {
  applyBrush,
  copyRect,
  pasteRect,
  type Brush,
  type BrushKind,
  type CellRect,
  type HeightRaster,
} from '@atlas/shared';

/*
 * The state behind painting height: the working raster, the stroke in progress and the undo and
 * redo history. Plain TypeScript with no DOM, so it can be tested; the map canvas feeds it pointer
 * positions and React reads its flags.
 */

/** How many strokes undo can go back. */
export const HISTORY_LIMIT = 50;

export interface BrushSettings {
  kind: BrushKind;
  /** The Size slider, 1 to 100. */
  size: number;
  /** 0 to 1. */
  strength: number;
}

export const DEFAULT_BRUSH: BrushSettings = { kind: 'raise', size: 40, strength: 0.5 };

const RADIUS_MIN = 0.004;
const RADIUS_MAX = 0.15;

/** The brush radius as a fraction of the map's longer side, growing steadily with the slider. */
export function brushRadius(size: number): number {
  const t = Math.min(1, Math.max(0, (size - 1) / 99));
  return RADIUS_MIN * Math.pow(RADIUS_MAX / RADIUS_MIN, t);
}

interface Patch {
  rect: CellRect;
  before: Uint16Array;
  after: Uint16Array;
}

const union = (a: CellRect | null, b: CellRect): CellRect => {
  if (!a) return { ...b };
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.width, b.x + b.width);
  const bottom = Math.max(a.y + a.height, b.y + b.height);
  return { x, y, width: right - x, height: bottom - y };
};

export class HeightEditor {
  readonly raster: HeightRaster;
  /** The version of the field this started from (or last saved); null if the map had none. */
  baseVersion: number | null;
  /** Painted, undone or redone since it was last saved. */
  dirty = false;
  /** Whether anything has ever been painted. A field never touched is not worth keeping. */
  touched = false;

  private undoStack: Patch[] = [];
  private redoStack: Patch[] = [];
  private before: HeightRaster | null = null;
  private strokeRect: CellRect | null = null;

  constructor(raster: HeightRaster, baseVersion: number | null) {
    this.raster = raster;
    this.baseVersion = baseVersion;
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  get stroking() {
    return this.before !== null;
  }

  /** Starts a stroke: everything stamped until `endStroke` undoes as one step. */
  beginStroke(): void {
    this.endStroke();
    this.before = {
      width: this.raster.width,
      height: this.raster.height,
      data: this.raster.data.slice(),
    };
    this.strokeRect = null;
  }

  /** Paints one brush step; returns the cells it may have changed, for redrawing. */
  stamp(brush: Brush, seaLevel: number): CellRect | null {
    if (!this.before) this.beginStroke();
    const rect = applyBrush(this.raster, brush, seaLevel);
    if (rect) this.strokeRect = union(this.strokeRect, rect);
    return rect;
  }

  /** Ends the stroke and files it in the history. True if it changed anything. */
  endStroke(): boolean {
    const before = this.before;
    const rect = this.strokeRect;
    this.before = null;
    this.strokeRect = null;
    if (!before || !rect) return false;
    const patch: Patch = {
      rect,
      before: copyRect(before, rect),
      after: copyRect(this.raster, rect),
    };
    if (patch.before.every((value, i) => value === patch.after[i])) return false;
    this.undoStack.push(patch);
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    this.redoStack = [];
    this.dirty = true;
    this.touched = true;
    return true;
  }

  /** Steps back one stroke; returns the cells that changed, or null with nothing to undo. */
  undo(): CellRect | null {
    this.endStroke();
    const patch = this.undoStack.pop();
    if (!patch) return null;
    pasteRect(this.raster, patch.rect, patch.before);
    this.redoStack.push(patch);
    this.dirty = true;
    this.touched = true;
    return patch.rect;
  }

  redo(): CellRect | null {
    this.endStroke();
    const patch = this.redoStack.pop();
    if (!patch) return null;
    pasteRect(this.raster, patch.rect, patch.after);
    this.undoStack.push(patch);
    this.dirty = true;
    this.touched = true;
    return patch.rect;
  }

  /** A copy of the field to send to the server while painting carries on; counts as saved. */
  beginSave(): HeightRaster {
    this.dirty = false;
    return {
      width: this.raster.width,
      height: this.raster.height,
      data: this.raster.data.slice(),
    };
  }

  /** The server now holds the field that was last sent, as this version. */
  saved(version: number | null): void {
    this.baseVersion = version;
  }

  /** The save did not go through, so there is still something to save. */
  saveFailed(): void {
    this.dirty = true;
  }
}

/**
 * Turns a pointer's path into evenly spaced brush steps, so a fast drag paints as smoothly as a
 * slow one. Distances are measured in fractions of the map's longer side.
 */
export class StrokeWalker {
  private last: [number, number] | null = null;
  private carry = 0;

  constructor(
    private readonly size: { width: number; height: number },
    /** The gap between steps, as a fraction of the longer side. */
    private readonly spacing: number,
  ) {}

  /** Starts at a point; that point is the first step. */
  start(point: readonly [number, number]): [number, number][] {
    this.last = [point[0], point[1]];
    this.carry = 0;
    return [[point[0], point[1]]];
  }

  /** The steps from the last point to this one, none if it has not moved far enough. */
  moveTo(point: readonly [number, number]): [number, number][] {
    const last = this.last;
    if (!last) return this.start(point);
    const long = Math.max(this.size.width, this.size.height);
    const dx = (point[0] - last[0]) * this.size.width;
    const dy = (point[1] - last[1]) * this.size.height;
    const distance = Math.hypot(dx, dy) / long;
    const step = Math.max(this.spacing, 1e-6);
    const out: [number, number][] = [];
    let at = step - this.carry;
    while (at <= distance + 1e-12) {
      const t = distance === 0 ? 0 : at / distance;
      out.push([last[0] + (point[0] - last[0]) * t, last[1] + (point[1] - last[1]) * t]);
      at += step;
    }
    // How far the pointer has gone since the last step (a hair under zero if it just stepped).
    this.carry = Math.max(0, distance - (at - step));
    this.last = [point[0], point[1]];
    return out;
  }
}
