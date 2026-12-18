import { zodResolver } from '@hookform/resolvers/zod';
import {
  ArrowRightLeft,
  BookCopy,
  BookMarked,
  ExternalLink,
  History,
  Save,
  Trash2,
  UserCheck,
  UserRound,
} from 'lucide-react';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { Controller, useForm, type Control, type Resolver } from 'react-hook-form';
import { Link, useBlocker, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { z } from 'zod';
import {
  buildFieldValuesSchema,
  canonicalJson,
  chapterLabel,
  normalizeRichText,
  wikiChapters,
  visibilitySchema,
  type Entity,
  type EntityRevisionContent,
  type EntityType,
  type EntityUpdateInput,
  type FieldDefinition,
  type RichTextDoc,
  type Visibility,
} from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useDeleteEntity, useEntity, useUpdateEntity } from '@/api/queries';
import { AliasesInput } from '@/components/aliases-input';
import { AsOfControl } from '@/components/as-of-control';
import { DateField } from '@/components/date-field';
import { EntityAsOfView } from '@/components/entity-as-of';
import { EntityGallery, EntityPortrait } from '@/components/entity-gallery';
import { CommentsButton } from '@/components/comments-dialog';
import { HistoryDialog } from '@/components/history-dialog';
import { JournalPanel } from '@/components/journal-panel';
import { MoveEntriesDialog } from '@/components/move-entries-dialog';
import { PostToDiscordButton } from '@/components/post-to-discord-button';
import { ProgressionsPanel } from '@/components/progressions-panel';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { EntityIcon } from '@/components/entity-icon';
import { EntityMaps } from '@/components/entity-maps';
import { HandoutsPanel } from '@/components/handouts-panel';
import { RevealDayField, RevealDayMark } from '@/components/reveal-day';
import { useSystemPack } from '@/api/system-pack-queries';
import { FieldRenderer } from '@/components/field-renderer';
import { SaveTemplateDialog } from '@/components/save-template-dialog';
import { SaveToLibraryDialog } from '@/components/save-to-library-dialog';
import { InheritedTraits } from '@/components/inherited-traits';
import { RelationshipsPanel } from '@/components/relationships-panel';
import { RichTextEditor } from '@/components/rich-text-editor';
import { TagsEditor } from '@/components/tags-editor';
import { AppearsIn } from '@/components/appears-in';
import { Button } from '@/components/ui/button';
import { FieldError, Label, NativeSelect, Textarea } from '@/components/ui/inputs';
import { EmptyState, PageSpinner } from '@/components/ui/misc';
import { formatAsOf, parseAsOf, type AsOf } from '@/lib/as-of';
import { entityBlocks } from '@/lib/revision-text';
import { useCanComment } from '@/lib/use-can-comment';
import { useRevealStatus } from '@/lib/use-reveal-status';
import { timeAgo } from '@/lib/utils';
import { useManuscriptTree } from '@/lib/manuscript-tree';
import { hasLiveDraft } from '@/lib/live-rest';
import { KeptCopyAlone, KeptCopyNote } from '@/components/offline-copy-note';
import { companionPath } from '@/lib/companion';
import { entryRemoteChange } from '@/lib/entry-remote';
import { liveLabel } from '@/lib/live-phase';
import { useLiveEditing } from '@/lib/use-live-editing';
import { useMyCharacter } from '@/lib/use-my-character';
import { openPopout } from '@/lib/popout';
import { queryGone } from '@/lib/query-gone';
import { WikiPagePassword } from '@/components/wiki-page-password';
import { VISIBILITY_LABELS } from '@/lib/visibility-labels';
import { useWorld } from '@/lib/world-context';

/**
 * The spoiler gate for the reader wiki: readers who have not finished the chosen chapter are not
 * shown this entry at all. Only offered when there is a manuscript to point into.
 */
