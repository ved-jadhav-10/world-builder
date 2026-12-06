import { Link } from 'react-router';
import { isRevealed } from '@atlas/shared';
import { useHandouts } from '@/api/handout-queries';
import { HandoutRevealButton, HandoutTableLink } from '@/components/handout-parts';
import { Badge, Spinner } from '@/components/ui/misc';
import { useWorld } from '@/lib/world-context';

/** The GM screen's list of the world's handouts, each with Show, Hide and the table view. */
export function HandoutsWidget() {
  const { world, base } = useWorld();
  const { data, isPending } = useHandouts(world.id);
  if (isPending) return <Spinner />;
  if (!data?.length) {
    return (
      <p className="text-sm text-muted-foreground">
        No handouts yet.{' '}
        <Link to={`${base}/handouts`} className="underline">
          Make one
        </Link>
        .
      </p>
    );
  }
  return (
    <div className="space-y-2">
      <ul className="max-h-96 space-y-2 overflow-y-auto">
        {data.map((handout) => (
          <li key={handout.id} className="space-y-1.5 rounded-lg border bg-card p-2.5">
            <div className="flex items-start gap-2">
              <p className="min-w-0 flex-1 text-sm font-medium">{handout.title}</p>
              <Badge className={isRevealed(handout.visibility) ? 'text-primary' : ''}>
                {isRevealed(handout.visibility) ? 'Shown' : 'Hidden'}
              </Badge>
            </div>
            {handout.entity || handout.scene || handout.pin ? (
              <p className="truncate text-xs text-muted-foreground">
                {[
                  handout.entity?.name,
                  handout.scene ? `Scene: ${handout.scene.title}` : null,
                  handout.pin ? `${handout.pin.label || 'A pin'} on ${handout.pin.mapName}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-1.5">
              <HandoutRevealButton handout={handout} />
              <HandoutTableLink handout={handout} />
            </div>
          </li>
        ))}
      </ul>
      <Link
        to={`${base}/handouts`}
        className="inline-block text-xs text-muted-foreground underline"
      >
        All handouts
      </Link>
    </div>
  );
}
