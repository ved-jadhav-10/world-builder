import { Check, CircleAlert, FileJson, ImagePlus, Loader2 } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { MAX_MAP_BYTES, type AtlasMap, type Visibility } from '@atlas/shared';
import {
  AZGAAR_STEPS,
  AzgaarImportError,
  useImportAzgaar,
  type AzgaarStep,
} from '@/api/azgaar-queries';
import { errorMessage } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Input, Label, NativeSelect } from '@/components/ui/inputs';
import {
  aspectMismatch,
  countsSummary,
  parseAzgaarText,
  readAzgaar,
  readPictureSize,
  type ParsedAzgaar,
  type Size,
} from '@/lib/azgaar-import';
import { cn } from '@/lib/utils';
import { useWorld } from '@/lib/world-context';

const PICTURE_ACCEPT = 'image/png,image/jpeg,image/svg+xml,.png,.jpg,.jpeg,.svg';
const MAX_JSON_BYTES = 150 * 1024 * 1024;
const LAYER_NAME = 'Azgaar';

const STEP_LABELS: Record<AzgaarStep, string> = {
  map: 'Creating the map',
  height: 'Saving the terrain',
  relief: 'Setting the sea level',
  items: 'Adding countries, towns, rivers and roads',
};
/** What was saved before this part failed, for the message after a failure. */
const STEP_FAILED: Record<AzgaarStep, string> = {
  map: "The map couldn't be created",
  height: "The map was created, but its terrain couldn't be saved",
  relief: "The map and terrain were saved, but the sea level couldn't be set",
  items: "The map and terrain were saved, but the places, rivers and countries couldn't be added",
};

interface Picked {
  file: File;
  /** Null when the browser could not tell the size (some SVGs). */
  size: Size | null;
}

/**
 * Brings in a map from Azgaar's Fantasy Map Generator: its terrain becomes the map's height field
 * (for 3D and shading), and its countries, towns, rivers, roads and markers become map items.
 * Everything is read in the browser; the server only receives the finished pieces.
 */