function RevealGate({ control, disabled }: { control: Control<FormValues>; disabled: boolean }) {
  const { tree } = useManuscriptTree();
  const chapters = useMemo(() => wikiChapters(tree.nodes), [tree.nodes]);
  if (chapters.length === 0) return null;
  return (
    <Controller
      control={control}
      name="revealNodeId"
      render={({ field }) => (
        <div className="space-y-1.5">
          <Label htmlFor="reveal-gate">Hold back from wiki readers</Label>
          <NativeSelect
            id="reveal-gate"
            disabled={disabled}
            value={field.value ?? ''}
            onChange={(event) => field.onChange(event.target.value || null)}
          >
            <option value="">Never: shown from the start</option>
            {chapters.map((chapter) => (
              <option key={chapter.id} value={chapter.id}>
                Until they have read {chapterLabel(chapter, true)}
              </option>
            ))}
            {field.value && !chapters.some((chapter) => chapter.id === field.value) ? (
              <option value={field.value}>Until a scene (set elsewhere)</option>
            ) : null}
          </NativeSelect>
          <p className="text-xs text-muted-foreground">
            For the public reader wiki. It only matters when the visibility is Public.
          </p>
        </div>
      )}
    />
  );
}

/**
 * A small note on a field the reader wiki holds back until a chapter. Only the GM is ever told
 * the chapter (it points into the manuscript), so this only shows for them.
 */
function FieldRevealMark({ chapterId, day }: { chapterId?: string; day?: number }) {
  const { tree } = useManuscriptTree();
  const chapters = useMemo(() => wikiChapters(tree.nodes), [tree.nodes]);
  const chapter = chapters.find((c) => c.id === chapterId);
  const status = useRevealStatus(day);
  return (
    <>
      {chapterId ? (
        <p className="text-xs text-muted-foreground">
          {chapter
            ? `Revealed on the wiki after ${chapterLabel(chapter, true)}`
            : 'Revealed on the wiki after a deleted chapter (hidden until the whole story)'}
        </p>
      ) : null}
      {status ? <p className="text-xs text-muted-foreground">{status.text}</p> : null}
    </>
  );
}

/**
 * For a GM-only field: show it to players on this entry only, and hide it again. The choice is
 * part of the entry, so it is kept with Save like the visibility next to it.
 */
function ShowToPlayers({
  control,
  fieldKey,
  disabled,
}: {
  control: Control<FormValues>;
  fieldKey: string;
  disabled: boolean;
}) {
  return (
    <Controller
      control={control}
      name="revealedFields"
      render={({ field }) => {
        const shown = field.value.includes(fieldKey);
        return (
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span>{shown ? 'Shown to players on this entry.' : 'Only you see this field.'}</span>
            <button
              type="button"
              disabled={disabled}
              className="underline hover:text-foreground disabled:opacity-50"
              onClick={() =>
                field.onChange(
                  shown
                    ? field.value.filter((key) => key !== fieldKey)
                    : [...field.value, fieldKey],
                )
              }
            >
              {shown ? 'Hide again' : 'Show to players'}
            </button>
          </p>
        );
      }}
    />
  );
}

/** What only the GM is told about a field: where it waits, and whether players were shown it. */
function FieldGmNotes({
  fieldDef,
  control,
}: {
  fieldDef: FieldDefinition;
  control: Control<FormValues>;
}) {
  return (
    <>
      {fieldDef.revealChapterId || fieldDef.revealDay !== undefined ? (
        <FieldRevealMark chapterId={fieldDef.revealChapterId} day={fieldDef.revealDay} />
      ) : null}
      {fieldDef.gmOnly === true && fieldDef.type !== 'encounter' ? (
        <ShowToPlayers control={control} fieldKey={fieldDef.key} disabled={false} />
      ) : null}
    </>
  );
}

