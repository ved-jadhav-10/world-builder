import { hasRole } from '@atlas/shared';
import { useWorld } from '@/lib/world-context';

/** What this person may do on the party board. Readers and previews only read. */
export function useBoardAbilities() {
  const { world, audience, previewing } = useWorld();
  const gm = audience === 'gm' && !previewing && hasRole(world.role, 'editor');
  const canWrite = !previewing && world.role !== 'reader';
  return { gm, canWrite, previewing, reader: world.role === 'reader' };
}
