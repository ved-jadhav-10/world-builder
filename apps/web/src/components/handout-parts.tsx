import { Eye, EyeOff, Presentation } from 'lucide-react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { isRevealed, type Handout } from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { handoutImageUrl, useUpdateHandout } from '@/api/handout-queries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { handoutTablePath } from '@/lib/handout-table';
import { useWorld } from '@/lib/world-context';

/** A handout read in a dialog: the picture large, the text under it. */
export function HandoutViewer({ handout, onClose }: { handout: Handout; onClose: () => void }) {
  const { world } = useWorld();
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={handout.title} className="max-w-2xl">
        <div className="space-y-4">
          {handout.hasImage ? (
            <img
              src={handoutImageUrl(world.id, handout)}
              alt={handout.title}
              className="mx-auto max-h-[60dvh] rounded-lg border object-contain"
            />
          ) : null}
          {handout.body ? (
            <p className="whitespace-pre-wrap font-serif text-base leading-relaxed">
              {handout.body}
            </p>
          ) : null}
          {!handout.hasImage && !handout.body ? (
            <p className="text-sm text-muted-foreground">There is nothing on this handout yet.</p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Shows a handout to the players, or takes it back. Only for people who can edit. */
export function HandoutRevealButton({
  handout,
  className,
}: {
  handout: Handout;
  className?: string;
}) {
  const { world } = useWorld();
  const update = useUpdateHandout(world.id);
  const revealed = isRevealed(handout.visibility);
  return (
    <Button
      size="sm"
      variant={revealed ? 'outline' : 'default'}
      className={className}
      disabled={update.isPending}
      onClick={() =>
        update.mutate(
          { id: handout.id, visibility: revealed ? 'gm' : 'player' },
          {
            onSuccess: () =>
              toast.success(revealed ? 'Hidden from the players' : 'Shown to the players'),
            onError: (error) => toast.error(errorMessage(error)),
          },
        )
      }
    >
      {revealed ? <EyeOff /> : <Eye />} {revealed ? 'Hide' : 'Show to players'}
      <span className="sr-only"> {handout.title}</span>
    </Button>
  );
}

/** Opens the table view in a window of its own, so that one can be the shared one. */
export function HandoutTableLink({ handout }: { handout: Handout }) {
  const { base } = useWorld();
  return (
    <Button asChild size="sm" variant="outline">
      <Link to={handoutTablePath(base, handout.id)} target="_blank" rel="noopener">
        <Presentation /> Show on the table
        <span className="sr-only"> {handout.title}</span>
      </Link>
    </Button>
  );
}