/** Which books an entry is for. None ticked means it is shared across the whole series. */
function BookScope({ control, disabled }: { control: Control<FormValues>; disabled: boolean }) {
  const { tree } = useManuscriptTree();
  const books = tree.nodes.filter((n) => n.kind === 'book');
  if (books.length === 0) return null;
  return (
    <Controller
      control={control}
      name="scopeBookIds"
      render={({ field }) => {
        const chosen = new Set(field.value);
        return (
          <fieldset className="space-y-1.5">
            <legend className="text-[13px] font-medium text-muted-foreground">Used in books</legend>
            {books.map((book) => (
              <label key={book.id} className="flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={chosen.has(book.id)}
                  onChange={(event) => {
                    const next = new Set(chosen);
                    if (event.target.checked) next.add(book.id);
                    else next.delete(book.id);
                    field.onChange([...next]);
                  }}
                />
                {book.title}
              </label>
            ))}
            <p className="text-xs text-muted-foreground">
              {chosen.size === 0
                ? 'Shared: this entry is part of every book.'
                : 'Only these books. The codex can be filtered by book.'}
            </p>
          </fieldset>
        );
      }}
    />
  );
}

interface FormValues {
  name: string;
  aliases: string[];
  summary: string;
  visibility: Visibility;
  scopeBookIds: string[];
  fields: Record<string, unknown>;
  body: RichTextDoc | null;
  startDay: number | null;
  endDay: number | null;
  revealNodeId: string | null;
  /** The in-world day players see the entry from (the GM's side only). */
  revealDay: number | null;
  /** GM-only fields the GM has shown to players on this entry. */
  revealedFields: string[];
}

/**
 * Every field in the type's schema gets a default (null when unset). Otherwise the form
 * registers missing keys on mount and immediately reports itself as dirty.
 */
const toFormValues = (entity: Entity, type: EntityType): FormValues => ({
  name: entity.name,
  aliases: entity.aliases,
  summary: entity.summary,
  visibility: entity.visibility,
  scopeBookIds: entity.scopeBookIds,
  // A player is also sent the definitions of GM-only fields the GM showed them on this entry.
  fields: Object.fromEntries(
    [...type.fieldSchema, ...entity.extraFields].map((f) => [f.key, entity.fields[f.key] ?? null]),
  ),
  body: entity.body,
  startDay: entity.startDay,
  endDay: entity.endDay,
  revealNodeId: entity.revealNodeId,
  revealDay: entity.revealDay,
  revealedFields: entity.revealedFields,
});

const FALLBACK_TYPE: EntityType = {
  id: '',
  key: '',
  name: 'Entry',
  icon: 'file-text',
  color: '#64748b',
  fieldSchema: [],
  isBuiltin: false,
  sortOrder: 0,
  startLabel: 'Starts',
  endLabel: 'Ends',
  entityCount: 0,
};

/**
 * A field value handed to react-hook-form as it is. Its onChange reads any object with a
 * `target` key as a DOM event (and keeps `target.value`), so a value such as an encounter, which
 * has a `target` of its own, would be lost: wrapping it the way an event would be avoids that.
 */
const valueOnly = (onChange: (event: { target: { value: unknown } }) => void) => (value: unknown) =>
  onChange({ target: { value } });

/**
 * "This is my character": which entry the table companion opens for this person. Kept on this
 * device only (see lib/companion.ts). Offered on Character entries to players and the GM.
 */
function MyCharacterToggle({ entityId, isCharacter }: { entityId: string; isCharacter: boolean }) {
  const { world, previewing, base } = useWorld();
  const mine = useMyCharacter(world.id);
  const atTable = world.role === 'player' || world.role === 'owner' || world.role === 'editor';
  if (!isCharacter || !atTable || previewing) return null;
  if (mine.id === entityId) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <span className="inline-flex items-center gap-1 text-foreground">
          <UserCheck className="size-3.5" /> Your character
        </span>
        <Link to={companionPath(base)} className="hover:text-foreground">
          At the table
        </Link>
        <button type="button" className="hover:text-foreground" onClick={() => mine.set(null)}>
          Not mine
        </button>
      </span>
    );
  }
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1 hover:text-foreground"
      onClick={() => mine.set(entityId)}
    >
      <UserRound className="size-3.5" /> This is my character
    </button>
  );
}