export function ImportAzgaarDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { world, base } = useWorld();
  const navigate = useNavigate();
  const importer = useImportAzgaar(world.id);

  const [parsed, setParsed] = useState<ParsedAzgaar | null>(null);
  const [jsonName, setJsonName] = useState('');
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [picture, setPicture] = useState<Picked | null>(null);
  const [name, setName] = useState('');
  const [visibility, setVisibility] = useState<Visibility>('gm');
  const [ownLayer, setOwnLayer] = useState(true);
  const [acceptMismatch, setAcceptMismatch] = useState(false);

  const [step, setStep] = useState<AzgaarStep | null>(null);
  const [failure, setFailure] = useState<{
    step: AzgaarStep;
    map: AtlasMap | null;
    message: string;
  } | null>(null);
  const running = importer.isPending;

  function reset() {
    setParsed(null);
    setJsonName('');
    setProblem(null);
    setPicture(null);
    setName('');
    setVisibility('gm');
    setOwnLayer(true);
    setAcceptMismatch(false);
    setStep(null);
    setFailure(null);
    importer.reset();
  }

  async function pickJson(file: File | null) {
    setParsed(null);
    setProblem(null);
    setJsonName(file?.name ?? '');
    if (!file) return;
    if (file.size > MAX_JSON_BYTES) {
      setProblem('That file is very large. Check that it is the JSON export from Azgaar.');
      return;
    }
    setReading(true);
    // Let the "Reading" message paint first: reading a big map takes a second or two.
    await new Promise((resolve) => setTimeout(resolve, 30));
    try {
      const result = readAzgaar(parseAzgaarText(await file.text()));
      setParsed(result);
      setName(result.map.name.slice(0, 120));
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'We could not read that file.');
    } finally {
      setReading(false);
    }
  }

  async function pickPicture(file: File | null) {
    setAcceptMismatch(false);
    if (!file) {
      setPicture(null);
      return;
    }
    if (file.size > MAX_MAP_BYTES) {
      toast.error('That picture is too large. Export a smaller one from Azgaar.');
      return;
    }
    try {
      setPicture({ file, size: await readPictureSize(file) });
    } catch (error) {
      setPicture(null);
      toast.error(errorMessage(error));
    }
  }

  const mismatch = !!parsed && !!picture?.size && aspectMismatch(picture.size, parsed.map.size);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!parsed || running) return;
    setFailure(null);
    setStep('map');
    try {
      const map = await importer.mutateAsync({
        input: {
          name: name.trim(),
          picture: picture?.file ?? null,
          azgaarSize: parsed.map.size,
          seaLevel: parsed.map.seaLevel,
          items: parsed.map.items,
          rasterFor: parsed.rasterFor,
          visibility,
          layerName: ownLayer ? LAYER_NAME : null,
        },
        onStep: setStep,
      });
      onOpenChange(false);
      reset();
      toast.success(`Imported ${map.name}. The map is getting ready for zooming.`);
      void navigate(`${base}/atlas/${map.id}`);
    } catch (error) {
      if (error instanceof AzgaarImportError) {
        setFailure({ step: error.step, map: error.map, message: error.message });
      } else {
        setFailure({ step: step ?? 'map', map: null, message: errorMessage(error) });
      }
    }
  }

  const canImport =
    !!parsed && !!name.trim() && !running && !reading && (!mismatch || acceptMismatch);
  const showProgress = step !== null && (running || failure !== null);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (running) return;
        onOpenChange(next);
        if (!next) reset();
      }}
    >
      <DialogContent
        className="max-w-lg"
        title="Import from Azgaar"
        description="In Azgaar's Fantasy Map Generator choose Export, then JSON: Full, and Export, then Image, then PNG. Bring both here; the picture is optional."
      >
        <form onSubmit={onSubmit} className="space-y-4">
          {showProgress ? (
            <ProgressList step={step} failure={failure} />
          ) : (
            <>
              <FilePicker
                id="azgaar-json"
                label="Azgaar JSON (Full)"
                accept=".json,application/json"
                icon={<FileJson className="size-5 shrink-0 text-muted-foreground" />}
                chosen={jsonName}
                empty="Choose the .json file…"
                onPick={(file) => void pickJson(file)}
              />
              {reading ? (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" /> Reading the map…
                </p>
              ) : null}
              {problem ? <Notice tone="error">{problem}</Notice> : null}

              {parsed ? (
                <>
                  <FilePicker
                    id="azgaar-picture"
                    label="Map picture (optional)"
                    accept={PICTURE_ACCEPT}
                    icon={<ImagePlus className="size-5 shrink-0 text-muted-foreground" />}
                    chosen={picture?.file.name ?? ''}
                    empty="Choose the PNG, JPEG or SVG…"
                    onPick={(file) => void pickPicture(file)}
                  />
                  <p className="-mt-2 text-xs text-muted-foreground">
                    {picture
                      ? 'The picture becomes the map. The terrain and places are laid over it.'
                      : 'Without a picture you get a plain canvas, and the terrain shows in 3D and shading.'}
                  </p>
                  {mismatch && parsed && picture?.size ? (
                    <Notice tone="warning">
                      <p>
                        This picture is {picture.size.width} x {picture.size.height}, but the Azgaar
                        map is {parsed.map.size.width} x {parsed.map.size.height}. They are
                        different shapes, so towns and rivers would land in the wrong places. Export
                        the picture again from the same map.
                      </p>
                      <label className="mt-2 flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={acceptMismatch}
                          onChange={(event) => setAcceptMismatch(event.target.checked)}
                        />
                        Continue anyway
                      </label>
                    </Notice>
                  ) : null}

                  <div className="space-y-1.5">
                    <Label htmlFor="azgaar-name">Name</Label>
                    <Input
                      id="azgaar-name"
                      required
                      maxLength={120}
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                    />
                  </div>

                  <Summary parsed={parsed} />

                  <div className="space-y-1.5">
                    <Label htmlFor="azgaar-visibility">Who can see it</Label>
                    <NativeSelect
                      id="azgaar-visibility"
                      value={visibility}
                      onChange={(event) => setVisibility(event.target.value as Visibility)}
                    >
                      <option value="gm">Only me (the GM)</option>
                      <option value="player">Players too</option>
                    </NativeSelect>
                  </div>
                  <label className="flex items-center gap-1.5 text-sm">
                    <input
                      type="checkbox"
                      checked={ownLayer}
                      onChange={(event) => setOwnLayer(event.target.checked)}
                    />
                    Put the items on their own layer ({LAYER_NAME}), so they can be switched off
                  </label>
                </>
              ) : null}
            </>
          )}

          <DialogFooter>
            {failure ? (
              <>
                {failure.map ? (
                  <Button
                    type="button"
                    onClick={() => {
                      const id = failure.map!.id;
                      onOpenChange(false);
                      reset();
                      void navigate(`${base}/atlas/${id}`);
                    }}
                  >
                    Open the map
                  </Button>
                ) : (
                  <Button
                    type="button"
                    onClick={() => {
                      setFailure(null);
                      setStep(null);
                    }}
                  >
                    Back
                  </Button>
                )}
              </>
            ) : (
              <Button type="submit" disabled={!canImport}>
                {running ? 'Importing…' : 'Import'}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function FilePicker({
  id,
  label,
  accept,
  icon,
  chosen,
  empty,
  onPick,
}: {
  id: string;
  label: string;
  accept: string;
  icon: ReactNode;
  chosen: string;
  empty: string;
  onPick: (file: File | null) => void;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <label
        htmlFor={id}
        className="flex cursor-pointer items-center gap-3 rounded-md border border-dashed bg-card px-3 py-3 text-sm hover:border-primary/50"
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{chosen || empty}</span>
      </label>
      <input
        id={id}
        type="file"
        accept={accept}
        className="sr-only"
        onChange={(event) => onPick(event.target.files?.[0] ?? null)}
      />
    </div>
  );
}

function Notice({ tone, children }: { tone: 'error' | 'warning'; children: ReactNode }) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'flex gap-2 rounded-md border px-3 py-2 text-sm',
        tone === 'error'
          ? 'border-destructive/40 bg-destructive/5 text-destructive'
          : 'border-amber-500/40 bg-amber-500/10 text-foreground',
      )}
    >
      <CircleAlert className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** What the file holds, and anything that had to be left out. */
