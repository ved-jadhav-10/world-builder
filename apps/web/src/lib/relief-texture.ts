import { TILE_SIZE } from '@atlas/shared';
import { tileUrlTemplate } from '@/api/atlas-queries';
import { viewAsHeader } from '@/api/client';
import type { TileLevel } from './relief-geometry';

/*
 * The picture for the 3D view: one level of the map's tile pyramid, pieced together on a canvas.
 * Going through the tile route (rather than the original image) keeps fog right, because the
 * server paints it over the tiles a player is sent.
 */

/** The colour under any transparent edge of a picture, so a gap never turns black. */
const SHEET = '#efe6d2';
const CONCURRENCY = 8;

export interface ComposeOptions {
  worldId: string;
  mapId: string;
  imageVersion: number;
  level: TileLevel;
  signal?: AbortSignal;
  /** Called after each tile with how many are done and how many there are. */
  onProgress?: (done: number, total: number) => void;
}

export interface ComposedPicture {
  canvas: HTMLCanvasElement;
  /** Tiles that could not be fetched; those squares are left as blank sheet. */
  failed: number;
}

async function fetchTile(url: string, signal?: AbortSignal): Promise<ImageBitmap> {
  const response = await fetch(url, {
    credentials: 'same-origin',
    headers: viewAsHeader(),
    signal,
  });
  if (!response.ok) throw new Error(`Tile ${response.status}`);
  return createImageBitmap(await response.blob());
}

export async function composeMapPicture(options: ComposeOptions): Promise<ComposedPicture> {
  const { worldId, mapId, imageVersion, level, signal, onProgress } = options;
  const canvas = document.createElement('canvas');
  canvas.width = level.width;
  canvas.height = level.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No 2D canvas');
  context.fillStyle = SHEET;
  context.fillRect(0, 0, level.width, level.height);

  const template = tileUrlTemplate(worldId, mapId, imageVersion);
  const jobs: { x: number; y: number }[] = [];
  for (let y = 0; y < level.rows; y++) for (let x = 0; x < level.cols; x++) jobs.push({ x, y });

  let next = 0;
  let done = 0;
  let failed = 0;
  onProgress?.(0, jobs.length);

  async function worker() {
    while (next < jobs.length) {
      signal?.throwIfAborted();
      const { x, y } = jobs[next++]!;
      const url = template
        .replace('{z}', String(level.z))
        .replace('{x}', String(x))
        .replace('{y}', String(y));
      try {
        const bitmap = await fetchTile(url, signal);
        // The edge tiles are padded with transparency; the canvas is exactly the picture's size,
        // so the padding falls outside it.
        context!.drawImage(bitmap, x * TILE_SIZE, y * TILE_SIZE);
        bitmap.close();
      } catch (error) {
        if (signal?.aborted) throw error;
        failed++;
      }
      onProgress?.(++done, jobs.length);
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));
  return { canvas, failed };
}
