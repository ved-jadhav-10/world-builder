import { History, Pencil, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import {
  sortProgressions,
  type Entity,
  type EntityType,
  type Progression,
  type ProgressionChanges,
  type RelationshipChange,
  type Visibility,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import {
  useCreateProgression,
  useDeleteProgression,
  useProgressions,
  useUpdateProgression,
} from '@/api/timeline-queries';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { DateField } from '@/components/date-field';
import { FieldRenderer } from '@/components/field-renderer';
import { InOtherCalendars } from '@/components/in-other-calendars';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { Input, Label, NativeSelect, Textarea } from '@/components/ui/inputs';
import { Spinner } from '@/components/ui/misc';
import { useEntityRelationships, useRelationshipTypes } from '@/api/queries';
import { useAnchorLabel, useScenes } from '@/lib/as-of';
import { useLinkWords } from '@/lib/use-link-words';
import { describeChanges } from '@/lib/progression-text';
import { VisibilityBadge, VisibilitySelect } from '@/lib/visibility';
import { useWorld } from '@/lib/world-context';

/** The form inside the dialog. It only exists while the dialog is open, so it starts fresh each time. */
function ProgressionForm({
  entity,
  type,
  existing,
  onDone,
}: {
  entity: Entity;
  type: EntityType;
  existing?: Progression;
  onDone: () => void;
}) {
  const { world } = useWorld();
  const { options: scenes } = useScenes();
  const create = useCreateProgression(world.id, entity.id);
  const update = useUpdateProgression(world.id, entity.id);

  const startsAtScene = existing ? existing.sceneId !== null : scenes.length > 0;
  const [title, setTitle] = useState(existing?.title ?? '');
  const [note, setNote] = useState(existing?.note ?? '');
  const [anchor, setAnchor] = useState<'scene' | 'day'>(startsAtScene ? 'scene' : 'day');
  const [sceneId, setSceneId] = useState(existing?.sceneId ?? '');
  const [day, setDay] = useState<number | null>(existing?.day ?? null);
  const [fields, setFields] = useState<Record<string, unknown>>(existing?.changes.fields ?? {});
  const [summaryOn, setSummaryOn] = useState(existing?.changes.summary !== undefined);
  const [summary, setSummary] = useState(existing?.changes.summary ?? entity.summary);
  const [visibility, setVisibility] = useState<Visibility>(existing?.visibility ?? 'gm');
  const [nameOn, setNameOn] = useState(existing?.changes.name !== undefined);
  const [name, setName] = useState(existing?.changes.name ?? entity.name);
  const [aliasesOn, setAliasesOn] = useState(existing?.changes.aliases !== undefined);
  const [aliases, setAliases] = useState((existing?.changes.aliases ?? entity.aliases).join(', '));
  const [linkChanges, setLinkChanges] = useState<RelationshipChange[]>(
    existing?.changes.relationships ?? [],
  );
  const { data: links = [] } = useEntityRelationships(world.id, entity.id);
  const { data: relTypes = [] } = useRelationshipTypes(world.id);

  // Stat blocks and encounters are edited on the entry, not changed in steps.
  const unused = type.fieldSchema.filter(
    (f) => !(f.key in fields) && f.type !== 'statBlock' && f.type !== 'encounter',
  );
  const placed = anchor === 'scene' ? sceneId !== '' : day !== null;
  const busy = create.isPending || update.isPending;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const changes: ProgressionChanges = {
      ...(Object.keys(fields).length > 0 ? { fields } : {}),
      ...(summaryOn ? { summary } : {}),
      ...(nameOn && name.trim() ? { name: name.trim() } : {}),
      ...(aliasesOn
        ? {
            aliases: aliases
              .split(',')
              .map((a) => a.trim())
              .filter(Boolean),
          }
        : {}),
      ...(linkChanges.length > 0 ? { relationships: linkChanges } : {}),
    };
    const payload = {
      title,
      note,
      sceneId: anchor === 'scene' ? sceneId : null,
      day: anchor === 'day' ? day : null,
      changes,
      visibility,
    };
    try {
      if (existing) await update.mutateAsync({ id: existing.id, ...payload });
      else await create.mutateAsync(payload);
      onDone();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <div className="space-y-1.5">
        <Label htmlFor="progression-title">What happens</Label>
        <Input
          id="progression-title"
          required
          maxLength={120}
          autoFocus
          placeholder="Loses her left hand"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>

      <fieldset className="space-y-2">
        <legend className="text-[13px] font-medium text-muted-foreground">When</legend>
        <div className="flex gap-4 text-sm">
          <label className="flex items-center gap-1.5">
            <input
              type="radio"
              name="anchor"
              checked={anchor === 'scene'}
              disabled={scenes.length === 0}
              onChange={() => setAnchor('scene')}
            />
            At a scene
          </label>
          <label className="flex items-center gap-1.5">
            <input
              type="radio"
              name="anchor"
              checked={anchor === 'day'}
              onChange={() => setAnchor('day')}
            />
            On a date
          </label>
        </div>
        {anchor === 'scene' ? (
          <NativeSelect
            aria-label="Scene"
            value={sceneId}
            onChange={(event) => setSceneId(event.target.value)}
          >
            <option value="">Choose a scene…</option>
            {scenes.map((scene) => (
              <option key={scene.id} value={scene.id}>
                {scene.label}
              </option>
            ))}
          </NativeSelect>
        ) : (
          <DateField label="Date" value={day} onChange={setDay} />
        )}
      </fieldset>

      <div className="space-y-2">
        <Label>What changes</Label>
        {Object.keys(fields).map((key) => {
          const def = type.fieldSchema.find((f) => f.key === key);
          if (!def) return null;
          return (
            <div key={key} className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">{def.label}</span>
                <button
                  type="button"
                  className="text-xs text-muted-foreground hover:text-destructive"
                  onClick={() =>
                    setFields(Object.fromEntries(Object.entries(fields).filter(([k]) => k !== key)))
                  }
                >
                  Remove
                </button>
              </div>
              <FieldRenderer
                id={`progression-field-${key}`}
                field={def}
                value={fields[key]}
                onChange={(value) => setFields({ ...fields, [key]: value })}
              />
            </div>
          );
        })}
        {Object.keys(fields).length > 0 ? (
          <p className="text-xs text-muted-foreground">Leave a field empty to clear it.</p>
        ) : null}
        {unused.length > 0 ? (
          <NativeSelect
            aria-label="Add a field change"
            value=""
            onChange={(event) => {
              const def = type.fieldSchema.find((f) => f.key === event.target.value);
              if (!def) return;
              setFields({
                ...fields,
                [def.key]:
                  def.type === 'boolean'
                    ? false
                    : ['multi_select', 'palette', 'abilities', 'qa'].includes(def.type)
                      ? []
                      : '',
              });
            }}
          >
            <option value="">Change a detail…</option>
            {unused.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </NativeSelect>
        ) : null}
        <label className="flex items-center gap-1.5 text-sm">
          <input
            type="checkbox"
            checked={summaryOn}
            onChange={(event) => setSummaryOn(event.target.checked)}
          />
          Change the summary
        </label>
        {summaryOn ? (
          <Textarea
            aria-label="New summary"
            rows={2}
            maxLength={2000}
            value={summary}
            onChange={(event) => setSummary(event.target.value)}
          />
        ) : null}
        <label className="flex items-center gap-1.5 text-sm">
          <input
            type="checkbox"
            checked={nameOn}
            onChange={(event) => setNameOn(event.target.checked)}
          />
          Change the name
        </label>
        {nameOn ? (
          <Input
            aria-label="New name"
            maxLength={200}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        ) : null}
        <label className="flex items-center gap-1.5 text-sm">
          <input
            type="checkbox"
            checked={aliasesOn}
            onChange={(event) => setAliasesOn(event.target.checked)}
          />
          Change the other names
        </label>
        {aliasesOn ? (
          <div className="space-y-1">
            <Input
              aria-label="New other names"
              placeholder="Mare, the Squire"
              value={aliases}
              onChange={(event) => setAliases(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Separate names with commas. This replaces the entry’s other names; leave it empty to
              clear them.
            </p>
          </div>
        ) : null}
        {links.length > 0 || linkChanges.length > 0 ? (
          <div className="space-y-2">
            {linkChanges.map((change, i) => {
              const link = links.find((l) => l.id === change.relationshipId);
              const patch = (next: Partial<RelationshipChange>) =>
                setLinkChanges(linkChanges.map((c, j) => (j === i ? { ...c, ...next } : c)));
              return (
                <div key={change.relationshipId} className="space-y-1.5 rounded-md border p-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium">
                      {link ? `${link.label} ${link.other.name}` : 'A link that no longer exists'}
                    </span>
                    <button
                      type="button"
                      className="text-xs text-muted-foreground hover:text-destructive"
                      onClick={() => setLinkChanges(linkChanges.filter((_, j) => j !== i))}
                    >
                      Remove
                    </button>
                  </div>
                  <label className="flex items-center gap-1.5 text-sm">
                    <input
                      type="checkbox"
                      checked={change.ended === true}
                      onChange={(event) => patch({ ended: event.target.checked })}
                    />
                    This link ends here
                  </label>
                  <NativeSelect
                    aria-label="Becomes"
                    value={change.typeId ?? ''}
                    onChange={(event) => patch({ typeId: event.target.value || undefined })}
                  >
                    <option value="">Stays the same kind of link</option>
                    {relTypes.map((t) => (
                      <option key={t.id} value={t.id}>
                        Becomes “{t.label}”
                      </option>
                    ))}
                  </NativeSelect>
                </div>
              );
            })}
            <NativeSelect
              aria-label="Change a link"
              value=""
              onChange={(event) => {
                if (!event.target.value) return;
                setLinkChanges([...linkChanges, { relationshipId: event.target.value }]);
              }}
            >
              <option value="">Change a link…</option>
              {links
                .filter((l) => !linkChanges.some((c) => c.relationshipId === l.id))
                .map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label} {l.other.name}
                  </option>
                ))}
            </NativeSelect>
          </div>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="progression-visibility">Who can see this change</Label>
        <VisibilitySelect id="progression-visibility" value={visibility} onChange={setVisibility} />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="progression-note">Note</Label>
        <Textarea
          id="progression-note"
          maxLength={5000}
          placeholder="Anything worth remembering about this change."
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      </div>

      <DialogFooter className="mt-0">
        <Button type="submit" disabled={busy || !title.trim() || !placed}>
          {existing ? 'Save' : 'Add change'}
        </Button>
      </DialogFooter>
    </form>
  );
}

function ProgressionDialog({
  entity,
  type,
  existing,
  trigger,
}: {
  entity: Entity;
  type: EntityType;
  existing?: Progression;
  trigger: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent
        className="max-h-[85dvh] max-w-xl overflow-y-auto"
        title={existing ? 'Edit change' : `A change to ${entity.name}`}
        description="Something that becomes true at a point in the story, and stays true after it."
      >
        <ProgressionForm
          entity={entity}
          type={type}
          existing={existing}
          onDone={() => setOpen(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

/** The entry's history: what changes about it, and when in the story. */
export function ProgressionsPanel({ entity, type }: { entity: Entity; type: EntityType }) {
  const { world, canEdit } = useWorld();
  const { data: progressions, isPending } = useProgressions(world.id, entity.id);
  const { index } = useScenes();
  const anchorLabel = useAnchorLabel();
  const remove = useDeleteProgression(world.id, entity.id);
  const words = useLinkWords(entity.id);
  const ordered = sortProgressions(progressions ?? [], index, true);

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <History className="size-4 text-muted-foreground" /> Changes over time
        </h2>
        {canEdit ? (
          <ProgressionDialog
            entity={entity}
            type={type}
            trigger={
              <Button type="button" size="sm" variant="outline">
                <Plus /> Add change
              </Button>
            }
          />
        ) : null}
      </div>

      {isPending ? (
        <Spinner />
      ) : ordered.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nothing changes yet. Add a change to record that {entity.name} becomes different at a
          scene or date, then view the entry “as of” any point in the story.
        </p>
      ) : (
        <ol className="space-y-2">
          {ordered.map((progression) => {
            const lines = describeChanges(type, progression.changes, words);
            const unplaced = !progression.sceneId && progression.day === null;
            return (
              <li key={progression.id} className="group rounded-lg border bg-card p-3 text-sm">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="font-medium">{progression.title}</p>
                      {canEdit ? <VisibilityBadge visibility={progression.visibility} /> : null}
                    </div>
                    <p
                      className={
                        unplaced
                          ? 'flex items-center gap-1 text-xs text-destructive'
                          : 'flex items-center gap-1 text-xs text-muted-foreground'
                      }
                    >
                      {unplaced ? <TriangleAlert className="size-3" /> : null}
                      {unplaced
                        ? 'Its scene was deleted. Edit it to give it a new place.'
                        : anchorLabel(progression)}
                      {progression.day !== null ? (
                        <InOtherCalendars day={progression.day} label="The date" />
                      ) : null}
                    </p>
                    {lines.length > 0 ? (
                      <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[13px]">
                        {lines.map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                      </ul>
                    ) : null}
                    {progression.note ? (
                      <p className="mt-1.5 whitespace-pre-wrap text-[13px] text-muted-foreground">
                        {progression.note}
                      </p>
                    ) : null}
                  </div>
                  {canEdit ? (
                    <div className="flex shrink-0 gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                      <ProgressionDialog
                        entity={entity}
                        type={type}
                        existing={progression}
                        trigger={
                          <Button type="button" variant="ghost" size="icon-sm">
                            <Pencil />
                            <span className="sr-only">Edit {progression.title}</span>
                          </Button>
                        }
                      />
                      <ConfirmDialog
                        title="Delete this change?"
                        description={`“${progression.title}” is removed from ${entity.name}'s history.`}
                        onConfirm={() =>
                          remove
                            .mutateAsync(progression.id)
                            .catch((error: unknown) => toast.error(errorMessage(error)))
                        }
                        trigger={
                          <Button type="button" variant="ghost" size="icon-sm">
                            <Trash2 />
                            <span className="sr-only">Delete {progression.title}</span>
                          </Button>
                        }
                      />
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
