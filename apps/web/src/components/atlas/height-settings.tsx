import { ImageUp, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import type { AtlasMap } from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useDeleteHeight, useImportHeight } from '@/api/height-queries';
import { RangeField } from '@/components/atlas/range-field';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/inputs';
import { useReliefSettings } from '@/lib/use-relief-settings';
import { useWorld } from '@/lib/world-context';

/**
 * The Height section of map settings: bring in a heightmap picture, take the height away, and set
 * where the sea is and how steep the land looks. (Painting height is the Height tool.)
 */
export function HeightSettings({ map }: { map: AtlasMap }) {
  const { world } = useWorld();
  const importer = useImportHeight(world.id, map.id);
  const remover = useDeleteHeight(world.id, map.id);
  const { relief, change } = useReliefSettings(world.id, map, true);
  const [file, setFile] = useState<File | null>(null);
  const hasHeight = map.heightVersion != null;

  async function run() {
    if (!file) return;
    try {
      await importer.mutateAsync(file);
      toast.success('Height brought in.');
      setFile(null);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function remove() {
    try {
      await remover.mutateAsync();
      toast.success('Height removed.');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <section className="mb-4 space-y-3 rounded-lg border p-3">
      <Label htmlFor="settings-height">Height</Label>
      <p className="text-xs text-muted-foreground">
        Gives the map hills and valleys: shadows on the flat map and a 3D view. Paint it with the
        Height tool, or bring in a picture. A greyscale picture, lighter is higher — Azgaar’s
        heightmap export, Gaea, World Machine…
        {hasHeight ? ' A new picture replaces the height now on this map.' : ''}
      </p>
      <div className="flex items-center gap-2">
        <Input
          id="settings-height"
          type="file"
          accept="image/png,image/jpeg,image/webp,image/tiff,image/avif"
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
        />
        <Button
          type="button"
          variant="outline"
          disabled={!file || importer.isPending}
          onClick={() => void run()}
        >
          <ImageUp /> {importer.isPending ? 'Importing…' : 'Import height image…'}
        </Button>
      </div>
      <RangeField
        label="Sea level"
        min={0}
        max={1}
        step={0.01}
        value={relief.seaLevel}
        display={`${Math.round(relief.seaLevel * 100)}%`}
        onChange={(seaLevel) => change({ seaLevel })}
      />
      <RangeField
        label="Height exaggeration"
        min={0.1}
        max={10}
        step={0.1}
        value={relief.exaggeration}
        display={`${relief.exaggeration.toFixed(1)}×`}
        onChange={(exaggeration) => change({ exaggeration })}
      />
      {hasHeight ? (
        <ConfirmDialog
          trigger={
            <Button type="button" variant="outline" size="sm" className="text-destructive">
              <Trash2 /> Remove height
            </Button>
          }
          title="Remove the height?"
          description="The shading and the 3D view go away for everyone. Pins and shapes stay where they are."
          confirmLabel="Remove"
          onConfirm={remove}
        />
      ) : null}
    </section>
  );
}
