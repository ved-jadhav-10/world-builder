import { Mountain, Redo2, Undo2 } from 'lucide-react';
import type { BrushKind } from '@atlas/shared';
import { RangeField } from '@/components/atlas/range-field';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/misc';
import type { BrushSettings } from '@/lib/height-editor';
import type { SaveStatus } from '@/lib/use-height-painter';

const BRUSHES: { kind: BrushKind; label: string; help: string }[] = [
  { kind: 'raise', label: 'Raise', help: 'Lifts the land. Hold still to build it higher.' },
  { kind: 'lower', label: 'Lower', help: 'Digs the land down.' },
  { kind: 'smooth', label: 'Smooth', help: 'Softens rough ground.' },
  { kind: 'flatten', label: 'Flatten', help: 'Levels to the height where the stroke began.' },
  { kind: 'sea', label: 'Sea', help: 'Sinks land to the waterline.' },
];

/**
 * The side panel for the Height tool: which brush, how big and how strong, undo and redo, and a
 * quiet note of whether the work is saved.
 */
export function HeightPanel({
  brush,
  onBrush,
  tintOn,
  onTint,
  hasHeight,
  loading,
  status,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
}: {
  brush: BrushSettings;
  onBrush: (brush: BrushSettings) => void;
  tintOn: boolean;
  onTint: (on: boolean) => void;
  /** Whether the map already has a height field saved. */
  hasHeight: boolean;
  loading: boolean;
  status: SaveStatus;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
}) {
  const current = BRUSHES.find((b) => b.kind === brush.kind)!;
  return (
    <div className="space-y-5 p-4">
      <div className="flex items-start gap-2">
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border bg-card text-muted-foreground">
          <Mountain className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="font-serif text-lg font-semibold">Height</h2>
          <p className="text-xs text-muted-foreground">
            Drag to paint. Scroll to zoom. Hold Space and drag to move the map.
          </p>
        </div>
        <span
          role="status"
          aria-live="polite"
          className="mt-1 flex shrink-0 items-center gap-1 text-xs text-muted-foreground"
        >
          {status === 'saving' ? (
            <>
              <Spinner className="size-3" /> Saving…
            </>
          ) : status === 'saved' ? (
            'Saved'
          ) : status === 'error' ? (
            <span className="text-destructive">Not saved</span>
          ) : null}
        </span>
      </div>

      {loading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner /> Loading the height…
        </p>
      ) : (
        <>
          {!hasHeight ? (
            <p className="rounded-lg border bg-card p-3 text-sm text-muted-foreground">
              This map has no height yet. It starts as open sea; raise some land.
            </p>
          ) : null}

          <section aria-label="Brush" className="space-y-2">
            <div role="group" aria-label="Brush" className="grid grid-cols-3 gap-1.5">
              {BRUSHES.map(({ kind, label }) => (
                <Button
                  key={kind}
                  size="sm"
                  variant={brush.kind === kind ? 'default' : 'outline'}
                  aria-pressed={brush.kind === kind}
                  onClick={() => onBrush({ ...brush, kind })}
                >
                  {label}
                </Button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">{current.help}</p>
          </section>

          <RangeField
            label="Size"
            min={1}
            max={100}
            step={1}
            value={brush.size}
            onChange={(size) => onBrush({ ...brush, size })}
          />
          <RangeField
            label="Strength"
            min={0.05}
            max={1}
            step={0.05}
            value={brush.strength}
            display={`${Math.round(brush.strength * 100)}%`}
            onChange={(strength) => onBrush({ ...brush, strength })}
          />

          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled={!canUndo} onClick={onUndo}>
              <Undo2 /> Undo
            </Button>
            <Button size="sm" variant="outline" disabled={!canRedo} onClick={onRedo}>
              <Redo2 /> Redo
            </Button>
          </div>

          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={tintOn}
              onChange={(event) => onTint(event.target.checked)}
            />
            <span>
              Show height
              <span className="block text-xs text-muted-foreground">
                Tints the map by height while you paint: blues for water, then green up to white.
              </span>
            </span>
          </label>
        </>
      )}
    </div>
  );
}
