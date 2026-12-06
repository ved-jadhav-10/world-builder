import { ScrollText, X } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { isRevealed, type Handout, type HandoutListQuery } from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { useCreateHandout, useHandouts, useUpdateHandout } from '@/api/handout-queries';
import { HandoutRevealButton, HandoutTableLink, HandoutViewer } from '@/components/handout-parts';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/inputs';
import { Badge } from '@/components/ui/misc';
import { useWorld } from '@/lib/world-context';

/** How often a player's panel asks whether the GM has shown something here. */
const POLL_MS = 8000;

/** Which handout field a tie is, and the thing it points at. */
function tieField(tie: HandoutListQuery): { field: keyof HandoutListQuery; id: string } {
  const field = (['entityId', 'sceneId', 'mapFeatureId'] as const).find((key) => tie[key])!;
  return { field, id: tie[field]! };
}

/** Is this handout already tied to the thing the panel is about? */
const isTiedHere = (handout: Handout, field: keyof HandoutListQuery, id: string) =>
  (field === 'entityId'
    ? handout.entity?.id
    : field === 'sceneId'
      ? handout.scene?.id
      : handout.pin?.id) === id;

/**
 * The handouts tied to one entry, scene or map pin. The GM sees all of them with Show, Hide and
 * a full-screen view for the table, and can tie another or make a new one right here. A player
 * sees only the ones shown to them, and opens one to read it.
 */
export function HandoutsPanel({ tie, className }: { tie: HandoutListQuery; className?: string }) {
  const { world, canEdit, audience } = useWorld();
  const { field, id } = tieField(tie);
  const here = useHandouts(world.id, {
    tiedTo: tie,
    poll: audience === 'gm' ? undefined : POLL_MS,
  });
  const all = useHandouts(world.id, { enabled: canEdit });
  const update = useUpdateHandout(world.id);
  const create = useCreateHandout(world.id);
  const [opened, setOpened] = useState<Handout | null>(null);
  const [title, setTitle] = useState('');

  const handouts = here.data ?? [];
  // Nothing to say to someone who cannot add one and has been shown none.
  if (!canEdit && handouts.length === 0) return null;
  const tiable = (all.data ?? []).filter((handout) => !isTiedHere(handout, field, id));

  const fail = (error: unknown) => toast.error(errorMessage(error));
  const tieHere = (handoutId: string) =>
    update.mutate({ id: handoutId, [field]: id }, { onError: fail });
  const untie = (handoutId: string) =>
    update.mutate({ id: handoutId, [field]: null }, { onError: fail });
  // Not a <form>: the entry page puts this panel inside its own form, and forms cannot nest.
  const onCreate = () => {
    if (!title.trim()) return;
    create.mutate(
      { title: title.trim(), [field]: id },
      {
        onSuccess: () => {
          setTitle('');
          toast.success('Handout made. Add its text and picture on the Handouts page.');
        },
        onError: fail,
      },
    );
  };

  return (
    <section className={className} aria-label="Handouts">
      <h2 className="mb-2 flex items-center gap-1.5 text-sm font-semibold">
        <ScrollText className="size-4 text-muted-foreground" /> Handouts
      </h2>
      {handouts.length === 0 ? (
        <p className="text-sm text-muted-foreground">None tied here yet.</p>
      ) : (
        <ul className="space-y-2">
          {handouts.map((handout) => (
            <li key={handout.id} className="space-y-2 rounded-lg border bg-card p-2.5">
              <div className="flex items-start gap-2">
                <button
                  type="button"
                  onClick={() => setOpened(handout)}
                  className="min-w-0 flex-1 truncate text-left text-sm font-medium hover:underline"
                >
                  {handout.title}
                </button>
                {canEdit ? (
                  <>
                    <Badge className={isRevealed(handout.visibility) ? 'text-primary' : ''}>
                      {isRevealed(handout.visibility) ? 'Shown' : 'Hidden'}
                    </Badge>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      title="Untie from here"
                      onClick={() => untie(handout.id)}
                    >
                      <X />
                      <span className="sr-only">Untie {handout.title} from here</span>
                    </Button>
                  </>
                ) : null}
              </div>
              {canEdit ? (
                <div className="flex flex-wrap gap-1.5">
                  <HandoutRevealButton handout={handout} />
                  <HandoutTableLink handout={handout} />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {canEdit ? (
        <div className="mt-2 space-y-2">
          {tiable.length > 0 ? (
            <NativeSelect
              aria-label="Tie a handout here"
              value=""
              onChange={(event) => event.target.value && tieHere(event.target.value)}
            >
              <option value="">Tie a handout here…</option>
              {tiable.map((handout) => (
                <option key={handout.id} value={handout.id}>
                  {handout.title}
                </option>
              ))}
            </NativeSelect>
          ) : null}
          <div className="flex gap-2">
            <Input
              aria-label="Title of a new handout"
              value={title}
              maxLength={120}
              placeholder="Or make a new one…"
              onChange={(event) => setTitle(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                onCreate();
              }}
            />
            <Button
              type="button"
              variant="outline"
              onClick={onCreate}
              disabled={!title.trim() || create.isPending}
            >
              Add
            </Button>
          </div>
        </div>
      ) : null}

      {opened ? <HandoutViewer handout={opened} onClose={() => setOpened(null)} /> : null}
    </section>
  );
}
