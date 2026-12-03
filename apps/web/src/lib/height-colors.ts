import { HEIGHT_MAX, seaLevelValue } from '@atlas/shared';

/*
 * Colours for showing height: a hypsometric tint (blues for water, then green, ochre and brown
 * up to snow) and the table that turns hillshade values into ink-washed multiply shadows.
 */

type Rgb = readonly [number, number, number];

/** Water, deepest first. */
const WATER: { at: number; color: Rgb }[] = [
  { at: 0, color: [22, 52, 98] },
  { at: 1, color: [96, 150, 190] },
];

/** Land, from the shore to the highest peak. `at` is 0 at sea level and 1 at the top. */
const LAND: { at: number; color: Rgb }[] = [
  { at: 0, color: [128, 168, 104] },
  { at: 0.22, color: [92, 150, 84] },
  { at: 0.45, color: [190, 176, 96] },
  { at: 0.65, color: [176, 128, 78] },
  { at: 0.85, color: [128, 92, 70] },
  { at: 1, color: [246, 244, 240] },
];

function ramp(stops: { at: number; color: Rgb }[], t: number): Rgb {
  if (t <= stops[0]!.at) return stops[0]!.color;
  for (let i = 1; i < stops.length; i++) {
    const to = stops[i]!;
    if (t <= to.at) {
      const from = stops[i - 1]!;
      const k = (t - from.at) / (to.at - from.at);
      return [
        Math.round(from.color[0] + (to.color[0] - from.color[0]) * k),
        Math.round(from.color[1] + (to.color[1] - from.color[1]) * k),
        Math.round(from.color[2] + (to.color[2] - from.color[2]) * k),
      ];
    }
  }
  return stops[stops.length - 1]!.color;
}

/**
 * The colour of one cell: `value` is the raw elevation (0..65535), `seaLevel` a fraction of that
 * range. Water gets lighter towards the shore; land runs green to ochre to brown to near white.
 */
export function hypsometricColor(value: number, seaLevel: number): Rgb {
  const sea = seaLevelValue(seaLevel);
  if (value <= sea) {
    const t = sea <= 0 ? 1 : Math.min(1, Math.max(0, value / sea));
    return ramp(WATER, t);
  }
  const t = (value - sea) / Math.max(1, HEIGHT_MAX - sea);
  return ramp(LAND, t);
}

/** How opaque the tint is laid over the picture. */
export const TINT_ALPHA = { water: 0.26, land: 0.4 } as const;

const pack = (color: Rgb, alpha: number) =>
  ((Math.round(alpha * 255) << 24) | (color[2] << 16) | (color[1] << 8) | color[0]) >>> 0;

export interface TintTables {
  /** Cells at or below this raw value are water. */
  sea: number;
  /** 256 colours from the seabed to the shore, then from the shore to the peak. Packed ABGR. */
  water: Uint32Array;
  land: Uint32Array;
}

/** The tint as lookup tables, so painting stays fast. */
export function tintTables(seaLevel: number): TintTables {
  const water = new Uint32Array(256);
  const land = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    water[i] = pack(ramp(WATER, i / 255), TINT_ALPHA.water);
    land[i] = pack(ramp(LAND, i / 255), TINT_ALPHA.land);
  }
  return { sea: seaLevelValue(seaLevel), water, land };
}

/** The packed colour of one cell, by its raw elevation. */
export function tintAt(tables: TintTables, value: number): number {
  const { sea } = tables;
  if (value <= sea) return tables.water[sea <= 0 ? 255 : Math.round((value / sea) * 255)]!;
  return tables.land[Math.round(((value - sea) / Math.max(1, HEIGHT_MAX - sea)) * 255)]!;
}

/** The darkest a shadow gets: a blue-black ink rather than plain black. */
const INK: Rgb = [30, 38, 64];

/**
 * Hillshade value (0..255, 255 = no shadow) to the colour that multiplies the picture there.
 * Fully shaded cells come out ink-coloured, so shadows read as wash rather than grey. Packed ABGR,
 * fully opaque; how strong the shadow is overall is the layer's opacity.
 */
export function shadeTable(): Uint32Array {
  const table = new Uint32Array(256);
  for (let shade = 0; shade < 256; shade++) {
    const dark = 1 - shade / 255;
    const r = Math.round(255 - (255 - INK[0]) * dark);
    const g = Math.round(255 - (255 - INK[1]) * dark);
    const b = Math.round(255 - (255 - INK[2]) * dark);
    table[shade] = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
  }
  return table;
}
