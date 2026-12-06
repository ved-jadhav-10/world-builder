import { Link2, Pencil, Plus, ScrollText, Trash2, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { FEATURE_KIND_LABELS, isRevealed, type Handout } from '@atlas/shared';
import { useMapFeatures, useMaps } from '@/api/atlas-queries';
import { errorMessage } from '@/api/client';
import {
  handoutImageUrl,
  useCreateHandout,
  useDeleteHandout,
  useHandouts,
  useRemoveHandoutImage,
  useUpdateHandout,
  useUploadHandoutImage,
} from '@/api/handout-queries';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { EntityPicker, type PickedEntity } from '@/components/entity-picker';
import { HandoutRevealButton, HandoutTableLink, HandoutViewer } from '@/components/handout-parts';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Input, Label, NativeSelect, Textarea } from '@/components/ui/inputs';
import { Badge, EmptyState, PageSpinner } from '@/components/ui/misc';
import { ancestorTitles, useManuscriptTree } from '@/lib/manuscript-tree';
import { timeAgo } from '@/lib/utils';
import { useWorld } from '@/lib/world-context';

/** Where a handout belongs: an entry, a scene and a map pin, each optional. */
function TieFields({
  entity,
  onEntity,
  sceneId,
  onScene,
  pin,
  onPin,
}: {
  entity: PickedEntity | null;
  onEntity: (entity: PickedEntity | null) => void;
  sceneId: string | null;
  onScene: (id: string | null) => void;
  pin: { mapId: string; featureId: string | null } | null;
  onPin: (pin: { mapId: string; featureId: string | null } | null) => void;
}) {
  const { world } = useWorld();
  const { tree } = useManuscriptTree();
  const { data: maps = [] } = useMaps(world.id);
  const { data: features = [] } = useMapFeatures(world.id, pin?.mapId ?? '', Boolean(pin?.mapId));
  const scenes = tree.nodes.filter((node) => node.kind === 'scene');
  // Areas the GM uncovers for the players are a tool, not something to tie a handout to.
  const pins = features.filter((feature) => feature.kind !== 'reveal');

  return (
    <fieldset className="space-y-3 rounded-lg border p-3">
      <legend className="px-1 text-sm font-medium">Tie it to (optional)</legend>
      <p className="text-xs text-muted-foreground">
        A tied handout is listed on that entry, scene or map pin, so you can show it from there.
      </p>
      <div className="space-y-1.5">
        <Label>Entry</Label>
        <div className="flex items-center gap-1">
          <EntityPicker
            onSelect={onEntity}
            trigger={
              <Button type="button" variant="outline" className="min-w-0 flex-1 justify-start">
                <Link2 />
                <span className="truncate">{entity ? entity.name : 'Choose an entry…'}</span>
              </Button>
            }
          />
          {entity ? (
            <Button type="button" variant="ghost" size="icon-sm" onClick={() => onEntity(null)}>
              <X />
              <span className="sr-only">Clear entry</span>
            </Button>
          ) : null}
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="handout-scene">Scene</Label>
        <NativeSelect
          id="handout-scene"
          value={sceneId ?? ''}
          onChange={(event) => onScene(event.target.value || null)}
        >
          <option value="">No scene</option>
          {scenes.map((scene) => (
            <option key={scene.id} value={scene.id}>
              {[...ancestorTitles(tree, scene).slice(-1), scene.title].join(' › ')}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="handout-map">Map pin</Label>
        <NativeSelect
          id="handout-map"
          value={pin?.mapId ?? ''}
          onChange={(event) =>
            onPin(event.target.value ? { mapId: event.target.value, featureId: null } : null)
          }
        >
          <option value="">No map</option>
          {maps.map((map) => (
            <option key={map.id} value={map.id}>
              {map.name}
            </option>
          ))}
        </NativeSelect>
        {pin ? (
          <NativeSelect
            aria-label="Pin on that map"
            value={pin.featureId ?? ''}
            onChange={(event) => onPin({ mapId: pin.mapId, featureId: event.target.value || null })}
          >
            <option value="">Choose a pin…</option>
            {pins.map((feature) => (
              <option key={feature.id} value={feature.id}>
                {feature.label ||
                  feature.entity?.name ||
                  `Unnamed ${FEATURE_KIND_LABELS[feature.kind].toLowerCase()}`}
              </option>
            ))}
          </NativeSelect>
        ) : null}
      </div>
    </fieldset>
  );
}

/** The form for a new handout, or for changing one: title, text, a picture, and whether to reveal. */
function HandoutForm({ handout, onClose }: { handout: Handout | null; onClose: () => void }) {
  const { world } = useWorld();
  const create = useCreateHandout(world.id);
  const update = useUpdateHandout(world.id);
  const upload = useUploadHandoutImage(world.id);
  const removeImage = useRemoveHandoutImage(world.id);
  const [title, setTitle] = useState(handout?.title ?? '');
  const [body, setBody] = useState(handout?.body ?? '');
  const [image, setImage] = useState<File | null>(null);
  const [reveal, setReveal] = useState(false);
  const [dropPicture, setDropPicture] = useState(false);
  const [saving, setSaving] = useState(false);
  const [entity, setEntity] = useState<PickedEntity | null>(handout?.entity ?? null);
  const [sceneId, setSceneId] = useState<string | null>(handout?.scene?.id ?? null);
  const [pin, setPin] = useState<{ mapId: string; featureId: string | null } | null>(
    handout?.pin ? { mapId: handout.pin.mapId, featureId: handout.pin.id } : null,
  );

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const ties = {
        entityId: entity?.id ?? null,
        sceneId,
        mapFeatureId: pin?.featureId ?? null,
      };
      const saved = handout
        ? await update.mutateAsync({ id: handout.id, title, body, ...ties })
        : await create.mutateAsync({
            title,
            body,
            visibility: reveal ? 'player' : 'gm',
            ...ties,
          });
      if (image) await upload.mutateAsync({ id: saved.id, image });
      else if (dropPicture && handout?.hasImage) await removeImage.mutateAsync(saved.id);
      toast.success(
        handout ? 'Handout saved' : reveal ? 'Handout created and shown' : 'Handout created',
      );
      onClose();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  const showCurrent = handout?.hasImage && !dropPicture && !image;
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="handout-title">Title</Label>
        <Input
          id="handout-title"
          value={title}
          maxLength={120}
          required
          autoFocus
          onChange={(event) => setTitle(event.target.value)}
          placeholder="A letter from the harbourmaster"
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="handout-body">Text</Label>
        <Textarea
          id="handout-body"
          value={body}
          maxLength={10_000}
          rows={6}
          onChange={(event) => setBody(event.target.value)}
          placeholder="What it says. Players read it as written."
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="handout-image">Picture (optional)</Label>
        {showCurrent && handout ? (
          <div className="flex items-center gap-3">
            <img
              src={handoutImageUrl(world.id, handout, true)}
              alt=""
              className="h-16 rounded border object-cover"
            />
            <Button type="button" variant="outline" size="sm" onClick={() => setDropPicture(true)}>
              <X /> Remove picture
            </Button>
          </div>
        ) : null}
        <Input
          id="handout-image"
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
          onChange={(event) => setImage(event.target.files?.[0] ?? null)}
        />
      </div>
      <TieFields
        entity={entity}
        onEntity={setEntity}
        sceneId={sceneId}
        onScene={setSceneId}
        pin={pin}
        onPin={setPin}
      />
      {!handout ? (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={reveal}
            onChange={(event) => setReveal(event.target.checked)}
            className="size-4 accent-primary"
          />
          Show it to the players straight away
        </label>
      ) : null}
      <DialogFooter className="mt-0">
        <Button type="submit" disabled={saving || !title.trim()}>
          {handout ? 'Save' : 'Create handout'}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** What a handout is tied to, as links that open it, for the GM. */
function TieChips({ handout }: { handout: Handout }) {
  const { base } = useWorld();
  const chip = 'inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-xs';
  if (!handout.entity && !handout.scene && !handout.pin) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {handout.entity ? (
        <Link to={`${base}/e/${handout.entity.id}`} className={`${chip} hover:bg-muted`}>
          <span className="truncate">{handout.entity.name}</span>
        </Link>
      ) : null}
      {handout.scene ? (
        <Link to={`${base}/manuscript/s/${handout.scene.id}`} className={`${chip} hover:bg-muted`}>
          <span className="truncate">Scene: {handout.scene.title}</span>
        </Link>
      ) : null}
      {handout.pin ? (
        <Link
          to={`${base}/atlas/${handout.pin.mapId}?feature=${handout.pin.id}`}
          className={`${chip} hover:bg-muted`}
        >
          <span className="truncate">
            {handout.pin.label || 'Pin'} on {handout.pin.mapName}
          </span>
        </Link>
      ) : null}
    </div>
  );
}

function HandoutCard({
  handout,
  canEdit,
  onOpen,
  onEdit,
}: {
  handout: Handout;
  canEdit: boolean;
  onOpen: () => void;
  onEdit: () => void;
}) {
  const { world } = useWorld();
  const remove = useDeleteHandout(world.id);
  const revealed = isRevealed(handout.visibility);

  return (
    <li className="flex flex-col overflow-hidden rounded-xl border bg-card">
      <button
        type="button"
        onClick={onOpen}
        className="block text-left"
        aria-label={`Open ${handout.title}`}
      >
        {handout.hasImage ? (
          <img
            src={handoutImageUrl(world.id, handout, true)}
            alt=""
            loading="lazy"
            className="aspect-4/3 w-full object-cover"
          />
        ) : (
          <div className="flex aspect-4/3 items-center justify-center bg-muted p-4 text-sm text-muted-foreground">
            <p className="line-clamp-5 whitespace-pre-wrap font-serif">
              {handout.body || 'No text'}
            </p>
          </div>
        )}
      </button>
      <div className="flex flex-1 flex-col gap-2 p-3">
        <div className="flex items-start justify-between gap-2">
          <h2 className="font-medium leading-snug">{handout.title}</h2>
          {canEdit ? (
            <Badge className={revealed ? 'bg-emerald-100 text-emerald-800' : ''}>
              {revealed ? 'Shown' : 'Hidden'}
            </Badge>
          ) : null}
        </div>
        {handout.revealedAt ? (
          <p className="text-xs text-muted-foreground">Shared {timeAgo(handout.revealedAt)}</p>
        ) : null}
        <TieChips handout={handout} />
        {canEdit ? (
          <div className="mt-auto flex flex-wrap items-center gap-1 pt-1">
            <HandoutRevealButton handout={handout} />
            <HandoutTableLink handout={handout} />
            <Button size="icon-sm" variant="ghost" onClick={onEdit}>
              <Pencil />
              <span className="sr-only">Edit {handout.title}</span>
            </Button>
            <ConfirmDialog
              trigger={
                <Button size="icon-sm" variant="ghost" className="text-destructive">
                  <Trash2 />
                  <span className="sr-only">Delete {handout.title}</span>
                </Button>
              }
              title={`Delete “${handout.title}”?`}
              description="It and its picture are removed for good, and players lose it too."
              onConfirm={() => remove.mutateAsync(handout.id)}
            />
          </div>
        ) : null}
      </div>
    </li>
  );
}

export function HandoutsPage() {
  const { world, canEdit } = useWorld();
  const { data, isPending } = useHandouts(world.id, { poll: canEdit ? undefined : 8000 });
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState<Handout | 'new' | null>(null);
  if (isPending) return <PageSpinner />;
  const handouts = data ?? [];
  const openId = params.get('open');
  const opened = handouts.find((h) => h.id === openId) ?? null;
  const close = () =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.delete('open');
        return next;
      },
      { replace: true },
    );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-muted-foreground">Running the game</p>
          <h1 className="font-serif text-3xl font-semibold">Handouts</h1>
          <p className="mt-1 text-muted-foreground">
            {canEdit
              ? 'Letters, maps and pictures to hand to the players. Nothing is shown until you press Show. Tie one to an entry, scene or map pin to show it from there.'
              : 'What the GM has shared with you. New ones appear here as soon as they are shown.'}
          </p>
        </div>
        {canEdit ? (
          <Button onClick={() => setEditing('new')}>
            <Plus /> New handout
          </Button>
        ) : null}
      </div>

      {handouts.length === 0 ? (
        <EmptyState
          icon={<ScrollText />}
          title={canEdit ? 'No handouts yet' : 'Nothing shared yet'}
        >
          <p>
            {canEdit
              ? 'Make a handout with some text, a picture or both, then show it to the players when the moment comes.'
              : 'When the GM shares a letter or a picture, it will show up here.'}
          </p>
        </EmptyState>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {handouts.map((handout) => (
            <HandoutCard
              key={handout.id}
              handout={handout}
              canEdit={canEdit}
              onOpen={() => setParams({ open: handout.id }, { replace: true })}
              onEdit={() => setEditing(handout)}
            />
          ))}
        </ul>
      )}

      {opened ? <HandoutViewer handout={opened} onClose={close} /> : null}
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent
          title={editing === 'new' ? 'New handout' : 'Edit handout'}
          description="Some text, a picture, or both."
        >
          {editing !== null ? (
            <HandoutForm
              key={editing === 'new' ? 'new' : editing.id}
              handout={editing === 'new' ? null : editing}
              onClose={() => setEditing(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export { HandoutsPage as Component };
