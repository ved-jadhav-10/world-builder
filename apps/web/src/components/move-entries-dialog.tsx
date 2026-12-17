import { TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import {
  exposedFieldKeys,
  fieldKindsCompatible,
  FIELD_TYPE_LABELS,
  suggestFieldMapping,
  type EntityMoveInput,
  type EntityType,
  type FieldMapping,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useMoveEntities, useMovePreview } from '@/api/queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { NativeSelect } from '@/components/ui/inputs';
import { Spinner } from '@/components/ui/misc';
import { useWorld } from '@/lib/world-context';

const noun = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'entry' : 'entries'}`;

/**
 * Moves entries of one type to another. After picking the type, each field that has a value in
 * any of the entries is matched to a field of the new type, or left out. What would be lost is
 * counted before anything happens, and left-out values can be kept in the article as a note.
 */
export function MoveEntriesDialog({
  ids,
  sourceTypeId,
  trigger,
  onDone,
}: {
  ids: string[];
  sourceTypeId: string;
  trigger: ReactNode;
  /** Called after the entries have moved. */
  onDone?: (targetTypeId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent
        className="max-w-2xl"
        title={`Move ${noun(ids.length)} to another type`}
        description="Tags, links, pictures and dates stay with the entries. Pick where each field’s value goes."
      >
        {open ? (
          <MoveForm
            ids={ids}
            sourceTypeId={sourceTypeId}
            onDone={(targetTypeId) => {
              setOpen(false);
              onDone?.(targetTypeId);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function MoveForm({
  ids,
  sourceTypeId,
  onDone,
}: {
  ids: string[];
  sourceTypeId: string;
  onDone: (targetTypeId: string) => void;
}) {
  const { world, types, typeById } = useWorld();
  const move = useMoveEntities(world.id);
  const source = typeById.get(sourceTypeId);
  const [targetId, setTargetId] = useState('');
  const [mapping, setMapping] = useState<FieldMapping>({});
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [keepLeftOut, setKeepLeftOut] = useState(true);
  const target = typeById.get(targetId);

  // The preview is told every exposed field is confirmed: it only counts, and the real move is
  // held back until each one is confirmed here.
  const exposed =
    source && target ? exposedFieldKeys(source.fieldSchema, target.fieldSchema, mapping) : [];
  const preview = useMovePreview(
    world.id,
    target
      ? { ids, targetTypeId: target.id, mapping, revealGmOnly: exposed, keepLeftOut, dryRun: true }
      : null,
  );
  if (!source) return null;

  const unconfirmed = exposed.filter((key) => !revealed.has(key));
  const otherTypes = types.filter((type) => type.id !== sourceTypeId);

  function chooseTarget(id: string) {
    setTargetId(id);
    const next = typeById.get(id);
    setMapping(next ? suggestFieldMapping(source!.fieldSchema, next.fieldSchema) : {});
    setRevealed(new Set());
  }

  /** A target field takes one source field at a time: choosing it frees the one that had it. */
  function chooseField(key: string, to: string) {
    setMapping((current) => {
      const next: FieldMapping = { ...current };
      if (to) for (const other of Object.keys(next)) if (next[other] === to) next[other] = null;
      next[key] = to || null;
      return next;
    });
  }

  async function submit() {
    if (!target) return;
    const input: EntityMoveInput = {
      ids,
      targetTypeId: target.id,
      mapping,
      revealGmOnly: exposed.filter((key) => revealed.has(key)),
      keepLeftOut,
    };
    try {
      await move.mutateAsync(input);
      toast.success(`${noun(ids.length)} moved to ${target.name}`);
      onDone(target.id);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  const report = preview.data;
  const losses = (report?.fields ?? []).filter((field) => field.leftOut > 0);
  return (
    <div className="space-y-5">
      <div className="space-y-1.5">
        <label htmlFor="move-target" className="text-sm font-medium">
          Move to
        </label>
        <NativeSelect
          id="move-target"
          value={targetId}
          onChange={(event) => chooseTarget(event.target.value)}
        >
          <option value="">Choose a type…</option>
          {otherTypes.map((type) => (
            <option key={type.id} value={type.id}>
              {type.name}
            </option>
          ))}
        </NativeSelect>
      </div>

      {target ? (
        <>
          <section aria-label="Field mapping" className="space-y-2">
            <h3 className="text-sm font-medium">Fields</h3>
            {preview.isPending ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner /> Looking at the values…
              </div>
            ) : preview.isError ? (
              <p role="alert" className="text-sm text-destructive">
                {errorMessage(preview.error)}
              </p>
            ) : report && report.fields.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                None of these entries has a value in a field, so only the type changes.
              </p>
            ) : (
              <ul className="divide-y divide-border/60 rounded-lg border">
                {(report?.fields ?? []).map((row) => (
                  <MappingRow
                    key={row.key}
                    label={row.label}
                    typeLabel={FIELD_TYPE_LABELS[row.type]}
                    gmOnly={row.gmOnly}
                    heldBack={source.fieldSchema.some(
                      (field) =>
                        field.key === row.key &&
                        (field.revealChapterId !== undefined || field.revealDay !== undefined),
                    )}
                    filled={row.filled}
                    total={ids.length}
                    value={mapping[row.key] ?? ''}
                    options={target.fieldSchema.filter((field) =>
                      fieldKindsCompatible(row.type, field.type),
                    )}
                    exposed={exposed.includes(row.key)}
                    confirmed={revealed.has(row.key)}
                    onChange={(to) => chooseField(row.key, to)}
                    onConfirm={(on) =>
                      setRevealed((current) => {
                        const next = new Set(current);
                        if (on) next.add(row.key);
                        else next.delete(row.key);
                        return next;
                      })
                    }
                  />
                ))}
              </ul>
            )}
          </section>

          {losses.length > 0 ? (
            <section aria-label="What will not carry over" className="space-y-1 text-sm">
              {losses.map((field) => (
                <p key={field.key}>
                  {noun(field.leftOut)} {field.leftOut === 1 ? 'has' : 'have'}{' '}
                  {field.leftOut === 1 ? 'a value' : 'values'} in <strong>{field.label}</strong>,
                  which will be {keepLeftOut ? 'kept as a note in the article instead' : 'dropped'}.
                </p>
              ))}
            </section>
          ) : null}

          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={keepLeftOut}
              onChange={(event) => setKeepLeftOut(event.target.checked)}
              className="mt-0.5 size-4 accent-primary"
            />
            <span>
              Keep left-out values in the article as a note at the end
              <span className="block text-xs text-muted-foreground">
                Values from GM-only fields go in a GM-only block of the note, and values held back
                until a chapter wait for that chapter there too.
              </span>
            </span>
          </label>

          {report && report.warnings.length > 0 ? (
            <ul className="space-y-1 text-sm text-muted-foreground">
              {report.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}

      <DialogFooter className="mt-0 items-center">
        {unconfirmed.length > 0 ? (
          <span role="alert" className="mr-auto text-xs text-destructive">
            Confirm the fields above, or leave them out.
          </span>
        ) : null}
        <Button
          onClick={() => void submit()}
          disabled={
            !target ||
            preview.isPending ||
            preview.isError ||
            unconfirmed.length > 0 ||
            move.isPending
          }
        >
          {move.isPending ? <Spinner /> : null} Move {noun(ids.length)}
        </Button>
      </DialogFooter>
    </div>
  );
}

function MappingRow({
  label,
  typeLabel,
  gmOnly,
  heldBack,
  filled,
  total,
  value,
  options,
  exposed,
  confirmed,
  onChange,
  onConfirm,
}: {
  label: string;
  typeLabel: string;
  gmOnly: boolean;
  heldBack: boolean;
  filled: number;
  total: number;
  value: string;
  options: EntityType['fieldSchema'];
  exposed: boolean;
  confirmed: boolean;
  onChange: (to: string) => void;
  onConfirm: (on: boolean) => void;
}) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-2.5">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">
          {label}
          {gmOnly ? (
            <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground">
              GM only
            </span>
          ) : heldBack ? (
            <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground">
              Held back for wiki readers
            </span>
          ) : null}
        </p>
        <p className="text-xs text-muted-foreground">
          {typeLabel} ·{' '}
          {filled === total ? 'every entry has a value' : `${filled} of ${total} have a value`}
        </p>
      </div>
      <NativeSelect
        aria-label={`Where ${label} goes`}
        className="w-auto min-w-44"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Leave out</option>
        {options.map((field) => (
          <option key={field.key} value={field.key}>
            {field.label}
            {field.gmOnly ? ' (GM only)' : ''}
          </option>
        ))}
      </NativeSelect>
      {exposed ? (
        <label className="flex basis-full items-start gap-2 rounded-md bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
          <span className="flex-1">
            {gmOnly
              ? `“${label}” is GM only, and this field can be seen by players.`
              : `“${label}” is held back from wiki readers until a chapter, and this field is not.`}
            <span className="mt-1 flex items-center gap-1.5 font-medium">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(event) => onConfirm(event.target.checked)}
                className="size-3.5 accent-primary"
              />
              {gmOnly ? 'Show it to players anyway' : 'Show it to wiki readers sooner anyway'}
            </span>
          </span>
        </label>
      ) : null}
    </li>
  );
}
