import type { HeightRaster } from '@atlas/shared';

/*
 * An 8-bit greyscale picture has only 256 heights, so stretched to 16 bits it is a staircase:
 * long flat runs with a step between them, which the shading draws as terraces and noise. But
 * the true height behind each pixel is only known to within half a step. So the field is
 * smoothed, and after each smoothing every cell is pulled back into the half step either side
 * of what the picture said. A gentle slope that was cut into stairs comes back as a slope; a
 * real cliff (steps far bigger than one level) is not softened beyond that half step.
 */

/** One grey level of an 8-bit picture, in 16-bit units. */
const LEVEL = 65535 / 255;
/** How far a cell may drift from the picture's value: half a level, and a hair more. */
const SLACK = LEVEL * 0.55;
const ROUNDS = 4;
const RADIUS = 3;

/** A box blur along one line, edges repeated, in place. */
function boxLine(line: Float32Array, scratch: Float32Array, length: number, radius: number) {
  const window = 2 * radius + 1;
  let sum = line[0]! * (radius + 1);
  for (let k = 1; k <= radius; k++) sum += line[Math.min(length - 1, k)]!;
  for (let k = 0; k < length; k++) {
    scratch[k] = sum / window;
    sum += line[Math.min(length - 1, k + radius + 1)]! - line[Math.max(0, k - radius)]!;
  }
  line.set(scratch.subarray(0, length));
}

/**
 * Smooths an 8-bit-sourced field in place, keeping every cell within half a level of its start.
 * `sea` is the raw sea level: a cell above it stays above and one at or below it stays there, so
 * the coast does not move.
 */
export function dequantise(raster: HeightRaster, sea: number): void {
  const { width, height, data } = raster;
  const count = width * height;
  const low = new Float32Array(count);
  const high = new Float32Array(count);
  const field = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const value = data[i]!;
    field[i] = value;
    const land = value > sea;
    low[i] = Math.max(land ? sea + 1 : 0, value - SLACK);
    high[i] = Math.min(land ? 65535 : sea, value + SLACK);
  }
  const rowLine = new Float32Array(width);
  const colLine = new Float32Array(height);
  const scratch = new Float32Array(Math.max(width, height));
  for (let round = 0; round < ROUNDS; round++) {
    for (let pass = 0; pass < 2; pass++) {
      for (let y = 0; y < height; y++) {
        const base = y * width;
        rowLine.set(field.subarray(base, base + width));
        boxLine(rowLine, scratch, width, RADIUS);
        field.set(rowLine, base);
      }
      for (let x = 0; x < width; x++) {
        for (let y = 0; y < height; y++) colLine[y] = field[y * width + x]!;
        boxLine(colLine, scratch, height, RADIUS);
        for (let y = 0; y < height; y++) field[y * width + x] = colLine[y]!;
      }
    }
    for (let i = 0; i < count; i++) {
      field[i] = Math.min(high[i]!, Math.max(low[i]!, field[i]!));
    }
  }
  for (let i = 0; i < count; i++) data[i] = Math.round(field[i]!);
}
