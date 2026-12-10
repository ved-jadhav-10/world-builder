import { Bell, BellRing } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { errorMessage } from '@/api/client';
import {
  useFollowWiki,
  useSetFollowEmail,
  useUnfollowWiki,
  useWikiFollow,
} from '@/api/wiki-publishing-queries';
import { Button } from '@/components/ui/button';
import { useSession } from '@/lib/auth-client';

/**
 * Follow button for the public wiki. Signed out it asks to sign in; members of the world do not
 * see it (they have the app); a wiki with a password cannot be followed. Following means a note
 * on the "Wikis you follow" page when an entry becomes public, and, if asked, a daily email.
 */
export function WikiFollowButton({ slug }: { slug: string }) {
  const session = useSession();
  const signedIn = Boolean(session.data);
  const state = useWikiFollow(slug);
  const follow = useFollowWiki(slug);
  const unfollow = useUnfollowWiki();
  const setEmail = useSetFollowEmail();
  const [open, setOpen] = useState(false);

  if (session.isPending) return null;
  if (!signedIn) {
    return (
      <Button asChild variant="outline" size="sm">
        <Link to={`/sign-in?next=${encodeURIComponent(`/wiki/${slug}`)}`}>
          <Bell /> Sign in to follow
        </Link>
      </Button>
    );
  }
  const data = state.data;
  if (!data || data.isMember || !data.canFollow) return null;

  async function run(action: () => Promise<unknown>, done: string) {
    try {
      await action();
      toast.success(done);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  if (!data.following) {
    return (
      <Button
        variant="outline"
        size="sm"
        disabled={follow.isPending}
        onClick={() => void run(() => follow.mutateAsync({}), 'You follow this wiki')}
      >
        <Bell /> Follow
      </Button>
    );
  }

  return (
    <div className="relative">
      <Button
        variant="outline"
        size="sm"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <BellRing /> Following
      </Button>
      {open ? (
        <div className="absolute left-0 z-10 mt-2 w-72 space-y-3 rounded-lg border bg-card p-4 text-sm shadow-md">
          <p className="text-muted-foreground">
            You will see a note on your{' '}
            <Link to="/following" className="underline underline-offset-4">
              wikis you follow
            </Link>{' '}
            page when an entry here becomes public.
          </p>
          <label className="flex items-start gap-2.5">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-primary"
              checked={data.emailDigest}
              disabled={setEmail.isPending}
              onChange={(event) =>
                void run(
                  () => setEmail.mutateAsync({ slug, emailDigest: event.target.checked }),
                  event.target.checked ? 'You will get a daily email' : 'No emails',
                )
              }
            />
            <span>Also email me a summary, at most once a day</span>
          </label>
          <Button
            variant="ghost"
            size="sm"
            disabled={unfollow.isPending}
            onClick={() =>
              void run(async () => {
                await unfollow.mutateAsync(slug);
                setOpen(false);
              }, 'You no longer follow this wiki')
            }
          >
            Stop following
          </Button>
        </div>
      ) : null}
    </div>
  );
}
