import { hereLabel, initialsOf, liveLabel, type LivePhase } from '@/lib/live-phase';
import type { LiveEditing } from '@/lib/use-live-editing';
import { cn } from '@/lib/utils';

const DOT: Record<LivePhase, string> = {
  connecting: 'bg-muted-foreground/60',
  live: 'bg-emerald-500',
  reconnecting: 'bg-amber-500',
  offline: 'bg-amber-500',
  syncing: 'bg-sky-500',
  paused: 'bg-amber-500',
};

/**
 * The status of live editing and who else is here: a dot and a word ("Live", "Reconnecting…"),
 * and a small circle with initials for each other person, in the colour of their caret.
 */
export function LivePresence({ live, className }: { live: LiveEditing; className?: string }) {
  if (live.phase === 'off') return null;
  const here = hereLabel(live.peers);
  return (
    <span
      className={cn('inline-flex items-center gap-2 text-xs text-muted-foreground', className)}
      aria-live="polite"
    >
      <span
        className="inline-flex items-center gap-1.5"
        title={liveLabel(live.phase, live.hasCopy)}
      >
        <span className={cn('size-2 rounded-full', DOT[live.phase])} aria-hidden />
        <span
          className={cn(
            (live.phase === 'paused' || live.phase === 'offline') &&
              'text-amber-700 dark:text-amber-300',
          )}
        >
          {liveLabel(live.phase, live.hasCopy)}
        </span>
      </span>
      {live.phase === 'live' || live.phase === 'reconnecting' ? (
        <span className="inline-flex items-center -space-x-1.5" title={here}>
          {live.peers.slice(0, 5).map((peer) => (
            <span
              key={peer.id}
              title={peer.name}
              className="flex size-5 items-center justify-center rounded-full border-2 border-card text-[9px] font-semibold text-white"
              style={{ backgroundColor: peer.color }}
            >
              {initialsOf(peer.name)}
            </span>
          ))}
          {live.peers.length > 5 ? (
            <span className="flex size-5 items-center justify-center rounded-full border-2 border-card bg-muted text-[9px] font-semibold">
              +{live.peers.length - 5}
            </span>
          ) : null}
          <span className="sr-only">{here}</span>
        </span>
      ) : null}
    </span>
  );
}