function Summary({ parsed }: { parsed: ParsedAzgaar }) {
  const rows = countsSummary(parsed.map.counts);
  return (
    <div className="rounded-md border bg-card px-3 py-2 text-sm" data-testid="azgaar-summary">
      <p className="font-medium">Found in this map</p>
      <p className="text-muted-foreground">
        {rows.length > 0 ? rows.map((row) => row.label).join(', ') : 'No places or rivers'}
      </p>
      {parsed.map.skipped.length > 0 ? (
        <details className="mt-1.5 text-muted-foreground">
          <summary className="cursor-pointer text-xs">
            {parsed.map.skipped.length} {parsed.map.skipped.length === 1 ? 'note' : 'notes'} about
            what is left out
          </summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
            {parsed.map.skipped.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function ProgressList({
  step,
  failure,
}: {
  step: AzgaarStep | null;
  failure: { step: AzgaarStep; message: string } | null;
}) {
  const current = step ? AZGAAR_STEPS.indexOf(step) : -1;
  return (
    <div className="space-y-3">
      <ol className="space-y-2 text-sm">
        {AZGAAR_STEPS.map((item, index) => {
          const failed = failure?.step === item;
          const done = index < current;
          return (
            <li key={item} className="flex items-center gap-2">
              {failed ? (
                <CircleAlert className="size-4 text-destructive" />
              ) : done ? (
                <Check className="size-4 text-primary" />
              ) : index === current ? (
                <Loader2 className="size-4 animate-spin text-primary" />
              ) : (
                <span className="size-4 rounded-full border" />
              )}
              <span className={cn(index > current && 'text-muted-foreground')}>
                {STEP_LABELS[item]}
              </span>
            </li>
          );
        })}
      </ol>
      {failure ? (
        <Notice tone="error">
          <p>
            {STEP_FAILED[failure.step]}: {failure.message}
          </p>
        </Notice>
      ) : null}
    </div>
  );
}
