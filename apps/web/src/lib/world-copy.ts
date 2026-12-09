import type { World } from '@atlas/shared';

/** The world to offer first when copying: the one changed most recently (the first if tied). */
export function defaultCopySource(owned: readonly World[]): World | undefined {
  let best: World | undefined;
  for (const world of owned) {
    if (!best || Date.parse(world.updatedAt) > Date.parse(best.updatedAt)) best = world;
  }
  return best;
}
