import { MessageSquare } from 'lucide-react';
import { toast } from 'sonner';
import { canSee, type Entity } from '@atlas/shared';
import { errorMessage } from '@/api/client';
import { usePostEntryToDiscord, useWebhooks } from '@/api/webhook-queries';
import { useWorld } from '@/lib/world-context';

/**
 * "Post to Discord" for an entry, such as a session recap. It shows only to a GM, for an entry
 * players can see, in a world with a channel that takes posted entries; what is posted is the
 * saved entry as players read it.
 */
export function PostToDiscordButton({ entity }: { entity: Entity }) {
  const { world, canEdit, audience } = useWorld();
  const isGm = canEdit && audience === 'gm';
  const webhooks = useWebhooks(world.id, isGm);
  const post = usePostEntryToDiscord(world.id);
  const wanted = webhooks.data?.some(
    (hook) => hook.enabled && hook.events.includes('entry_posted'),
  );
  if (!isGm || !wanted || !canSee('player', entity.visibility)) return null;

  async function onClick() {
    try {
      const { queued } = await post.mutateAsync(entity.id);
      toast.success(queued === 1 ? 'Posting to Discord' : `Posting to ${queued} Discord channels`);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <button
      type="button"
      className="inline-flex items-center gap-1 hover:text-foreground disabled:opacity-60"
      title="Posts the saved entry as your players see it"
      disabled={post.isPending}
      onClick={onClick}
    >
      <MessageSquare className="size-3.5" /> Post to Discord
    </button>
  );
}
