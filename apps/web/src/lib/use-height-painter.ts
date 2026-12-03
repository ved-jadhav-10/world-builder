import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  emptyRaster,
  heightRasterSize,
  resizeRaster,
  type AtlasMap,
  type HeightRaster,
  type Relief,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useMapHeight, useSaveHeight } from '@/api/height-queries';
import { DEFAULT_BRUSH, HeightEditor, type BrushSettings } from '@/lib/height-editor';
import type { HeightPainter } from '@/lib/height-paint';

/** A pause this long after the last stroke saves the field. */
const AUTOSAVE_MS = 1200;

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

/**
 * A map's height field for the page: the raster to show, and, while the Height tool is on, the
 * editor that paints it, undo and redo, and a quiet autosave a moment after the last stroke.
 */
export function useHeightField({
  worldId,
  map,
  relief,
  canEdit,
  active,
}: {
  worldId: string;
  map: AtlasMap;
  relief: Relief;
  /** Whether this person may paint at all. */
  canEdit: boolean;
  /** Whether the Height tool is on. */
  active: boolean;
}) {
  const query = useMapHeight(worldId, map);
  const save = useSaveHeight(worldId, map.id);
  const [editor, setEditor] = useState<HeightEditor | null>(null);
  const [brush, setBrush] = useState<BrushSettings>(DEFAULT_BRUSH);
  const [tintOn, setTintOn] = useState(true);
  const [result, setResult] = useState<'idle' | 'saved' | 'error'>('idle');
  const [rev, bumpRev] = useReducer((n: number) => n + 1, 0);
  const [, refresh] = useReducer((n: number) => n + 1, 0);

  const editorRef = useRef(editor);
  useEffect(() => {
    editorRef.current = editor;
  });
  const saving = useRef(false);
  const timer = useRef(0);
  const again = useRef<() => Promise<void>>(async () => {});
  const { mutateAsync } = save;

  const saveNow = useCallback(async () => {
    window.clearTimeout(timer.current);
    const current = editorRef.current;
    if (!current || !current.dirty || saving.current) return;
    saving.current = true;
    let ok = false;
    try {
      const { heightVersion } = await mutateAsync(current.beginSave());
      current.saved(heightVersion);
      setResult('saved');
      ok = true;
    } catch (error) {
      current.saveFailed();
      setResult('error');
      toast.error(errorMessage(error));
    } finally {
      saving.current = false;
    }
    // More was painted while that went out; the next pause sends it. (After a failure, the next
    // stroke tries again rather than this looping.)
    if (ok && current.dirty)
      timer.current = window.setTimeout(() => void again.current(), AUTOSAVE_MS);
  }, [mutateAsync]);
  useEffect(() => {
    again.current = saveNow;
  });

  const scheduleSave = useCallback(
    (delay = AUTOSAVE_MS) => {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void saveNow(), delay);
    },
    [saveNow],
  );

  // Start an editor when the tool opens, and let go of it when the field was changed elsewhere
  // (an import, or the height removed) and there is nothing of ours waiting to be saved.
  const serverRaster = query.data;
  const heightVersion = map.heightVersion;
  if (
    editor &&
    (!canEdit || (editor.baseVersion !== heightVersion && !editor.dirty && !save.isPending))
  ) {
    setEditor(null);
  } else if (!editor && canEdit && active && (heightVersion == null || serverRaster)) {
    const size = heightRasterSize(map.width, map.height);
    if (heightVersion == null || !serverRaster) {
      setEditor(new HeightEditor(emptyRaster(size, relief.seaLevel), null));
    } else {
      const same = serverRaster.width === size.width && serverRaster.height === size.height;
      setEditor(
        new HeightEditor(
          same ? copyOf(serverRaster) : resizeRaster(serverRaster, size),
          heightVersion,
        ),
      );
    }
  }

  // Leaving the tool, or the page, saves what is waiting.
  useEffect(() => {
    if (!active) scheduleSave(0);
  }, [active, scheduleSave]);
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      void again.current();
    },
    [],
  );
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (editorRef.current?.dirty || saving.current) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  const onStrokeEnd = useCallback(() => {
    refresh();
    if (editorRef.current?.dirty) {
      setResult('idle');
      scheduleSave();
    }
  }, [scheduleSave]);

  const undo = useCallback(() => {
    if (editorRef.current?.undo()) {
      bumpRev();
      onStrokeEnd();
    }
  }, [onStrokeEnd]);
  const redo = useCallback(() => {
    if (editorRef.current?.redo()) {
      bumpRev();
      onStrokeEnd();
    }
  }, [onStrokeEnd]);

  // What to show: the painted field once there is one, else what the server sent.
  const shown: HeightRaster | null =
    editor && (active || editor.touched || heightVersion != null)
      ? editor.raster
      : (serverRaster ?? null);

  const painter = useMemo<HeightPainter | null>(
    () =>
      canEdit && active && editor
        ? { editor, brush, seaLevel: relief.seaLevel, onStrokeEnd }
        : null,
    [canEdit, active, editor, brush, relief.seaLevel, onStrokeEnd],
  );

  return {
    /** The field to shade; null for a map with none. */
    raster: shown,
    /** Bumps when undo or redo changed the field in place. */
    rev,
    /** The saved field is still on its way. */
    loading: heightVersion != null && query.isPending,
    painter,
    brush,
    setBrush,
    tintOn,
    setTintOn,
    status: (save.isPending ? 'saving' : editor ? result : 'idle') as SaveStatus,
    canUndo: editor?.canUndo ?? false,
    canRedo: editor?.canRedo ?? false,
    undo,
    redo,
  };
}

const copyOf = (raster: HeightRaster): HeightRaster => ({
  width: raster.width,
  height: raster.height,
  data: raster.data.slice(),
});
