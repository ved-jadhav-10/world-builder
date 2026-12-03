import {
  azgaarToMap,
  heightRasterSize,
  type AzgaarCounts,
  type AzgaarMap,
  type HeightRaster,
} from '@atlas/shared';

/*
 * Helpers for the "Import from Azgaar" dialog: reading the picked files in the browser, and the
 * small pieces of logic around them (does the picture match the map, how to describe what was
 * found). The heavy lifting is `azgaarToMap` in the shared package.
 */

export interface Size {
  width: number;
  height: number;
}

/** How far apart the shapes of the picture and the Azgaar canvas may be (a fraction). */
export const ASPECT_TOLERANCE = 0.02;

/**
 * How different two shapes are, as a fraction of the first one's width-to-height ratio: 0 for the
 * same shape, 0.1 when one is 10% wider than the other.
 */
export function aspectDifference(a: Size, b: Size): number {
  const ratioA = a.width / a.height;
  const ratioB = b.width / b.height;
  return Math.abs(ratioA - ratioB) / Math.max(ratioA, ratioB);
}

/** True when the picture is a different shape from the Azgaar canvas, so items would be off. */
export const aspectMismatch = (picture: Size, azgaar: Size) =>
  aspectDifference(picture, azgaar) > ASPECT_TOLERANCE;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What was found, for the summary. Capitals count as towns; sorts with none are left out. */
export function countsSummary(counts: AzgaarCounts): { label: string; count: number }[] {
  const rows = [
    { label: plural(counts.countries, 'country', 'countries'), count: counts.countries },
    {
      label: plural(counts.capitals + counts.towns, 'town', 'towns'),
      count: counts.capitals + counts.towns,
    },
    { label: plural(counts.rivers, 'river', 'rivers'), count: counts.rivers },
    { label: plural(counts.roads, 'road', 'roads'), count: counts.roads },
    { label: plural(counts.markers, 'marker', 'markers'), count: counts.markers },
  ];
  return rows.filter((row) => row.count > 0);
}

/** Reads the Azgaar JSON text; anything that is not JSON gets a plain message. */
export function parseAzgaarText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(
      "That file isn't valid JSON. In Azgaar's generator choose Export, then JSON: Full.",
    );
  }
}

/** A parsed export: the items and facts now, and the height raster for whichever size is needed. */
export interface ParsedAzgaar {
  /** Everything but a real raster (it is 2 x 2 here); that is made by `rasterFor` once the map's size is known. */
  map: AzgaarMap;
  /** The height raster for a map of this size, made when the map exists and its size is known. */
  rasterFor: (mapSize: Size) => HeightRaster;
}

/**
 * Reads an Azgaar export. Throws an Error with a friendly message for anything that is not a
 * "Full" export. The raster is made later, once the map's real size is known (an SVG picture can
 * come out of the server at a size the browser could not tell).
 */
export function readAzgaar(json: unknown): ParsedAzgaar {
  const map = azgaarToMap(json, { rasterSize: { width: 2, height: 2 } });
  return {
    map,
    rasterFor: (mapSize) =>
      azgaarToMap(json, {
        rasterSize: heightRasterSize(mapSize.width, mapSize.height),
        maxItems: 0,
      }).raster,
  };
}

/** The natural size of a picture, read by the browser. Null when it can't be told (some SVGs). */
export function readPictureSize(file: File): Promise<Size | null> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(
        image.naturalWidth > 0 && image.naturalHeight > 0
          ? { width: image.naturalWidth, height: image.naturalHeight }
          : null,
      );
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(
        new Error("We couldn't read that picture. Export it from Azgaar as PNG, JPEG or SVG."),
      );
    };
    image.src = url;
  });
}

const BLANK_MIN_SIDE = 256;
const BLANK_MAX_SIDE = 8192;

/** The size of the blank canvas for a map with no picture: Azgaar's own, kept within what the server draws. */
export function blankCanvasSize(size: Size): Size {
  const long = Math.max(size.width, size.height);
  const short = Math.min(size.width, size.height);
  const scale = Math.max(BLANK_MIN_SIDE / short, Math.min(1, BLANK_MAX_SIDE / long));
  const clamp = (n: number) =>
    Math.min(BLANK_MAX_SIDE, Math.max(BLANK_MIN_SIDE, Math.round(n * scale)));
  return { width: clamp(size.width), height: clamp(size.height) };
}