export function EntityPage() {
  const { entityId = '' } = useParams();
  const { world } = useWorld();
  const query = useEntity(world.id, entityId);
  // "As of" lives in the link, so a view at a point in the story can be shared and revisited.
  const [searchParams, setSearchParams] = useSearchParams();
  const asOf = parseAsOf(searchParams.get('asOf'));
  const setAsOf = (next: AsOf | null) =>
    setSearchParams(
      (params) => {
        const copy = new URLSearchParams(params);
        if (next) copy.set('asOf', formatAsOf(next));
        else copy.delete('asOf');
        return copy;
      },
      { replace: true },
    );

  if (query.isPending) return <PageSpinner />;
  if (queryGone(query) || !query.data) {
    return (
      <div className="space-y-4">
        <EmptyState title="Entry not found">It may have been deleted or moved to Trash.</EmptyState>
        <KeptCopyAlone docName={`entity:${entityId}`} />
      </div>
    );
  }
  return (
    <EntityEditor
      key={`${query.data.id}:${query.data.typeId}`}
      entity={query.data}
      asOf={asOf}
      onAsOfChange={setAsOf}
    />
  );
}

function EntityEditor({
  entity,
  asOf,
  onAsOfChange,
}: {
  entity: Entity;
  asOf: AsOf | null;
  onAsOfChange: (value: AsOf | null) => void;
}) {
  const { world, typeById, base, canEdit, audience, previewing } = useWorld();
  const canComment = useCanComment();
  const type = typeById.get(entity.typeId) ?? FALLBACK_TYPE;
  const updateEntity = useUpdateEntity(world.id, entity.id);
  // Stat blocks and encounters are wide, so they sit under the summary instead of in the side column.
  // The GM sees them while a game system is on; anyone else sees a stat block only if it has been
  // revealed (the server leaves the value out otherwise).
  const pack = useSystemPack(world.id, canEdit);
  const deleteEntity = useDeleteEntity(world.id);
  const navigate = useNavigate();

  // The type's fields, and the GM-only ones a player has been shown on this entry.
  const allFields = useMemo(
    () => [...type.fieldSchema, ...entity.extraFields],
    [type.fieldSchema, entity.extraFields],
  );

  // Same rules the API enforces, so most mistakes show inline before saving.
  const schema = useMemo(
    () =>
      z
        .object({
          name: z.string().trim().min(1, 'Name is required').max(200),
          aliases: z.array(z.string()),
          summary: z.string().max(2000),
          visibility: visibilitySchema,
          scopeBookIds: z.array(z.string()),
          fields: buildFieldValuesSchema(allFields),
          body: z.unknown(),
          startDay: z.number().int().nullable(),
          endDay: z.number().int().nullable(),
          revealNodeId: z.string().nullable(),
          revealDay: z.number().int().nullable(),
          revealedFields: z.array(z.string()),
        })
        .refine((v) => v.startDay === null || v.endDay === null || v.endDay >= v.startDay, {
          path: ['endDay'],
          message: 'The end cannot come before the start',
        }),
    [allFields],
  );

  const form = useForm<FormValues>({
    defaultValues: toFormValues(entity, type),
    resolver: zodResolver(schema) as unknown as Resolver<FormValues>,
  });
  const { isDirty, isSubmitting, errors } = form.formState;
  // The page can open on a kept copy (saved on this device for offline use) that is older than
  // the server's, and the entry is asked for again when a live hint says the world changed (see
  // use-world-events.ts). When a fresh version differs from what the form last took, a form with
  // no unsaved changes takes it, so an old copy is never shown or saved back over the new one; a
  // form with edits keeps them and offers the new version (see entry-remote.ts).
  // What the form last took from the server or saved is its default values, which is what a fresh
  // version is compared with. The judgement is made while rendering and not kept in state; only
  // "keep my edits" is remembered, by the version it was said about.
  const [keptEditsFor, setKeptEditsFor] = useState<string | null>(null);
  const adopt = useCallback((next: Entity) => form.reset(toFormValues(next, type)), [form, type]);
  // Bumped after a restore, so the notes editor reloads its text.
  const [editorKey, setEditorKey] = useState(0);

  // The notes are edited together with other people while this page is open: the text is in a
  // shared document that the server saves, and the form keeps the other fields. If live editing
  // cannot be had (or is ended), the notes go back to being a field of the form, with what was
  // typed so far, and are saved with the rest.
  const [livePaused, setLivePaused] = useState(false);
  const live = useLiveEditing(
    canEdit && !livePaused ? `entity:${entity.id}` : null,
    (left) => {
      // When the text never arrived, the shared document is empty and is not the writer's text:
      // the form keeps the stored article.
      let changed = false;
      if (hasLiveDraft(left)) {
        const mine = form.getValues('body') as RichTextDoc | null;
        changed =
          canonicalJson(normalizeRichText(left.draft)) !== canonicalJson(normalizeRichText(mine));
        if (changed) form.setValue('body', left.draft, { shouldDirty: true });
      }
      setLivePaused(true);
      setEditorKey((key) => key + 1);
      toast.warning(
        changed
          ? 'Live editing paused. Your notes are kept here: save to keep them, or reload to rejoin.'
          : 'Live editing paused. Reload the page to rejoin.',
      );
    },
    true,
  );
  const incoming = useMemo(() => toFormValues(entity, type), [entity, type]);
  const taken = form.formState.defaultValues as FormValues | undefined;
  // A save under way brings the entry back too: that is ours, and the form is reset right after.
  const change =
    taken && !updateEntity.isPending
      ? entryRemoteChange(taken, incoming, isDirty, live.active)
      : 'same';
  useEffect(() => {
    if (change === 'reload') form.reset(incoming);
  }, [change, incoming, form]);
  const remote = change === 'ask' && keptEditsFor !== entity.updatedAt ? entity : null;
  const historyBlocks = useCallback(
    (content: unknown) => entityBlocks(content as EntityRevisionContent, type),
    [type],
  );

  const save = form.handleSubmit(async (values) => {
    // Only the article text is kept on this device while offline (by the live document); the
    // other fields wait for the network, so say so instead of a request that cannot go.
    if (!navigator.onLine) {
      toast.error(
        live.active
          ? 'You are offline. The article text is kept on this device; save the other fields when you are back online.'
          : 'You are offline. Save when you are back online.',
      );
      return;
    }
    try {
      // The notes are saved by the live document while it is in use; sending the form's older
      // copy with the other fields would write over what has been typed since.
      const { body: _liveBody, ...withoutBody } = values;
      const saved = await updateEntity.mutateAsync(
        (live.active ? withoutBody : values) as EntityUpdateInput,
      );
      adopt(saved);
      toast.success('Saved');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  });

  // Ctrl/Cmd+S saves.
  const onSaveShortcut = useEffectEvent(() => {
    if (canEdit) void save();
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        onSaveShortcut();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Don't lose unsaved edits to a stray click or tab close.
  const leavingRef = useRef(false);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      isDirty && !leavingRef.current && currentLocation.pathname !== nextLocation.pathname,
  );
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (window.confirm('You have unsaved changes. Leave without saving?')) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty]);

  async function moveToTrash() {
    try {
      await deleteEntity.mutateAsync(entity.id);
      // Unsaved edits to a trashed entry aren't worth a prompt.
      leavingRef.current = true;
      toast.success(`${entity.name} moved to Trash`);
      void navigate(type.key ? `${base}/codex/${type.key}` : base);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  const fieldErrors = errors.fields as Record<string, { message?: string }> | undefined;
  const wideFields = allFields.filter(
    (def) => def.type === 'statBlock' || def.type === 'encounter',
  );
  const shownWideFields = wideFields.filter((def) =>
    canEdit
      ? pack.data !== undefined && pack.data.system !== 'none'
      : def.type === 'statBlock' && entity.fields[def.key] != null,
  );

  return (
    <form
      onSubmit={(event) => {
        // Dialogs open from this page render elsewhere, but their submit events still bubble up
        // here through React; only this form's own submit is a save.
        if (event.target === event.currentTarget) void save(event);
      }}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
        <Link
          to={type.key ? `${base}/codex/${type.key}` : base}
          className="inline-flex items-center gap-1.5 hover:text-foreground"
        >
          <EntityIcon icon={type.icon} color={type.color} />
          {type.name}
        </Link>
        <span>·</span>
        <span>Updated {timeAgo(entity.updatedAt)}</span>
        <span>·</span>
        <Link to={`${base}/graph?focus=${entity.id}`} className="hover:text-foreground">
          Graph
        </Link>
        <Link to={`${base}/family/${entity.id}`} className="hover:text-foreground">
          Family tree
        </Link>
        {canComment ? <CommentsButton subject={{ kind: 'entity', id: entity.id }} /> : null}
        {canEdit ? (
          <HistoryDialog
            subject="entity"
            id={entity.id}
            trigger={
              <button
                type="button"
                className="inline-flex items-center gap-1 hover:text-foreground"
              >
                <History className="size-3.5" /> History
              </button>
            }
            prepare={live.active ? live.saveNow : undefined}
            currentBlocks={() =>
              entityBlocks(live.active ? { ...entity, body: live.body() } : entity, type)
            }
            blocksOf={historyBlocks}
            entityType={type}
            note={
              isDirty
                ? 'You have unsaved edits. They are not part of this comparison, and restoring a version replaces them.'
                : undefined
            }
            onRestored={(restored) => {
              adopt(restored as Entity);
              setEditorKey((key) => key + 1);
            }}
          />
        ) : null}
        {canEdit && audience === 'gm' ? (
          <SaveTemplateDialog
            entityId={entity.id}
            defaultName={entity.name}
            trigger={
              <button
                type="button"
                className="inline-flex items-center gap-1 hover:text-foreground"
              >
                <BookCopy className="size-3.5" /> Save as template
              </button>
            }
          />
        ) : null}
        {!previewing ? (
          <SaveToLibraryDialog
            kind="entry"
            sourceId={entity.id}
            defaultName={entity.name}
            trigger={
              <button
                type="button"
                className="inline-flex items-center gap-1 hover:text-foreground"
              >
                <BookMarked className="size-3.5" /> Save to library
              </button>
            }
          />
        ) : null}
        {canEdit && audience === 'gm' ? (
          <MoveEntriesDialog
            ids={[entity.id]}
            sourceTypeId={entity.typeId}
            trigger={
              <button
                type="button"
                disabled={isDirty}
                title={isDirty ? 'Save your changes first' : undefined}
                className="inline-flex items-center gap-1 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ArrowRightLeft className="size-3.5" /> Move to another type…
              </button>
            }
          />
        ) : null}
        <MyCharacterToggle entityId={entity.id} isCharacter={type.key === 'character'} />
        <PostToDiscordButton entity={entity} />
        <span className="ml-auto">
          <AsOfControl value={asOf} onChange={onAsOfChange} />
        </span>
      </div>

      {remote ? (
        <div
          role="alert"
          className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-amber-500/40 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
        >
          <p className="min-w-[14rem] flex-1">
            This entry was changed somewhere else. You have edits here that are not saved, so
            nothing was replaced. Saving now would write over the other version.
          </p>
          <div className="flex flex-wrap gap-2">
            <ConfirmDialog
              trigger={<Button size="sm">Load the new version</Button>}
              title="Load the new version?"
              description="Your unsaved edits on this page are thrown away and the version saved elsewhere is shown."
              confirmLabel="Load it"
              onConfirm={() => {
                adopt(remote);
                setEditorKey((key) => key + 1);
              }}
            />
            <Button size="sm" variant="outline" onClick={() => setKeptEditsFor(remote.updatedAt)}>
              Keep my edits
            </Button>
          </div>
        </div>
      ) : null}

      {asOf ? (
        <div className="mt-4">
          <EntityAsOfView
            entity={entity}
            type={type}
            asOf={asOf}
            onExit={() => onAsOfChange(null)}
          />
        </div>
      ) : null}

      {/* The editor stays mounted while an "as of" view is open, so unsaved edits aren't lost. */}
      <div className={asOf ? 'hidden' : undefined}>
        {/* On a phone the buttons go under the name, so a long name has the width to show. */}
        <div className="mt-2 flex flex-wrap items-start gap-3">
          <EntityPortrait entityId={entity.id} className="mt-1" />
          <input
            {...form.register('name')}
            aria-label="Name"
            aria-invalid={errors.name ? true : undefined}
            disabled={!canEdit}
            placeholder="Name"
            className="min-w-[12rem] flex-1 bg-transparent font-serif text-3xl font-semibold tracking-tight outline-none placeholder:text-muted-foreground/50 sm:text-4xl"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Open in its own window"
            className="mt-1 ml-auto shrink-0"
            onClick={() => openPopout(base, entity.id)}
          >
            <ExternalLink />
            <span className="sr-only">Open in its own window</span>
          </Button>
          {canEdit ? (
            <div className="flex shrink-0 items-center gap-1 pt-1">
              <Button type="submit" disabled={!isDirty || isSubmitting} title="Save (Ctrl+S)">
                <Save /> Save
              </Button>
              <ConfirmDialog
                title={`Move “${entity.name}” to Trash?`}
                description="It disappears from the Codex, search and relationships. You can restore it from Trash."
                confirmLabel="Move to Trash"
                onConfirm={moveToTrash}
                trigger={
                  <Button variant="ghost" size="icon" title="Move to Trash">
                    <Trash2 />
                    <span className="sr-only">Move to Trash</span>
                  </Button>
                }
              />
            </div>
          ) : null}
        </div>
        <FieldError message={errors.name?.message} />
        {canEdit && audience === 'gm' ? <RevealDayMark day={entity.revealDay} /> : null}

        <div className="mt-3">
          <Controller
            control={form.control}
            name="aliases"
            render={({ field }) => (
              <AliasesInput value={field.value} onChange={field.onChange} disabled={!canEdit} />
            )}
          />
        </div>

        <div className="mt-8 grid gap-10 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="space-y-6">
            <div className="space-y-1.5">
              <Label htmlFor="summary">Summary</Label>
              <Textarea
                id="summary"
                {...form.register('summary')}
                disabled={!canEdit}
                rows={2}
                maxLength={2000}
                placeholder="One or two lines that sum this up. Shown in lists and search."
              />
            </div>
            {shownWideFields.map((fieldDef) => (
              <div key={fieldDef.key} className="space-y-1.5">
                <Label htmlFor={`field-${fieldDef.key}`}>{fieldDef.label}</Label>
                {canEdit && audience === 'gm' ? (
                  <FieldGmNotes fieldDef={fieldDef} control={form.control} />
                ) : null}
                <Controller
                  control={form.control}
                  name={`fields.${fieldDef.key}`}
                  render={({ field }) => (
                    <FieldRenderer
                      id={`field-${fieldDef.key}`}
                      field={fieldDef}
                      value={field.value}
                      onChange={valueOnly(field.onChange)}
                      disabled={!canEdit}
                      invalid={Boolean(fieldErrors?.[fieldDef.key])}
                      entry={{ id: entity.id, name: entity.name }}
                    />
                  )}
                />
                <FieldError message={fieldErrors?.[fieldDef.key]?.message} />
              </div>
            ))}
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Label>Notes</Label>
                {livePaused ? (
                  <span className="flex items-center gap-2 text-xs text-amber-700 dark:text-amber-300">
                    {liveLabel('paused')}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-6 px-2 text-xs"
                      onClick={() => window.location.reload()}
                    >
                      Reload
                    </Button>
                  </span>
                ) : null}
              </div>
              <KeptCopyNote docName={`entity:${entity.id}`} live={live} />
              <Controller
                control={form.control}
                name="body"
                render={({ field }) => (
                  <RichTextEditor
                    // People who cannot edit see the article as it is stored, so a change made by
                    // someone else (or a variable) shows without reloading.
                    key={canEdit ? editorKey : canonicalJson(entity.body)}
                    value={canEdit ? field.value : entity.body}
                    onChange={field.onChange}
                    editable={canEdit}
                    live={live}
                    commentSubject={canComment ? { kind: 'entity', id: entity.id } : undefined}
                    features={{
                      secret: audience === 'gm',
                      spoiler: audience === 'gm',
                      conditional: audience === 'gm',
                      embeds: true,
                      tables: audience === 'gm',
                    }}
                  />
                )}
              />
            </div>
            <ProgressionsPanel entity={entity} type={type} />
            <JournalPanel entityId={entity.id} />
            <EntityGallery entity={entity} />
          </div>

          <aside className="space-y-8">
            <section className="space-y-4">
              <h2 className="text-sm font-semibold">Details</h2>
              {(
                [
                  ['startDay', type.startLabel],
                  ['endDay', type.endLabel],
                ] as const
              ).map(([name, label]) => (
                <div key={name} className="space-y-1.5">
                  <Label>{label}</Label>
                  <Controller
                    control={form.control}
                    name={name}
                    render={({ field }) => (
                      <DateField
                        label={label}
                        value={field.value}
                        onChange={field.onChange}
                        disabled={!canEdit}
                      />
                    )}
                  />
                  <FieldError message={errors[name]?.message} />
                </div>
              ))}
              {allFields
                .filter((def) => !wideFields.includes(def))
                .map((fieldDef) => (
                  <div key={fieldDef.key} className="space-y-1.5">
                    <Label htmlFor={`field-${fieldDef.key}`}>{fieldDef.label}</Label>
                    {canEdit && audience === 'gm' ? (
                      <FieldGmNotes fieldDef={fieldDef} control={form.control} />
                    ) : null}
                    <Controller
                      control={form.control}
                      name={`fields.${fieldDef.key}`}
                      render={({ field }) => (
                        <FieldRenderer
                          id={`field-${fieldDef.key}`}
                          field={fieldDef}
                          value={field.value}
                          onChange={valueOnly(field.onChange)}
                          disabled={!canEdit}
                          invalid={Boolean(fieldErrors?.[fieldDef.key])}
                          sell={{
                            entityId: entity.id,
                            canSell: !isDirty,
                            onSold: ({ seller }) => adopt(seller),
                          }}
                        />
                      )}
                    />
                    <FieldError message={fieldErrors?.[fieldDef.key]?.message} />
                  </div>
                ))}
              <div className="space-y-1.5">
                <Label htmlFor="visibility">Visibility</Label>
                <NativeSelect id="visibility" {...form.register('visibility')} disabled={!canEdit}>
                  {Object.entries(VISIBILITY_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </NativeSelect>
                <p className="text-xs text-muted-foreground">
                  Who can see this entry. Use “View as” in the sidebar to check.
                </p>
              </div>
              <BookScope control={form.control} disabled={!canEdit} />
              {canEdit && audience === 'gm' ? (
                <RevealDayField control={form.control} name="revealDay" disabled={!canEdit} />
              ) : null}
              {canEdit ? <RevealGate control={form.control} disabled={!canEdit} /> : null}
              {canEdit && audience === 'gm' ? (
                <WikiPagePassword worldId={world.id} entityId={entity.id} />
              ) : null}
            </section>

            <RelationshipsPanel entity={entity} />
            <InheritedTraits entity={entity} />
            <TagsEditor entity={entity} />
            <AppearsIn entityId={entity.id} />
            <EntityMaps entityId={entity.id} />
            <HandoutsPanel tie={{ entityId: entity.id }} />
          </aside>
        </div>

        {canEdit && isDirty ? (
          <div className="pointer-events-none fixed inset-x-0 bottom-4 z-30 flex justify-center px-4">
            <div className="pointer-events-auto flex items-center gap-3 rounded-full border bg-card px-4 py-2 text-sm shadow-lg">
              <span className="text-muted-foreground">Unsaved changes</span>
              <Button type="submit" size="sm" disabled={isSubmitting}>
                Save <kbd className="text-[11px] opacity-70">Ctrl S</kbd>
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </form>
  );
}

export { EntityPage as Component };
