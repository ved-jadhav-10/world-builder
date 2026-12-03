import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { rasterFromBytes, rasterToBytes, type AtlasMap, type HeightRaster } from '@atlas/shared';
import { ApiError, apiUpload, viewAsHeader } from './client';

/*
 * A map's height field: raw little-endian Uint16 cells, sized by heightRasterSize(map). Players
 * get it with sea wherever fog still hides the map, so it is never cached across audiences.
 */

export const heightKeys = {
  height: (worldId: string, mapId: string, version: number | null) =>
    ['map-height', worldId, mapId, version] as const,
};

async function fetchHeight(worldId: string, mapId: string): Promise<HeightRaster> {
  const response = await fetch(`/api/worlds/${worldId}/maps/${mapId}/height`, {
    credentials: 'same-origin',
    headers: viewAsHeader(),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: string } | null;
    throw new ApiError(response.status, body?.message ?? response.statusText);
  }
  const width = Number(response.headers.get('x-height-width'));
  const height = Number(response.headers.get('x-height-height'));
  return rasterFromBytes(new Uint8Array(await response.arrayBuffer()), { width, height });
}

/** The height field of a map that has one (`heightVersion` set); disabled otherwise. */
export const useMapHeight = (worldId: string, map: AtlasMap | undefined, enabled = true) =>
  useQuery({
    queryKey: heightKeys.height(worldId, map?.id ?? '', map?.heightVersion ?? null),
    queryFn: () => fetchHeight(worldId, map!.id),
    enabled: enabled && !!map && map.heightVersion != null,
    staleTime: Infinity,
    gcTime: 60_000,
  });

function invalidateHeight(qc: ReturnType<typeof useQueryClient>, worldId: string, mapId: string) {
  void qc.invalidateQueries({ queryKey: ['maps', worldId] });
  void qc.invalidateQueries({ queryKey: ['map-height', worldId, mapId] });
}

/** Saves the whole field. The map's heightVersion goes up, which refetches the map. */
export function useSaveHeight(worldId: string, mapId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (raster: HeightRaster) => {
      const response = await fetch(`/api/worlds/${worldId}/maps/${mapId}/height`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/octet-stream', ...viewAsHeader() },
        body: new Blob([rasterToBytes(raster) as Uint8Array<ArrayBuffer>]),
      });
      const body = (await response.json().catch(() => null)) as {
        heightVersion?: number;
        message?: string;
      } | null;
      if (!response.ok) throw new ApiError(response.status, body?.message ?? response.statusText);
      return { heightVersion: body?.heightVersion ?? null };
    },
    onSuccess: ({ heightVersion }, raster) => {
      // Keep what was just painted as the cached field for the new version: no refetch flash.
      qc.setQueryData(heightKeys.height(worldId, mapId, heightVersion), raster);
      qc.setQueryData<AtlasMap>(['maps', worldId, 'one', mapId], (old) =>
        old ? { ...old, heightVersion } : old,
      );
      void qc.invalidateQueries({ queryKey: ['maps', worldId], exact: true });
    },
  });
}

/** A greyscale picture becomes the field: lighter is higher. */
export function useImportHeight(worldId: string, mapId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (image: File) => {
      const form = new FormData();
      form.set('image', image);
      return apiUpload<{ heightVersion: number }>(
        `/worlds/${worldId}/maps/${mapId}/height/import`,
        form,
      );
    },
    onSuccess: () => invalidateHeight(qc, worldId, mapId),
  });
}

export function useDeleteHeight(worldId: string, mapId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const response = await fetch(`/api/worlds/${worldId}/maps/${mapId}/height`, {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: viewAsHeader(),
      });
      if (!response.ok) throw new ApiError(response.status, response.statusText);
    },
    onSuccess: () => {
      // The field is gone: forget it rather than refetch it (that would only be a 404).
      qc.removeQueries({ queryKey: ['map-height', worldId, mapId] });
      void qc.invalidateQueries({ queryKey: ['maps', worldId] });
    },
  });
}
