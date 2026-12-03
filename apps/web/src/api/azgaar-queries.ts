import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  rasterToBytes,
  type AtlasMap,
  type AzgaarItem,
  type HeightRaster,
  type Visibility,
} from '@atlas/shared';
import { blankCanvasSize, type Size } from '@/lib/azgaar-import';
import { ApiError, api, apiUpload, viewAsHeader } from './client';

/** The parts of an Azgaar import, in the order they run. */
export const AZGAAR_STEPS = ['map', 'height', 'relief', 'items'] as const;
export type AzgaarStep = (typeof AZGAAR_STEPS)[number];

export interface AzgaarImportInput {
  name: string;
  /** The picture exported from Azgaar; without it the map is a blank canvas of Azgaar's size. */
  picture: File | null;
  azgaarSize: Size;
  seaLevel: number;
  items: AzgaarItem[];
  /** The raster for the map as it was made; its size is only known once the map exists. */
  rasterFor: (mapSize: Size) => HeightRaster;
  /** Who sees the map and what was brought in. */
  visibility: Visibility;
  /** Gather the items on a layer of this name, so they can be switched off together. */
  layerName: string | null;
}

/** An import that stopped part-way: which part, and the map as far as it got (kept, not deleted). */
export class AzgaarImportError extends Error {
  constructor(
    public readonly step: AzgaarStep,
    public readonly map: AtlasMap | null,
    message: string,
  ) {
    super(message);
  }
}

async function putHeight(worldId: string, mapId: string, raster: HeightRaster) {
  const response = await fetch(`/api/worlds/${worldId}/maps/${mapId}/height`, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/octet-stream', ...viewAsHeader() },
    body: new Blob([rasterToBytes(raster) as Uint8Array<ArrayBuffer>]),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: string } | null;
    throw new ApiError(response.status, body?.message ?? response.statusText);
  }
}

const reason = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong';

/**
 * Makes a map from an Azgaar export: the map (the picture, or a blank canvas), its height
 * field, the sea level and then the places, rivers and countries. The map row exists as soon as
 * it is created, even while its tiles are cut, so the rest can follow straight away. If a part
 * fails the map stays as it is and the error says which part.
 */
export async function runAzgaarImport(
  worldId: string,
  input: AzgaarImportInput,
  onStep: (step: AzgaarStep) => void,
): Promise<AtlasMap> {
  let map: AtlasMap | null = null;
  let step: AzgaarStep = 'map';
  try {
    onStep('map');
    if (input.picture) {
      const form = new FormData();
      form.set('name', input.name);
      form.set('visibility', input.visibility);
      form.set('image', input.picture);
      map = await apiUpload<AtlasMap>(`/worlds/${worldId}/maps`, form);
    } else {
      map = await api<AtlasMap>('POST', `/worlds/${worldId}/maps/blank`, {
        name: input.name,
        visibility: input.visibility,
        size: blankCanvasSize(input.azgaarSize),
      });
    }

    step = 'height';
    onStep(step);
    await putHeight(worldId, map.id, input.rasterFor({ width: map.width, height: map.height }));

    step = 'relief';
    onStep(step);
    await api('PATCH', `/worlds/${worldId}/maps/${map.id}`, {
      relief: { seaLevel: input.seaLevel },
    });

    step = 'items';
    onStep(step);
    await api('POST', `/worlds/${worldId}/maps/${map.id}/import/items`, {
      items: input.items,
      visibility: input.visibility,
      ...(input.layerName ? { layerName: input.layerName } : {}),
    });
    return map;
  } catch (error) {
    throw new AzgaarImportError(step, map, reason(error));
  }
}

export function useImportAzgaar(worldId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      input,
      onStep,
    }: {
      input: AzgaarImportInput;
      onStep: (step: AzgaarStep) => void;
    }) => runAzgaarImport(worldId, input, onStep),
    // Whether it finished or stopped part-way, there is a map now (or not): refresh the lists.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['maps', worldId] });
      void qc.invalidateQueries({ queryKey: ['map-features', worldId] });
      void qc.invalidateQueries({ queryKey: ['map-layers', worldId] });
      void qc.invalidateQueries({ queryKey: ['entity-maps', worldId] });
      void qc.invalidateQueries({ queryKey: ['atlas-search', worldId] });
    },
  });
}
