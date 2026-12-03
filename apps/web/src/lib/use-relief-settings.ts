import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { AtlasMap, Relief } from '@atlas/shared';
import { useUpdateMap } from '@/api/atlas-queries';
import { errorMessage } from '@/api/client';

/** How long a slider rests before its value is sent. */
const SAVE_DELAY_MS = 500;

const shadingKey = (mapId: string) => `atlas.shading.${mapId}`;

function readLocalShading(mapId: string): boolean | null {
  try {
    const raw = localStorage.getItem(shadingKey(mapId));
    return raw === null ? null : raw === '1';
  } catch {
    return null;
  }
}

/**
 * A map's relief settings as the page shows them. Editors' changes show at once and are saved a
 * moment later (many slider steps become one request). Everyone else can only switch the shading
 * on or off for themselves, which is remembered in this browser.
 */
export function useReliefSettings(worldId: string, map: AtlasMap, canEdit: boolean) {
  const update = useUpdateMap(worldId);
  const [drafts, setDrafts] = useState<Partial<Relief>>({});
  const [local, setLocal] = useState<boolean | null>(() => readLocalShading(map.id));
  const pending = useRef<Partial<Relief>>({});
  const timer = useRef(0);
  const mapId = map.id;
  const mutate = update.mutate;

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    const patch = pending.current;
    pending.current = {};
    if (Object.keys(patch).length === 0) return;
    mutate(
      { id: mapId, relief: patch },
      {
        onError: (error) => toast.error(errorMessage(error)),
        onSettled: () =>
          setDrafts((current) => {
            // Once sent, the saved map speaks for it; a newer value dragged since stays.
            const next = { ...current };
            for (const key of Object.keys(patch) as (keyof Relief)[]) {
              if (next[key] === patch[key]) delete next[key];
            }
            return next;
          }),
      },
    );
  }, [mutate, mapId]);

  // Whatever is waiting goes out when the page closes.
  useEffect(() => flush, [flush]);

  const change = useCallback(
    (patch: Partial<Relief>, now = false) => {
      if (!canEdit) return;
      setDrafts((current) => ({ ...current, ...patch }));
      pending.current = { ...pending.current, ...patch };
      window.clearTimeout(timer.current);
      if (now) flush();
      else timer.current = window.setTimeout(flush, SAVE_DELAY_MS);
    },
    [canEdit, flush],
  );

  const relief = useMemo<Relief>(() => ({ ...map.relief, ...drafts }), [map.relief, drafts]);

  const setShadingOn = useCallback(
    (on: boolean) => {
      if (canEdit) {
        change({ shadingOn: on }, true);
        return;
      }
      setLocal(on);
      try {
        localStorage.setItem(shadingKey(mapId), on ? '1' : '0');
      } catch {
        // Private windows can refuse storage; the choice then lasts until the page closes.
      }
    },
    [canEdit, change, mapId],
  );

  return {
    relief,
    change,
    shadingOn: canEdit ? relief.shadingOn : (local ?? relief.shadingOn),
    setShadingOn,
  };
}
